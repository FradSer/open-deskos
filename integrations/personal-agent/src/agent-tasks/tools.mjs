import { defineTool } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import { Check } from 'typebox/value'
import { taskMetadata, taskOutput, taskOutputDetails, taskRun } from '../alma/task-output.mjs'
import { AGENT_AVATARS } from './runtime.mjs'
import { SUBAGENT_STEP_LIMITS } from '../alma/subagent-budget.mjs'

const taskId = Type.String({ format: 'uuid' })
const identityId = Type.String({ pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$', maxLength: 64 })
const request = Type.String({ minLength: 1, maxLength: 8192 })
const stepBudget = Type.Optional(Type.Integer({ ...SUBAGENT_STEP_LIMITS,
  description: 'Optional step budget including the final report. New assignments default to 100. Omit for a steer.' }))
const digest = Type.String({ pattern: '^[a-f0-9]{64}$' })
const runInBackground = Type.Optional(Type.Boolean({ description: 'Use only for requested background work or when you have independent work to do. Read the result with agent_status.' }))
const page = Type.Object({ offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 128 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 32 })) }, { additionalProperties: false })

/** Fixed DeskOS operations only. No extension path, worker tool override, model override, or executable is accepted.
 * @param {Awaited<ReturnType<typeof import('./runtime.mjs').openAgentTasks>>} runtime
 */
export function createAgentTaskTools(runtime) {
  const tool = (name, description, parameters, readOnly, execute) => defineTool({ name, label: description, description, parameters,
    outputSchema: Type.Object({ value: Type.Unknown() }), executionMode: 'sequential',
    annotations: { readOnlyHint: readOnly, destructiveHint: !readOnly, idempotentHint: readOnly, openWorldHint: false },
    execute: async (_id, params, signal) => {
      signal?.throwIfAborted()
      if (!Check(parameters, params)) throw Error('Invalid agent task tool parameters')
      const value = await execute(params, signal)
      return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { value }, details: taskOutputDetails(value) }
    },
  })
  return [
    tool('agent_identity_list', 'List saved DeskOS child identities and their exact revisions.', Type.Object({}, { additionalProperties: false }), true,
      () => runtime.identities().map(({ role: _role, ...identity }) => identity)),
    tool('agent_identity_read', 'Read one exact saved identity, including its role and revision, before an explicitly requested update.', Type.Object({ id: identityId }, { additionalProperties: false }), true,
      ({ id }) => { const identity = runtime.identities().find(item => item.id === id); if (!identity) throw Error('Saved agent identity is unavailable'); return identity }),
    tool('agent_identity_save', 'Create or update an explicitly requested saved child identity with a role and built-in avatar. Updates require the current revision.',
      Type.Object({ id: identityId, name: Type.String({ minLength: 1, maxLength: 120 }), role: Type.String({ minLength: 1, maxLength: 4096 }),
        avatar: Type.Union(AGENT_AVATARS.map(value => Type.Literal(value))), expectedRevision: Type.Optional(digest) }, { additionalProperties: false }), false, value => runtime.saveIdentity(value)),
    tool('agent_start', 'Delegate to an isolated temporary child or the selected saved identity. Each new task starts fresh. Supply the full request, named sources and exact criteria. Wait for its result by default. For background work, wait with agent_status and block true. Report the returned result once in the requested format. Keep any verification limitation. Children cannot spawn children.',
      Type.Object({ request, role: Type.Optional(Type.String({ minLength: 1, maxLength: 4096, description: 'Temporary children only. Omit role with a saved identityId.' })), identityId: Type.Optional(identityId),
        max_steps: stepBudget, run_in_background: runInBackground }, { additionalProperties: false }), false,
      ({ max_steps, run_in_background, ...value }, signal) => taskRun(runtime, runtime.start({ ...value, maxSteps: max_steps }), run_in_background, signal)),
    tool('agent_list', 'List current DeskOS child task metadata, newest first. Execution state and verified completion are separate.', page, true, value => {
      const { tasks, total } = runtime.list(value)
      return { tasks: tasks.map(taskMetadata), total }
    }),
    tool('agent_status', 'Read the exact child task response, lifecycle and completion verification. Wait for completion by default. Use block false for current progress. A finished answer alone is not verified success.',
      Type.Object({ taskId, block: Type.Optional(Type.Boolean({ default: true })),
        timeout: Type.Optional(Type.Integer({ minimum: 0, maximum: 600000, default: 30000, description: 'Maximum wait in milliseconds.' })) },
      { additionalProperties: false }), true, ({ taskId, ...options }, signal) => taskOutput(runtime, runtime.status(taskId), options, signal)),
    tool('agent_input', 'Continue an inactive child by taskId and wait for its result. To update a running child, use mode "steer" with the current turn from agent_status. Queued input waits for the next model step and expires if the child finishes first.',
      Type.Object({ taskId, request, mode: Type.Optional(Type.Union([Type.Literal('input'), Type.Literal('steer')])),
        turn: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })), max_steps: stepBudget, run_in_background: runInBackground }, { additionalProperties: false }), false,
      ({ taskId, request, mode, turn, max_steps, run_in_background }, signal) => {
        if (mode === 'steer' && run_in_background !== undefined) throw Error('A steer cannot change the waiting mode')
        const task = runtime.input(taskId, request, { mode, turn, maxSteps: max_steps })
        return mode === 'steer' ? task : taskRun(runtime, task, run_in_background, signal)
      }),
    tool('agent_stop', 'Cancel the exact active child task without replay. Cancellation does not undo prior effects.', Type.Object({ taskId }, { additionalProperties: false }), false,
      ({ taskId }) => taskMetadata(runtime.cancel(taskId))),
  ]
}
