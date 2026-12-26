/**
 * @file src/services/app/organism-binding/internal/records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The records of an organism's app, in the platform namespace `app-organism-binding`,
 *   keyed by the app's stable id: the open request to bind an app to an organism (`appbindreq.<appId>`)
 *   and the binding's own settings (`appbind.<appId>`), which name the one group of the organism that
 *   builds the app and its level. Which organism an app is bound to is the identity row's column
 *   (storage/types/app-organism.ts); these records hold what the column cannot. App space phase 3b
 *   (Development doc-mxf3xy0rqvhc; decision
 *   `decision-app-space-phase-3b-either-side-asks-to-bind-oldest-organism-`).
 *
 *   EITHER SIDE ASKS, THE OTHER ACCEPTS. A request names who asked: the app's owner (`app`), and an
 *   owner or admin of the organism accepts; or the organism (`organism`), and the app's owner accepts.
 *   An expired request is no request: a read past `expiresAt` answers null and removes it.
 * @structure BINDING_NS · BindingRequest · BindingSettings · readRequest · writeRequest · removeRequest ·
 *   listRequests · readSettings · writeSettings · removeSettings
 * @usage const req = await readRequest(storage, appId);
 * @version-history
 *   2026-12-25 — indexStoredRequests pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.1.0 — 2026-12-17 — The open requests are listed by an organism's and an owner's own keys
 *     (`appbindreq-org.`, `appbindreq-own.`), written with the request; the requests stored before are
 *     indexed once on the first list. A list read the first 500 request keys of the node and filtered
 *     after (security review portion 24, F-2651eaf507).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { Storage, MemoryRecord } from '../../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../../record-cas.js';

export const BINDING_NS = 'app-organism-binding';
const REQ_PREFIX = 'appbindreq.';
const SET_PREFIX = 'appbind.';
/**
 * The keys that list one organism's and one owner's open requests: `<prefix><organism id or owner
 * GHII>.<app id>`, written with the request. A list reads the keys under its own prefix, so it reads
 * its own requests only. It read the first 500 request keys of the whole node and filtered after, so a
 * request beyond them never reached its organism or its owner (security review portion 24, F-2651eaf507).
 */
const BY_ORG = 'appbindreq-org.';
const BY_OWNER = 'appbindreq-own.';
/** The record that says the requests stored before the lists kept their own keys were indexed. */
const INDEXED_KEY = 'appbindreq-indexed';
/** How many open requests one list answers. */
const LIST_CAP = 500;

/** An open request to bind one app to one organism. */
export interface BindingRequest {
  appId: string;
  filename: string;
  organismId: string;
  /** Who asked: the app's owner, or an owner or admin of the organism. The other side accepts. */
  askedBy: 'app' | 'organism';
  /** The exact principal that asked. */
  principal: string;
  /** The app's owner when the request was made (GHII); a request is stale once the app moved. */
  ownerGhii: string;
  note?: string;
  askedAt: string;
  expiresAt: string;
}

/** The binding's own settings: the one group of the organism that builds the app, and its level. */
export interface BindingSettings {
  appId: string;
  organismId: string;
  builders: { group: string; level: 'drafter' | 'publisher' | 'full' } | null;
  boundAt: string;
  boundBy: string;
  updatedAt: string;
}

function asValue<T extends { appId?: unknown }>(rec: MemoryRecord | null): T | null {
  const v = rec?.value as T | undefined;
  return v && typeof v === 'object' && typeof v.appId === 'string' ? v : null;
}

async function drop(storage: Storage, key: string): Promise<void> {
  await storage.bulkDeleteMemory([{ ownerGaii: BINDING_NS, key }]);
  await storage.pruneMemoryHistory(BINDING_NS, key, 0);
}

