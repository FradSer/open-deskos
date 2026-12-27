import { createHash } from 'node:crypto'
import { generationDeadlineMs } from './alma/isolated-generation.mjs'
import { visibleUiText } from './recommendations/index.mjs'
import { bindRemoteModelResponse, remoteCitationInstructions, remoteTaskNamesInstructions, remoteTaskNamesReviewInstructions, validateRemoteTaskNames, remoteSummaryInstructions, validateRemoteSummary, remoteReviewInstructions, validateRemoteReview } from './remote-conversation.mjs'
import { replyProjectionInstructions, replyProjectionReviewInstructions, replyProjectionFormatCorrection, parseReplyProjection, validateReplyProjection, fallbackReplyProjection, renderReplyProjectionBindings, nativeReplyLayoutInstructions, nativeReplyBindings, parseNativeReplyLayout } from './reply-projection.mjs'

// Each synthesis and review owns separate evidence bindings and a fresh session.
export function createRemoteGeneration({ generate, env, lifetime, enabled, onDiagnostic }) {
  const remoteDeadline = () => AbortSignal.timeout(generationDeadlineMs(env.ODK_AGENT_PLUGIN_TIMEOUT_MS))
  const remoteTimeout = () => Object.assign(Error('Remote generation timed out'), { code: 'generation_timeout' })
  async function withRemoteBudget(run) {
    const deadline = remoteDeadline()
    try { return await run(AbortSignal.any([lifetime, deadline])) }
    catch (error) { if (deadline.aborted && !lifetime.aborted) throw remoteTimeout(); throw error }
  }

  function infer(input, signal, { instructions, validate, formatCorrection = instructions, diagnostic = undefined }) {
    const sourceRefs = Object.fromEntries(input.records.map((record, index) => [`s${index + 1}`, record.key]))
    return generate({
      instructions, signal, timeoutMs: env.ODK_AGENT_PLUGIN_TIMEOUT_MS, onDiagnostic: diagnostic,
      serialize: request => JSON.stringify({ ...request, sourceRefs }),
      parse: raw => bindRemoteModelResponse(JSON.parse(raw), input.records, sourceRefs),
      formatCorrection, validate: value => validate(value, input.records),
    }, input)
  }

  const citationCorrection = records => `Return exactly ${records.length} citations. ${remoteCitationInstructions} The host copies an excerpt of up to 512 UTF-16 code units.`

  function reviewSummary(input, signal, diagnostic, instructions = remoteReviewInstructions) {
    return infer(input, signal, {
      instructions, validate: validateRemoteReview, diagnostic,
      formatCorrection: () => `Return only status, reason, and citations. Status is passed or needs_review. Reason must be nonblank and contain 1 to 1000 UTF-16 code units. ${citationCorrection(input.records)} Review every update for faithfulness, readability, and attribution only to its own sourceKeys records, not just global citation coverage. Use needs_review for audit dumps, swapped task ownership, unsupported next steps or unarranged promises. Never certify execution or calculations.`,
    })
  }

  async function nameRemoteTasks(input) {
    if (!enabled) throw Error('Remote conversation is disabled')
    return withRemoteBudget(async signal => {
      const names = await infer(input, signal, {
        instructions: remoteTaskNamesInstructions, validate: validateRemoteTaskNames,
      })
      const review = await infer({ records: input.records, names: names.names }, signal, {
        instructions: remoteTaskNamesReviewInstructions, validate: validateRemoteReview,
      })
      if (review.status !== 'passed') throw Object.assign(Error('Remote task names require review'), { code: 'REMOTE_NAMES_REVIEW_REQUIRED' })
      return names
    })
  }

  async function summarizeRemote(input) {
    if (!enabled) throw Error('Remote conversation is disabled')
    const diagnostic = stage => record => onDiagnostic?.({ ...record, stage })
    const generated = await withRemoteBudget(signal => infer(input, signal, {
      instructions: remoteSummaryInstructions, validate: validateRemoteSummary, diagnostic: diagnostic('remote_summary'),
      formatCorrection: () => `Return only updates and citations. Updates is an array of 1 to ${Math.min(input.records.length, 7)} objects with only text, taskName and sourceKeys. Each taskName is a nonblank single-line descriptive name of at most 40 UTF-16 code units, grounded in its own sources. Each nonblank text has at most 600 UTF-16 code units; the batch total is at most 2000. sourceKeys partition every supplied source reference exactly once. ${citationCorrection(input.records)} No actions or extra fields.`,
    }))
    const summary = validateRemoteSummary(generated, input.records)
    const review = await withRemoteBudget(signal => reviewSummary({
      records: input.records, omitted: input.omitted, incomplete: input.incomplete,
      updates: summary.updates.map(({ text, taskName, sourceKeys }) => ({ text, taskName, sourceKeys })),
    }, signal, diagnostic('remote_summary_review')))
    if (review.status !== 'passed') throw Error('Remote synthesis requires review')
    return summary
  }

  async function projectReply(original, signal, { preserveText, reviewedRemote, taskName, nativeSource }) {
    if (nativeSource) {
      const bindings = nativeReplyBindings(original)
      if (!bindings) return fallbackReplyProjection(original)
      return generate({
        signal,
        timeoutMs: env.ODK_REPLY_PROJECTION_TIMEOUT_MS ?? 30000,
        onDiagnostic: record => onDiagnostic?.({ ...record, stage: 'native_layout' }),
        formatCorrection: nativeReplyLayoutInstructions,
        parse: raw => parseNativeReplyLayout(raw, bindings),
        validate: projection => validateReplyProjection(projection, original),
        instructions: nativeReplyLayoutInstructions,
      }, { openuiSource: renderReplyProjectionBindings(bindings) })
    }
    const instructions = preserveText ? `${replyProjectionInstructions}\nFor this retained reviewed update, set "text" to "" and copy the entire supplied reply exactly into one Text node. Preserve all wording, whitespace, Markdown, and limitations. Do not summarize or rephrase. This exact copy can exceed the per-string limit within the whole-tree byte limit.`
      : replyProjectionInstructions
    const validate = value => {
      const projection = validateReplyProjection(value, original, { requireUi: preserveText })
      if (preserveText && (projection.text !== '' || projection.ui.children.length !== 1
        || projection.ui.children[0].type !== 'Text' || projection.ui.children[0].props.value !== original))
        throw Error('Retained projection must preserve the exact reviewed update')
      return projection
    }
    const layoutDeadline = reviewedRemote ? remoteDeadline() : undefined
    const layoutSignal = AbortSignal.any([lifetime, ...[signal, layoutDeadline].filter(Boolean)])
    try {
      let reviewFeedback
      for (let attempt = 0; attempt < (reviewedRemote ? 2 : 1); attempt++) {
        const projected = await generate({
          signal: layoutSignal,
          timeoutMs: env.ODK_REPLY_PROJECTION_TIMEOUT_MS ?? 15000,
          onDiagnostic: onDiagnostic,
          formatCorrection: error => replyProjectionFormatCorrection(error, instructions),
          parse: parseReplyProjection, validate,
          instructions,
        }, { reply: original, ...(reviewFeedback ? { reviewFeedback } : {}) })
        const presentation = validate(projected)
        if (reviewedRemote && presentation.ui) {
          const key = 'retained-update'
          const records = [{ key, revision: createHash('sha256').update(original).digest('hex'), conclusion: original, taskName,
            sourceKind: 'retained_assistant_update' }]
          const text = [presentation.text, ...visibleUiText(presentation.ui)].filter(Boolean).join('\n')
          const review = await reviewSummary({ records,
            updates: [{ text, taskName, sourceKeys: [key], layout: 'openui' }], omitted: 0, incomplete: false,
          }, layoutSignal, onDiagnostic, replyProjectionReviewInstructions)
          if (review.status !== 'passed') { reviewFeedback = review.reason; continue }
        }
        return presentation
      }
      throw Error('Retained presentation requires review')
    } catch (error) {
      if (layoutDeadline?.aborted && !signal?.aborted && !lifetime.aborted) throw remoteTimeout()
      throw error
    }
  }

  return { enabled, nameRemoteTasks, summarizeRemote, projectReply }
}
