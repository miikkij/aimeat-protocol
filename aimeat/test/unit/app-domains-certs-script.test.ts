/**
 * @file test/unit/app-domains-certs-script.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server's certificate task as it runs (deploy/app-domains-certs.mjs), against a node
 *   and a certbot this test plays: it gets a certificate and deletes it again, and it never deletes one
 *   it did not make, whatever the node's list says (security review portion 30, F-a7bee05be2).
 *   The certbot stand-in writes and removes certificate directories under a scratch directory and logs
 *   every command it was given.
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { selfSignedCertificate } from '../helpers/self-signed-cert.js';

const SCRIPT = resolve(process.cwd(), 'deploy/app-domains-certs.mjs');
type Work = { issue?: string[]; keep?: string[]; remove?: string[] };
type Result = { domain: string; outcome: string };

let dir: string;
let server: Server;
let work: Work;
let reports: Result[][];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'aimeat-certs-'));
  mkdirSync(join(dir, 'live'));
  writeFileSync(join(dir, 'made-cert.pem'), selfSignedCertificate().certPem);
  writeFileSync(join(dir, 'certbot.mjs'), `
    import { appendFileSync, copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
    import { join } from 'node:path';
    const args = process.argv.slice(2);
    const name = args[args.indexOf('--cert-name') + 1];
    const dir = ${JSON.stringify(dir)};
    const live = join(dir, 'live', name);
    appendFileSync(join(dir, 'commands.log'), args[0] + ' ' + name + '\\n');
    if (args[0] === 'delete') {
      if (!existsSync(live)) { console.error('No certificate found with name ' + name); process.exit(1); }
      rmSync(live, { recursive: true });
    } else if (!existsSync(live)) { mkdirSync(live); copyFileSync(join(dir, 'made-cert.pem'), join(live, 'cert.pem')); }
  `);
  reports = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST') reports.push((JSON.parse(body) as { results: Result[] }).results);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: req.method === 'GET' ? work : { applied: {} } }));
    });
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
});
afterEach(async () => {
  await new Promise(r => server.close(r));
  rmSync(dir, { recursive: true, force: true });
});

/** One run of the script. Answers what it reported. */
async function run(next: Work): Promise<Result[]> {
  work = next;
  await new Promise<void>((done, fail) => {
    execFile(process.execPath, [SCRIPT], {
      env: {
        ...process.env, AIMEAT_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, AIMEAT_APP_DOMAINS_TASK_TOKEN: 'token',
        CERTBOT: join(dir, 'certbot.mjs'), LETSENCRYPT_LIVE: join(dir, 'live'), CERTS_MADE_LIST: join(dir, 'state', 'made.json'),
      },
    }, (err, stdout, stderr) => (err ? fail(new Error(`${stdout}\n${stderr}`)) : done()));
  });
  return reports.at(-1)!;
}
const commands = () => (existsSync(join(dir, 'commands.log')) ? readFileSync(join(dir, 'commands.log'), 'utf8').trim().split('\n') : []);
const siteOfItsOwn = (name: string) => { mkdirSync(join(dir, 'live', name)); writeFileSync(join(dir, 'live', name, 'cert.pem'), readFileSync(join(dir, 'made-cert.pem'))); };
const holds = (name: string) => existsSync(join(dir, 'live', name));

describe('deploy/app-domains-certs.mjs', () => {
  it('ATTACK: another site\'s certificate the node names for removal stays; the name is reported so the node stops naming it', async () => {
    siteOfItsOwn('other-site.example.com');
    const report = await run({ remove: ['other-site.example.com'] });
    expect(commands()).toEqual([]);
    expect(holds('other-site.example.com')).toBe(true);
    expect(report).toEqual([{ domain: 'other-site.example.com', outcome: 'removed' }]);
  });

  it('USE: a certificate it got is deleted when its domain is removed', async () => {
    expect((await run({ issue: ['calendar.example.com'] }))[0]).toMatchObject({ outcome: 'issued' });
    expect(await run({ keep: ['calendar.example.com'] })).toMatchObject([{ outcome: 'present' }]);
    expect(await run({ remove: ['calendar.example.com'] })).toEqual([{ domain: 'calendar.example.com', outcome: 'removed' }]);
    expect(commands()).toEqual(['certonly calendar.example.com', 'delete calendar.example.com']);
    expect(holds('calendar.example.com')).toBe(false);
  }, 30_000);

  it('USE: a certificate from before the list existed is deleted later, once the node has named it as kept', async () => {
    siteOfItsOwn('earlier.example.com');
    await run({ keep: ['earlier.example.com'] });
    await run({ remove: ['earlier.example.com'] });
    expect(holds('earlier.example.com')).toBe(false);
  }, 30_000);

  it('a certificate that was there before the domain was added is used, and never deleted', async () => {
    siteOfItsOwn('both.example.com');
    expect((await run({ issue: ['both.example.com'] }))[0]).toMatchObject({ outcome: 'issued' });
    await run({ remove: ['both.example.com'] });
    expect(commands()).toEqual(['certonly both.example.com']);
    expect(holds('both.example.com')).toBe(true);
  }, 30_000);

  it('a damaged list deletes nothing and reports nothing as removed', async () => {
    siteOfItsOwn('calendar.example.com');
    mkdirSync(join(dir, 'state'));
    writeFileSync(join(dir, 'state', 'made.json'), '{ half');
    expect(await run({ remove: ['calendar.example.com'] })).toEqual([]);
    expect(holds('calendar.example.com')).toBe(true);
  });
});
