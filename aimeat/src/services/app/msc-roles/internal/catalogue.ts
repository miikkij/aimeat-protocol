/**
 * @file src/services/app/msc-roles/internal/catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A Central service's permissions catalogue: `GET <central>/v1/services/<service>/permissions`
 *   with the app's own consumer key, which answers `{ service, version, permissions, roles, routes }`
 *   (Microservices Central docs/api.md, "The catalogue"). The roles a manager may give are the
 *   catalogue's roles; a key that may not read the service gets 404 there, as for a service that does
 *   not exist. Read live when the status is asked and before a grant, never stored: the service's
 *   newest version decides, and a role it no longer declares simply gives nothing at Central.
 * @structure MscCatalogue · CatalogueResult · readCatalogue
 * @usage const c = await readCatalogue(deps, link, 'alice'); if (c.ok) c.catalogue.roles;
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import type { AimeatConfig } from '../../../../config.js';
import type { Storage } from '../../../../storage/interface.js';
import { safeFetch } from '../../../../utils/url-validator.js';
import { readTextCapped } from '../../../../utils/read-capped.js';
import { centralOf } from '../../../app-msc-roles/central.js';
import type { MscServiceLink } from '../../../app-record/msc-roles-records.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** How long the node waits for Central's answer. */
const CATALOGUE_TIMEOUT_MS = 8000;
/** The largest catalogue the node reads. */
const CATALOGUE_MAX_BYTES = 256 * 1024;

export interface MscCatalogue {
  service: string;
  version: string | null;
  /** Permission name → what it allows. */
  permissions: Record<string, string>;
  /** Role name → the permissions it gives. */
  roles: Record<string, string[]>;
}

export type CatalogueResult =
  | { ok: true; central: string; catalogue: MscCatalogue }
  | { ok: false; code: 'NO_CENTRAL' | 'NO_KEY' | 'NOT_READABLE' | 'UNREACHABLE' | 'BAD_ANSWER'; message: string };

const stringMap = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, d] of Object.entries(v as Record<string, unknown>)) out[k] = typeof d === 'string' ? d.slice(0, 500) : '';
  }
  return out;
};

const roleMap = (v: unknown): Record<string, string[]> => {
  const out: Record<string, string[]> = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
      out[k] = Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string').slice(0, 200) : [];
    }
  }
  return out;
};

/** The linked service's catalogue, read with the app's consumer key from the link's extension. */
export async function readCatalogue(deps: Deps, link: Pick<MscServiceLink, 'service' | 'extension'>, ownerAccount: string): Promise<CatalogueResult> {
  const central = await centralOf(deps, link, ownerAccount, true);
  if (!central) {
    return { ok: false, code: 'NO_CENTRAL', message: `The extension ${link.extension} is not installed by the app's owner, or its setting MSC_HOST names no Central.` };
  }
  if (!central.key) return { ok: false, code: 'NO_KEY', message: `The extension ${link.extension} holds no consumer key in its secret setting MSC_KEY.` };
  const url = `${central.origin}/v1/services/${encodeURIComponent(link.service)}/permissions`;
  let res: Response;
  try {
    res = await safeFetch(url, {
      headers: { authorization: `Bearer ${central.key}`, accept: 'application/json' },
      signal: AbortSignal.timeout(CATALOGUE_TIMEOUT_MS),
    });
  } catch (err) {
    return { ok: false, code: 'UNREACHABLE', message: `Central at ${central.origin} did not answer: ${String(err).slice(0, 200)}` };
  }
  if (res.status === 404) {
    return { ok: false, code: 'NOT_READABLE', message: `Central at ${central.origin} has no service ${link.service} that the app's key may read (404). Check the name and the key's grant on Central.` };
  }
  if (!res.ok) return { ok: false, code: 'UNREACHABLE', message: `Central at ${central.origin} answered ${res.status} for the catalogue of ${link.service}.` };
  const text = await readTextCapped(res, CATALOGUE_MAX_BYTES);
  if (text === null) return { ok: false, code: 'BAD_ANSWER', message: 'The catalogue is larger than the node reads.' };
  let body: Record<string, unknown>;
  try { body = JSON.parse(text) as Record<string, unknown>; } catch {
    return { ok: false, code: 'BAD_ANSWER', message: `Central at ${central.origin} answered something other than JSON for the catalogue of ${link.service}.` };
  }
  return {
    ok: true, central: central.origin,
    catalogue: {
      service: typeof body.service === 'string' ? body.service : link.service,
      version: typeof body.version === 'string' ? body.version : null,
      permissions: stringMap(body.permissions),
      roles: roleMap(body.roles),
    },
  };
}
