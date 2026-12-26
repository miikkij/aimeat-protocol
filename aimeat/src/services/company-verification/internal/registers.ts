/**
 * @file src/services/company-verification/internal/registers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two public registers a company's identifiers are checked against, each one call
 *   through safeFetch from the node's own address. The browser never calls a register.
 *
 *   YTJ (the Finnish Patent and Registration Office's open data interface, v3, CC BY 4.0, no key):
 *   GET {base}/companies?businessId=1234567-1 answers { totalResults, companies: [...] }. A company
 *   carries businessId.value, names[] (type "1" the company name, version 1 the current one),
 *   status ("2" valid, "1" pending, "5" business id invalidated), tradeRegisterStatus ("1"
 *   registered, "0" unregistered, "2" removed, "3" start-up not registered, "4" ceased),
 *   companyForms[] and companySituations[] (SANE restructuring, SELTILA liquidation, KONK
 *   bankruptcy). An unknown id answers 200 with totalResults 0. Read from the interface's own schema
 *   and code lists (https://avoindata.prh.fi/opendata-ytj-api/v3) on 2026-12-05.
 *
 *   VIES (the Commission's VAT information exchange, REST, no key): POST {base}/check-vat-number
 *   with { countryCode, vatNumber } answers { valid, name, address, requestDate }. A member state
 *   that does not answer comes back as { actionSucceed: false, errorWrappers: [{ error }] }. Read
 *   from the service's own contract (swagger_publicVAT.yaml) on 2026-12-05.
 *
 *   WHAT LEAVES THE NODE is the identifier and nothing else. WHAT IS LOGGED is the source, the
 *   outcome and the HTTP status, never the answer's content. A register that does not answer, or
 *   answers something this code cannot read, is an outcome ('unavailable'), not an error: the caller
 *   shows "not checked".
 * @structure RegisterAnswer · lookupBusinessId · lookupVatNumber
 * @usage const a = await lookupBusinessId(config, '1234567-1');
 * @version-history
 *   v1.0.1 — 2026-12-06 — A register's answer is read under its ceiling (readJsonCapped); it was read whole and then cut.
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-lompakko-rekisteritarkistus-ja-nimenkirjoittajat).
 */
import type { AimeatConfig } from '../../../config.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { readJsonCapped } from '../../../utils/read-capped.js';
import { logger } from '../../../utils/logger.js';

type RegisterConfig = Pick<AimeatConfig, 'companyRegistryYtjUrl' | 'companyRegistryViesUrl'>;

/** What one register said about one identifier. */
export type RegisterAnswer =
  | { outcome: 'unavailable' }
  | { outcome: 'not_found'; registerStatus?: string | null; registeredName?: string | null }
  | {
    outcome: 'found';
    registeredName: string | null;
    /** Every current name the register has (company name, parallel and auxiliary names), for the name comparison. */
    names: string[];
    registerStatus?: string | null;
    tradeRegister?: string | null;
    companyForm?: string | null;
    situations?: string[];
    registeredAddress?: string | null;
  };

const TIMEOUT_MS = 8000;
const MAX_BODY = 512 * 1024;

const YTJ_STATUS: Record<string, string> = { 1: 'pending', 2: 'active', 5: 'invalidated' };
const YTJ_TRADE_REGISTER: Record<string, string> = { 0: 'unregistered', 1: 'registered', 2: 'removed', 3: 'not-started', 4: 'ceased' };
const YTJ_SITUATION: Record<string, string> = { SANE: 'restructuring', SELTILA: 'liquidation', KONK: 'bankruptcy' };

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/** One JSON answer, or null when the register did not give one this code can read. */
async function readJson(source: string, url: string, init: RequestInit): Promise<{ status: number; body: Record<string, unknown> | null } | null> {
  try {
    const res = await safeFetch(url, { ...init, maxRedirects: 2, signal: AbortSignal.timeout(TIMEOUT_MS) });
    // Read under the ceiling: an answer past it is not read further, and the caller reports 'unavailable'.
    const read = await readJsonCapped(res, MAX_BODY);
    if (!read.ok) {
      // Not JSON, or larger than a register answer can be. The body itself is not logged.
      logger.info('company register answered something this code cannot read', { source, status: res.status, reason: read.reason });
      return { status: res.status, body: null };
    }
    const parsed = read.value;
    const body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    return { status: res.status, body };
  } catch (err) {
    // Unreachable, timed out or refused by the outbound guard: the same outcome for the caller.
    logger.info('company register lookup got no answer', { source, error: String((err as Error)?.message ?? err).slice(0, 200) });
    return null;
  }
}

