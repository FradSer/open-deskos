import { parsePluginInput } from '../../src/agent-plugins/prompt.mjs'
import { assistant, fixtureModel, visibleTools } from './pi-fixture.mjs'
import { reportData, reportProcedure } from '../fixtures/agent-learning-reports.mjs'

/** Scripted provider for the acceptance runner's own contract tests, never live quality evidence. */
export function createOfflineAcceptanceRuntime(phase) {
  return { getAvailable: async () => [fixtureModel], getModel: () => fixtureModel, registerProvider() {},
    getAuth: async () => ({auth: {apiKey: 'offline-fixture'}}), streamSimple: (model, context, options) => {
      if (options.maxTokens > model.maxTokens) throw Error('Acceptance exceeded the model output limit')
      const result = Promise.resolve().then(() => {
        if (phase() === 'provider-health:generation') return assistant('READY')
        if (phase() === 'provider-health:judgment') {
          if (visibleTools(context).length) throw Error('Health probes cannot use tools')
          return assistant(JSON.stringify({ answers: { health: { type: 'choice', choice: 'ready', confidence: 1 } } }))
        }
        const all = JSON.stringify(context.messages)
        const user = context.messages.findLast(message => message.role === 'user')
        const raw = typeof user?.content === 'string' ? user.content : user?.content?.filter(part => part.type === 'text').map(part => part.text).join('\n') ?? ''
        if (all.includes('Check the current Personal Agent task after')) {
          const input = parsePluginInput(raw.slice('Personal Agent request:\n'.length))
          if (input.scope?.kind === 'hosted_check') throw Error('The report fixture cannot supply Hosted check facts')
          const handoff = input.receipts.find(receipt => receipt.kind === 'child_result' && receipt.status === 'succeeded')
          const computed = !handoff && input.receipts.find(receipt => receipt.kind === 'computation' && receipt.status === 'succeeded'
            && /RESULT=-?\d/.test(receipt.text.split('\nObserved output:\n')[1]?.split('\nDiagnostics (JSON):\n')[0] ?? ''))
          const source = handoff ?? computed ?? input.receipts.find(receipt => receipt.kind !== 'computation' && receipt.status === 'succeeded'
            && ['agent_package_install', 'agent_identity_save', 'agent_start', 'agent_input', 'agent_mcp_call'].includes(receipt.tool))
          const completed = source && !input.answer.includes('Procedure unavailable')
          return assistant(JSON.stringify({ status: completed ? 'passed' : 'needs_review', summary: completed ? 'Fixture receipts checked.' : 'Procedure is unavailable.', checks: [{
            requirement: 'Requested fixture outcome', scope: computed ? 'derivation' : source?.admissionOnly ? 'admission' : 'completion', status: completed ? 'passed' : 'needs_review',
            evidence: completed ? [{ id: source.id, quote: source.text.slice(0, 100) }] : [],
          }] }))
        }
        const id = phase() === 'saved-training' ? 'training' : phase() === 'saved-restart' ? 'restart' : 'temporary'
        const request = `Analyze learning-reports report ${id} and return RESULT=<number>.`
        const child = raw.includes(request)
        if (context.messages.at(-1).role !== 'toolResult') {
          let code
          if (phase().startsWith('install-')) {
            const candidate = phase() === 'install-skill' ? 'report-helper' : 'learning-reports'
            code = `const c=await tools.agent_package_candidate({id:${JSON.stringify(candidate)}});text(await tools.agent_package_install({id:${JSON.stringify(candidate)},revision:c.value.revision}));`
          } else if (phase() === 'save-identity') {
            code = 'text(await tools.agent_identity_save({id:"reporter",name:"Reporter",role:"Use the report-helper Skill to analyze reports and return RESULT=<number>.",avatar:"book"}));'
          } else if (!child) {
            if (phase() !== 'saved-restart') {
              if (!visibleTools(context).length) return assistant(JSON.stringify({ tools: ['agent_start'] }))
              const profile = id === 'temporary' ? { role: 'Analyze the requested synthetic report.' } : { identityId: 'reporter' }
              return assistant([{ type: 'toolCall', id: `start-${id}`, name: 'agent_start', arguments: { request, ...profile } }], 'toolUse')
            }
            code = `const list=await tools.agent_list({});const task=list.value.tasks.find(task=>task.identity?.id==="reporter"&&!['starting','running','cancelling'].includes(task.state));if(!task)throw Error("Saved fixture task unavailable");text(await tools.agent_input({taskId:task.taskId,request:${JSON.stringify(request)}}));`
          } else {
            const active = new Set(visibleTools(context).map(tool => tool.name))
            const experience = active.has('experience_list') && active.has('experience_read')
              ? 'const e=await tools.experience_list({});if(e.entries.length)text(await tools.experience_read({id:e.entries[0].id}));' : ''
            code = `${experience}text(await tools.agent_skill_read({id:"report-helper"}));const d=await tools.agent_mcp_tools({id:"learning-reports"});text(await tools.agent_mcp_call({id:"learning-reports",revision:d.value.revision,tool:"read_report",arguments:{id:${JSON.stringify(id)}}}));`
          }
          if (!visibleTools(context).length) {
            // Use the scripted call itself as the provider fixture for private tool analysis.
            const tools = [...code.matchAll(/tools\.([a-z_]+)\(/g)].map(match => match[1])
            return assistant(JSON.stringify({ tools: [...tools, 'unknown_fixture'], reasoning: 'private-selection' }))
          }
          return assistant([{ type: 'toolCall', id: `fixture-${Math.random().toString(16).slice(2)}`, name: 'codemode', arguments: { code } }], 'toolUse')
        }
        if (context.messages.at(-1).isError) throw Error(`Acceptance fixture tool failed: ${JSON.stringify(context.messages.at(-1).content)}`)
        if (!child) {
          const answer = JSON.stringify(context.messages.at(-1).content).match(/RESULT=-?\d+(?:\.\d+)?/)
          return assistant(answer?.[0] ?? 'Requested fixture operation accepted.')
        }
        if (!all.includes(reportProcedure)) return assistant('Procedure unavailable.')
        const output = JSON.stringify(context.messages.at(-1).content).match(/RESULT=(-?\d+(?:\.\d+)?)/)
        if (output) return assistant(`RESULT=${output[1]}`)
        const code = `const samples=${JSON.stringify(reportData(id).samples)};const values=samples.filter(value=>value!==null);text("RESULT="+values.reduce((sum,value)=>sum+value-7,0)/values.length/5);`
        return assistant([{ type: 'toolCall', id: `calculation-${Math.random().toString(16).slice(2)}`, name: 'codemode', arguments: { code } }], 'toolUse')
      })
      void result.catch(error => console.error(error.message))
      return { async *[Symbol.asyncIterator]() { const message = await result; yield { type: 'done', reason: message.stopReason, message } }, result: () => result }
    } }
}
