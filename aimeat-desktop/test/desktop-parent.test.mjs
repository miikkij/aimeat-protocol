/**
 * @file desktop-parent.test.mjs
 * @description Exercises the Desktop-owned parent pipe against real Node child processes.
 * @version-history 2026-11-09: graceful stop, parent disappearance and listener attestation.
 *   2026-12-26: both loopback addresses of the port (P83-01).
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createHttpServer, get as httpGet } from 'node:http';
import { test } from 'node:test';

const preload = new URL('../runtime/desktop-parent.mjs', import.meta.url).href;
const nonce = 'a'.repeat(64);

async function child(t, { delayedHandler = false, port = 0, host = '127.0.0.1', slow = 0, expectError = false } = {}) {
  const program = `
    const http = require('node:http');
    const server = http.createServer((req, res) => {
      if (req.url === '/slow') setTimeout(() => res.end('ready'), ${slow}); else res.end('ready');
    });
    server.once('error', e => console.log('refused ' + e.code));
    ${port ? `server.listen({ port: ${port}, host: '${host}' }, () => console.log('started'));`
      : `server.listen(0, '127.0.0.1', () => console.log('started'));`}
    const install = () => process.on('SIGTERM', () => {
      setTimeout(() => server.close(() => { console.log('flushed'); process.exit(0); }), 30);
    });
    ${delayedHandler ? 'setTimeout(install, 150);' : 'install();'}
  `;
  const p = spawn(process.execPath, ['--import', preload, '-e', program], {
    env: { ...process.env, AIMEAT_DESKTOP_PARENT_TOKEN: nonce },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  let output = ''; let error = '';
  p.stdout.on('data', b => { output += b; });
  p.stderr.on('data', b => { error += b; });
  const exited = once(p, 'exit');
  t.after(() => { if (p.exitCode === null) p.kill(); });
  const until = Date.now() + 3000;
  while (!/started|refused/.test(output) && p.exitCode === null && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  if (!expectError) assert.match(output, /started/, error);
  return { p, exited, output: () => output, error: () => error };
}

test('the parent stop runs the existing signal handler and lets writes finish', { timeout: 6000 }, async t => {
  const c = await child(t);
  c.p.stdin.write('aimeat-desktop:stop\n');
  const [code] = await c.exited;
  assert.equal(code, 0);
  assert.match(c.output(), /flushed/);
});

test('closing the parent pipe drains even if the node is still installing its handler', { timeout: 6000 }, async t => {
  const c = await child(t, { delayedHandler: true });
  c.p.stdin.end();
  const [code] = await c.exited;
  assert.equal(code, 0);
  assert.match(c.output(), /flushed/);
});

test('listener proof names the child bound port and unknown commands do not stop it', { timeout: 6000 }, async t => {
  const c = await child(t);
  const proof = c.error().split('\n').find(line => line.startsWith('AIMEAT_DESKTOP_CONTROL:'));
  assert.ok(proof, c.error());
  const event = JSON.parse(proof.slice('AIMEAT_DESKTOP_CONTROL:'.length));
  assert.equal(event.token, nonce);
  assert.equal(event.type, 'listening');
  assert.ok(event.port > 0);
  c.p.stdin.write('untrusted-command\n');
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(c.p.exitCode, null);
  c.p.stdin.end();
  await c.exited;
});

/** A server on one address, or null when this computer does not have that address. */
async function serverOn(host, port, answer) {
  const server = createHttpServer((_req, res) => res.end(answer));
  const opened = await new Promise(resolve => {
    server.once('error', () => resolve(false));
    server.listen({ port, host }, () => resolve(true));
  });
  return opened ? server : null;
}

/** A port that is free on both addresses of this computer, or null without IPv6. */
async function freePort() {
  const probe = await serverOn('::1', 0, '');
  if (!probe) return null;
  const { port } = probe.address();
  await new Promise(resolve => probe.close(resolve));
  return port;
}

function answerOf(url) {
  return new Promise((resolve, reject) => {
    httpGet(url, { agent: false }, res => {
      let body = '';
      res.on('data', b => { body += b; });
      res.on('end', () => resolve(body));
    }).on('error', reject);
  });
}

test('the name localhost reaches the child on both addresses of this computer, and a stop still drains', { timeout: 8000 }, async t => {
  const port = await freePort();
  if (port === null) { t.skip('no IPv6 on this computer'); return; }
  for (const host of ['127.0.0.1', '0.0.0.0']) {
    const c = await child(t, { port, host, slow: 200 });
    assert.equal(await answerOf(`http://127.0.0.1:${port}/`), 'ready');
    assert.equal(await answerOf(`http://[::1]:${port}/`), 'ready', host);
    const proofs = c.error().split('\n').filter(line => line.startsWith('AIMEAT_DESKTOP_CONTROL:'));
    assert.equal(proofs.length, 1, 'one proof for one server');
    // The answer that is in progress on the second address arrives before the process ends.
    const last = answerOf(`http://[::1]:${port}/slow`);
    await new Promise(resolve => setTimeout(resolve, 60));
    c.p.stdin.write('aimeat-desktop:stop\n');
    assert.equal(await last, 'ready');
    const [code] = await c.exited;
    assert.equal(code, 0);
    assert.match(c.output(), /flushed/);
  }
});

test('a program that holds the port on the other address of this computer is a port in use', { timeout: 8000 }, async t => {
  const other = await serverOn('::1', 0, 'another program');
  if (!other) { t.skip('no IPv6 on this computer'); return; }
  t.after(() => other.close());
  const c = await child(t, { port: other.address().port, expectError: true });
  assert.match(c.output(), /refused EADDRINUSE/, c.error());
  assert.doesNotMatch(c.error(), /AIMEAT_DESKTOP_CONTROL:/);
  c.p.kill();
  await c.exited;
});
