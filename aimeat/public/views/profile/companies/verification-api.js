/**
 * @file public/views/profile/companies/verification-api.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The browser's calls for a company's register checks, signatories and statement
 *   (routes/company/company-verification.ts). The two sections beside this file use them; the node decides
 *   everything. An AI reaches the same service through aimeat_company_update (`action`).
 *
 *   THE EXTRACT IS UPLOADED, THEN NAMED. The file goes to the person's own storage as a private file
 *   by a presigned PUT, the way a signed copy of an agreement does (js/services/agreements.js), and
 *   POST …/signatories/proposal names it.
 * @structure checkCompany · issueStatement · proposeFromExtract · discardProposal · confirmSignatories ·
 *   setSignatoryAccount · setSignatoriesShown · removeSignatory
 * @usage import { checkCompany } from './verification-api.js';
 * @version-history
 *   v1.1.0 — 2026-12-24 — setSignatoriesShown.
 *   v1.0.2 — 2026-12-22 — An extract refused for full storage is said in the reader's language (refusal-words.js).
 *   v1.0.1 — 2026-12-06 — The route file is named at its new path (routes/company/company-verification.ts).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #17).
 */
import { api, apiPost, apiPut, apiPatch, apiDelete } from '/js/api.js';
import { uploadRefusalText } from '/js/refusal-words.js';

const at = (id) => `/v1/companies/${encodeURIComponent(id)}`;
const view = (r) => r?.data?.verification ?? null;

/** Check the business id with YTJ and the VAT number with VIES. Answers the company's new view. */
export const checkCompany = (id) => apiPost(`${at(id)}/verification`, {}).then(view);

/** Have this server sign a statement of the checked details. Answers { id, verify_url, issued_at }. */
export const issueStatement = (id, includeSignatories) =>
  apiPost(`${at(id)}/statement`, includeSignatories ? { include_signatories: true } : {}).then((r) => r?.data?.statement ?? null);

/** An absolute upload address on this origin becomes a path, so the PUT stays on the page's origin. */
function uploadTarget(url) {
  const u = new URL(url, window.location.origin);
  return u.origin === window.location.origin ? u.pathname + u.search : u.href;
}

/**
 * Put a trade register extract into the person's storage as a private file and have a proposal
 * read from it.
 * @param {string} id the company
 * @param {File} file the extract, a PDF or a picture
 */
export async function proposeFromExtract(id, file) {
  const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const key = `company/${id}/trade-register-extract-${Date.now()}-${safe}`;
  const mime = file.type || 'application/pdf';
  const mint = await api('/v1/storage', { method: 'POST', body: JSON.stringify({ key, mime_type: mime, visibility: 'private', mode: 'presigned' }) });
  const uploadUrl = mint?.data?.upload_url;
  if (!uploadUrl) throw new Error('The server gave no upload address.');
  const resp = await fetch(uploadTarget(uploadUrl), { method: 'PUT', headers: { 'Content-Type': mime }, body: file });
  if (!resp.ok) throw new Error(await uploadRefusalText(resp, `Upload failed (HTTP ${resp.status})`));
  return apiPost(`${at(id)}/signatories/proposal`, { storage_key: key }).then(view);
}

export const discardProposal = (id) => apiDelete(`${at(id)}/signatories/proposal`).then(view);

/** The owner confirms the rows, in person. `rows`: [{ name, role, rule, account }]. */
export const confirmSignatories = (id, proposalId, rows) =>
  apiPost(`${at(id)}/signatories/confirm`, { proposal_id: proposalId, signatories: rows }).then(view);

export const setSignatoryAccount = (id, signatoryId, account) =>
  apiPatch(`${at(id)}/signatories/${encodeURIComponent(signatoryId)}`, { account: account || null }).then(view);

/** Whether an organisation that must identify the company and knows its business id sees the signatories. */
export const setSignatoriesShown = (id, shown) => apiPut(`${at(id)}/signatories/visibility`, { shown }).then(view);

export const removeSignatory =(id, signatoryId) => apiDelete(`${at(id)}/signatories/${encodeURIComponent(signatoryId)}`).then(view);
