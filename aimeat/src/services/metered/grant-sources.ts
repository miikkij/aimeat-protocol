/**
 * @file src/services/metered/grant-sources.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The decisions a grant stands on. One grant record holds the free access of one person to one
 *   capability, and more than one decision can give it: a membership of one app, a membership of another
 *   app of the same provider, and the provider's own grant with no app. Each is a source. The right ends
 *   when its last source ends, so lowering a member in one app leaves what the other app gives.
 *
 *   A grant written before 2026-12-23 has no list; its one source is the app and role it names.
 * @structure sourceIsApp() · grantSourcesOf() · sourcesOfApp() · grantIsUnder() · addSource() · sourceFields()
 * @usage await revokeGrant(storage, consumer, ext, action, await sourcesOfApp(storage, appId));
 * @version-history
 *   2026-12-30 — sourcesOfApp: a grant given before its app was published names it without `.html`, and is
 *     listed and withdrawn with the app too (security review portion 98).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, coherence m47).
 */
import type { Storage } from '../../storage/interface.js';
import type { GrantSource, MeteredEntitlement } from './internal/entitlement-types.js';
import { equalAppId } from '../app-record/record-keys.js';
import { appDisplayName, findAppFilename, htmlFilenameOf, splitAppRef } from '../app-record/app-ref.js';
import { localAccountName } from '../../utils/gaii.js';

/** Whether a source is the app `appId` ("owner/filename"). */
export function sourceIsApp(source: GrantSource, appId: string): boolean {
  return !!source.appId && equalAppId(source.appId, appId);
}

/** Every decision this grant stands on, the newest last. Empty for a contract that was bought. */
export function grantSourcesOf(ent: MeteredEntitlement): GrantSource[] {
  if (!ent.grant) return [];
  if (ent.grant.sources?.length) return ent.grant.sources;
  return [{
    appId: ent.grant.reason?.appId ?? ent.appId ?? null, role: ent.grant.reason?.role ?? null,
    capCarriedUnits: ent.grant.capCarriedUnits, note: ent.grant.note,
  }];
}

/**
 * Which sources are the app `appId`, with both names resolved. A grant given before its app was published
 * names it without `.html`; such a name is the file the owner has under it (services/app-record/app-ref.ts),
 * and `name.html` when the owner has none. An app that is stored without an extension stays an app of its own.
 */
export async function sourcesOfApp(
  storage: Pick<Storage, 'appFilenamesAmong'>, appId: string,
): Promise<(source: GrantSource) => boolean> {
  const { owner, name } = splitAppRef(appId);
  if (!owner) return s => sourceIsApp(s, appId);
  const bare = appDisplayName(name);
  const bareIs = (await findAppFilename(storage, { ownerName: localAccountName(owner) }, bare)).filename ?? htmlFilenameOf(bare);
  const app = name === bare ? bareIs : name;
  return s => sourceIsApp(s, `${owner}/${app}`) || (app === bareIs && sourceIsApp(s, `${owner}/${bare}`));
}

/** Whether one of the grant's sources is `under` (sourcesOfApp), alone or beside another. */
export function grantIsUnder(ent: MeteredEntitlement, under: (source: GrantSource) => boolean): boolean {
  return grantSourcesOf(ent).some(under);
}

/**
 * The sources after one more decision. The same app replaces its earlier decision. A decision with no app on
 * a right that has sources changes the newest one (the provider raises a ceiling); it is no source of its own.
 */
export function addSource(sources: readonly GrantSource[], next: GrantSource): GrantSource[] {
  const newest = sources.at(-1);
  if (!next.appId && newest) return [...sources.slice(0, -1), { ...newest, capCarriedUnits: next.capCarriedUnits, note: next.note }];
  return [...sources.filter(s => !(next.appId ? sourceIsApp(s, next.appId) : !s.appId)), next];
}

/** What the grant record says of its sources: the list, and the newest one in the fields readers know. */
export function sourceFields(sources: GrantSource[]): {
  appId: string | null; capCarriedUnits: number | null; note: string; reason: { appId: string; role: string } | null; sources: GrantSource[];
} {
  const newest = sources.at(-1);
  return {
    appId: newest?.appId ?? null,
    capCarriedUnits: newest?.capCarriedUnits ?? null,
    note: newest?.note ?? '',
    reason: newest?.appId && newest.role ? { appId: newest.appId, role: newest.role } : null,
    sources,
  };
}
