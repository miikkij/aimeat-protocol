/**
 * @file test/unit/upload-gate-session.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent whose own list holds publish:public works in a session without it, asks for an
 *   upload address and sends a skill or a cortex there: the node keeps it private and asks the owner,
 *   as the same session's inline publish does. The use kept: a session that holds the permission
 *   publishes by the same address at once, with no question. The MCP tools, the token and the PUT
 *   endpoint are the real code on a real storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/upload-gate-session.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { generateKeyPair } from 'jose';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE } from './erasure-test-kit.js';
import { buildTestZip } from '../helpers/package-zip.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import { agentSessionCaller } from '../../src/services/caller-context.js';
import { listPublishRequests } from '../../src/services/publish-requests/store.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { registerSkillsTools } from '../../src/mcp/skills.js';
import { registerCortexTools } from '../../src/mcp/cortex.js';

requirePostgresWhenAsked('upload-gate-session');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const NARROW = ['skills:write', 'cortex:write'];
const WIDE = [...NARROW, 'publish:public'];
type Tool = (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;

beforeAll(async () => {
  setThisNodeId(NODE);
  const keys = await generateKeyPair('EdDSA', { extractable: true });
  initUploadTokenKeys(keys.privateKey as CryptoKey, keys.publicKey as CryptoKey);
});

describe.each(names)('%s', (which) => {
  let server: Server;
  let config: AimeatConfig;
  beforeAll(async () => {
    config = { ...loadConfig({}).config, nodeId: NODE, publishGate: 'agents' };
    server = express().use(uploadRouter(config, storageOf(which))).listen(0, '127.0.0.1');
    await new Promise<void>((r) => server.once('listening', () => r()));
    config.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => { server.closeAllConnections(); server.close(); });

  /** An agent whose record holds the permission, in a session with `scopes`. */
  async function session(scopes: string[]) {
    const storage = storageOf(which);
    const p = await people(storage);
    await storage.updateAgent(p.star, { defaultScopes: WIDE });
    const tools = new Map<string, Tool>();
    const keep = (name: string, ...rest: unknown[]) => { tools.set(name, rest.at(-1) as Tool); };
    for (const register of [registerSkillsTools, registerCortexTools]) {
      (register as (...a: unknown[]) => void)({ tool: keep, registerTool: keep, registerResource: () => undefined }, storage, config,
        () => p.star, () => undefined, () => undefined, scopes, () => agentSessionCaller(p.star, p.alice, scopes, NODE, storage));
    }
    return {
      p, storage,
      send: async (tool: string, args: Record<string, unknown>, zip: Buffer) => {
        const answer = await tools.get(tool)!(args);
        expect(answer.isError, answer.content[0].text).toBeFalsy();
        const res = await fetch((JSON.parse(answer.content[0].text) as { upload_url: string }).upload_url, { method: 'PUT', body: new Uint8Array(zip) });
        return { status: res.status, body: await res.json() as Record<string, unknown> };
      },
      asked: async () => (await listPublishRequests(storage, p.aliceGhii)).map((r) => ({ kind: r.kind, by: r.requested_by.principal, state: r.state })),
    };
  }
  const skillZip = () => buildTestZip({}, [{ name: 'SKILL.md', content: '---\nname: weekly-notes\ndescription: How the weekly notes are written.\n---\n\n# Weekly notes\n\nWrite them on Friday.\n' }]);
  const cortexZip = (name: string, owner: string) => buildTestZip({
    apiVersion: 'cortex.aimeat.org/v1', kind: 'Extension', metadata: { name, namespace: owner, visibility: 'public' },
    spec: { version: '1.0.0', description: 'a test cortex', components: [{ type: 'lib', name: 'main', filename: 'main.js', exports: ['run'], api_surface: 'run()' }] },
  }, [{ name: 'libs/main.js', content: 'window.run = () => 1;' }]);

  it('a skill sent from a session without the permission stays private and asks the owner', async () => {
    const { p, send, asked } = await session(NARROW);
    const put = await send('aimeat_skill_publish', { visibility: 'public' }, await skillZip());
    expect(put).toMatchObject({ status: 202, body: { skill: { visibility: 'owner' }, publish_request: { kind: 'skill' } } });
    expect(await asked()).toEqual([{ kind: 'skill', by: p.star, state: 'awaiting_owner' }]);
  });

  it('a cortex sent from a session without the permission stays private and asks the owner', async () => {
    const { p, storage, send, asked } = await session(NARROW);
    const name = `cx-${p.alice}`;
    const put = await send('aimeat_cortex_install', {}, await cortexZip(name, p.alice));
    expect(put).toMatchObject({ status: 202, body: { publish_request: { kind: 'cortex' } } });
    expect((await storage.getCortexExtension(name))?.visibility).toBe('private');
    expect(await asked()).toEqual([{ kind: 'cortex', by: p.star, state: 'awaiting_owner' }]);
  });

  it('use kept: a session with the permission publishes both at once and asks nothing', async () => {
    const { p, storage, send, asked } = await session(WIDE);
    expect(await send('aimeat_skill_publish', { visibility: 'public' }, await skillZip())).toMatchObject({ status: 200, body: { skill: { visibility: 'public' } } });
    const name = `cx-${p.alice}`;
    expect((await send('aimeat_cortex_install', {}, await cortexZip(name, p.alice))).status).toBe(200);
    expect((await storage.getCortexExtension(name))?.visibility).toBe('public');
    expect(await asked()).toEqual([]);
  });

  it('use kept: a permission the owner took away after the address was made still asks', async () => {
    const { p, storage, send, asked } = await session(WIDE);
    // The session that makes the address still holds it; the agent's record no longer does.
    await storage.updateAgent(p.star, { defaultScopes: NARROW });
    expect((await send('aimeat_skill_publish', { visibility: 'public' }, await skillZip())).status).toBe(202);
    expect(await asked()).toHaveLength(1);
  });
});
