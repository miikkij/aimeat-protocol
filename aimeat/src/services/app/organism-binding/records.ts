/**
 * @file src/services/app/organism-binding/records.ts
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
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 3b).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../../record-cas.js';

export const BINDING_NS = 'app-organism-binding';
const REQ_PREFIX = 'appbindreq.';
const SET_PREFIX = 'appbind.';
/** How many open requests one listing reads; the open requests of a node are few. */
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

export const writeRequest = (storage: Storage, req: BindingRequest) => put(storage, `${REQ_PREFIX}${req.appId}`, req, 'app-organism-request');

/** Remove a request for good: an answered or withdrawn request is no record anyone restores. */
export const removeRequest = (storage: Storage, appId: string) => drop(storage, `${REQ_PREFIX}${appId}`);

/** The open requests that name one organism. */
export async function listRequestsOf(storage: Storage, organismId: string, now = Date.now()): Promise<BindingRequest[]> {
  const refs = (await storage.listMemoryKeysByPrefix(REQ_PREFIX)).filter(r => r.ownerGaii === BINDING_NS).slice(0, LIST_CAP);
  const out: BindingRequest[] = [];
  for (const r of refs) {
    const req = await readRequest(storage, r.key.slice(REQ_PREFIX.length), now);
    if (req && req.organismId === organismId) out.push(req);
  }
  return out;
}

/** The open requests of the apps one owner holds (their GHII). */
export async function listRequestsFor(storage: Storage, ownerGhii: string, now = Date.now()): Promise<BindingRequest[]> {
  const refs = (await storage.listMemoryKeysByPrefix(REQ_PREFIX)).filter(r => r.ownerGaii === BINDING_NS).slice(0, LIST_CAP);
  const out: BindingRequest[] = [];
  for (const r of refs) {
    const req = await readRequest(storage, r.key.slice(REQ_PREFIX.length), now);
    if (req && req.ownerGhii === ownerGhii) out.push(req);
  }
  return out;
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
