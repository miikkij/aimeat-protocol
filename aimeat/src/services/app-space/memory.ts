/**
 * @file src/services/app-space/memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The keys of an app's own space: list, read, write and delete, for every surface.
 *   decideAppSpace (./access.ts) decides each act first.
 *
 *   ITS OWN WRITE PATH, NOT writeMemoryRecord. The person's write path runs behaviour keyed on key
 *   names that is wrong for a space no person owns: the app tool manifest key, the schema locks, the
 *   exchange listing reconcile, the workflow and ecosystem triggers, the replication queue
 *   (services/memory/write.ts). This file calls the shared pieces it needs and nothing else: the
 *   value size limit, the app space quota, provenance, the compare-and-swap methods and the change
 *   event, which names the key and reaches only the streams that read it (part-live.ts). It is the
 *   one writer of `app:` memory rows.
 *
 *   THREE FENCES ON EVERY ROW (plan G1 to G3): the owner is `app:<appId>` or `app:<appId>~draft`,
 *   which has no `@` and no `#`, so no person, payer or account is ever found behind it; every row is
 *   `private`, so the public read, the search and the consent layer never answer one, and only the
 *   access decision gives an audience; every key is stored as `appspace.<key>`, so a scan of
 *   another holder's prefix (`organism.<id>.w.<ws>.` reads every holder) never meets one.
 *
 *   A SECRET IS REFUSED. A value holding an API key, a token or a private key is refused with 422
 *   SECRET_IN_VALUE, as the publish check refuses one in a page: every reader of the part would read it.
 * @structure SPACE_KEY_PREFIX · isSpaceKey · listSpaceKeys · readSpaceKey · writeSpaceKey · storeSpaceKey ·
 *   deletedKeysLimits · deleteSpaceKey
 * @usage const out = await writeSpaceKey({ storage, config }, { caller, appId, key: 'levels.one', value });
 * @version-history
 *   v1.5.0 — 2026-12-29 — The deleted keys of all apps under one shared ceiling are held to it together
 *     (security review portion 92, N-1).
 *   v1.4.0 — 2026-12-29 — The deleted keys of each side are held to the space's own limits; the oldest go
 *     first (security review portion 92).
 *   v1.3.0 — 2026-12-22 — Security review portion 30. The count of the space and the write are one step
 *     (F-4dedf8a1b9); a list's cursor names no key its reader may not read (F-cfdd119996); a provenance
 *     record is made only where the node makes them and stored only when the value is (C4).
 *   v1.2.0 — 2026-12-09 — Keys under `adopt.` are the adopt tool's own record: every caller is refused
 *     403 RESERVED_KEY on write and delete (RESERVED_SPACE_PREFIX; app space phase 5).
 *   v1.1.0 — 2026-12-09 — A key write and delete fire the key's own live event for the streams that read
 *     it (part-live.ts), in place of a bare `memory` change that went to every stream (app space phase 5).
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord, AiProvenanceRecordRow } from '../../storage/interface.js';
import type { AppIdentityRow } from '../../storage/types/app-identity.js';
import { appSpaceOwner } from '../../utils/app-id.js';
import { decideAppSpace, type AppSpaceAsk, type AppSpaceDecision, type AppSpaceSide } from './access.js';
import { audienceOfPart } from '../data-map-record/app-space-parts.js';
import { checkAppSpaceQuota, keepDeletedWithinSharedCeiling } from '../quota/app-space.js';
import { afterBinnedDropped, keepNewestBinned } from '../quota/bin-room.js';
import { secretFindings } from '../app/generated-code-lint.js';
import { provenanceForWrite, storeHeldProvenance } from '../ai-provenance/provenance.js';
import { announceSpacePart } from '../app-space-record/part-live.js';
import { recordSpaceOperatorRead } from './audit.js';
import { cursorAfter, listCursor } from './internal/list-cursor.js';
import { withSpaceWriteLock } from '../app-space-record/write-lock.js';
import { SPACE_KEY_PREFIX } from '../app-space-record/prefixes.js';

export { SPACE_KEY_PREFIX };
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const LIST_DEFAULT = 100;
const LIST_MAX = 500;

/** A key an app space takes: a letter or digit first, then letters, digits, `.`, `_`, `:` or `-`, at most 200. */
export function isSpaceKey(key: unknown): key is string {
  return typeof key === 'string' && KEY_RE.test(key) && !key.includes('..');
}

