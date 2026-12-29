/**
 * @file js/services/dataproducts.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser's calls for data products, the packages they build, the outside parties a
 *   package is shared with and the sale on EXCHANGE (plan doc-mvwxcas3dom3, D1, D3, D5, D9). Each one
 *   is one REST call to the route the MCP tools aimeat_dataproduct, aimeat_party and
 *   aimeat_datapackage_* call too, so the page decides nothing the node does not decide. Errors throw
 *   with the node's code and message (js/api.js).
 *
 *   sendShareLink is the one call site of the e-mailed share link: it asks the node to mail the share's
 *   one-time link, and says when the node sends no mail, so no link is ever claimed as sent.
 * @structure listProducts · getProduct · defineProduct · confirmHistoryPersonal · previewDraft · describeDraft · runProduct · deleteProduct ·
 *   getPackage · rowsAddress · searchRows · listVersions · listPackages · sharedData · withdrawPackage · sellPackage · listParties · getParty ·
 *   shareWithParty · revokeShare · createPartyKey · deletePartyKey · stopParty · resumeParty ·
 *   deleteParty · partyReads · createParty · sendShareLink · listSourceChoices
 * @usage import * as dp from '/js/services/dataproducts.js';
 * @version-history
 *   v1.6.0 — 2026-12-29 — confirmHistoryPersonal: the definition as it was read, with the owner's confirmation.
 *   v1.5.0 — 2026-12-23 — rowsAddress and searchRows: a table's rows by period, conditions and order.
 *   v1.4.0 — 2026-12-22 — runProduct takes `acceptShapeChange`.
 *   v1.3.0 — 2026-11-02 — sharedData: the owner's "Data you share" (WP11).
 *   v1.2.0 — 2026-11-01 — sendShareLink sends the one-time link (POST /v1/parties/{party}/invite) in the
 *     page's language (WP9b).
 *   v1.1.0 — 2026-11-01 — describeDraft (the AI's description draft); shareWithParty takes `recipient`
 *     for a person on another AIMEAT node (WP9c).
 *   v1.0.0 — 2026-11-01 — Initial (WP9a: the owner's screens for data products, shares and parties).
 */
import { apiGet, apiPost, apiPut, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { getLocale } from '/js/i18n.js';

const enc = encodeURIComponent;
const data = (r) => r?.data ?? null;

/* ── Data products ─────────────────────────────────────────────────────────────────────────── */

/** `{ products, total, data_intermediation }`: each product with its package, freshness, shares and reads. */
export async function listProducts() { return data(await apiGet('/v1/dataproducts')); }
/** `{ definition, schedule, package }`. */
export async function getProduct(name) { return data(await apiGet(`/v1/dataproducts/${enc(name)}`)); }
/** Store a definition (PUT replaces one of the same name). */
export async function defineProduct(name, body) { return data(await apiPut(`/v1/dataproducts/${enc(name)}`, body)); }
/** The fields of a definition that PUT takes back (DataProductBodySchema); the rest of the answer is the node's own. */
const DEFINED = ['title', 'description', 'keywords', 'license', 'attribution', 'i18n', 'sources', 'combine', 'columns', 'filter', 'aggregate', 'schedule', 'retention', 'content', 'history', 'visibility'];
/** Store the definition as it was read, with the owner's word that its history may keep the personal columns. */
export async function confirmHistoryPersonal(name, def) {
  const body = Object.fromEntries(DEFINED.filter((f) => def[f] !== undefined).map((f) => [f, def[f]]));
  return defineProduct(name, { ...body, ...(def.confirmPersonalPublic ? { confirm_personal_public: true } : {}), history: { ...def.history, confirm_personal: true } });
}
/** Build a draft that is not stored: rows, schema, validation and the ODPS sheet. */
export async function previewDraft(name, body) { return data(await apiPost(`/v1/dataproducts/${enc(name)}/preview`, body)); }
/** A description draft by the owner's own AI: `{ description, lang, provenance }`; a refusal names `details.reason`. */
export async function describeDraft(name, body) { return data(await apiPost(`/v1/dataproducts/${enc(name)}/describe`, body)); }
/**
 * Build and publish one version of a stored definition. A version that would change the columns its
 * readers rely on is refused (SHAPE_CHANGED) unless `acceptShapeChange` says the person agreed.
 */
export async function runProduct(name, { acceptShapeChange = false } = {}) {
  return data(await apiPost(`/v1/dataproducts/${enc(name)}/run`, acceptShapeChange ? { accept_shape_change: true } : {}));
}
export async function deleteProduct(name) { return data(await apiDelete(`/v1/dataproducts/${enc(name)}`)); }

/* ── The packages a product builds ─────────────────────────────────────────────────────────── */

/** `{ descriptor, freshness, latest, descriptor_url, odps_url }` of the newest version. */
export async function getPackage(owner, name) { return data(await apiGet(`/v1/datapackages/${enc(owner)}/${enc(name)}`)); }
/** The address of a search of one table (`from`, `to`, `filter`, `orderby`, `limit`); an empty option is left out. */
export function rowsAddress(owner, name, table, search = {}) {
  const q = Object.entries(search).filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => `${k}=${enc(v)}`).join('&');
  return `/v1/datapackages/${enc(owner)}/${enc(name)}/rows/${enc(table)}${q ? `?${q}` : ''}`;
}
/** `{ rows, total, schema }`: the first `limit` rows of a search address; `total` counts every row that passes. */
export async function searchRows(address, limit) { return data(await apiGet(`${address}${address.includes('?') ? '&' : '?'}limit=${limit}`)); }
/** `{ versions: [{ contentHash, at, current, changes, rowCount, in_use }], retention_policy }`. */
export async function listVersions(owner, name) { return data(await apiGet(`/v1/datapackages/${enc(owner)}/${enc(name)}/versions`)); }
export async function listPackages() { return data(await apiGet('/v1/datapackages')); }
/**
 * What the account shares as data, and who reads it (GET /v1/datapackages/shared, the view
 * aimeat_dataproduct "shared" answers): `{ packages, counts, people, readers, reads_30d }`.
 */
