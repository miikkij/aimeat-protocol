/**
 * @file test/unit/closing-steps-at-start.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A closing boot step (one that takes away a read or a right somebody should not have) is
 *   not left out: a start that was stopped inside it does not make the next start skip it, a start
 *   waits a short time while another live process runs it, and one that fails is tried again every
 *   minute and named on the Security page until it is done. The node starts in every case. The step
 *   used is the one that makes the stored data maps of closed apps private.
 *
 *   A second start of the node is a second copy of the modules (vi.resetModules), because a process is
 *   its name and the boot it draws when it loads (services/process-lease.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/closing-steps-at-start.test.ts
 * @version-history
 *   v1.0.2 — 2026-12-27 — The page uses its data model, which the first publish asks for now; no assertion changed.
 *   v1.0.1 — 2026-12-26 — The setup makes alice's account, which a publish asks for now; no assertion changed.
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77, F-5b6f8e418d).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { standingAccount } from '../helpers/standing-account.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { publishApp } from '../../src/services/app/publish.js';
import { SECURITY_INCIDENT_PREFIX, securityOwner } from '../../src/services/security-incident.js';

const NODE = 'closing-node';
const ALICE = `alice@${NODE}`;
const FILE = 'lent.html';
const MAP = 'apps.lent.datamap';
const STEP = 'migrations.2026-12-26.closed-app-maps';
const TYPE = 'closing_step_unfinished';
const PAGE = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">'
  + `<title>Lent</title><script type="application/json" id="aimeat-model">${JSON.stringify({
    app: 'lent', what: 'From the model.', usedFor: 'x',
    kinds: { loan: { label: 'Loan', store: 'mine', why: 'w', fields: { thing: { type: 'text', label: 'Thing' } } } },
  })}</script></head><body><main>Lent</main><script>AIMEAT.data.model();</script></body></html>`;

let storage: SqliteStorage;
let config: AimeatConfig;
beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, aiProvenance: false, maxAppsPerAgent: 0, appAssetProbe: false } as AimeatConfig;
  await standingAccount(storage, ALICE);
  // An app closed after its map was stored public, as a version before the step left it.
  const out = await publishApp(storage, config, {
    ownerName: 'alice', ownerGhii: ALICE, callerGaii: ALICE, filename: FILE, data: Buffer.from(PAGE, 'utf8'), mimeType: 'text/html',
    requested: { name: 'Lent', description: 'An app.' }, source: 'inline', accessCode: { mode: 'carry' }, publishGate: null,
  } as never);
  if ('refusal' in out) throw new Error(JSON.stringify(out.refusal));
  await storage.setAppAccess(ALICE, FILE, 'organism:org-1');
  expect(await mapIs()).toBe('public');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); storage.close(); });

const mapIs = async () => (await storage.getMemory(ALICE, MAP))?.visibility;
const incidents = async () => (await storage.listMemory(securityOwner(NODE), { prefix: SECURITY_INCIDENT_PREFIX }))
  .map(r => r.value as { type: string; status: string }).filter(i => i.type === TYPE).map(i => i.status);

/** One start of the node: its own copy of the modules, with its process lease written first, as a start does. */
async function boot(port = 40050) {
  vi.resetModules();
  const { startProcessLease } = await import('../../src/services/process-lease.js');
  const { runOnceOnlyKeepSteps } = await import('../../src/server-bootstrap/once-only-keep-steps.js');
  const { claimOnceOnlyStep } = await import('../../src/services/once-only-step.js');
  const cfg = { ...config, port } as AimeatConfig;
  await startProcessLease(storage, cfg);
  return {
    steps: () => runOnceOnlyKeepSteps(storage, cfg),
    claim: () => claimOnceOnlyStep(storage, `system@${NODE}`, STEP),
  };
}

