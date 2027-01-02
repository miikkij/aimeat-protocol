/**
 * @file src/services/connections/delegation-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which author's app a delegation over a shared channel belongs to.
 *
 *   WHY (secaudit2026oct26 round 8c, delegated-publish/app-id-not-bound-to-caller). A delegation names
 *   its app by the label the channel owner typed, and an app sends that label when it publishes. A
 *   label that is only a file name (`app:funvids`) matched an app of that file name by ANY author, so
 *   another person could publish an app called funvids.html and post through the channel. The label
 *   itself cannot change: the app's own code carries it. So the node keeps, beside the delegation, the
 *   one app (`owner/filename`) it belongs to.
 *
 *   HOW A DELEGATION GETS ITS APP (the developer's decision, 2026-10-29):
 *     - a new delegation is bound when it is made: to the app its label names in full (`owner/file`),
 *       or to the channel owner's own app of that file name;
 *     - an older delegation with a bare file name binds itself to the channel owner's own app of that
 *       file name when its first use comes from that app (positive evidence), and the channel owner is
 *       told once;
 *     - when its first use comes from an app by another author, also when the channel owner holds an
 *       app of that name, the channel owner gets ONE question with Allow and Don't allow
 *       (services/permission/approval-standard.ts). Allow binds it to that author's app; Don't allow keeps that
 *       app out. Nothing is published while the question waits.
 *
 *   WHERE. One record per delegation, `connections.delegation-app.<delegation id>`, under
 *   `system@<node>`, which no owner-scoped principal can address: the node reads it to decide who may
 *   post on someone's channel, so nobody but this module writes it.
 * @structure DelegationApp · bareLabel · labelNamesAuthor · readDelegationApp · labelledAppOf · bindDelegationApp ·
 *   noteAsked · noteDeclined · ownAppOf · bindOnSave · delegationView · forgetRemovedDelegations ·
 *   renameAppInDelegations · endAppInDelegations · endEarlierAppInDelegations · appsInDelegations · tellBoundToOwnApp
 * @usage const bound = await readDelegationApp(storage, nodeId, delegation.id);
 * @version-history
 *   2027-01-02 — endAppInDelegations: an app that is gone leaves no channel to a later app of its name.
 *   2026-12-26 — renameAppInDelegations and labelledAppOf: an app that moves with its grants keeps the
 *     channel it was bound to, also by a label that names it in full (security review portion 76).
 *   2026-12-25 — forgetRemovedDelegations (security review portion 54), the bin included (change-prover).
 *   2026-11-20 — ownAppOf names the app by the shared rule: the label's exact file first, then `.html`
 *     (services/app-record/app-ref.ts); it added `.html` on its own, so an app whose file has no extension was missed.
 *   2026-11-10 — The binding notice opens the app it names, not the Notifications page it is listed on (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-10-29 — Initial (secaudit2026oct26 round 8c, delegated-publish/app-id-not-bound-to-caller).
 */
import type { Storage } from '../../storage/interface.js';
import type { DelegationRecord } from '../../models/connection-schemas.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { effectiveState, readPublishRequest } from '../publish-requests/store.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { htmlFilenameOf, isHtmlAppFile, resolveAppFilename } from '../app-record/app-ref.js';
import { equalAppId } from '../../utils/app-name-match.js';
import { namesSignedApp } from '../ai/app-id.js';

const SPEC = 'aimeat.delegation-app/v1';
const KEY_PREFIX = 'connections.delegation-app.';
const systemOf = (nodeId: string) => `system@${nodeId}`;

/** What the node keeps about one delegation's app. */
export interface DelegationApp {
  spec: typeof SPEC;
  delegation: string;
  /** The app it belongs to, `owner/filename`; null while it is not bound. */
  app: string | null;
  /** How it got bound: made bound, the channel owner's own app, or the channel owner's Allow. */
  how: 'created' | 'own-app' | 'owner-allowed' | null;
  boundAt: string | null;
  /** The questions the channel owner was asked, by the app asked about: the request id. */
  asked: Record<string, string>;
  /** The apps the channel owner did not allow. */
  declined: string[];
}

const empty = (delegation: string): DelegationApp =>
  ({ spec: SPEC, delegation, app: null, how: null, boundAt: null, asked: {}, declined: [] });

function parse(delegation: string) {
  return (v: unknown): DelegationApp => {
    const r = v as Partial<DelegationApp> | null | undefined;
    if (!r || r.spec !== SPEC) return empty(delegation);
    return {
      ...empty(delegation),
      app: typeof r.app === 'string' && r.app ? r.app : null,
      how: r.how ?? null,
      boundAt: typeof r.boundAt === 'string' ? r.boundAt : null,
      asked: r.asked && typeof r.asked === 'object' ? { ...r.asked } : {},
      declined: Array.isArray(r.declined) ? r.declined.filter((x): x is string => typeof x === 'string') : [],
    };
  };
}

