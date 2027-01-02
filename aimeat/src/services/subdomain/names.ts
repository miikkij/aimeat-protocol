/**
 * @file src/services/subdomain/names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a subdomain label may be, and the per-app label an app gets the first time it is
 *   opened. Moved unchanged out of routes/subdomains.ts (codebase analysis 2026-11-03, item D-d): four
 *   services imported these names from that route, and app-publish.ts imported ensureAppSubdomain from
 *   it, which closed a 14-file run-time import cycle through the route and the app publishing
 *   services. The route serves the labels; this file decides them.
 * @structure RESERVED_SUBDOMAINS, SUBDOMAIN_RE — validation primitives;
 *            DRAFT_LABEL_SUFFIX, draftBaseLabel — an app's draft origin label;
 *            ensureAppSubdomain — the app's own label, created on first use.
 * @usage import { ensureAppSubdomain, SUBDOMAIN_RE } from './names.js';
 * @version-history
 *   v1.1.4 — 2027-01-02 — ensureAppSubdomain reads the app's own labels and asks for one candidate at a time; it
 *     read every label of the node each time an app's address was needed. The answers are the same.
 *   v1.1.3 — 2026-12-26 — A released label that another app took meanwhile is not answered as the first app's
 *     address (security review portion 60).
 *   v1.1.2 — 2026-12-25 — A held label the sweep released while its app came back is not answered as the
 *     app's address: the app gets a label that exists (security review portion 60).
 *   v1.1.1 — 2026-12-22 — An app published again takes the mark off the operator's redirects that lead to
 *     it (./app-redirects.ts).
 *   v1.1.0 — 2026-12-22 — Security review portion 30: an app whose every candidate label is taken gets one
 *     with a random tail (F-5f8a57e5fb), and a punycode label that reads as a node name is not assigned
 *     (F-3543b5f2eb).
 *   v1.0.0 — 2026-11-04 — Moved unchanged from routes/subdomains.ts, where the history of these
 *     names stays (codebase analysis 2026-11-03, item D-d).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { randomBytes } from 'node:crypto';
import { isNodeApexLabel, looksLikeNodeName } from './node-labels.js';
import { autoLabelCandidates } from './site-origin.js';
import { clearRedirectMarks, redirectsTo } from './internal/app-redirects.js';
import { trimEndOf } from '../../utils/trim-end.js';

/** Subdomains that can never be mapped (infrastructure / future use). */
export const RESERVED_SUBDOMAINS = new Set([
  'www', 'mail', 'api', 'admin', 'static', 'cdn',
  'portal', 'app', 'apps', 'docs', 'status', 'mcp',
  'portfolio',
  // The company family's own parent label: an apex subdomain named "co" would shadow
  // the whole {slug}.co.<apex> family.
  'co',
]);

/** Valid subdomain label: lowercase alphanumeric + hyphens, 2–63 chars, no edge hyphens. */
export const SUBDOMAIN_RE = /^[a-z0-9][a-z0-9-]{0,61}[a-z0-9]$/;

/**
 * An app's UNPUBLISHED draft has an origin of its own, `<sub>--draft.<appHost>`, next to the app's
 * `<sub>.<appHost>`. The draft's code may be somebody else's (a builder, a fork's author, an AI) and
 * the owner has not published it, so it must not run where the published app's sign-in answers
 * silently: on the app's own origin it reached the silent grant with no page between (secaudit
 * 2026-10 follow-up, A2). A label with this suffix is never an app's own address.
 */
export const DRAFT_LABEL_SUFFIX = '--draft';

/** The app label a draft label belongs to, or null when the label is not a draft's. */
export function draftBaseLabel(label: string): string | null {
  if (!label.endsWith(DRAFT_LABEL_SUFFIX)) return null;
  const base = label.slice(0, -DRAFT_LABEL_SUFFIX.length);
  return SUBDOMAIN_RE.test(base) ? base : null;
}

/**
 * Ensure an app has a per-app subdomain (creating one if needed) and return its label. This makes
 * the per-app origin — and therefore seamless SSO — work WITHOUT the operator assigning subdomains
 * by hand: the first time an app is opened it auto-gets a `<sub>.apps.<domain>` from its filename
 * (collision-handled), so existing apps migrate transparently. Returns null when the app origin is
 * not configured or the operator turned the app's label off. Idempotent + race-safe.
 */