export async function sharedData() { return data(await apiGet('/v1/datapackages/shared')); }
/** Withdraw a package: every read answers 410, its shares end, it leaves the catalogue. */
export async function withdrawPackage(owner, name) { return data(await apiDelete(`/v1/datapackages/${enc(owner)}/${enc(name)}`)); }
/** Sell a package on EXCHANGE: `{ exchange, model, prices_money, toll_morsels, usage_terms }`. */
export async function sellPackage(owner, name, terms) { return data(await apiPut(`/v1/datapackages/${enc(owner)}/${enc(name)}/exchange`, terms)); }

/* ── Outside parties and named shares ──────────────────────────────────────────────────────── */

/** `{ parties, total, share_max_days, dataspace }`. */
export async function listParties() { return data(await apiGet('/v1/parties')); }
export async function getParty(name) { return data(await apiGet(`/v1/parties/${enc(name)}`)); }
export async function createParty(body) { return data(await apiPost('/v1/parties', body)); }
/** Share one package with a party in one call: `{ party, share, connection, key_note, say }`. */
export async function shareWithParty(body) { return data(await apiPost('/v1/parties/share', body)); }
/** End a named share: the next read is refused. */
export async function revokeShare(consentId) { return data(await apiDelete(`/v1/consent/${enc(consentId)}`)); }
export async function createPartyKey(name) { return data(await apiPost(`/v1/parties/${enc(name)}/keys`, {})); }
export async function deletePartyKey(name, keyId) { return data(await apiDelete(`/v1/parties/${enc(name)}/keys/${enc(keyId)}`)); }
export async function stopParty(name) { return data(await apiPost(`/v1/parties/${enc(name)}/stop`, {})); }
export async function resumeParty(name) { return data(await apiPost(`/v1/parties/${enc(name)}/resume`, {})); }
export async function deleteParty(name) { return data(await apiDelete(`/v1/parties/${enc(name)}`)); }
/** `{ reads: [{ at, what, rows, verdict, code }] }`, newest first. */
export async function partyReads(name, limit = 20) { return data(await apiGet(`/v1/parties/${enc(name)}/reads?limit=${limit}`)); }

/**
 * Mail the share's one-time link to the recipient: POST /v1/parties/{party}/invite, the call aimeat_party
 * "send_link" makes, in the page's language. Answers `{ sent, to, link, expires_at }`; `sent` is false
 * when this server sends no mail, and the page then shows the link for the owner to pass on. A refusal
 * answers `{ sent: false, error }`, never throws, because the share itself was made. This is the only
 * place a share link is sent from.
 * @param {{ share: object, party: object }} shared what POST /v1/parties/share answered
 * @param {string} email the recipient's address
 */
export async function sendShareLink(shared, email) {
  const party = shared?.party?.name;
  const share = shared?.share?.id;
  if (!party || !share) return { sent: false, error: 'no party share' };
  try {
    return data(await apiPost(`/v1/parties/${enc(party)}/invite`, { share, email, locale: getLocale() })) || { sent: false };
  } catch (err) {
    swallowed('dataproducts: sendShareLink', err);
    return { sent: false, error: err?.message || String(err), code: err?.code };
  }
}

/* ── What a source can be picked from ──────────────────────────────────────────────────────── */

/**
 * The owner's own material a source names, read once when the wizard opens: apps, extensions,
 * stored CSV and Excel files, packages and organisms. A list that cannot be read is empty, and its
 * field stays a typed one.
 */
export async function listSourceChoices(owner) {
  const safe = async (path, pick) => {
    try { return pick(data(await apiGet(path)) || {}); }
    catch (err) { swallowed(`dataproducts: ${path}`, err); return []; }
  };
  const [apps, extensions, files, packages, organisms] = await Promise.all([
    safe('/v1/apps?mine=true', (d) => (d.apps || []).filter((a) => !owner || a.owner === owner).map((a) => ({ value: a.filename, label: a.manifest?.name || a.filename }))),
    safe('/v1/extensions', (d) => (d.extensions || []).filter((e) => !owner || e.owner === owner).map((e) => ({ value: e.name, label: e.name }))),
    // A package's own CSV files (datapkg/…) are read as a data product source, not as a file.
    safe('/v1/storage', (d) => (d.files || []).filter((f) => /\.(csv|xlsx)$/i.test(f.key) && !f.key.startsWith('datapkg/')).map((f) => ({ value: f.key, label: f.key }))),
    safe('/v1/datapackages', (d) => (d.packages || []).filter((p) => p.status !== 'withdrawn').map((p) => ({ value: p.name, label: p.name }))),
    safe('/v1/organisms/tab', (d) => (d.mine || []).map((o) => ({ value: o.id, label: o.name || o.id }))),
  ]);
  return { apps, extensions, files, packages, organisms };
}

/** The workspaces of one organism, for a records source. */
export async function listWorkspaces(organismId) {
  try {
    // The same read the organism library makes (sdk-libs/organism listWorkspaces), counts included.
    const d = data(await apiGet(`/v1/organisms/${enc(organismId)}/workspaces?include=enrichment`)) || {};
    return (d.workspaces || []).filter((w) => !w.archived).map((w) => ({ value: w.id, label: w.name || w.id }));
  } catch (err) { swallowed('dataproducts: workspaces', err); return []; }
}
