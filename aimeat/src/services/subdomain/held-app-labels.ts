/**
 * @file src/services/subdomain/held-app-labels.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The own address of an app that went away is held for that app's owner. A per-app
 *   label is an origin, and what the app's visitors left in their browsers (the app's saved data, the
 *   SDK's stored session) belongs to that origin. A package removal deleted the label's row, and the
 *   next app with the same file name, from any owner, got the label on its first publish or open
 *   (routes/subdomains.ts ensureAppSubdomain) and could read that storage (secaudit2026oct22,
 *   app-label-recycled-after-delete). Ordinary app deletion already kept the row.
 *
 *   Now a removal keeps the row and marks it held (`heldSince`). ensureAppSubdomain already gives a
 *   held label only to its own target, so the owner who publishes the same app again gets the label
 *   back, and the mark is cleared. The daily core job held-label-release:
 *   - clears the mark of a label whose app is there again, and marks a label whose app is gone (a row
 *     from before this change, or an app deleted another way), so the clock starts when it is first seen;
 *   - releases (deletes) a label held longer than apps.held_label_days (default 90; 0 holds it until
 *     the operator releases it);
 *   - keeps each owner to apps.held_labels_per_owner held labels (default 20; 0 is no limit),
 *     releasing the one held longest first, so deleting apps does not hoard addresses.
 *   The operator releases a held label at any time with the ordinary delete on the Subdomains page
 *   (DELETE /v1/admin/subdomains/:subdomain, MCP aimeat_app_manage subdomain_delete).
 *   A label an operator's redirect leads to is not released by age or by the owner's limit, and the
 *   redirect stays (services/subdomain/internal/app-redirects.ts).
 * @structure holdAppLabels(storage, ownerBare, filename, config?) · holdAppLabelsOfErasedAccount(storage, ownerBare, pseudonym)
 *   · sweepHeldAppLabels(storage, config, now?) · moveAppLabels(storage, fromRef, toRef) · ownAppLabels(storage, ref) · holdForwardsTo(storage, ownerBare, filename, config) · forwardAppLabels(storage, fromRef, toUrl, appHost)
 * @usage
 *   await holdAppLabels(storage, ownerName, filename, config);       // when an app goes away
 *   scheduler.registerCoreHandler('held-label-release', () => sweepHeldAppLabels(storage, config));
 * @version-history
 *   v1.5.1 — 2026-12-25 — A label is released only while it still carries the held mark that was read: an
 *     app published again during the sweep keeps its address (security review portion 60).
 *   v1.5.0 — 2026-12-22 — An operator's redirect to a deleted app stays a redirect and the operators are
 *     told; the app's label is kept while it leads there. An erased account's operator-chosen label
 *     becomes a publisher's label, as a transfer makes it (Jouni, 2026-12-22).
 *   v1.4.0 — 2026-12-22 — A redirect held with a deleted app, and a label moved to another owner, are
 *     publisher labels: an app runs on the node's own domain only where the operator chose that app of
 *     that owner (security review portion 30, coherence C2 and the transfer lead).
 *   v1.3.0 — 2026-12-16 — holdForwardsTo: a forward to an app that goes away becomes that app's held label.
 *   v1.3.0 — 2026-12-16 — forwardAppLabels: an app moved to another of its owner's apps leaves its own
 *     addresses as permanent forwards to the new one (services/app/move-ops.ts).
 *   v1.2.0 — 2026-12-08 — moveAppLabels: an app that moved to another owner keeps its labels, so its
 *     origin, and what its visitors keep in their browsers there, stay with it (services/app/transfer/).
 *   v1.1.1 — 2026-11-20 — holdAppLabelsOfErasedAccount leaves a label the operator chose (origin
 *     'operator') as the operator set it: that mapping is the operator's decision, and the operator
 *     releases or moves it on the Subdomains page (test/e2e-app-silent.ts holds a consent case on one).
 *   v1.1.0 — 2026-11-19 — holdAppLabelsOfErasedAccount: an erased account's labels are held for nobody,
 *     so the next holder of the released name does not get them back (services/owner/erasure.ts).
 *   v1.0.1 — 2026-10-25 — The mappings are read a page at a time (listSubdomainSitesPage), and whether
 *     an app is there is asked of storage here: a service does not import a route (check:deps).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22, app-label-recycled-after-delete).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, SubdomainSiteRecord } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { clearRedirectMarks, isOwnersForward, labelsKeptByRedirects, redirectsTo } from './internal/app-redirects.js';
import { markRedirectsEmpty } from './internal/redirect-empty-notice.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const PAGE = 500;

/** Every mapping, read a bounded page at a time (listSubdomainSitesPage). */
async function allSites(storage: Storage): Promise<SubdomainSiteRecord[]> {
  const out: SubdomainSiteRecord[] = [];
  for (let after: string | undefined; ;) {
    const page = await storage.listSubdomainSitesPage({ ...(after ? { after } : {}), limit: PAGE });
    out.push(...page);
    if (page.length < PAGE) return out;
    after = page[page.length - 1].subdomain;
  }
}

