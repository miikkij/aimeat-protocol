/**
 * @file packages.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description API service layer for the AIMEAT packages, instances, and templates system.
 *   Provides functions for CRUD operations on packages, package versions, instances
 *   (install/update/remove), and template gallery listings including reviews and discussions.
 * @structure
 *   - Packages: listPackages, getPackage, getPackageVersions, createPackage, createVersion, updatePackage, archiveVersion
 *   - Instances: listInstances, getInstance, getInstanceStatus, installPackage, checkUpdate, getMigrationPrompt, applyMigration, removeInstance
 *   - Templates: listTemplates, getTemplate, createTemplate, updateTemplate, deleteTemplate, addReview, getReviews, addDiscussion, getDiscussions, toggleFeatured
 *   - ZIP Import/Export: exportPackageZip, importPackageZip
 *   - Template Proposals: proposeAsTemplate
 * @usage
 *   import * as pkgService from '/js/services/packages.js';
 *   const res = await pkgService.listPackages({ status: 'published' });
 * @version-history
 *   v1.8.0 — 2026-12-25 — finishCheckout: the return from the card page has one answer for the join page, Get
 *     apps and the Packages page, with withoutCardReturn, leaveCardReturn and settleCardReturn beside it
 *     (security review portion 56).
 *   v1.7.1 — 2026-12-22 — A refused import is said in the reader's language where its code has words.
 *   v1.7.0 — 2026-10-31 — setPrice, getSales, refundSale, listPurchases, and the checkout calls Buy
 *     makes (openCheckout, cardPage, completeCheckout): a package its author sells to accounts.
 *   v1.6.0 — 2026-10-16 — listFederationTemplates removed: it called the peer-signed GET, which an owner
 *     session cannot open; the page reads the stored listings from GET /v1/packages/tab (QA audit F1-04).
 *   v1.5.0 — 2026-09-30 — refreshFromSources: the page's update check asks the package's source first.
 *   v1.4.0 — 2026-09-30 — setInstance: PATCH /v1/instances/:id (label, auto_update) for the page's switch.
 *   v1.0.0 — 2026-03-15 — initial implementation (Phase 6)
 *   v1.1.0 — 2026-03-20 — add exportPackageZip, importPackageZip, proposeAsTemplate
 *   v1.2.0 — 2026-03-20 — add syncFederationTemplates, listFederationTemplates
 *   v1.2.1 — 2026-06-19 — JSDoc type annotations for frontend type-checking
 *   v1.3.0 — 2026-09-05 — composePackage, setPackageStatus, updateInstance, upstreamCheck,
 *     pullPackage. updateInstance is the one to reach for rather than applyMigration with every
 *     component set to `replace`: it leaves what the owner edited alone and says which those were.
 */
import { apiGet, apiPost, apiPut, apiPatch, apiDelete } from '/js/api.js';
import { authHeaders } from '/js/services/auth.js';
import { refusalCode, refusalMessage } from '/js/refusal-words.js';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';

// ── Packages ──
export const listPackages = (params) => apiGet('/v1/packages' + buildQuery(params));
export const getPackage = (groupId) => apiGet(`/v1/packages/${enc(groupId)}`);
export const getPackageVersions = (groupId) => apiGet(`/v1/packages/${enc(groupId)}/versions`);
export const createPackage = (data) => apiPost('/v1/packages', data);
/** Build a package out of apps the owner already published. `data` is { name, apps: [filename], … }. */
export const composePackage = (data) => apiPost('/v1/packages/compose', data);
/** Publish, unpublish or archive. Omit `version` and the newest one is meant. */
export const setPackageStatus = (groupId, data) => apiPatch(`/v1/packages/${enc(groupId)}/status`, data);
/** Is there a newer version where this was pulled from? Reads a signed statement; writes nothing. */
export const upstreamCheck = (groupId) => apiGet(`/v1/packages/${enc(groupId)}/upstream-check`);
export const createVersion = (groupId, data) => apiPost(`/v1/packages/${enc(groupId)}/versions`, data);
export const updatePackage = (groupId, data) => apiPatch(`/v1/packages/${enc(groupId)}`, data);
export const archiveVersion = (groupId, version) => apiDelete(`/v1/packages/${enc(groupId)}/versions/${enc(version)}`);
export const archivePackageGroup = (groupId) => apiDelete(`/v1/packages/${enc(groupId)}`);