/** The label without the `app:` or `eco:` a channel owner may have typed in front of it. */
export function bareLabel(label: string): string {
  return label.trim().replace(/^(app|eco):/i, '');
}

/** True when the label names its app in full (`owner/filename`), so the label itself binds it. */
export function labelNamesAuthor(label: string): boolean {
  return bareLabel(label).includes('/');
}

export async function readDelegationApp(storage: Storage, nodeId: string, delegationId: string): Promise<DelegationApp> {
  const rec = await storage.getMemory(systemOf(nodeId), `${KEY_PREFIX}${delegationId}`);
  return parse(delegationId)(rec?.value);
}

/**
 * The app a label in full (`owner/filename`) gives the delegation to: the one it names, or that app under
 * its new name when it moved to another owner with its grants. Null for a label that names no author.
 */
export async function labelledAppOf(storage: Storage, nodeId: string, d: Pick<DelegationRecord, 'id' | 'appId'>): Promise<string | null> {
  if (!labelNamesAuthor(d.appId)) return null;
  return (await readDelegationApp(storage, nodeId, d.id)).app ?? bareLabel(d.appId);
}

async function change(storage: Storage, nodeId: string, delegationId: string, fn: (cur: DelegationApp) => DelegationApp | typeof UNCHANGED): Promise<DelegationApp> {
  return updateRecord(storage, systemOf(nodeId), `${KEY_PREFIX}${delegationId}`, parse(delegationId), fn, { tag: 'delegation-app' });
}

/**
 * Bind the delegation to `app`. Answers the record as it stands: bound to `app`, or to another app it
 * was bound to before (a binding is never moved from here).
 */
export async function bindDelegationApp(
  storage: Storage, nodeId: string, delegationId: string, app: string, how: NonNullable<DelegationApp['how']>,
): Promise<DelegationApp> {
  return change(storage, nodeId, delegationId, cur => (cur.app
    ? UNCHANGED
    : { ...cur, app, how, boundAt: new Date().toISOString(), declined: cur.declined.filter(d => d !== app) }));
}

/**
 * An app moved to another owner with the grants people gave it: the delegations bound to it, and the
 * ones it is kept out of, name it by its new reference (services/app-rename/kept-permissions.ts). A
 * delegation whose label names the app in full gets a binding to the new reference, and the label stays,
 * because the app's page sends it (labelledAppOf reads the binding first). A question that waits is not
 * carried over: it named the former author, so the channel owner is asked again about the app as it is
 * now (publish-requests/apply-delegation-binding.ts ends the old one).
 */
export async function renameAppInDelegations(
  storage: Storage, nodeId: string, fromRef: string, toRef: string, remaining: readonly string[],
): Promise<void> {
  const formerOwner = fromRef.slice(0, fromRef.indexOf('/'));
  for (const d of await storage.listDelegations()) {
    const label = bareLabel(d.appId);
    if (!labelNamesAuthor(d.appId) || !namesSignedApp(label, fromRef)) continue;
    // A label can name an app without its `.html`: one that also names an app the former owner still has is that app's.
    if (!equalAppId(label, fromRef) && remaining.some(f => namesSignedApp(label, `${formerOwner}/${f}`))) continue;
    await bindDelegationApp(storage, nodeId, d.id, toRef, 'created');
  }
  const named = (app: string): string => (equalAppId(app, fromRef) ? toRef : app);
  for (const { key, value } of await storage.listMemory(systemOf(nodeId), { prefix: KEY_PREFIX })) {
    const id = key.slice(KEY_PREFIX.length);
    const names = (d: DelegationApp): boolean => [d.app ?? '', ...d.declined].some(app => equalAppId(app, fromRef));
    if (!names(parse(id)(value))) continue;
    await change(storage, nodeId, id, cur => {
      if (!names(cur)) return UNCHANGED;
      const app = cur.app && named(cur.app);
      return { ...cur, app, declined: [...new Set(cur.declined.map(named))].filter(d => d !== app) };
    });
  }
}

/**
 * The app is gone (services/app-rename/ended-permissions.ts), and a later app of its name must not publish on
 * a channel somebody gave this one. A delegation whose label names it in full goes, because the label is the
 * permission. One with a bare label is unbound, so the next app that uses it is the channel owner's own or
 * asks. `remaining`: the owner's other files; a label without `.html` that also names one of them stays.
 * `keepNo`: the channel's owner declined the app, and that stays, also a no the app has not met yet.
 */
