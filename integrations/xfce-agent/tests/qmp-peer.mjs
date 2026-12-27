import { EventEmitter, on, once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RELEASED_KEYS } from '../src/qmp.mjs';

/** A local QMP peer. Only the greeting and schema replies are automatic. */
export async function qmpPeer(t, handle) {
  const directory = await mkdtemp(join(tmpdir(), 'odk-qmp-'));
  const socketPath = join(directory, 'q.sock');
  const commands = [], events = new EventEmitter();
  const incoming = on(events, 'command');
  const next = async () => (await incoming.next()).value[0];
  let peer;
  const send = value => peer.write(JSON.stringify(value) + '\r\n');
  const reply = (cmd, result = {}) => send({ id: cmd.id, return: result });
  const server = net.createServer(socket => {
    peer = socket;
    send({ QMP: {} });
    let buffer = '';
    socket.setEncoding('utf8').on('data', text => {
      buffer += text;
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const cmd = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (cmd.execute === 'qmp_capabilities') { reply(cmd); continue; }
        if (cmd.execute === 'query-qmp-schema') {
          reply(cmd, [{ name: 'QKeyCode', members: RELEASED_KEYS.map(name => ({ name })) }]);
          continue;
        }
        commands.push(cmd);
        if (handle) handle(cmd, reply);
        else events.emit('command', cmd);
      }
    });
  });
  server.listen(socketPath);
  await once(server, 'listening');
  t.after(async () => {
    await incoming.return();
    peer?.destroy();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, socketPath, commands, next, send, reply };
}
