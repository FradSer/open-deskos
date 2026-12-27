// Exercise the task service's real session lifecycle with a deterministic
// prompt function. A zero idle timeout closes each unattached fixture turn.
export function hostedSession(reply) {
  return { async createSession(input) {
    let controller
    return {
      prompt(prompt) {
        controller = new AbortController()
        return reply({ ...input, task: { ...input.task, prompt }, signal: controller.signal })
      },
      async abort() { controller?.abort() },
      dispose() {},
    }
  } }
}