export async function endAppInDelegations(storage: Storage, nodeId: string, appRef: string, remaining: readonly string[], keepNo = false): Promise<void> {
  const owner = appRef.slice(0, appRef.indexOf('/'));
  const delegations = await storage.listDelegations();
  for (const d of delegations) {
    const full = await labelledAppOf(storage, nodeId, d);
    if (!full || !namesSignedApp(full, appRef)) continue;
    // Only a label with its `.html` names one file. `alice/shop` is the label of a live alice/shop.html too.
    const oneFile = equalAppId(full, appRef) && isHtmlAppFile(full);
    if (!oneFile && remaining.some(f => namesSignedApp(full, `${owner}/${f}`))) continue;
    await storage.deleteDelegation(d.id);
  }
  await forgetRemovedDelegations(storage, nodeId);
  const isIt = (app: string): boolean => equalAppId(app, appRef);
  for (const { key, value } of await storage.listMemory(systemOf(nodeId), { prefix: KEY_PREFIX })) {
    const id = key.slice(KEY_PREFIX.length);
    const names = (d: DelegationApp): boolean => [d.app ?? '', ...(keepNo ? [] : d.declined), ...Object.keys(d.asked)].some(isIt);
    if (!names(parse(id)(value))) continue;
    const no = keepNo ? await declinedQuestions(storage, delegations.find(d => d.id === id), Object.entries(parse(id)(value).asked).filter(([a]) => isIt(a))) : [];
    await change(storage, nodeId, id, cur => (names(cur) ? {
      ...cur,
      ...(cur.app && isIt(cur.app) ? { app: null, how: null, boundAt: null } : {}),
      declined: keepNo ? [...new Set([...cur.declined, ...no])] : cur.declined.filter(a => !isIt(a)),
      asked: Object.fromEntries(Object.entries(cur.asked).filter(([a]) => !isIt(a))),
    } : UNCHANGED));
  }
}

/** The apps among `asked` whose question the channel's owner declined: it goes onto the record only when the app asks again. */
async function declinedQuestions(storage: Storage, d: DelegationRecord | undefined, asked: Array<[string, string]>): Promise<string[]> {
  const channel = d && asked.length ? await storage.getConnection(d.connectionId) : null;
  if (!channel) return [];
  const no: string[] = [];
  for (const [app, requestId] of asked) {
    const request = await readPublishRequest(storage, ownerGhiiOf(channel.principal), requestId);
    if (request && effectiveState(request) === 'declined') no.push(app);
  }
  return no;
}

/**
 * The account that had the name of this app's author was erased at `erasedAt`, and somebody else has the name and
 * such an app now: a channel given to the app before that was given to the erased person's. One that its owner
 * saved since stays, because nothing tells whom they meant.
 */
export async function endEarlierAppInDelegations(storage: Storage, nodeId: string, appRef: string, erasedAt: number): Promise<void> {
  for (const d of await storage.listDelegations()) {
    if (labelNamesAuthor(d.appId) && namesSignedApp(bareLabel(d.appId), appRef) && Date.parse(d.updatedAt) < erasedAt) await storage.deleteDelegation(d.id);
  }
  await forgetRemovedDelegations(storage, nodeId);
  const before = (d: DelegationApp): boolean => !!d.app && equalAppId(d.app, appRef) && Date.parse(d.boundAt ?? '') < erasedAt;
  for (const { key, value } of await storage.listMemory(systemOf(nodeId), { prefix: KEY_PREFIX })) {
    const id = key.slice(KEY_PREFIX.length);
    if (before(parse(id)(value))) await change(storage, nodeId, id, cur => (before(cur) ? { ...cur, app: null, how: null, boundAt: null } : UNCHANGED));
  }
}

/**
 * Every app a delegation is bound to, keeps out or asked about (`owner/filename`), and every one a label names in
 * full, with `typedAt`: the channel owner typed it, so the app may never have been there.
 */
export async function appsInDelegations(storage: Storage, nodeId: string): Promise<Array<{ app: string; typedAt?: string }>> {
  const apps: Array<{ app: string; typedAt?: string }> = (await storage.listDelegations())
    .filter(d => labelNamesAuthor(d.appId)).map(d => ({ app: bareLabel(d.appId), typedAt: d.createdAt }));
  for (const { key, value } of await storage.listMemory(systemOf(nodeId), { prefix: KEY_PREFIX })) {
    const d = parse(key.slice(KEY_PREFIX.length))(value);
    apps.push(...[...(d.app ? [d.app] : []), ...d.declined, ...Object.keys(d.asked)].map(app => ({ app })));
  }
  return apps;
}

/** Record the question asked about `app`. */
export async function noteAsked(storage: Storage, nodeId: string, delegationId: string, app: string, requestId: string): Promise<void> {
  await change(storage, nodeId, delegationId, cur => (cur.asked[app] === requestId ? UNCHANGED : { ...cur, asked: { ...cur.asked, [app]: requestId } }));
}