// ── A package its author sells to accounts of this node ──
/** The author's price: { price: { amount, currency } | null, state?, preview? } (PUT /v1/packages/:group/price). */
export const setPrice = (groupId, data) => apiPut(`/v1/packages/${enc(groupId)}/price`, data);
/** The author's sales of it, with the totals. */
export const getSales = (groupId) => apiGet(`/v1/packages/${enc(groupId)}/sales`);
/** The author refunds one purchase on the rail that collected it. */
export const refundSale = (groupId, order) => apiPost(`/v1/packages/${enc(groupId)}/sales/${enc(order)}/refund`, {});
/** The caller's own purchases. */
export const listPurchases = () => apiGet('/v1/package-purchases');
/** Open a checkout: `{ items: [line], currency }`, the line from the listing's `buy`. */
export const openCheckout = (data) => apiPost('/v1/commerce/checkout-sessions', data);
/** Stripe's own card page for the checkout, on the seller's account; the person comes back to `returnUrl`. */
export const cardPage = (id, returnUrl) => apiPost(`/v1/commerce/checkout-sessions/${enc(id)}/card`, { return_url: returnUrl });
/** Complete a checkout with `{ handler, instrument }`. */
export const completeCheckout = (id, payment) => apiPost(`/v1/commerce/checkout-sessions/${enc(id)}/complete`, { payment });

// ── The page Stripe's card page returned to (the same rule as the libraries' _core/card-return.js) ──
/** An address without what the card page added to it. */
export function withoutCardReturn(href) {
  const u = new URL(href);
  for (const k of ['aimeat_checkout', 'stripe_session', 'cancelled']) u.searchParams.delete(k);
  return u.toString();
}

/** Take the card page's parameters out of this page's address. */
export const leaveCardReturn = () => window.history.replaceState(window.history.state, '', withoutCardReturn(window.location.href));

/**
 * Run the completion of one card payment, and clean the address when the node has answered it. No
 * connection, or nobody signed in, is no answer: the address stays, and the page tries again when it opens.
 */
export async function settleCardReturn(run) {
  try {
    const done = await run();
    leaveCardReturn();
    return done;
  } catch (e) {
    if (e?.status && e.status !== 401) leaveCardReturn();
    throw e;
  }
}

/** Why a checkout that is not open bought nothing, in the reader's language where the node said what became of the payment. */
function endedCheckout(refusal, session) {
  const returned = Object.values(session?.returnedPayments ?? {});
  const known = returned.every((p) => p.outcome === 'refunded');
  const words = !known ? '' : t(returned.length ? 'checkoutReturn.refunded' : 'checkoutReturn.ended');
  const err = new Error(words || refusal?.response?.error?.message || refusal?.message);
  err.status = refusal?.status;
  return err;
}

const finishing = new Map();

/**
 * Complete the checkout the person paid on the card page: `{ state: 'completed' | 'completing', session }`.
 * The node completes the same checkout from Stripe's own notice, often first, and the page is then told
 * that it is not open: the checkout itself says whether it was completed, is being completed now, or was
 * cancelled or lapsed, and only the last one throws.
 */
export function finishCheckout(id, stripeSession) {
  const now = finishing.get(id);
  if (now) return now;
  const run = settleCardReturn(async () => {
    try {
      const done = await completeCheckout(id, { handler: 'com.stripe.checkout', instrument: stripeSession });
      return { state: 'completed', session: done?.data?.session };
    } catch (e) {
      if (refusalCode(e) !== 'SESSION_NOT_OPEN') throw e;
      let session;
      try {
        session = (await apiGet(`/v1/commerce/checkout-sessions/${enc(id)}`))?.data?.session;
      } catch (err) {
        swallowed('packages: the checkout after its completion', err);
        throw e;
      }
      if (session?.status === 'completed' || session?.status === 'completing') return { state: session.status, session };
      throw endedCheckout(e, session);
    }
  }).finally(() => finishing.delete(id));
  finishing.set(id, run);
  return run;
}