type Deps = { storage: Storage; config: AimeatConfig };
type Refusal = { ok: false; status: number; code: string; message: string };
type Ask = Omit<AppSpaceAsk, 'act' | 'part'>;

const badKey = (key: unknown): Refusal => ({
  ok: false, status: 400, code: 'INVALID_INPUT',
  message: `"${String(key).slice(0, 80)}" is not an app space key: a letter or digit first, then letters, digits, ".", "_", ":" or "-", at most 200 characters.`,
});

async function decided(deps: Deps, ask: AppSpaceAsk): Promise<AppSpaceDecision> {
  const d = await decideAppSpace(deps, ask);
  if (d.ok && d.operatorRead) await recordSpaceOperatorRead(deps.storage, d.app, ask.caller.principal, ask.part);
  return d;
}

export interface SpaceKeyMeta { key: string; size: number; version: number; updated_at: string; audience: string | null }

/** One page of keys under a prefix, with what each holds in size; values are read one at a time. */
export async function listSpaceKeys(
  deps: Deps, ask: Ask & { prefix?: string; limit?: number; cursor?: string },
): Promise<{ ok: true; side: string; items: SpaceKeyMeta[]; next_cursor: string | null } | Refusal> {
  const prefix = ask.prefix ?? '';
  if (prefix && !/^[A-Za-z0-9._:-]{1,200}$/.test(prefix)) return badKey(prefix);
  const d = await decided(deps, { ...ask, act: 'read', part: { kind: 'keys', path: prefix } });
  if (!d.ok) return d;
  const limit = Math.min(Math.max(1, Math.floor(ask.limit ?? LIST_DEFAULT)), LIST_MAX);
  const owner = appSpaceOwner(d.app.appId, d.side);
  const after = await cursorAfter(deps, owner, ask.cursor, isSpaceKey);
  const rows = await deps.storage.listMemoryMeta(owner, {
    prefix: SPACE_KEY_PREFIX + prefix, limit: limit + 1, ...(after ? { after: SPACE_KEY_PREFIX + after } : {}),
  });
  const page = rows.slice(0, limit);
  const items: SpaceKeyMeta[] = [];
  for (const r of page) {
    const key = r.key.slice(SPACE_KEY_PREFIX.length);
    const audience = d.side === 'live' ? audienceOfPart(d.space, { kind: 'keys', path: key }) : null;
    if (audience && !d.reads.includes(audience)) continue;
    items.push({ key, size: r.byteSize, version: r.version, updated_at: r.updatedAt, audience });
  }
  const last = rows.length > limit ? page[page.length - 1]?.key.slice(SPACE_KEY_PREFIX.length) : undefined;
  return {
    ok: true, side: d.side, items,
    next_cursor: last ? await listCursor(deps, owner, last, items[items.length - 1]?.key === last) : null,
  };
}

export async function readSpaceKey(
  deps: Deps, ask: Ask & { key: string },
): Promise<{ ok: true; side: string; key: string; value: unknown; version: number; updated_at: string; written_by_app: string | null } | Refusal> {
  if (!isSpaceKey(ask.key)) return badKey(ask.key);
  const d = await decided(deps, { ...ask, act: 'read', part: { kind: 'keys', path: ask.key } });
  if (!d.ok) return d;
  const rec = await deps.storage.getMemory(appSpaceOwner(d.app.appId, d.side), SPACE_KEY_PREFIX + ask.key);
  if (!rec) return { ok: false, status: 404, code: 'NOT_FOUND', message: `This app space holds no key "${ask.key}" on its ${d.side} side.` };
  return { ok: true, side: d.side, key: ask.key, value: rec.value, version: rec.version, updated_at: rec.updatedAt, written_by_app: rec.writtenByApp ?? null };
}