/** Record that the channel owner did not allow `app`. */
export async function noteDeclined(storage: Storage, nodeId: string, delegationId: string, app: string): Promise<void> {
  await change(storage, nodeId, delegationId, cur => (cur.declined.includes(app) ? UNCHANGED : { ...cur, declined: [...cur.declined, app] }));
}

/**
 * The channel owner's own app that a bare label names (`funvids` or `funvids.html`), as
 * `owner/filename`; null when they have none, or when the label names an author.
 */
export async function ownAppOf(storage: Storage, channelOwnerGhii: string, label: string): Promise<string | null> {
  const bare = bareLabel(label);
  // An `eco:` label names an ecosystem app by its global name, never a file of the channel owner's.
  if (!bare || bare.includes('/') || /^eco:/i.test(label.trim())) return null;
  // The channel owner's app the label names: exact file first, then `.html` (services/app-record/app-ref.ts).
  const filename = await resolveAppFilename(storage, { ownerGaii: channelOwnerGhii }, bare).then(f => f === bare ? htmlFilenameOf(bare) : f);
  const app = await storage.getApp(channelOwnerGhii, filename).catch((err: unknown) => {
    logger.warn('delegation app: the channel owner\'s app could not be read; the delegation stays as it is', { owner: channelOwnerGhii, filename, error: String(err) });
    return null;
  });
  return app ? `${localAccountName(channelOwnerGhii)}/${filename}` : null;
}

/**
 * A delegation just made or saved again binds to the app its label names: in full (the label itself
 * binds it), or the channel owner's own app of that file name. Otherwise it stays unbound, and the
 * first app by another author that uses it asks the channel owner.
 */
export async function bindOnSave(storage: Storage, nodeId: string, channelOwnerGhii: string, d: DelegationRecord): Promise<void> {
  const own = await ownAppOf(storage, channelOwnerGhii, d.appId);
  if (own) await bindDelegationApp(storage, nodeId, d.id, own, 'created');
}

/** The delegation as the channel owner reads it, with the app it belongs to (`owner/filename`, null while not bound). */
export async function delegationView(storage: Storage, nodeId: string, d: DelegationRecord): Promise<DelegationRecord & { bound_app: string | null }> {
  return { ...d, bound_app: await labelledAppOf(storage, nodeId, d) ?? (await readDelegationApp(storage, nodeId, d.id)).app };
}

/**
 * Remove what is kept beside delegations that are gone: a disconnect, an erased account and a deleted
 * agent take the delegation rows, and the record beside each goes here. The bindings are read by the
 * delegation's id, so a record left behind decides nothing; it still names a person's app. Never
 * throws: the boot step (agent-orphans.ts) runs it again.
 */
export async function forgetRemovedDelegations(storage: Storage, nodeId: string): Promise<number> {
  const gone: string[] = [];
  try {
    for (const { key } of await storage.listMemory(systemOf(nodeId), { prefix: KEY_PREFIX })) {
      if (await storage.getDelegation(key.slice(KEY_PREFIX.length))) continue;
      if (await storage.deleteMemory(systemOf(nodeId), key)) gone.push(key);
    }
    // Out of the bin too: the record names a person's app, and an erased account keeps nothing readable.
    if (gone.length) await storage.purgeBinnedMemory(systemOf(nodeId), gone);
  } catch (err) {
    logger.warn('delegation app: the records of removed delegations stay until the next boot', { error: String(err) });
  }
  return gone.length;
}

/** Tell the channel owner, once, that an older delegation now takes only their own app. Never throws. */
export async function tellBoundToOwnApp(
  storage: Storage, channelOwnerGhii: string, d: { label: string; action: string; app: string },
): Promise<void> {
  const owner = d.app.slice(0, d.app.indexOf('/'));
  const file = d.app.slice(d.app.indexOf('/') + 1);
  try {
    await notify(storage, channelOwnerGhii, {
      type: 'delegation_bound',
      title: `Only your own app ${file} may now publish as "${d.label}" on your channel`,
      body: `You let the app "${d.label}" publish "${d.action}" on your channel and named it only by its file name, so an app of the same name by someone else could have used the permission. From now on only your own app ${file} may use it. Its users publish through it as before.`,
      // The app the notice names. `?tab=notifications` was the page the notice is listed on, and no
      // page lists a social channel's delegations (the Email page lists a mailbox's only).
      link: `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(file)}?mode=inline`,
      i18n: { key: 'delegation_bound', vars: { label: d.label, action: d.action, app: file } },
    });
    emitChange('notifications', channelOwnerGhii);
  } catch (err) {
    logger.warn('delegation app: the channel owner could not be told about the binding; it stands', { owner: channelOwnerGhii, error: String(err) });
  }
}
