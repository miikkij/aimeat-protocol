/**
 * @file desktop-parent.mjs
 * @description Desktop-only preload: parent-owned shutdown pipe and bound-port attestation.
 *   No network control endpoint is added. The parent's private stdin pipe asks the existing
 *   server SIGTERM handler to drain on every OS, including Windows. EOF does the same if the
 *   desktop disappears. The stderr control record proves this child bound the announced port.
 * @version-history 2026-11-09: initial Desktop lifecycle adapter; server sources stay unchanged.
 *   2026-12-26: the server takes its port on 127.0.0.1 and on ::1, the two addresses of "localhost".
 */
import { Server } from 'node:net';

const token = process.env.AIMEAT_DESKTOP_PARENT_TOKEN;
if (!/^[a-f0-9]{64}$/.test(token || '') || process.stdin.isTTY) {
  throw new Error('The Desktop lifecycle adapter requires its parent pipe.');
}
// Subprocesses launched by the server do not inherit a usable control token.
delete process.env.AIMEAT_DESKTOP_PARENT_TOKEN;

const originalListen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  this.once('listening', () => {
    const address = this.address();
    if (address && typeof address === 'object') {
      process.stderr.write('AIMEAT_DESKTOP_CONTROL:' + JSON.stringify({
        token, type: 'listening', port: address.port,
      }) + '\n');
    }
  });
  const [first] = args;
  if (first && typeof first === 'object' && IPV4_HERE.has(first.host) && Number(first.port) > 0) {
    listenOnBoth(this, args, Number(first.port));
    return this;
  }
  return Reflect.apply(originalListen, this, args);
};

// Desktop, its windows and the browser open http://localhost, and that name can mean 127.0.0.1 or
// ::1. The server takes the port on both, so that no other program can answer for it on the second.
const IPV4_HERE = new Set(['127.0.0.1', '0.0.0.0']);

/**
 * Open ::1 first and then the server's own address. A port that another program holds on ::1 is
 * reported to the server as its own "port in use" error, before the server listens anywhere.
 */
function listenOnBoth(server, args, port) {
  const second = new Server({ allowHalfOpen: server.allowHalfOpen, noDelay: server.noDelay });
  const listen = () => Reflect.apply(originalListen, server, args);
  second.on('connection', socket => server.emit('connection', socket));
  second.once('error', error => {
    if (error.code === 'EADDRINUSE') server.emit('error', error);
    else listen(); // This computer has no IPv6, so the name cannot mean ::1.
  });
  second.once('listening', () => {
    second.removeAllListeners('error');
    second.on('error', () => {});
    server.once('error', () => second.close());
    const close = server.close;
    // The stop waits for the answers in progress on both addresses.
    server.close = function (callback) {
      let open = 2;
      let failure;
      const done = error => {
        failure ??= error;
        open -= 1;
        if (open === 0 && typeof callback === 'function') callback.call(server, failure);
      };
      second.close(() => done());
      return Reflect.apply(close, server, [done]);
    };
    listen();
  });
  second.unref();
  Reflect.apply(originalListen, second, [{ port, host: '::1', ipv6Only: true }]);
}

let requested = false;
let dispatched = false;
function dispatchStop() {
  if (dispatched) return;
  // The node registers its handler after startup. A close during startup must still drain
  // once that handler exists. The Rust parent bounds the wait and can force termination.
  if (process.listenerCount('SIGTERM') > 0) {
    dispatched = true;
    process.emit('SIGTERM', 'SIGTERM');
    return;
  }
  setTimeout(dispatchStop, 25);
}
function requestStop() {
  if (requested) return;
  requested = true;
  dispatchStop();
}

let pending = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  pending += chunk;
  // Only a fixed command is accepted; bound malformed input before it can accumulate.
  if (pending.length > 1024) { pending = ''; return; }
  let end;
  while ((end = pending.indexOf('\n')) !== -1) {
    const command = pending.slice(0, end).trim();
    pending = pending.slice(end + 1);
    if (command === 'aimeat-desktop:stop') requestStop();
  }
});
process.stdin.on('end', requestStop);
process.stdin.on('error', requestStop);
process.stdin.resume();