/**
 * Keys the node writes itself and acts on: `adopt.` records what the adopt tool copied, and its
 * release deletes originals from that record (./adopt.ts). No caller writes or deletes them, so a
 * collaborator who writes the space cannot point a release at the owner's other files.
 */
export const RESERVED_SPACE_PREFIX = 'adopt.';
const reserved = (key: string): Refusal | null => key.startsWith(RESERVED_SPACE_PREFIX)
  ? { ok: false, status: 403, code: 'RESERVED_KEY', message: `Keys under "${RESERVED_SPACE_PREFIX}" are written by the node's adopt tool (aimeat_app_space_adopt) and by nobody else.` }
  : null;

/** The refusal of a value that holds a key, a token or a private key, or null. Takes the value as JSON. */
export function secretInSpaceValue(json: string): Refusal | null {
  return secretFindings(json).length ? {
    ok: false, status: 422, code: 'SECRET_IN_VALUE',
    message: 'The value holds what looks like an API key, a token or a private key. Everyone who reads this part of the app space would read it. Keep a key in the owner\'s secrets (aimeat_secret_set) and never in app content.',
  } : null;
}

export async function writeSpaceKey(
  deps: Deps, ask: Ask & { key: string; value: unknown; expectedVersion?: number },
): Promise<{ ok: true; side: string; key: string; version: number } | Refusal> {
  if (!isSpaceKey(ask.key)) return badKey(ask.key);
  const kept = reserved(ask.key);
  if (kept) return kept;
  if (ask.value === undefined) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'value is required; delete a key to remove it.' };
  const d = await decideAppSpace(deps, { ...ask, act: 'write', part: { kind: 'keys', path: ask.key } });
  if (!d.ok) return d;

  const json = JSON.stringify(ask.value);
  const secret = secretInSpaceValue(json);
  if (secret) return secret;
  const ownApp = ask.caller.roles.includes('app') && !!ask.appClaim;
  const out = await storeSpaceKey(deps, {
    app: d.app, side: d.side, key: ask.key, value: ask.value, json, principal: ask.caller.principal,
    scopes: ask.caller.scopes, writtenByApp: ownApp ? d.app.appId : undefined, expectedVersion: ask.expectedVersion,
  });
  return out.ok ? { ok: true, side: d.side, key: ask.key, version: out.version } : out;
}

/**
 * Store one key of a space whose write was already decided: the value size, the version, the quota,
 * provenance, the compare-and-swap write and the change event. The write above
 * and the promote (./promote.ts) call it; nothing else does.
 */
export async function storeSpaceKey(deps: Deps, a: {
  app: AppIdentityRow; side: AppSpaceSide; key: string; value: unknown; json?: string; principal: string;
  scopes?: readonly string[]; writtenByApp?: string; expectedVersion?: number;
}): Promise<{ ok: true; version: number } | Refusal> {
  const { storage, config } = deps;
  const json = a.json ?? JSON.stringify(a.value);
  const size = Buffer.byteLength(json, 'utf8');
  if (size > config.memoryMaxValueSizeKb * 1024) {
    return { ok: false, status: 413, code: 'QUOTA_EXCEEDED', message: `The value is ${Math.ceil(size / 1024)} kB and one value may hold ${config.memoryMaxValueSizeKb} kB. Put large content in a file of the app space.` };
  }
  const owner = appSpaceOwner(a.app.appId, a.side);
  const key = SPACE_KEY_PREFIX + a.key;
  // The count of the space and the write are one step, so two writes never both fit under one limit.
  const out = await withSpaceWriteLock(storage, a.app, async (): Promise<{ ok: true; version: number } | Refusal> => {
    const existing = await storage.getMemoryMeta(owner, key);
    if (a.expectedVersion !== undefined && (existing?.version ?? 0) !== a.expectedVersion) {
      return { ok: false, status: 409, code: 'VERSION_CONFLICT', message: `The key is at version ${existing?.version ?? 0}, not ${a.expectedVersion}. Read it again and write on the version you read.` };
    }
    const quota = await checkAppSpaceQuota(config, storage, { app: a.app, addBytes: size, replacingBytes: existing?.byteSize ?? 0, newKeys: existing ? 0 : 1 });
    if (!quota.allowed) return { ok: false, status: 413, code: 'QUOTA_EXCEEDED', message: quota.reason! };

    // Held until the write lands: the record store only adds, so a record about a value that was never
    // stored could not be taken back. None is made where the node has provenance switched off.
    const held: AiProvenanceRecordRow[] = [];
    const provenanceId = await provenanceForWrite(storage, {
      principal: a.principal, scopes: a.scopes, content: json, mediaKind: 'text',
      pipeline: 'app-space', nodeId: config.nodeId, baseUrl: config.baseUrl,
      labelPolicy: config.aiLabelPublic, enabled: config.aiProvenance, held,
    });
    const now = new Date().toISOString();
    const record: MemoryRecord = {
      key, ownerGaii: owner, value: a.value, visibility: 'private', tags: [], ttlHours: null,
      version: (existing?.version ?? 0) + 1, createdAt: existing?.createdAt ?? now, updatedAt: now,
      ...(provenanceId ? { aiProvenanceId: provenanceId } : {}),
      ...(a.writtenByApp ? { writtenByApp: a.writtenByApp } : {}),
    };
    const stored = existing ? await storage.setMemoryIfVersion(record, existing.version) : await storage.createMemoryIfAbsent(record);
    if (!stored) return { ok: false, status: 409, code: 'VERSION_CONFLICT', message: 'Another write changed the key at the same moment. Read it again and write on the version you read.' };
    await storeHeldProvenance(storage, held);
    return { ok: true, version: record.version };
  });
  if (out.ok) await announceSpacePart(storage, { app: a.app, side: a.side }, 'keys', a.key);
  return out;
}

