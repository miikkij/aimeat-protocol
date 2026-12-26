/**
 * @file src/services/ai-functions/internal/compliance.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI function says about its data and its purpose, and what the node checks
 *   against it. Phase 4 of the spec (doc-mxjp18xajruw sections 16, 18, 19 and 27).
 *
 *   THE DECLARED HALF of the data map is only what the node cannot derive: what the function is for,
 *   what it is used for, the places its data may go (`regions`), the categories of personal data its
 *   input may hold, and how long its results are kept. The COMPUTED half comes from the runs: each run's
 *   trace (trace.ts) says where the model call went, and `regionOfCall` turns the route into a place.
 *
 *   A FINDING is a declared fact the runs contradict, or a fact a shared function leaves unstated:
 *     DATAMAP_REGION_BREACH     a run sent data to a place outside the declared regions
 *     DATAMAP_REGION_UNKNOWN    a run went where the node cannot tell the country, under declared regions
 *     DATAMAP_MISSING           a function shared outside its owner states no data map
 *     AIACT_HIGH_RISK           the purpose names an area the AI Act lists as high-risk (Annex III)
 *     FUNCTION_AGEING           nobody called it for 90 days
 *
 *   THE AI ACT PURPOSE decides the risk class (section 27). The node reads the purpose for the Annex III
 *   areas and marks a high-risk one before the function is shared outside its owner: sharing it needs
 *   the author's own `aiAct.highRisk: true`, so the mark is a statement and never a guess left standing.
 *
 *   A BREAKING CHANGE (section 19) is a new required input, an input field gone from a closed input, or
 *   an output field or a required output gone or retyped. It needs a new major version.
 * @structure FunctionDataMap · FunctionAiAct · checkCompliance(raw) · regionOfCall · regionAllowed ·
 *   highRiskArea · breakingChanges · versionRefusal · sharedOutside · sharingRefusal · functionFindings
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 4).
 */

export interface FunctionDataMap {
  /** What the function is, in one paragraph. */
  what: string;
  /** What it is used for. */
  usedFor: string;
  /** Where its data may go: country codes (FI, US), EU, EEA, or local (this machine). Empty: not stated. */
  regions: string[];
  /** Categories of personal data its input may hold; empty is none. */
  personalData: string[];
  /** How long a result is kept, in words. */
  retention?: string;
}

export interface FunctionAiAct {
  /** The purpose, in the words the AI Act register reads. */
  purpose: string;
  /** The author's own statement that the purpose is high-risk (Annex III). */
  highRisk?: boolean;
}

export interface FunctionCompliance {
  dataMap?: FunctionDataMap;
  aiAct?: FunctionAiAct;
  /** It reads outside content (mail, web pages, uploaded files): its input goes through the content check first. */
  externalContent: boolean;
}

type Checked<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };
const bad = (message: string): Checked<never> => ({ ok: false, status: 400, code: 'INVALID_INPUT', message });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.trim().length <= max ? v.trim() : null);

const REGION_RE = /^(?:[A-Z]{2}|EU|EEA|local)$/;
const CATEGORY_RE = /^[a-z][a-z0-9-]{0,59}$/;

/** The compliance part of a definition, with its defaults, or the field that is wrong. */
export function checkCompliance(raw: Record<string, unknown>): Checked<FunctionCompliance> {
  if (raw.externalContent !== undefined && typeof raw.externalContent !== 'boolean') return bad('function.externalContent is true or false.');
  let dataMap: FunctionDataMap | undefined;
  if (raw.dataMap !== undefined) {
    const m = raw.dataMap;
    if (!isObj(m)) return bad('function.dataMap is { what, usedFor, regions?, personalData?, retention? }.');
    const what = text(m.what, 2000);
    const usedFor = text(m.usedFor, 2000);
    if (!what || !usedFor) return bad('function.dataMap.what and usedFor say what the function is and what it is used for, each at most 2000 characters.');
    const regions = m.regions ?? [];
    if (!Array.isArray(regions) || regions.length > 30 || regions.some(r => typeof r !== 'string' || !REGION_RE.test(r))) {
      return bad('function.dataMap.regions is a list of at most 30 places its data may go: country codes (FI, US), EU, EEA, or local.');
    }
    const personal = m.personalData ?? [];
    if (!Array.isArray(personal) || personal.length > 20 || personal.some(p => typeof p !== 'string' || !CATEGORY_RE.test(p))) {
      return bad('function.dataMap.personalData is a list of at most 20 categories of personal data (contact, health); empty is none.');
    }
    const retention = m.retention === undefined ? undefined : text(m.retention, 120);
    if (m.retention !== undefined && !retention) return bad('function.dataMap.retention says how long a result is kept, at most 120 characters.');
    dataMap = { what, usedFor, regions: [...new Set(regions as string[])], personalData: [...new Set(personal as string[])], ...(retention ? { retention } : {}) };
  }
  let aiAct: FunctionAiAct | undefined;
  if (raw.aiAct !== undefined) {
    const a = raw.aiAct;
    if (!isObj(a)) return bad('function.aiAct is { purpose, highRisk? }.');
    const purpose = text(a.purpose, 1000);
    if (!purpose) return bad('function.aiAct.purpose says what the function is used for, as the AI Act register reads it, at most 1000 characters.');
    if (a.highRisk !== undefined && typeof a.highRisk !== 'boolean') return bad('function.aiAct.highRisk is true or false.');
    aiAct = { purpose, ...(typeof a.highRisk === 'boolean' ? { highRisk: a.highRisk } : {}) };
  }
  return { ok: true, value: { ...(dataMap ? { dataMap } : {}), ...(aiAct ? { aiAct } : {}), externalContent: raw.externalContent === true } };
}

