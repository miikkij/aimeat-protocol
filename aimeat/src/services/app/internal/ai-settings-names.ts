/**
 * @file src/services/app/internal/ai-settings-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The people's AI settings that name an app, for the two things that change what the name
 *   means: the delete of the app (services/app/delete-sweep.ts) and its move to another owner
 *   (services/app/transfer/internal/steps.ts).
 *
 *   THE LIST IS HERE AND NOWHERE ELSE. Both callers had a list of their own, and the two records added
 *   after them (the model policy and the generation rules) were in neither: the exception or the model
 *   list of a deleted app stayed, and the next app published under the same address had it (security
 *   review portion 38, coherence C2). A new setting per app adds its line to RECORDS:
 *     - a role bound to one of the app's roles: `ai.roles.owner`.bindings, key `<app>#<role>`
 *     - its daily budget and its place on an allow list: `openrouter.settings`.app_quotas, .app_allowlist
 *     - its own model list: `ai.policy.models`.apps
 *     - its exceptions from the generation rules: `ai.policy.gen-rules`.exceptions[].app
 *
 *   WHOSE RECORDS. On a delete, everybody's; the app owner's own role bindings stay, because the roles
 *   view marks the app `gone` and the owner removes them there (services/ai/roles-view.ts;
 *   test/e2e-ai-roles.ts test 13 holds it). On a move, everybody's; of the former owner's only the model
 *   list and the exceptions from the generation rules (LIMITS), because they limit what the app may use on
 *   that person's AI and must still hold when they use it at its new address. Their role bindings, budgets
 *   and allow list stay as they are.
 * @structure forgetAppInAiSettings(storage, app) · renameAppInAiSettings(storage, move)
 * @usage
 *   await forgetAppInAiSettings(storage, { ownerGhii, filename, appId: 'alice/shop.html' });
 *   await renameAppInAiSettings(storage, { formerOwnerGhii, filename, fromRef: 'alice/shop.html', toRef: 'bob/shop.html' });
 * @version-history
 *   v1.1.0 — 2026-12-24 — On a move the former owner's model list and generation-rule exceptions follow the app.
 *   v1.0.0 — 2026-12-23 — Initial: one list for the delete and the move, with the model policy and the
 *     generation rules added (security review portion 38, coherence C2).
 */
import type { Storage } from '../../../storage/interface.js';
import { GEN_RULES_KEY } from '../../ai-provenance/arrival-rules.js';
import { POLICY_KEY } from '../../ai/policy-store.js';
import { ROLES_KEY } from '../../ai/roles.js';
import { updateMemoryRecord, UNCHANGED } from '../../record-cas.js';
import { equalAppId } from '../../app-record/record-keys.js';

type Value = Record<string, unknown>;
/** What becomes of an app name a record holds: another name, the same one, or null when its entry goes. */
type Renamed = (name: string) => string | null;

const isMap = (v: unknown): v is Value => !!v && typeof v === 'object' && !Array.isArray(v);

/** The map with every app name in its keys put through `to`, or the same map when none changed. */
function mapKeys(map: unknown, to: Renamed): unknown {
  if (!isMap(map)) return map;
  const names = Object.keys(map).map(k => [k, to(k)] as const);
  if (names.every(([k, name]) => name === k)) return map;
  return Object.fromEntries(names.flatMap(([k, name]) => (name === null ? [] : [[name, map[k]] as const])));
}

/** The list with each entry put through `change` (null drops it), or the same list when none changed. */
function mapList(list: unknown, change: (e: unknown) => unknown): unknown {
  if (!Array.isArray(list)) return list;
  const next = list.map(change).filter(e => e !== null);
  return next.length === list.length && next.every((e, i) => e === list[i]) ? list : next;
}

/** One line per record: the fields that name an app, as they are after `to`. */
const RECORDS: ReadonlyArray<{ key: string; fields: (v: Value, to: Renamed) => Value }> = [
  {
    key: ROLES_KEY,
    fields: (v, to) => ({
      bindings: mapKeys(v.bindings, k => {
        const at = k.lastIndexOf('#');
        const name = to(k.slice(0, at));
        return name === null ? null : `${name}${k.slice(at)}`;
      }),
    }),
  },
  {
    key: 'openrouter.settings',
    fields: (v, to) => ({
      app_quotas: mapKeys(v.app_quotas, to),
      app_allowlist: mapList(v.app_allowlist, e => (typeof e === 'string' ? to(e) : e)),
    }),
  },
  { key: POLICY_KEY, fields: (v, to) => ({ apps: mapKeys(v.apps, to) }) },
  {
    key: GEN_RULES_KEY,
    fields: (v, to) => ({
      exceptions: mapList(v.exceptions, e => {
        if (!isMap(e) || typeof e.app !== 'string') return e;
        const app = to(e.app);
        return app === null ? null : app === e.app ? e : { ...e, app };
      }),
    }),
  },
];

/**
 * Put every record of RECORDS that names the app through `renamed`, for each holder `wanted` admits.
 * Only the records that hold the app's filename are read: every entry that names the app has it in its
 * text, so the rest would stay as they are (security review portion 23, F-824f202dd5). An archived
 * record is reached too, because it is still read by its key.
 */
async function change(
  storage: Storage, filename: string, wanted: (holder: string, key: string) => boolean, renamed: (holder: string) => Renamed,
): Promise<void> {
  for (const { key, fields } of RECORDS) {
    const rows = await storage.listAllMemoryByKeyShape(key, '', { valueContains: filename, includeArchived: true });
    for (const { ownerGaii } of rows.filter(r => r.key === key && wanted(r.ownerGaii, key))) {
      await updateMemoryRecord(storage, ownerGaii, key, rec => {
        const v = rec?.value;
        if (!isMap(v)) return UNCHANGED;
        const changed = Object.entries(fields(v, renamed(ownerGaii))).filter(([field, next]) => next !== v[field]);
        if (!changed.length) return UNCHANGED;
        // A changed policy has a new time: a page that read the old one must not put the entry back
        // (policy-store.ts ifUpdatedAt).
        const time = typeof v.updatedAt === 'string' ? { updatedAt: new Date().toISOString() } : {};
        return { value: { ...v, ...Object.fromEntries(changed), ...time } };
      });
    }
  }
}

/** The app is deleted: every AI setting that names it goes. The owner's own entries may name the bare filename. */
export async function forgetAppInAiSettings(
  storage: Storage, app: { ownerGhii: string; filename: string; appId: string },
): Promise<void> {
  await change(
    storage, app.filename,
    // Another person's role binding of this owner's app goes: that person has no app left to see it by.
    (holder, key) => key !== ROLES_KEY || holder !== app.ownerGhii,
    holder => name => (equalAppId(name, app.appId) || (holder === app.ownerGhii && name === app.filename) ? null : name),
  );
}

/** The records that say what an app may use on a person's AI: they follow the app for its former owner too. */
const isLimit = (key: string): boolean => key === POLICY_KEY || key === GEN_RULES_KEY;

/**
 * The app has another owner: each person's AI settings name it at its new address. The former owner's
 * role bindings, budgets and allow list stay theirs; their own entries may name the bare filename.
 */
export async function renameAppInAiSettings(
  storage: Storage, move: { formerOwnerGhii: string; filename: string; fromRef: string; toRef: string },
): Promise<void> {
  await change(
    storage, move.filename,
    (holder, key) => holder !== move.formerOwnerGhii || isLimit(key),
    holder => name => (equalAppId(name, move.fromRef) || (holder === move.formerOwnerGhii && name === move.filename) ? move.toRef : name),
  );
}