/** Whether the app an app target ("owner/filename") names is published here: the owner part as an
 *  account name, or as a full identity whose account part names it (the targets the label code writes). */
async function appIsThere(storage: Storage, target: string): Promise<boolean> {
  const slash = target.indexOf('/');
  if (slash <= 0 || slash === target.length - 1) return false;
  const owner = target.slice(0, slash);
  const filename = target.slice(slash + 1);
  if (await storage.getAppByOwnerName(owner, filename)) return true;
  const bare = localAccountName(owner);
  return bare !== owner && !!(await storage.getAppByOwnerName(bare, filename));
}

/** The owner part of an app target ("alice/notes.html" -> "alice"). */
const ownerOfTarget = (target: string): string => target.slice(0, Math.max(0, target.indexOf('/')));

type LimitConfig = Pick<AimeatConfig, 'appHeldLabelDays' | 'appHeldLabelsPerOwner' | 'appHost' | 'baseUrl'>;

/** Release one held label while it still carries the mark read here: an app that came back took it off. */
const release = async (storage: Storage, s: SubdomainSiteRecord): Promise<boolean> =>
  !!s.heldSince && storage.deleteSubdomainSite(s.subdomain, s.heldSince);

/**
 * Release the held labels past the per-owner limit among `held`, the one held longest first. The caller
 * leaves out the labels an operator's redirect leads to: they are not released, and the operator's
 * choice does not use up the owner's limit.
 */
async function releaseOverLimit(storage: Storage, config: LimitConfig, held: SubdomainSiteRecord[]): Promise<string[]> {
  const cap = config.appHeldLabelsPerOwner;
  if (!(Number.isInteger(cap) && cap > 0)) return [];
  const byOwner = new Map<string, SubdomainSiteRecord[]>();
  for (const s of held) {
    const owner = ownerOfTarget(s.target);
    byOwner.set(owner, [...(byOwner.get(owner) ?? []), s]);
  }
  const released: string[] = [];
  for (const rows of byOwner.values()) {
    if (rows.length <= cap) continue;
    rows.sort((a, b) => Date.parse(a.heldSince ?? '') - Date.parse(b.heldSince ?? '') || a.subdomain.localeCompare(b.subdomain));
    for (const s of rows.slice(0, rows.length - cap)) {
      if (await release(storage, s)) released.push(s.subdomain);
    }
  }
  return released;
}

/**
 * Mark the labels of an app that went away as held. With `config`, the owner's limit of held labels
 * applies at once; without it, the next daily sweep applies it. Returns the labels released by it.
 */
export async function holdAppLabels(storage: Storage, ownerBare: string, filename: string, config?: LimitConfig): Promise<string[]> {
  const target = `${ownerBare}/${filename}`;
  const now = new Date().toISOString();
  const sites = await allSites(storage);
  for (const s of sites) {
    if (s.kind !== 'app' || s.target !== target || s.heldSince) continue;
    await storage.updateSubdomainSite(s.subdomain, { heldSince: now });
    s.heldSince = now;
  }
  if (!config) return [];
  const kept = labelsKeptByRedirects(sites, config);
  const held = sites.filter(s => s.kind === 'app' && s.heldSince && ownerOfTarget(s.target) === ownerBare && !kept.has(s.subdomain));
  return releaseOverLimit(storage, config, held);
}

