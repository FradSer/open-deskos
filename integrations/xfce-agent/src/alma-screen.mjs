// Port of yetone/alma 64c99d641741b7a63a8d87e7e6c600e29f51a1fa (see ALMA-LICENSE).
// server-go/internal/screenlive/input.go: Session.enqueueLocked and drainedLocked.
// Each queued job includes its authorization check and its complete input sequence.
export class InputQueue {
  #jobs = [];
  #busy = false;

  enqueue(job) {
    const { promise, resolve, reject } = Promise.withResolvers();
    this.#jobs.push({ job, resolve, reject });
    if (!this.#busy) void this.#run();
    return promise;
  }

  async #run() {
    this.#busy = true;
    while (this.#jobs.length) {
      const { job, resolve, reject } = this.#jobs.shift();
      try { resolve(await job()); }
      catch (error) { reject(error); }
    }
    this.#busy = false;
  }

  drained() { return this.enqueue(() => {}); }
}

// Only the local driver can report that it sent nothing after a consent change.
export const PRIVATE = Symbol('desktop requires private input');

// server-go/internal/screenlive/pump.go: Session.tickLocked and shotLandedLocked. The consumer is a
// Pi Durable decision. It requests the next frame only after the last input settles.
export async function* screenDecisions({ driver, context, assertCurrent, maxSteps, record, decide }) {
  async function paused() {
    assertCurrent();
    const guard = await driver.guard?.(context);
    assertCurrent();
    return guard?.privacyRequired;
  }
  async function tick() {
    if (await paused()) return PRIVATE;
    const capture = await driver.capture(context);
    if (await paused()) return PRIVATE;
    const frame = await record(capture);
    // Writing the host's evidence can outlive public consent.
    if (await paused()) return PRIVATE;
    const decision = await decide(frame);
    return await paused() ? PRIVATE : { frame, decision };
  }
  for (let step = 0; step < maxSteps; step++) {
    const proposal = await tick();
    yield proposal;
    if (proposal === PRIVATE) return;
  }
}
