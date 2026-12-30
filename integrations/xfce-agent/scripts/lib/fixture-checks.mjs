import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

export function operatorPort(line, requested) {
  let message;
  try { message = JSON.parse(line); } catch { throw Error('Invalid worker startup receipt'); }
  const port = message?.operatorPort;
  if (message?.ready !== true || !Number.isInteger(port) || port <= 0 || port > 65535
    || (requested !== 0 && port !== requested)) throw Error('Invalid worker operator port');
  return port;
}

export async function noCanary(path, canaries) {
  const overlap = Math.max(...canaries.map(value => Buffer.byteLength(value))) - 1;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const filename = join(path, entry.name);
    if (entry.isDirectory()) await noCanary(filename, canaries);
    else if (entry.isFile()) {
      let tail = Buffer.alloc(0);
      for await (const chunk of createReadStream(filename)) {
        const bytes = Buffer.concat([tail, chunk]);
        assert.ok(canaries.every(value => !bytes.includes(value)), 'Private test input persisted');
        tail = bytes.subarray(Math.max(0, bytes.length - overlap));
      }
    }
  }
}

export function pendingDecision(records, task, synthetic) {
  const last = records.at(-1);
  if (!last?.frameId || last.taskId !== task.taskId || last.epoch !== task.epoch) return false;
  if (synthetic) return last.event === 'synthetic_step' && last.synthetic === true && last.observedFrames === 1;
  const start = records.at(-2);
  return last.event === 'request_dispatched' && last.payloadImages === 1 && start?.event === 'request_started'
    && start.taskId === last.taskId && start.frameId === last.frameId && start.epoch === last.epoch;
}

export function verifyExit(exit, signal) {
  assert.deepEqual(exit, signal === 'SIGKILL' ? { code: null, signal } : { code: 0, signal: null }, 'Unexpected worker exit');
}

export function verifyCancellation(before, after) {
  assert.equal(before.task.status, 'cancelled');
  assert.ok(['none', 'known'].includes(before.task.mutationOutcome), 'Input outcome requires reconciliation');
  assert.deepEqual(after, before, 'Task, fixture or evidence changed after cancellation');
}
