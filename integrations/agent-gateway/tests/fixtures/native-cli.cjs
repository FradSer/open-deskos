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
        acpCancelReason = text === 'hold-ignore' ? 'ignore' : text === 'hold-complete' ? 'end_turn' : 'cancelled'
        if (text.startsWith('terminal-tool:')) {
          const status = text.split(':')[1]
          const update = update => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } })
          const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
          say('check'); say('ing')
          const result = { toolCallId: 'r1', title: 'read', status,
            content: [{ type: 'content', content: { type: 'text', text: 'read ' + status } }] }
          update({ sessionUpdate: 'tool_call', ...result })
          if (status === 'completed') update({ sessionUpdate: 'tool_call_update', ...result })
          say('ans'); say('wer')
          send({ jsonrpc: '2.0', id: record.id, result: { stopReason: 'end_turn' } })
          continue
        }
        if (text === 'same frame' || text === 'same frame rejection') {
          const chunk = text => ({ jsonrpc: '2.0', method: 'session/update', params: { sessionId,
            update: { sessionUpdate: 'agent_message_chunk', messageId: text, content: { type: 'text', text } } } })
          const receipt = text === 'same frame' ? { result: { stopReason: 'end_turn' } } : { error: { code: -32600, message: 'Rejected' } }
          const frame = [chunk('draft'), chunk('answer'), { jsonrpc: '2.0', id: record.id, ...receipt },
            chunk('late'), { jsonrpc: '2.0', id: 'late', method: 'session/request_permission', params: { sessionId, options: [{ kind: 'allow_once', optionId: 'once' }] } }]
          process.stdout.write(frame.map(row => JSON.stringify(row)).join('\n') + '\n')
          continue
        }
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', messageId: 'reply-' + ++turn, content: { type: 'text', text: 'Native answer: ' + text } } } })
        const stopReason=text.startsWith('stop:')?text.slice(5):'end_turn'
        timer = setTimeout(() => send({ jsonrpc: '2.0', id: record.id, result: { stopReason } }), text.startsWith('hold') ? 30000 : 50)
      }
      if (record.method === 'session/cancel' && acpCancelReason !== 'ignore') {
        clearTimeout(timer)
        send({ jsonrpc: '2.0', id: acpPromptId, result: { stopReason: acpCancelReason } })
      }
    } else if (agent === 'codex') {
      if (record.method === 'initialize') send({ id: record.id, result: { userAgent: 'native-fixture' } })
      if (['thread/start', 'thread/resume'].includes(record.method)) send({ id: record.id, result: { thread: { id: sessionId } } })
      if (record.method === 'turn/start') {
        const id = 'turn-' + ++turn
        send({ id: record.id, result: { turn: { id, status: 'inProgress', startedAt: 1 } } })
        send({ method: 'turn/started', params: { threadId: sessionId, turn: { id, status: 'inProgress' } } })
        const text = record.params.input[0].text
        if (text === 'projection') {
          const update = (method, params) => send({ method, params: { threadId: sessionId, turnId: id, ...params } })
          update('item/agentMessage/delta', { itemId: 'answer', delta: 'Visible <oai-mem-cit' })
          update('item/agentMessage/delta', { itemId: 'answer', delta: 'ation>internal reference' })
          update('item/completed', { item: { type: 'agentMessage', id: 'answer', text: 'Visible <oai-mem-citation>internal reference</oai-mem-citation>' } })
          update('item/agentMessage/delta', { itemId: 'review', delta: '```json\n{"risk_level":"low"' })
          update('item/completed', { item: { type: 'agentMessage', id: 'review', text: '```json\n{"risk_level":"low","outcome":"allow"}\n```' } })
          update('item/completed', { turnId: 'previous', item: { type: 'agentMessage', id: 'old', text: 'Wrong reply' } })
          send({ id: 'late', method: 'item/tool/requestUserInput', params: { threadId: sessionId, turnId: 'previous' } })
          update('turn/completed', { turn: { id, status: 'completed' } })
          update('item/completed', { item: { type: 'agentMessage', id: 'late', text: 'Wrong reply' } })
          continue
        }
        timer = setTimeout(() => { send({ method: 'item/completed', params: { threadId: sessionId, turnId: id, item: { type: 'agentMessage', id: 'answer-' + id, text: 'Native answer: ' + text } } }); send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id, status: 'completed' } } }) }, text === 'hold' ? 30000 : 50)
      }
      if (record.method === 'turn/interrupt') { clearTimeout(timer); send({ id: record.id, result: {} }); send({ method: 'turn/completed', params: { threadId: sessionId, turn: { id: record.params.turnId, status: 'interrupted' } } }) }
    }
  }
})