async function put(storage: Storage, key: string, value: object, tag: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key, ownerGaii: BINDING_NS, value, visibility: 'private', tags: [tag], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

/** The open request of one app, or null; an expired one is removed and answers null. */
export async function readRequest(storage: Storage, appId: string, now = Date.now()): Promise<BindingRequest | null> {
  const req = asValue<BindingRequest>(await storage.getMemory(BINDING_NS, `${REQ_PREFIX}${appId}`));
  if (!req) return null;
  if (Date.parse(req.expiresAt) <= now) {
    await removeRequest(storage, appId);
    return null;
  }
  return req;
}

/** The request, and the keys its organism's and its owner's lists read it by. */
export async function writeRequest(storage: Storage, req: BindingRequest): Promise<void> {
  await put(storage, `${REQ_PREFIX}${req.appId}`, req, 'app-organism-request');
  await indexRequest(storage, req);
}

async function indexRequest(storage: Storage, req: BindingRequest): Promise<void> {
  await put(storage, `${BY_ORG}${req.organismId}.${req.appId}`, { appId: req.appId }, 'app-organism-request');
  await put(storage, `${BY_OWNER}${req.ownerGhii}.${req.appId}`, { appId: req.appId }, 'app-organism-request');
}

/** Remove a request for good: an answered or withdrawn request is no record anyone restores. */
export async function removeRequest(storage: Storage, appId: string): Promise<void> {
  const req = asValue<BindingRequest>(await storage.getMemory(BINDING_NS, `${REQ_PREFIX}${appId}`));
  await drop(storage, `${REQ_PREFIX}${appId}`);
  if (req) {
    await drop(storage, `${BY_ORG}${req.organismId}.${appId}`);
    await drop(storage, `${BY_OWNER}${req.ownerGhii}.${appId}`);
  }
}

/**
 * The open requests whose list key starts with `prefix`, at most LIST_CAP, each still naming what the
 * key says (`matches`); a key whose request is gone or names another organism or owner is removed.
 */
async function listIndexed(
  storage: Storage, prefix: string, matches: (req: BindingRequest) => boolean, now: number,
): Promise<BindingRequest[]> {
  await indexStoredRequests(storage);
  const refs = (await storage.listMemoryKeysByPrefix(prefix)).filter(r => r.ownerGaii === BINDING_NS);
  const out: BindingRequest[] = [];
  for (const r of refs) {
    if (out.length >= LIST_CAP) break;
    const req = await readRequest(storage, r.key.slice(r.key.lastIndexOf('.') + 1), now);
    if (req && matches(req)) out.push(req);
    else await drop(storage, r.key);
  }
  return out;
}

/**
 * Once per node: the list keys of the requests stored before the lists kept their own keys. Read in
 * pages; idempotent, so two processes that run it at once write the same keys.
 */
async function indexStoredRequests(storage: Storage): Promise<void> {
  if (await storage.getMemory(BINDING_NS, INDEXED_KEY)) return;
  for (let after: { key: string; ownerGaii: string } | undefined; ; ) {
    const { items } = await storage.listAllMemory({ ownerPrefix: BINDING_NS, prefix: REQ_PREFIX, limit: 1000, after });
    for (const row of items) {
      if (row.ownerGaii !== BINDING_NS) continue;
      const req = asValue<BindingRequest>(row);
      if (req && typeof req.organismId === 'string' && typeof req.ownerGhii === 'string') await indexRequest(storage, req);
    }
    if (items.length < 1000) break;
    after = items.at(-1);
  }
  // Written once: of two processes that indexed at once, the first marks it and the second's write is not needed.
  const now = new Date().toISOString();
  await storage.createMemoryIfAbsent({
    key: INDEXED_KEY, ownerGaii: BINDING_NS, value: { at: now }, visibility: 'private', tags: ['app-organism-request'],
    ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

/** The open requests that name one organism. */
export async function listRequestsOf(storage: Storage, organismId: string, now = Date.now()): Promise<BindingRequest[]> {
  return listIndexed(storage, `${BY_ORG}${organismId}.`, req => req.organismId === organismId, now);
}

/** The open requests of the apps one owner holds (their GHII). */
export async function listRequestsFor(storage: Storage, ownerGhii: string, now = Date.now()): Promise<BindingRequest[]> {
  return listIndexed(storage, `${BY_OWNER}${ownerGhii}.`, req => req.ownerGhii === ownerGhii, now);
}

export async function readSettings(storage: Storage, appId: string): Promise<BindingSettings | null> {
  return asValue<BindingSettings>(await storage.getMemory(BINDING_NS, `${SET_PREFIX}${appId}`));
}

export const writeSettings = (storage: Storage, s: BindingSettings) => put(storage, `${SET_PREFIX}${s.appId}`, s, 'app-organism-binding');

/** Change the builders on the version that was read (services/record-cas.ts). False when there is no binding. */
export async function setBuildersOn(
  storage: Storage, appId: string, builders: BindingSettings['builders'],
): Promise<boolean> {
  let found = false;
  const parse = (v: unknown): BindingSettings | null => (v && typeof v === 'object' && (v as BindingSettings).appId === appId ? v as BindingSettings : null);
  await updateRecord<BindingSettings | null>(storage, BINDING_NS, `${SET_PREFIX}${appId}`, parse, cur => {
    found = !!cur;
    return cur ? { ...cur, builders, updatedAt: new Date().toISOString() } : UNCHANGED;
  }, { tag: 'app-organism-binding' });
  return found;
}

export const removeSettings = (storage: Storage, appId: string) => drop(storage, `${SET_PREFIX}${appId}`);