// ── where a run's data went ─────────────────────────────────────────────────────────────────────

const EU = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const EEA = [...EU, 'IS', 'LI', 'NO'];

/** The vendors whose API serves from one known place. */
const VENDOR_PLACE: Record<string, string> = { openai: 'US', anthropic: 'US', xai: 'US', mistral: 'EU' };

/**
 * Where one model call's data went, as a place a data map names: `local` for a provider on this
 * machine, EU or US for an OpenRouter call routed in that region, the vendor's place for a fixed
 * vendor, `node` for a body that ran on this node (its own model calls are traced on their own), and
 * `unknown` when nothing tells the country (an own OpenAI-compatible address, OpenRouter's global route).
 */
export function regionOfCall(call: { providerType?: string; region?: string; leaves?: boolean; body?: string }): string {
  if (call.body && call.body !== 'prompt') return 'node';
  if (call.leaves === false || call.providerType === 'local') return 'local';
  if (call.region === 'eu') return 'EU';
  if (call.region === 'us') return 'US';
  if (call.providerType && VENDOR_PLACE[call.providerType]) return VENDOR_PLACE[call.providerType]!;
  return 'unknown';
}

/** Whether a place is inside the declared regions. `node` and `local` stay on this machine and are inside every region but a stricter `local`. */
export function regionAllowed(place: string, regions: string[]): boolean | 'unknown' {
  if (regions.length === 0) return true;
  if (place === 'unknown') return 'unknown';
  if (place === 'node' || place === 'local') return true;
  for (const r of regions) {
    if (r === place) return true;
    if (r === 'EU' && (place === 'EU' || EU.includes(place))) return true;
    if (r === 'EEA' && (place === 'EU' || place === 'EEA' || EEA.includes(place))) return true;
  }
  return false;
}

// ── the AI Act purpose ─────────────────────────────────────────────────────────────────────────

/**
 * The Annex III areas, with words that name them in English and Finnish. The area ids are the option
 * values of the AI Act register's Annex III question (data/compliance-questionnaire.ts).
 */
const ANNEX3: Array<[string, RegExp]> = [
  ['biometrics', /\b(biometric|face recognition|facial recognition|emotion recognition|biometri|kasvontunnist)/i],
  ['critical-infrastructure', /\b(critical infrastructure|power grid|water supply|kriittinen infrastruktuuri|sähköverkko)/i],
  ['education', /\b(admission to (a )?school|grading (students|pupils|exams)|exam proctor|student assessment|oppilaiden arvio|opiskelijavalin|koearvosan)/i],
  ['employment', /\b(recruit|hiring|job applicant|candidate screen|cv screen|résumé|resume screen|promotion decision|termination|work performance|rekrytoin|työnhakij|hakemusten seulon|työsuorituksen arvio)/i],
  ['essential-services', /\b(credit ?score|creditworth|loan decision|social benefit|public assistance|life insurance|health insurance pric|luottokelpo|luottopisteet|toimeentulotu|sosiaalietuu)/i],
  ['law-enforcement', /\b(law enforcement|criminal|recidivism|crime prediction|poliisi|rikoksen)/i],
  ['migration', /\b(asylum|visa application|border control|migration|turvapaik|viisumi|rajavalvon)/i],
  ['justice-democracy', /\b(court decision|judicial|sentencing|election|voting behaviour|tuomioistuin|vaalit)/i],
];

/** The Annex III area a purpose names, or null. */
export function highRiskArea(purpose: string): string | null {
  for (const [area, re] of ANNEX3) if (re.test(purpose)) return area;
  return null;
}

// ── a breaking change between two versions ─────────────────────────────────────────────────────

type Schema = Record<string, unknown>;
const props = (s: Schema): Record<string, Schema> => (isObj(s.properties) ? s.properties as Record<string, Schema> : {});
const req = (s: Schema): string[] => (Array.isArray(s.required) ? s.required.filter((x): x is string => typeof x === 'string') : []);

