'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const { previewFrames } = require('../scripts/capture-paradigms.cjs')

test('suggestion previews accept only the complete read-only corpus', () => {
  const cases = ['commute-anomaly', 'commitment-guard', 'commute-tradeoff', 'release-pipeline']
  const frames = cases.map(name => ({
    name, status: {
      type: 'status', state: 'idle', judgment: { status: 'ready' },
      proposals: [{
        id: randomUUID(), status: 'pending', offered: true, ruleId: name, action: null, ui: { type: 'Suggestion' },
        evidence: ['reading'], advice: 'Review the report', nextStep: 'Read the details',
      }],
    },
  }))
  const result = previewFrames({ frames })
  assert.deepEqual(result.map(x => x.name), cases)
  assert.equal(result[0].status.proposalCapabilities.respond, false)
  assert.equal(result[0].status.proposals[0].advice, 'Review the report')
  assert.throws(() => previewFrames({ frames: frames.slice(1) }))
  assert.throws(() => previewFrames({ frames: [...frames].reverse() }))
  frames[0].status.proposals[0].action = { tool: 'change' }
  assert.throws(() => previewFrames({ frames }))
})