/** The English wording of a YTJ description list (languageCode "3"), or the first one. */
function english(descriptions: unknown): string | null {
  const list = arr(descriptions);
  return str((list.find(d => d.languageCode === '3') ?? list[0])?.description);
}

/** Ask YTJ about one Finnish business id, given in its registered form (utils/business-id.ts). */
export async function lookupBusinessId(config: RegisterConfig, businessId: string): Promise<RegisterAnswer> {
  const url = `${config.companyRegistryYtjUrl.replace(/\/+$/, '')}/companies?businessId=${encodeURIComponent(businessId)}`;
  const answer = await readJson('ytj', url, { method: 'GET', headers: { Accept: 'application/json' } });
  if (!answer || answer.status !== 200 || !answer.body || !Array.isArray(answer.body.companies)) {
    logger.info('company register lookup', { source: 'ytj', outcome: 'unavailable', status: answer?.status ?? null });
    return { outcome: 'unavailable' };
  }
  const company = arr(answer.body.companies).find(c => (c.businessId as { value?: unknown } | undefined)?.value === businessId);
  if (!company) {
    logger.info('company register lookup', { source: 'ytj', outcome: 'not_found', status: 200 });
    return { outcome: 'not_found' };
  }
  const current = arr(company.names).filter(n => !n.endDate && str(n.name));
  const registeredName = str((current.find(n => String(n.type) === '1') ?? current[0])?.name);
  const registerStatus = YTJ_STATUS[String(company.status)] ?? null;
  const details = {
    registeredName,
    names: current.map(n => n.name as string),
    registerStatus,
    tradeRegister: YTJ_TRADE_REGISTER[String(company.tradeRegisterStatus)] ?? null,
    companyForm: english(arr(company.companyForms).find(f => !f.endDate)?.descriptions),
    situations: arr(company.companySituations).filter(s => !s.endDate).map(s => YTJ_SITUATION[String(s.type)] ?? String(s.type).slice(0, 40)),
  };
  // A business id the register has invalidated is known there and is not a valid one.
  const valid = registerStatus !== 'invalidated';
  logger.info('company register lookup', { source: 'ytj', outcome: valid ? 'found' : 'not_found', status: 200 });
  return valid ? { outcome: 'found', ...details } : { outcome: 'not_found', registerStatus, registeredName };
}

/** Ask VIES about one VAT number, given as the member state code and the national number. */
export async function lookupVatNumber(config: RegisterConfig, vat: { countryCode: string; number: string }): Promise<RegisterAnswer> {
  const url = `${config.companyRegistryViesUrl.replace(/\/+$/, '')}/check-vat-number`;
  const answer = await readJson('vies', url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ countryCode: vat.countryCode, vatNumber: vat.number }),
  });
  const body = answer?.body;
  if (!answer || answer.status !== 200 || !body || body.actionSucceed === false || typeof body.valid !== 'boolean') {
    logger.info('company register lookup', { source: 'vies', outcome: 'unavailable', status: answer?.status ?? null });
    return { outcome: 'unavailable' };
  }
  logger.info('company register lookup', { source: 'vies', outcome: body.valid ? 'found' : 'not_found', status: 200 });
  if (!body.valid) return { outcome: 'not_found' };
  // VIES writes "---" where a member state gives no name or address.
  const shown = (v: unknown): string | null => { const s = str(v); return s && s !== '---' ? s : null; };
  const name = shown(body.name);
  return { outcome: 'found', registeredName: name, names: name ? [name] : [], registeredAddress: shown(body.address)?.replace(/\s*\n\s*/g, ', ') ?? null };
}