describe('a closing boot step', () => {
  it('runs at the next start when the start before was stopped inside it', async () => {
    // What a process that stops between its claim and the end of the work leaves: the claim.
    expect(await (await boot()).claim()).not.toBeNull();
    await (await boot()).steps();
    expect(await mapIs()).toBe('private');
    expect(await incidents()).toEqual([]);
  });

  it('is waited for while another live process runs it, and not run beside it', async () => {
    config = { ...config, nodeProcesses: 'multiple' } as AimeatConfig;
    const other = await (await boot(40051)).claim();
    expect(other).not.toBeNull();
    let finished = false;
    setTimeout(() => { finished = true; void other!.finish({ at: 'now', closed: 0 }); }, 700);
    await (await boot(40052)).steps();
    expect(finished).toBe(true);
    // The other process said it was done, and this one left the record alone.
    expect(await mapIs()).toBe('public');
    expect(await incidents()).toEqual([]);
  });

  it('is run by this process when the other one gives it up', async () => {
    config = { ...config, nodeProcesses: 'multiple' } as AimeatConfig;
    const other = await (await boot(40051)).claim();
    setTimeout(() => { void other!.release(); }, 700);
    await (await boot(40052)).steps();
    expect(await mapIs()).toBe('private');
  });

  it('that fails lets the node start, is named on the Security page and is tried again until it is done', async () => {
    const node = await boot();
    const real = storage.listApps.bind(storage);
    let away = true;
    vi.spyOn(storage, 'listApps').mockImplementation((q) => (away ? Promise.reject(new Error('connection lost')) : real(q)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await expect(node.steps()).resolves.toBeUndefined();
    expect(await mapIs()).toBe('public');
    expect(await incidents()).toEqual(['open']);

    await vi.advanceTimersByTimeAsync(61_000);
    expect(await incidents()).toEqual(['open']);
    away = false;
    await vi.advanceTimersByTimeAsync(61_000);
    await vi.waitFor(async () => expect(await incidents()).toEqual(['resolved']));
    expect(await mapIs()).toBe('private');
  });

  it('that a later start finishes closes the entry the earlier start opened', async () => {
    const lists = vi.spyOn(storage, 'listApps').mockRejectedValue(new Error('connection lost'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await (await boot()).steps();
    vi.clearAllTimers();
    vi.useRealTimers();
    expect(await incidents()).toEqual(['open']);
    lists.mockRestore();
    await (await boot()).steps();
    expect(await incidents()).toEqual(['resolved']);
    expect(await mapIs()).toBe('private');
  });

  it('runs once: a later start leaves the finished step alone', async () => {
    await (await boot()).steps();
    expect(await mapIs()).toBe('private');
    const { createdAt, ...rec } = (await storage.getMemory(ALICE, MAP))!;
    await storage.setMemory({ ...rec, createdAt, visibility: 'public', version: rec.version + 1 });
    await (await boot()).steps();
    expect(await mapIs()).toBe('public');
  });

  it('the Security page has a name and a sentence for it in every language', () => {
    for (const tag of ['en', 'fi', 'es']) {
      const all = JSON.parse(readFileSync(new URL(`../../locales/${tag}.json`, import.meta.url), 'utf8')) as {
        admin: { security: { incidents: { type: Record<string, string>; detail: Record<string, string> } } };
      };
      expect(typeof all.admin.security.incidents.type[TYPE], tag).toBe('string');
      expect(typeof all.admin.security.incidents.detail[TYPE], tag).toBe('string');
    }
  });
});

describe('the process lease of a start', () => {
  it('is written before the first step, so a claim names a process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'aimeat-closing-'));
    const { initializeConfig } = await import('../../src/server-bootstrap/config-init.js');
    const node = { ...loadConfig().config, nodeId: 'lease-node', storageProvider: 'sqlite', sqlitePath: join(dir, 'node.db'), dbUrl: null } as AimeatConfig;
    const { storage: opened } = await initializeConfig(node);
    try {
      expect(await opened.listMemory('system@lease-node', { prefix: 'lease.process.' })).toHaveLength(1);
    } finally {
      (opened as unknown as { close(): void }).close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
