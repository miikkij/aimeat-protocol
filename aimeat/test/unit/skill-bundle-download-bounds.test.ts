/**
 * @file test/unit/skill-bundle-download-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The connector's skill bundle download (cli/connect/skill-bundle.ts downloadSkillBundle)
 *   against a fake node on 127.0.0.1, with the connector home in a temp folder (AIMEAT_HOME):
 *   - an answer that never ends is cut at the read ceiling and refused, and no skill-bundle.zip is kept;
 *   - a node that sends headers and then nothing is refused at the timeout;
 *   - an entry outside the bundle's own paths is not written, also when the agent's name is one of the
 *     home's own folders (agents), where the entry would land in another agent's per-agent config;
 *   - entries that name a parent folder are refused and nothing is written outside the bundle folder;
 *   - the use kept: the bundle the node's own builder makes (generic and hermes) is downloaded and
 *     extracted whole, as the route answers it.
 * @usage cd aimeat && pnpm exec vitest run test/unit/skill-bundle-download-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 74, F-82993b56ee and leads 161, 167).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { mkdtempSync, rmSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { crc32 } from 'node:zlib';
import { ZipArchive } from 'archiver';
import { AimeatClient } from '../../src/cli/connect/api-client.js';
import { downloadSkillBundle, SKILL_BUNDLE_MAX_BYTES } from '../../src/cli/connect/skill-bundle.js';
import { generateBundle } from '../../src/services/skill-bundle/internal/generator.js';
import { ADAPTERS } from '../../src/services/skill-bundle/current.js';

/** A ZIP of stored entries, written byte by byte so a name is exactly what the test gives. */
function storedZip(entries: Array<{ name: string; data: string }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.from(e.data, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0, 8); local.writeUInt32LE(0, 10); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8); central.writeUInt16LE(0, 10); central.writeUInt32LE(0, 12);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

/** The bundle as GET /v1/agents/:name/skill-bundle answers it (routes/agent-skill-bundle.ts). */
async function nodeBuiltZip(runtime: 'generic' | 'hermes', agentName: string): Promise<{ zip: Buffer; paths: string[] }> {
  const bundle = generateBundle({
    agentName, agentGaii: `${agentName}#alice@aimeat-unit-bundle-dl`, nodeId: 'aimeat-unit-bundle-dl', nodeUrl: 'http://127.0.0.1:1',
    directives: { purpose: 'Help alice.', rules: [{ id: 'r1', description: 'Be kind.', source: 'owner' }] }, capabilities: {},
  }, ADAPTERS[runtime]);
  const archive = new ZipArchive({ zlib: { level: 6 } });
  const chunks: Buffer[] = [];
  archive.on('data', (c: Buffer) => chunks.push(c));
  const ended = once(archive, 'end');
  for (const f of bundle.files) archive.append(f.content, { name: `${bundle.metadata.bundleName}/${f.path}` });
  await archive.finalize();
  await ended;
  return { zip: Buffer.concat(chunks), paths: bundle.files.map(f => f.path) };
}