/** What a new version breaks for its callers, in words; empty when it is compatible. */
export function breakingChanges(prev: { input: Schema; output: Schema }, next: { input: Schema; output: Schema }): string[] {
  const out: string[] = [];
  for (const r of req(next.input)) if (!req(prev.input).includes(r)) out.push(`the input field ${r} is now required`);
  if (next.input.additionalProperties === false) {
    for (const p of Object.keys(props(prev.input))) if (!(p in props(next.input))) out.push(`the input field ${p} is gone`);
  }
  for (const [p, s] of Object.entries(props(prev.output))) {
    const now = props(next.output)[p];
    if (!now) { out.push(`the output field ${p} is gone`); continue; }
    if (s.type !== undefined && now.type !== undefined && JSON.stringify(s.type) !== JSON.stringify(now.type)) out.push(`the output field ${p} changed its type`);
  }
  for (const r of req(prev.output)) if (!req(next.output).includes(r)) out.push(`the output field ${r} is no longer always there`);
  return out;
}

type Refusal = { ok: false; status: number; code: string; message: string };

/** A new version that breaks its callers without a new major version, refused with what it breaks. */
export function versionRefusal(prev: { version: string; input: Schema; output: Schema }, next: { version: string; input: Schema; output: Schema }): Refusal | null {
  const breaks = breakingChanges(prev, next);
  const major = (v: string) => Number(v.split('.')[0]);
  if (breaks.length === 0 || major(next.version) > major(prev.version)) return null;
  return { ok: false, status: 409, code: 'VERSION_BREAKING', message: `Version ${next.version} breaks its callers (${breaks.join('; ')}), so it needs a new major version: ${major(prev.version) + 1}.0.0.` };
}

/** Whether a function reaches anyone but its owner: an open row, a grant or a binding. */
export const sharedOutside = (rowVisibility: string, def: { visibility: { grants: string[]; bindings: unknown[] } }): boolean =>
  rowVisibility !== 'private' || def.visibility.grants.length > 0 || def.visibility.bindings.length > 0;

/**
 * A function whose purpose names a high-risk area, shared before its author said so: the mark comes
 * before the sharing (section 27), so the author states `aiAct.highRisk: true` or keeps it private.
 */
export function sharingRefusal(def: { aiAct?: FunctionAiAct; visibility: { grants: string[]; bindings: unknown[] } }, rowVisibility: string): Refusal | null {
  if (!sharedOutside(rowVisibility, def) || !def.aiAct) return null;
  const area = highRiskArea(def.aiAct.purpose);
  if (!area || def.aiAct.highRisk === true) return null;
  return {
    ok: false, status: 409, code: 'AIACT_HIGH_RISK_UNCONFIRMED',
    message: `The purpose names ${area}, an area the AI Act lists as high-risk (Annex III). Before the function is shared outside your account, say so with function.aiAct.highRisk: true; whoever offers it in their own name may be the provider of a high-risk system.`,
  };
}

// ── the findings of one function ───────────────────────────────────────────────────────────────

export interface FunctionFinding { code: string; message: string; at?: string }

/**
 * The findings of a function: its declared map and purpose against what its runs did. `places` are the
 * places the recent runs went, with the newest time each; `shared` says it reaches anyone but its owner.
 */
export function functionFindings(
  def: { dataMap?: FunctionDataMap; aiAct?: FunctionAiAct; floor?: { countries: string[] } },
  facts: { places: Array<{ place: string; at: string }>; shared: boolean; lastCalledAt?: string; now?: number },
): FunctionFinding[] {
  const out: FunctionFinding[] = [];
  const regions = def.dataMap?.regions.length ? def.dataMap.regions : (def.floor?.countries ?? []);
  for (const p of facts.places) {
    const allowed = regionAllowed(p.place, regions);
    if (allowed === false) out.push({ code: 'DATAMAP_REGION_BREACH', at: p.at, message: `A run sent data to ${p.place}, and the function says its data goes only to ${regions.join(', ')}.` });
    else if (allowed === 'unknown') out.push({ code: 'DATAMAP_REGION_UNKNOWN', at: p.at, message: `A run went to a provider whose country the node cannot tell, and the function says its data goes only to ${regions.join(', ')}. Pin a provider whose place is known, or change the regions.` });
  }
  if (facts.shared && !def.dataMap) out.push({ code: 'DATAMAP_MISSING', message: 'The function is shared outside your account and says nothing about its data: what it is, what it is used for, and where its data goes (function.dataMap).' });
  const area = def.aiAct ? highRiskArea(def.aiAct.purpose) : null;
  if (area || def.aiAct?.highRisk) out.push({ code: 'AIACT_HIGH_RISK', message: `The purpose ${area ? `names ${area}, an area` : 'is one'} the AI Act lists as high-risk (Annex III). Whoever offers it in their own name may be the provider of a high-risk system.` });
  const now = facts.now ?? Date.now();
  if (facts.lastCalledAt && now - Date.parse(facts.lastCalledAt) > 90 * 86_400_000) out.push({ code: 'FUNCTION_AGEING', message: 'Nobody has called the function for 90 days.' });
  return out;
}
