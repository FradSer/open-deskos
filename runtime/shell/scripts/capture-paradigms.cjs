'use strict'

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { parseArgs } = require('node:util')
const { projectConversationFrame } = require('../src/personal-agent-frame')

const cases = ['commute-anomaly', 'commitment-guard', 'commute-tradeoff', 'release-pipeline']

function previewFrames({ frames }) {
  if (!Array.isArray(frames) || frames.length !== cases.length) throw Error('Expected four corpus frames')
  return frames.map(({ name, status }, i) => {
    const p = status?.proposals?.[0]
    if (name !== cases[i] || status?.type !== 'status' || status.judgment?.status !== 'ready'
        || status.proposals?.length !== 1 || p?.ruleId !== name || p.status !== 'pending'
        || p.action !== null || !p.ui || !p.advice || !p.nextStep || !p.evidence?.length) {
      throw Error('Expected a ready read-only suggestion at position ' + (i + 1))
    }
    return { name, status: projectConversationFrame({
      state: status.state, judgment: status.judgment,
      proposals: [p], proposalCapabilities: { read: true, respond: false, acknowledge: false },
    }) }
  })
}

if (require.main === module) {
  const { values: { corpus, out } } = parseArgs({ options: { corpus: { type: 'string' }, out: { type: 'string' } } })
  if (!corpus) throw Error('Supply --corpus from the proactive acceptance run')
  const frames = previewFrames(JSON.parse(fs.readFileSync(corpus, 'utf8')))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odk-preview-'))
  const input = path.join(dir, 'frames.json')
  const output = out ? path.resolve(out) : fs.mkdtempSync(path.join(os.tmpdir(), 'odk-paradigms-'))
  try {
    fs.writeFileSync(input, JSON.stringify(frames), { mode: 0o600, flag: 'wx' })
    const result = spawnSync('go', ['test', '-count=1', '-run', '^TestSuggestionCorpus$', './internal/desk'], {
      cwd: path.resolve(__dirname, '..'), stdio: 'inherit',
      env: { ...process.env, ODK_PREVIEW_DIR: output, ODK_PREVIEW_CORPUS: input },
    })
    if (result.error) throw result.error
    if (result.status !== 0) process.exitCode = result.status ?? 1
    else console.log('Saved four native previews in', output)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

module.exports = { previewFrames }
