'use strict'

const assert = require('node:assert/strict')

function nativeClient(channel) {
  const methods = new Map()
  const peer = {}
  const sent = []
  const isClient = candidate => candidate === peer
  const ipc = {
    handle(name, handler) {
      assert.equal(name, channel + '-report')
      assert.equal(methods.size, 0)
      methods.set(name, handler)
    },
    removeHandler(name) { methods.delete(name) },
  }
  function send(name, value) {
    assert.equal(name, channel + '-request')
    sent.push(value)
  }
  function report(value, candidate = peer) {
    return methods.get(channel + '-report')(candidate, value)
  }
  return { ipc, isClient, send, report, sent, methods }
}

module.exports = { nativeClient }
