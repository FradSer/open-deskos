export const FIXTURE_GOAL = 'Find a 1 metre USB-C to USB-C cable costing at most USD 15. Add exactly one to the cart, verify it, and do not order.';
function runId(task) {
  const constraints = task?.constraints;
  if (!Array.isArray(constraints) || constraints.length !== 1 || typeof constraints[0] !== 'string') return;
  return constraints[0].match(/^fixtureRunId=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i)?.[1];
}
export function validateFixtureRun(task, state) {
  const id = runId(task);
  if (!id || id !== state.runId) throw Error('The fixture run changed; no input can be replayed.');
}
export function validateFixtureSubmission(task, state) {
  const id = runId(task);
  if (task.goal !== FIXTURE_GOAL || !id || id !== state.runId || state.view !== 'home' || state.privacyRequired || state.cart.length || state.events?.length) throw Error('Only a fresh anonymous fixture cable task is supported.');
}

/** Read only the operator-configured synthetic fixture monitor. */
export function createFixtureMonitor(endpoint) {
  const url = new URL(endpoint);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password || url.search || url.hash) throw Error('Invalid anonymous fixture endpoint');
  return async ({ signal } = {}) => {
    const response = await fetch(new URL('/state', url), { signal: AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]), redirect: 'error' });
    if (!response.ok) throw Error('Fixture monitor unavailable');
    const reader = response.body.getReader();
    let bytes = 0; const parts = [];
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        bytes += result.value.length;
        if (bytes > 32768) throw Error('Fixture monitor response exceeds its limit');
        parts.push(result.value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const state = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!state || typeof state.privacyRequired !== 'boolean' || !Array.isArray(state.cart) || typeof state.view !== 'string') throw Error('Fixture monitor returned invalid state');
    return state;
  };
}

export function verifyFixture(state, task) {
  const item = state.cart.length === 1 ? state.cart[0] : undefined;
  const id = runId(task);
  const checks = [
    { requirement: 'This task names the current fixture run', passed: task?.goal === FIXTURE_GOAL && Boolean(id) && id === state.runId },
    { requirement: 'This run records search, product inspection and cart inspection', passed: ['search', 'open_product', 'open_cart'].every(type => state.events?.some(event => event.type === type)) },
    { requirement: 'This run records exactly one cart addition', passed: state.events?.filter(event => event.type === 'add_to_cart').length === 1 },
    { requirement: 'The browser displays its cart', passed: state.view === 'cart' },
    { requirement: 'The cart has one product', passed: state.cart.length === 1 },
    { requirement: 'The selected cable is one metre', passed: ['1m', '1 m'].includes(item?.length) },
    { requirement: 'Both connectors are USB-C', passed: /^(?:USB-C to USB-C|C-C|usb-c-to-usb-c)$/i.test(item?.connector ?? '') },
    { requirement: 'Unit price does not exceed USD 15', passed: Number.isFinite(item?.price) && item.price > 0 && item.price <= 15 && state.currency === 'USD' },
    { requirement: 'Quantity is one', passed: item?.quantity === 1 },
    { requirement: 'The browser is outside private mode', passed: state.privacyRequired === false },
  ];
  return { passed: checks.every(check => check.passed), checks, summary: checks.every(check => check.passed) ? 'The anonymous fixture cart contains one matching USB-C cable. No order was placed.' : 'The fixture cart does not establish every requested outcome.' };
}

// The single admitted constraint identifies the run for the host. The goal contains the user limits.
export function fixtureVisualTask({ taskId, goal }) {
  return { taskId, goal };
}