/**
 * The app `ownerBare/filename` goes away, and a forward a move made to one of its addresses
 * (forwardAppLabels) would point at an address the sweep below releases to anyone: the next app of
 * that name, from any owner, would receive the old app's visitors (change-prover, 2026-12-16). Each such
 * forward becomes a held label of the app that went, as its own labels are, so it serves no one, is
 * given back to this owner if the app is published again, and is released with them after
 * apps.held_label_days. An operator's redirect stays a redirect: it takes the time the app went, the
 * operators are told once, and the app's label is not released while it leads there
 * (services/subdomain/internal/app-redirects.ts; Jouni, 2026-12-22). Returns the labels held.
 */
export async function holdForwardsTo(storage: Storage, ownerBare: string, filename: string, config: AimeatConfig): Promise<string[]> {
  const target = `${ownerBare}/${filename}`;
  const sites = await allSites(storage);
  const leading = redirectsTo(sites, new Set(sites.filter(s => s.kind === 'app' && s.target === target).map(s => s.subdomain)), config);
  const now = new Date().toISOString();
  const held: string[] = [];
  for (const s of leading) {
    if (!isOwnersForward(s, ownerBare)) continue;
    // origin 'publisher', as the forward was: a republished app answers on its app address, never on
    // the node's own domain.
    await storage.updateSubdomainSite(s.subdomain, { kind: 'app', target, heldSince: now, updatedAt: now, origin: 'publisher' });
    held.push(s.subdomain);
  }
  await markRedirectsEmpty({ storage, config }, leading.filter(s => !isOwnersForward(s, ownerBare)), now);
  return held;
}

/**
 * An app moved to another owner (services/app/transfer/internal/steps.ts): every app label that served
 * `fromRef` serves `toRef`. The label, and so the origin, stays the same, and a held mark is kept as it
 * was. A label the operator chose is a publisher's label from now on: the operator let the earlier
 * owner's app run on the node's own domain, not the next owner's. `<label>.<apex>` answers with the
 * app's address, and the operator can let the app run there again on the Subdomains page (origin
 * 'operator'). Returns how many labels were changed.
 */
export async function moveAppLabels(storage: Storage, fromRef: string, toRef: string): Promise<number> {
  let n = 0;
  for (const s of await allSites(storage)) {
    if (s.kind !== 'app' || s.target !== fromRef) continue;
    await storage.updateSubdomainSite(s.subdomain, { target: toRef, updatedAt: new Date().toISOString(), origin: 'publisher' });
    n++;
  }
  return n;
}

/**
 * The held labels of an erased account's apps are held for nobody. Their target named the account by
 * its name, which is released for reuse, so the next holder of the name who published an app of the
 * same file name got the label back, and with it what the erased person's visitors kept in their
 * browsers on that origin. The target becomes `<pseudonym>/<filename>`: no account can be the
 * pseudonym (storage/erased-party.ts), so the label serves nobody, and the daily sweep releases it
 * after apps.held_label_days as it does every held label.
 *
 * A label the operator chose (origin 'operator') keeps its target and becomes a publisher's label, as a
 * transfer makes it (Jouni, 2026-12-22): the operator let the erased person's app run on the node's own
 * domain, not the app of whoever takes the name next. An app of that name and file answers at the
 * label's app address only, where a changed owner clears what the earlier visitors kept
 * (routes/origin-owner-cookie.ts). Returns how many labels were changed.
 */
export async function holdAppLabelsOfErasedAccount(storage: Storage, ownerBare: string, pseudonym: string): Promise<number> {
  const now = new Date().toISOString();
  const who = ownerBare.toLowerCase();
  let n = 0;
  for (const s of await allSites(storage)) {
    if (s.kind !== 'app') continue;
    const owner = ownerOfTarget(s.target);
    if (!owner || localAccountName(owner).toLowerCase() !== who) continue;
    await storage.updateSubdomainSite(s.subdomain, {
      heldSince: s.heldSince ?? now,
      ...(s.origin === 'operator' ? { origin: 'publisher' as const } : { target: `${pseudonym}${s.target.slice(owner.length)}` }),
    });
    n++;
  }
  return n;
}

/**
 * The daily sweep: the marks follow the apps, then age and the per-owner limit release labels. A label
 * an operator's redirect leads to stays, and that redirect's own mark and notice follow the app too, so
 * an app deleted another way than holdForwardsTo above is told the same.
 */