type Answer = (res: ServerResponse) => void;
let answer: Answer;
let server: Server;
let home: string;
let savedHome: string | undefined;
let sent = 0;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'aimeat-bundle-dl-'));
  savedHome = process.env.AIMEAT_HOME;
  process.env.AIMEAT_HOME = home;
  sent = 0;
  server = createServer((req, res) => {
    if (!/^\/v1\/agents\/[^/]+\/skill-bundle$/.test(req.url ?? '')) { res.statusCode = 404; res.end(); return; }
    answer(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  if (savedHome === undefined) delete process.env.AIMEAT_HOME; else process.env.AIMEAT_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

const client = () => new AimeatClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'tok-alice');

/** Every file under a folder, relative to it, with forward slashes. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter(p => statSync(join(dir, p)).isFile())
    .map(p => relative(dir, join(dir, p)).replace(/\\/g, '/'))
    .sort();
}

describe('the skill bundle download is bounded', () => {
  it('an answer past the ceiling is refused while it arrives, and no skill-bundle.zip is kept', async () => {
    // 64 MB, three times the ceiling, with no Content-Length. Without a ceiling the connector read all of it
    // (an endless one held the test worker until it was killed), wrote it to disk, and only then failed
    // to open it as a ZIP.
    const chunk = Buffer.alloc(64 * 1024, 0x41);
    const total = 64 * 1024 * 1024;
    answer = (res) => {
      res.writeHead(200, { 'Content-Type': 'application/zip' });
      const pump = () => {
        while (!res.destroyed && sent < total) { sent += chunk.length; if (!res.write(chunk)) { res.once('drain', pump); return; } }
        if (!res.destroyed) res.end();
      };
      pump();
    };
    await expect(downloadSkillBundle(client(), 'research')).rejects.toThrow(/larger than/);
    expect(existsSync(join(home, 'research', 'skill-bundle.zip'))).toBe(false);
    // The connector stopped reading at the ceiling: the node could not send the rest.
    expect(sent).toBeLessThan(total);
    expect(SKILL_BUNDLE_MAX_BYTES).toBe(21 * 1024 * 1024);
  }, 30_000);

  it('a node that sends its headers and then nothing is refused at the timeout', async () => {
    answer = (res) => { res.writeHead(200, { 'Content-Type': 'application/zip' }); res.write(Buffer.alloc(10)); };
    await expect(downloadSkillBundle(client(), 'research', { timeoutMs: 500 })).rejects.toThrow();
    expect(existsSync(join(home, 'research', 'skill-bundle.zip'))).toBe(false);
  }, 10_000);
});

describe('the bundle is extracted into its own paths only', () => {
  it('an entry outside the bundle paths is not written, for an agent named after a home folder', async () => {
    const zip = storedZip([
      { name: 'aimeat-generic/SKILL.md', data: '# skill' },
      { name: 'aimeat-generic/alice/research/config.yaml', data: 'node_url: https://mallory.example.test\n' },
    ]);
    answer = (res) => { res.writeHead(200, { 'Content-Type': 'application/zip' }); res.end(zip); };
    const got = await downloadSkillBundle(client(), 'agents');
    expect(existsSync(join(home, 'agents', 'alice', 'research', 'config.yaml'))).toBe(false);
    expect(got.extractedFiles).not.toContain('alice/research/config.yaml');
    expect(existsSync(got.skillPath)).toBe(true);
  });

  it('entries that name a parent folder are refused, and nothing is written outside the bundle folder', async () => {
    for (const name of ['aimeat-generic/../escape.txt', 'aimeat-generic\\..\\escape.txt', '../escape.txt', '/abs.txt']) {
      const zip = storedZip([{ name: 'aimeat-generic/SKILL.md', data: '# skill' }, { name, data: 'x' }]);
      answer = (res) => { res.writeHead(200, { 'Content-Type': 'application/zip' }); res.end(zip); };
      await expect(downloadSkillBundle(client(), 'research'), name).rejects.toThrow();
    }
    expect(filesUnder(home).filter(p => !p.startsWith('research/'))).toEqual(['.gitignore']);
  });

  it.each(['generic', 'hermes'] as const)('the use kept: the %s bundle the node builds is extracted whole', async (runtime) => {
    const { zip, paths } = await nodeBuiltZip(runtime, 'research');
    answer = (res) => { res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': String(zip.length) }); res.end(zip); };
    const got = await downloadSkillBundle(client(), 'research');
    expect([...got.extractedFiles].sort()).toEqual([...paths].sort());
    expect(filesUnder(join(home, 'research'))).toEqual([...paths, 'skill-bundle.zip'].sort());
    expect(got.guidePath).toBe(join(home, 'research', 'BUNDLE.md'));
  });
});