export async function ensureAppSubdomain(storage: Storage, config: AimeatConfig, ownerBare: string, filename: string): Promise<string | null> {
  if (!config.appHost) return null;
  const target = `${ownerBare}/${filename}`;
  // A mapping the operator turned OFF is an answer, not an absence. Matching only enabled rows
  // meant the next open of that app minted a SECOND label for the same target (`notes-2`), so
  // "off" was worked around by the node itself within minutes and the operator never saw why.
  // A disabled mapping now means this app has no address of its own, and the callers fall back
  // to the shared path form, which serves the same app.
  const appLabels = async () => (await storage.listSubdomainSitesByTarget(target)).filter(s => s.kind === 'app');
  let forTarget = await appLabels();
  // A label held since its app went away (services/subdomain/held-app-labels.ts) is this target's own: the
  // owner published the same app again, so it is no longer held.
  // An operator's redirect that leads to it leads to an app again (./app-redirects.ts).
  const back = forTarget.filter(s => s.heldSince);
  // A label the sweep released since the read above is no longer there; it is free, and made again below. One
  // that another app took after the release is that app's, and the lookup below finds it taken.
  const released = new Set<string>();
  for (const s of back) {
    const now = await storage.updateSubdomainSite(s.subdomain, { heldSince: null });
    if (now?.kind !== 'app' || now.target !== target) released.add(s.subdomain);
  }
  forTarget = forTarget.filter(s => !released.has(s.subdomain));
  // Every redirect is read here, and only here: which label one leads to is in its address, not in a column.
  // This runs once, when an app comes back.
  if (back.length) await clearRedirectMarks(storage, redirectsTo(await storage.listSubdomainSites(), new Set(back.map(s => s.subdomain)), config));
  // A forward held with the app when it was deleted (holdForwardsTo there) is one more address of the
  // app, never its own: the app keeps the origin its visitors' storage is on.
  const live = forTarget.filter(s => s.enabled);
  const own = live.find(s => !(s.origin === 'publisher' && s.createdBy !== `${ownerBare}@${config.nodeId}`)) ?? live[0];
  if (own) return own.subdomain;
  if (forTarget.length > 0) return null;

  const taken = new Set<string>();
  // A node name (login, account, pay...) is never an app's label, nor is a punycode one that a person
  // reads as a node name (services/subdomain/node-labels.ts).
  const free = async (n: string) => SUBDOMAIN_RE.test(n) && !RESERVED_SUBDOMAINS.has(n) && !isNodeApexLabel(n, config)
    && !looksLikeNodeName(n, config, RESERVED_SUBDOMAINS) && !taken.has(n) && draftBaseLabel(n) === null
    && !await storage.getSubdomainSite(n);
  const firstFree = async (names: string[]): Promise<string | null> => {
    for (const n of names) if (await free(n)) return n;
    return null;
  };
  const candidates = autoLabelCandidates(ownerBare, filename);
  // Another account's apps may hold every candidate. The app then gets a label with a random tail, because
  // without one it is served on the address it shares with other apps (routes/subdomains.ts).
  const withTail = () => `${trimEndOf(candidates[1].slice(0, 50), '-')}-${randomBytes(4).toString('hex')}`;

  for (let i = 0; i < 3; i++) {
    const name = await firstFree([...candidates, withTail()]);
    if (!name) return null;
    const now = new Date().toISOString();
    try {
      // origin 'publisher': this label is served only on the app origin (services/subdomain/site-origin.ts).
      await storage.createSubdomainSite({ subdomain: name, kind: 'app', target, enabled: true, createdBy: `${ownerBare}@${config.nodeId}`, createdAt: now, updatedAt: now, origin: 'publisher' });
      return name;
    } catch {
      // Race: a concurrent request created the mapping — re-resolve, on the same terms as above.
      const after = (await appLabels()).find(s => s.enabled);
      if (after) return after.subdomain;
      // Another app took the label meanwhile: the next free one.
      taken.add(name);
    }
  }
  return null;
}