export async function sweepHeldAppLabels(storage: Storage, config: AimeatConfig, now: Date = new Date()): Promise<{ held: string[]; cleared: string[]; released: string[] }> {
  const held: string[] = [];
  const cleared: string[] = [];
  const released: string[] = [];
  const stillHeld: SubdomainSiteRecord[] = [];
  const nowIso = now.toISOString();
  const days = config.appHeldLabelDays;
  const cutoff = Number.isInteger(days) && days > 0 ? now.getTime() - days * DAY_MS : null;
  const sites = await allSites(storage);
  const kept = labelsKeptByRedirects(sites, config);
  for (const s of sites) {
    if (s.kind !== 'app') continue;
    const redirects = kept.get(s.subdomain) ?? [];
    if (await appIsThere(storage, s.target)) {
      if (s.heldSince) { await storage.updateSubdomainSite(s.subdomain, { heldSince: null }); cleared.push(s.subdomain); }
      await clearRedirectMarks(storage, redirects);
      continue;
    }
    // An operator-chosen label left by an account erased before 2026-12-22: nobody holds the name now, and
    // the next holder's app would run on the node's own domain (holdAppLabelsOfErasedAccount above).
    if (s.origin === 'operator' && !(await storage.getOwner(localAccountName(ownerOfTarget(s.target))))) {
      await storage.updateSubdomainSite(s.subdomain, { origin: 'publisher' });
    }
    if (redirects.length) {
      if (!s.heldSince) { await storage.updateSubdomainSite(s.subdomain, { heldSince: nowIso }); held.push(s.subdomain); }
      await markRedirectsEmpty({ storage, config }, redirects, nowIso);
      continue;
    }
    if (!s.heldSince) {
      await storage.updateSubdomainSite(s.subdomain, { heldSince: nowIso });
      held.push(s.subdomain);
      stillHeld.push({ ...s, heldSince: nowIso });
      continue;
    }
    if (cutoff !== null && Date.parse(s.heldSince) < cutoff) {
      if (await release(storage, s)) released.push(s.subdomain);
      continue;
    }
    stillHeld.push(s);
  }
  released.push(...await releaseOverLimit(storage, config, stillHeld));
  if (held.length || cleared.length || released.length) logger.info('[held-label-release] app addresses', { held: held.length, cleared: cleared.length, released });
  return { held, cleared, released };
}

/** The labels that serve the app `ref` ("owner/filename") as an app. */
export async function ownAppLabels(storage: Storage, ref: string): Promise<string[]> {
  return (await allSites(storage)).filter(s => s.kind === 'app' && s.target === ref).map(s => s.subdomain);
}

/**
 * The own addresses of the app `fromRef` ("owner/filename") become permanent forwards (301) to `toUrl`,
 * the address of the app that replaces it (services/app/move-ops.ts). No address is made: only the rows
 * that already serve the app change kind, so an app leaves at most the addresses it had. A forward
 * row is never held or released by the sweep above, which reads app rows only. A forward that pointed
 * at one of these addresses (an app moved here earlier) points at `toUrl` now, so no chain grows.
 * `appHost` is the apex the app addresses live under. Answers the labels that forward now.
 */
export async function forwardAppLabels(
  storage: Storage, fromRef: string, toUrl: string, appHost: string,
): Promise<{ forwarded: string[]; repointed: string[] }> {
  const sites = await allSites(storage);
  const own = sites.filter(s => s.kind === 'app' && s.target === fromRef);
  const hosts = new Set(own.map(s => `${s.subdomain}.${appHost}`.toLowerCase()));
  const now = new Date().toISOString();
  const forwarded: string[] = [];
  for (const s of own) {
    await storage.updateSubdomainSite(s.subdomain, { kind: 'redirect', target: toUrl, heldSince: null, updatedAt: now });
    forwarded.push(s.subdomain);
  }
  const repointed: string[] = [];
  for (const s of sites) {
    if (s.kind !== 'redirect') continue;
    // The hostname, without a port: a forward's URL may carry one (a development node's), a label never does.
    if (!URL.canParse(s.target) || !hosts.has(new URL(s.target).hostname.toLowerCase())) continue;
    await storage.updateSubdomainSite(s.subdomain, { target: toUrl, updatedAt: now });
    repointed.push(s.subdomain);
  }
  return { forwarded, repointed };
}
