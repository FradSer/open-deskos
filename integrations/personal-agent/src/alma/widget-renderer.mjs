// Adapted from yetone/alma electron/tools/generativeUI.ts and electron/assistantOutput.ts
// at 64c99d641741b7a63a8d87e7e6c600e29f51a1fa. See ../agent-tasks/ALMA-LICENSE.
// The Shell renders the completed tool input. Its sandbox is the read-only
// OpenUI vocabulary. The final text remains the authoritative conversation.
import { defineTool } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { parseReplyProjection, replyProjectionNodeRules, validateReplyProjection } from '../reply-projection.mjs'

const displayHints = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
export function createWidgetReadme() {
  return defineTool({
    name: 'widgetReadme', label: 'Widget guidelines',
    description: 'Read the design guidelines once before the first widgetRenderer call. Skip this internal step for ordinary text replies and desk operations.',
    annotations: displayHints,
    parameters: Type.Object({}, { additionalProperties: false }),
    outputSchema: Type.Object({ guidelines: Type.String() }),
    async execute() {
      const example = { reply: 'Readings\nHeight: 15 cm', text: 'Readings', ui: { type: 'Suggestion', props: {}, children: [
        { type: 'Reading', props: { label: 'Height', value: '15 cm' }, children: [] },
      ] } }
      const value = { guidelines: `${replyProjectionNodeRules}\nUse the owner's language. Each label and value pair must match one complete line of reply. Example tool input:\n${JSON.stringify(example)}\nAfter rendering, copy reply verbatim as your answer.` }
      return { content: [{ type: 'text', text: value.guidelines }], structuredContent: value, details: {} }
    },
  })
}

export function createWidgetRenderer(render) {
  return defineTool({
    name: 'widgetRenderer', label: 'Render a widget', executionMode: 'sequential',
    description: 'Render a visualization in chat only on a visual request. A desktop widget is an application, outside this tool. Call widgetReadme before the first widgetRenderer call. The final answer must match reply exactly. Copy visible text from it. Each Reading or Metric must match one complete "label: value" line in reply.',
    annotations: displayHints,
    parameters: Type.Object({
      reply: Type.String({ minLength: 1, maxLength: 16384, description: 'The complete final answer as plain text or Markdown.' }),
      text: Type.Optional(Type.String({ maxLength: 180, description: 'Optional short lead. Copy an exact span of reply or omit this field.' })),
      ui: Type.Object({
        type: Type.Literal('Suggestion'), props: Type.Object({}, { additionalProperties: false }),
        children: Type.Array(Type.Unknown(), { minItems: 1, maxItems: 63 }),
      }, { additionalProperties: false, description: 'An OpenUI Suggestion tree. See widgetReadme for valid children and properties.' }),
    }, { additionalProperties: false }),
    outputSchema: Type.Object({ rendered: Type.Boolean() }),
    async execute(_id, { reply, text = '', ui }, signal) {
      signal?.throwIfAborted()
      const input = parseReplyProjection(JSON.stringify({ text, ui }))
      const presentation = validateReplyProjection(input, reply, { requireUi: true, copyOnly: true, requireSourcePairs: true })
      render({ reply, presentation })
      const output = { rendered: true }
      return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output, details: {} }
    },
  })
}
