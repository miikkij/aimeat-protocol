#!/usr/bin/env node
/**
 * @file deploy/app-domains-certs.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server's certificate task for apps' own domains (services/app-domains/cert-task.ts).
 *   Run by a systemd timer (aimeat-app-domains-certs.timer) on the machine that runs nginx and certbot.
 *   One run: ask the node for its work (GET /v1/app-domains/task), get a certificate with certbot's
 *   HTTP-01 webroot challenge for each name in `issue`, read the end date of each certificate in `keep`,
 *   delete the certificate of each name in `remove`, and report every result (POST /v1/app-domains/task).
 *   The report counts as the task's run on the admin page even when there was nothing to do.
 *
 *   Nothing here needs nginx reloaded: the server block names its certificate by the TLS name
 *   ($ssl_server_name), so nginx reads a new certificate at the next handshake. Renewals are certbot's
 *   own timer; this task reports the new end date at its next run.
 *
 *   Node 20+ and certbot; no other dependency. certbot runs as a child process with an argument list,
 *   never through a shell, and only for a name made of the letters a domain may have.
 *
 *   Environment (an EnvironmentFile, e.g. /etc/aimeat/app-domains-certs.env):
 *     AIMEAT_URL                     the node, default http://127.0.0.1:40050
 *     AIMEAT_APP_DOMAINS_TASK_TOKEN  the node's app_domains.task_token (required)
 *     CERTBOT                        default certbot; a .mjs or .js file runs under this Node (a test stand-in)
 *     ACME_WEBROOT                   the directory nginx serves /.well-known/acme-challenge/ from, default /var/www/acme
 *     LETSENCRYPT_LIVE               default /etc/letsencrypt/live
 *     CERTBOT_EMAIL                  the account address for Let's Encrypt; empty registers without one
 * @usage node deploy/app-domains-certs.mjs          # one run; exits 0 when the report was accepted
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
/* global process, console, fetch */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { X509Certificate } from 'node:crypto';
import { join } from 'node:path';

const NODE = (process.env.AIMEAT_URL || 'http://127.0.0.1:40050').replace(/\/+$/, '');
const TOKEN = process.env.AIMEAT_APP_DOMAINS_TASK_TOKEN || '';
const CERTBOT = process.env.CERTBOT || 'certbot';
const WEBROOT = process.env.ACME_WEBROOT || '/var/www/acme';
const LIVE = process.env.LETSENCRYPT_LIVE || '/etc/letsencrypt/live';
const EMAIL = process.env.CERTBOT_EMAIL || '';
const NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/;

function log(msg, extra = {}) { console.log(JSON.stringify({ at: new Date().toISOString(), msg, ...extra })); }

function run(args) {
  // A CERTBOT that names a .mjs or .js file runs under this Node, for a stand-in in a test.
  const [cmd, pre] = /\.m?js$/.test(CERTBOT) ? [process.execPath, [CERTBOT]] : [CERTBOT, []];
  return new Promise((resolve) => {
    execFile(cmd, [...pre, ...args], { timeout: 180_000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout}\n${stderr}`.trim() });
    });
  });
}

/** The certificate's end date, or null when the server holds none for the name. */
async function endDate(domain) {
  try {
    const pem = await readFile(join(LIVE, domain, 'cert.pem'));
    return new Date(new X509Certificate(pem).validTo).toISOString();
  } catch {
    return null;
  }
}

async function call(method, body) {
  const res = await fetch(`${NODE}/v1/app-domains/task`, {
    method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} /v1/app-domains/task answered ${res.status}: ${JSON.stringify(json.error ?? json).slice(0, 300)}`);
  return json.data;
}

async function main() {
  if (!TOKEN) { log('AIMEAT_APP_DOMAINS_TASK_TOKEN is not set; nothing to do'); process.exit(2); }
  const work = await call('GET');
  const results = [];
  for (const domain of work.issue ?? []) {
    if (!NAME.test(domain)) { results.push({ domain, outcome: 'failed', error: 'not a plain host name' }); continue; }
    const args = ['certonly', '--webroot', '-w', WEBROOT, '-d', domain, '--cert-name', domain,
      '--non-interactive', '--agree-tos', '--keep-until-expiring',
      ...(EMAIL ? ['--email', EMAIL] : ['--register-unsafely-without-email'])];
    const r = await run(args);
    const expires = await endDate(domain);
    if (r.ok && expires) { results.push({ domain, outcome: 'issued', expires_at: expires }); log('issued', { domain, expires }); }
    else {
      // certbot's own reason: its Detail and error lines, not the command it ran.
      const lines = r.out.split('\n').map(l => l.trim()).filter(Boolean);
      const reason = lines.filter(l => /detail:|error|failed|problem|timeout|unauthorized|refused/i.test(l) && !l.startsWith('certbot ')).slice(-2);
      const error = (reason.length ? reason : lines.slice(-1)).join(' ').slice(0, 300) || 'certbot failed';
      results.push({ domain, outcome: 'failed', error });
      log('failed', { domain, error });
    }
  }
  for (const domain of work.keep ?? []) {
    if (!NAME.test(domain)) continue;
    const expires = await endDate(domain);
    results.push(expires ? { domain, outcome: 'present', expires_at: expires } : { domain, outcome: 'absent' });
  }
  for (const domain of work.remove ?? []) {
    if (!NAME.test(domain)) continue;
    const r = await run(['delete', '--cert-name', domain, '--non-interactive']);
    // A name certbot holds no certificate for is gone already.
    if (r.ok || /No certificate found/i.test(r.out)) { results.push({ domain, outcome: 'removed' }); log('removed', { domain }); }
    else log('remove failed; tried again next run', { domain, error: r.out.slice(-300) });
  }
  const applied = await call('POST', { results });
  log('reported', { applied: applied.applied });
}

main().catch((err) => { log('run failed', { error: String(err && err.message || err) }); process.exit(1); });