/**
 * How much of what was deleted the node keeps on each side of one space: the space's own limits again.
 * Deleted keys count in no quota, so without this a space written and deleted in turn grew without end.
 */
export function deletedKeysLimits(config: Pick<AimeatConfig, 'appSpaceQuotaMb' | 'appSpaceMaxKeys'>): { maxKeys: number; maxBytes: number } {
  return { maxKeys: config.appSpaceMaxKeys, maxBytes: config.appSpaceQuotaMb * 1024 * 1024 };
}

/**
 * Delete one key: it leaves the space at once, and the node keeps it a while so that the operator can put
 * it back. A delete is never refused for room. When the side's deleted keys pass deletedKeysLimits, or those
 * of every app under the same shared ceiling pass that ceiling, the oldest of them are removed for good,
 * whoever deleted them, and `older_removed` says how many went in all.
 */
export async function deleteSpaceKey(
  deps: Deps, ask: Ask & { key: string },
): Promise<{ ok: true; side: string; key: string; older_removed?: number } | Refusal> {
  if (!isSpaceKey(ask.key)) return badKey(ask.key);
  const kept = reserved(ask.key);
  if (kept) return kept;
  const d = await decideAppSpace(deps, { ...ask, act: 'delete', part: { kind: 'keys', path: ask.key } });
  if (!d.ok) return d;
  const owner = appSpaceOwner(d.app.appId, d.side);
  const key = SPACE_KEY_PREFIX + ask.key;
  const older = await withSpaceWriteLock(deps.storage, d.app, async (): Promise<Array<[string, string[]]> | null> => {
    if (!await deps.storage.deleteMemory(owner, key, ask.caller.principal)) return null;
    const ofSide = await keepNewestBinned(deps.storage, owner, SPACE_KEY_PREFIX, key, deletedKeysLimits(deps.config));
    return [[owner, ofSide], ...await keepDeletedWithinSharedCeiling(deps.config, deps.storage, d.app, { ownerGaii: owner, key })];
  });
  if (!older) return { ok: false, status: 404, code: 'NOT_FOUND', message: `This app space holds no key "${ask.key}" on its ${d.side} side.` };
  for (const [holder, keys] of older) await afterBinnedDropped(deps, holder, keys);
  await announceSpacePart(deps.storage, { app: d.app, side: d.side }, 'keys', ask.key);
  const gone = older.reduce((n, [, keys]) => n + keys.length, 0);
  return { ok: true, side: d.side, key: ask.key, ...(gone ? { older_removed: gone } : {}) };
}