// ── Instances ──
export const listInstances = (params) => apiGet('/v1/instances' + buildQuery(params));
export const getInstance = (id) => apiGet(`/v1/instances/${enc(id)}`);
export const getInstanceStatus = (id) => apiGet(`/v1/instances/${enc(id)}/status`);
export const installPackage = (groupId, data) => apiPost(`/v1/packages/${enc(groupId)}/install`, data);
export const checkUpdate = (id) => apiGet(`/v1/instances/${enc(id)}/check-update`);
export const getMigrationPrompt = (id, data) => apiPost(`/v1/instances/${enc(id)}/migration-prompt`, data);
export const applyMigration = (id, data) => apiPost(`/v1/instances/${enc(id)}/apply-migration`, data);
/**
 * Move a whole installed package onto its latest version in one act.
 *
 * Use this rather than mapping every component to `replace` yourself: a part the owner has edited
 * comes back in `needsYou` untouched, which the hand-rolled version could not tell.
 */
export const updateInstance = (id, data) => apiPost(`/v1/instances/${enc(id)}/update`, data ?? {});
/** Bring the owner's installs up to what their sources serve now (POST /v1/instances/check-updates): pulls newer versions, updates copies with auto_update on, lists the rest. */
export const refreshFromSources = () => apiPost('/v1/instances/check-updates', {});
/** Change one installed copy: its label, or whether the daily check updates it by itself (auto_update). */
export const setInstance = (id, data) => apiPatch(`/v1/instances/${enc(id)}`, data);
export const removeInstance = (id, removeComponents) => apiDelete(`/v1/instances/${enc(id)}` + buildQuery({ removeComponents }));
// A set install: a package that made a shared place and a workspace (GET /v1/packages/tab `sets`).
export const removeSetInstall = (setId) => apiDelete(`/v1/set-installs/${enc(setId)}`);
export const clearSetExamples = (setId) => apiPost(`/v1/set-installs/${enc(setId)}/clear-examples`, {});

// ── Templates ──
export const listTemplates = (params) => apiGet('/v1/templates' + buildQuery(params));
export const getTemplate = (id) => apiGet(`/v1/templates/${enc(id)}`);
export const createTemplate = (data) => apiPost('/v1/templates', data);
export const updateTemplate = (id, data) => apiPatch(`/v1/templates/${enc(id)}`, data);
export const deleteTemplate = (id) => apiDelete(`/v1/templates/${enc(id)}`);
export const addReview = (id, data) => apiPost(`/v1/templates/${enc(id)}/review`, data);
export const getReviews = (id, params) => apiGet(`/v1/templates/${enc(id)}/reviews` + buildQuery(params));
export const addDiscussion = (id, data) => apiPost(`/v1/templates/${enc(id)}/discussion`, data);
export const getDiscussions = (id, params) => apiGet(`/v1/templates/${enc(id)}/discussions` + buildQuery(params));
export const toggleFeatured = (id, featured) => apiPatch(`/v1/templates/${enc(id)}/featured`, { featured });

// ── ZIP Import/Export ──
export async function exportPackageZip(groupId) {
  const headers = /** @type {Record<string,string>} */ ({ ...authHeaders() });
  const res = await fetch(`/v1/packages/${enc(groupId)}/export`, { headers });
  if (!res.ok) throw new Error(`Export failed: ${res.status}`);
  return res.blob();
}

export async function importPackageZip(file) {
  const formData = new FormData();
  formData.append('file', file);
  const headers = /** @type {Record<string,string>} */ ({ ...authHeaders() });
  const res = await fetch('/v1/packages/import', {
    method: 'POST',
    headers,
    body: formData,
  });
  if (!res.ok) {
    // eslint-disable-next-line aimeat/no-silent-catch -- the body is read only to enrich an error already being reported
    const body = await res.json().catch(() => ({}));
    throw new Error(refusalMessage(body, `Import failed: ${res.status}`));
  }
  return res.json();
}

// ── Template Proposals ──
export const proposeAsTemplate = (groupId) => apiPost(`/v1/packages/${enc(groupId)}/propose`, {});

// ── Federation Templates ──
// The stored listings come with GET /v1/packages/tab (`remote`); the peer-facing GET
// /v1/federation/templates needs a peer signature, so a browser session cannot read it.
export const syncFederationTemplates = () => apiPost('/v1/federation/templates/sync', {});
/** Bring a package in from another node. `data` is { group_id, node_id } or { group_id, source_url, trust }. */
export const pullPackage = (data) => apiPost('/v1/federation/packages/pull', data);

// ── Helpers ──
const enc = (s) => encodeURIComponent(s);
function buildQuery(params) {
  if (!params) return '';
  const qs = Object.entries(params)
    .filter(([, v]) => v != null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return qs ? `?${qs}` : '';
}
