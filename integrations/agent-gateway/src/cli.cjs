#!/usr/bin/env node
'use strict'

const { randomUUID } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { gatewayRequest, gatewaySubscribe } = require('./client.cjs')

async function main() {
  const args = process.argv.slice(2)
  if (args.length && (args.length !== 2 || args[0] !== '--allow-root' || !path.isAbsolute(args[1]) || /[\x00-\x1f]/.test(args[1]))) throw Error('Invalid helper boundary')
  const root = args.length ? fs.realpathSync(args[1]) : null
  const inside = project => {
    try { const real = fs.realpathSync(project); return real === root || real.startsWith(root + path.sep) } catch { return false }
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let input = ''
  // The task client can supply a regular file. Breaking the default iterator
  // destroys the stream and tries to close the inherited descriptor.
  for await (const bytes of process.stdin.iterator({ destroyOnReturn: false })) {
    input += decoder.decode(bytes, { stream: true })
    if (Buffer.byteLength(input) > 65536) throw Error('Gateway request too large')
    if (input.includes('\n')) break
  }
  let request
  try { request = JSON.parse(input) } catch { throw Error('Invalid gateway request') }
  const reply = value => process.stdout.write(JSON.stringify({ version: 1, requestId: request.requestId || randomUUID(), ...value }) + '\n')
  if (request.version !== 1 || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(request.requestId || '')) { reply({ ok: false, accepted: false, delivery: 'not_sent', errorCode: 'invalid_gateway_request' }); return }
  if (root) {
    let allowed = false
    if (request.command === 'health') allowed = true
    else if (request.command === 'subscribe_completions') allowed = Array.isArray(request.projects) && request.projects.length > 0 && request.projects.every(inside)
    else if (['start', 'list'].includes(request.command)) {
      if (request.command === 'list' && request.project === undefined) request.project = root
      allowed = typeof request.project === 'string' && inside(request.project)
    } else {
      const status = await gatewayRequest({ command: 'status', sessionId: request.sessionId })
      allowed = status.ok && typeof status.session?.cwd === 'string' && inside(status.session.cwd)
    }
    if (!allowed) { reply({ ok: false, accepted: false, delivery: 'not_sent', errorCode: 'native_project_not_allowed' }); return }
  }
  if (request.command === 'subscribe_completions') {
    const subscription = await gatewaySubscribe(request, { onRecord: record => process.stdout.write(JSON.stringify(record) + '\n') })
    process.stdout.once('error', () => subscription.close())
    process.once('SIGTERM', () => subscription.close()); process.once('SIGINT', () => subscription.close())
    await subscription.finished; return
  }
  try { reply(await gatewayRequest(request)) }
  catch (error) { reply({ ok: false, accepted: false, errorCode: error.code || 'gateway_unavailable', delivery: error.delivery || 'not_sent' }) }
}

if (require.main === module) main().catch(() => { process.stderr.write('Invalid agent gateway request\n'); process.exitCode = 1 })
module.exports = { main }
