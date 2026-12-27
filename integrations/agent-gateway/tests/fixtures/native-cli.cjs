#!/usr/bin/env node
'use strict'

const { StringDecoder } = require('node:string_decoder')
const agent = process.argv[2]
const send = record => process.stdout.write(JSON.stringify(record) + '\n')
let pending = '', turn = 0, timer, acpPromptId, acpCancelReason
const decoder = new StringDecoder('utf8')
const sessionId = '12345678-1234-4123-8123-123456789abc'
process.stdin.on('data', bytes => {
  const lines = (pending + decoder.write(bytes)).split('\n'); pending = lines.pop()
  for (const line of lines) {
    if (!line) continue
    const record = JSON.parse(line)
    if (agent === 'pi') {
      if (record.type === 'get_state') send({ type: 'response', id: record.id, command: record.type, success: true, data: { sessionId, isStreaming: false } })
      if (record.type === 'prompt') {
        if (record.message.startsWith('rpc:')) {
          const { before = [], events = [], disposition, success = true } = JSON.parse(record.message.slice(4))
          const receipt = { type: 'response', id: record.id, command: record.type, success, data: { disposition } }
          process.stdout.write([...before, receipt, ...events].map(value => JSON.stringify(value) + '\n').join(''))
          continue
        }
        send({ type: 'response', id: record.id, command: record.type, success: true })
        send({ type: 'agent_start' })
        send({ type: 'message_start', message: { role: 'assistant', content: [] } })
        send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Native answer: ' } })
        timer = setTimeout(() => { send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Native answer: ' + record.message }], stopReason: 'stop' } }); send({ type: 'agent_end' }) }, record.message === 'hold' ? 30000 : 50)
      }
      if (record.type === 'abort') { clearTimeout(timer); send({ type: 'response', id: record.id, command: record.type, success: true }); send({ type: 'agent_end' }) }
    } else if (agent === 'acp') {
      if (record.method === 'initialize') send({ jsonrpc: '2.0', id: record.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
      if (record.method === 'session/load') send({jsonrpc:'2.0',method:'session/update',params:{sessionId,update:{sessionUpdate:'agent_message_chunk',messageId:'persisted-answer',content:{type:'text',text:'A replayed completed answer'}}}})
      if (['session/new', 'session/load'].includes(record.method)) send({ jsonrpc: '2.0', id: record.id, result: { sessionId } })
      if (record.method === 'session/prompt') {
        acpPromptId = record.id
        const text = record.params.prompt[0].text
        acpCancelReason=text==='hold-complete'?'end_turn':'cancelled'
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'reply-' + ++turn, content: { type: 'text', text: 'Native answer: ' + text } } } })
        const stopReason=text.startsWith('stop:')?text.slice(5):'end_turn'
        timer = setTimeout(() => send({ jsonrpc: '2.0', id: record.id, result: { stopReason } }), text.startsWith('hold') ? 30000 : 50)
      }
      if (record.method === 'session/cancel') { clearTimeout(timer); send({ jsonrpc: '2.0', id: acpPromptId, result: { stopReason: acpCancelReason } }) }
    } else if (agent === 'codex') {
      if (record.method === 'initialize') send({ id: record.id, result: { userAgent: 'native-fixture' } })
      if (['thread/start', 'thread/resume'].includes(record.method)) send({ id: record.id, result: { thread: { id: sessionId } } })
      if (record.method === 'turn/start') {
        const id = 'turn-' + ++turn
        send({ id: record.id, result: { turn: { id, status: 'inProgress', startedAt: 1 } } })
        send({ method: 'turn/started', params: { threadId: sessionId, turn: { id, status: 'inProgress' } } })
        const text = record.params.input[0].text
        timer = setTimeout(() => { send({ method: 'item/completed', params: { threadId: sessionId, turnId: id, item: { type: 'agentMessage', id: 'answer-' + id, text: 'Native answer: ' + text } } }); send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id, status: 'completed' } } }) }, text === 'hold' ? 30000 : 50)
      }
      if (record.method === 'turn/interrupt') { clearTimeout(timer); send({ id: record.id, result: {} }); send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: record.params.turnId, status: 'interrupted' } } }) }
    }
  }
})
