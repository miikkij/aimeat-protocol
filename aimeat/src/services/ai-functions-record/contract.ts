/**
 * @file src/services/ai-functions-record/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of an AI function's contract that say who: who pays, in whose name it
 *   runs, how much a caller may change (the openness level), what a closed function never hides
 *   (the floor), who may find and use it (grants and bindings), and how much one caller may spend
 *   of someone else's AI (the quota). Phase 3 of the spec (doc-mxjp18xajruw sections 8 to 15).
 *
 *   Each is read from the definition a writer sends, with its defaults, or refused with the field
 *   it is about. The phase-1 defaults are unchanged: the caller runs it, the caller pays, level Open,
 *   private, no quota.
 *
 *   THE FLOOR (section 13) is required at level Closed: to whom the data goes (a category, never the
 *   model's name), to which countries, whether it trains a model, how long it is kept, and which
 *   categories of personal data the input may hold. "Made by AI" is never a field: every answer says
 *   it. Without the floor a closed function would break data ownership.
 * @structure Payer · FunctionPayers · FunctionSale · FunctionRunAs · FunctionOpenness · FunctionFloor ·
 *   FunctionVisibility · FunctionQuota · FunctionContract · checkContract(raw) · contractDefaults ·
 *   ownerRunsBody(def) · payerOf(def)
 * @version-history
 *   v1.2.0 — 2026-12-22 — A workflow or extension that runs in its owner's name is paid by the owner,
 *     whatever `payers` says, so it may have a quota (security review portion 33, F-be45e47a3d).
 *   v1.1.0 — 2026-12-13 — The payer buyer and `sale` { price, currency }: a sold function, paid per run
 *     through a contract, on the author's AI; alone among payers, Adjustable or Closed, no quota (phase 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 3).
 */

/** `buyer`: a sold function. The buyer pays its price per run through a contract, and the author's AI runs it (sale.ts). */
export type Payer = 'caller' | 'owner' | 'node' | 'buyer';
export interface FunctionPayers { allowed: Payer[]; default: Payer }
/** The price of one run of a sold function, in major units (0.02 is two cents), and its currency. */
export interface FunctionSale { price: number; currency: 'EUR' | 'USD' }
export type RunAs = 'caller' | 'owner';
export interface FunctionRunAs { allowed: RunAs[]; default: RunAs; ownerScopes: string[] }
export type OpennessLevel = 'open' | 'adjustable' | 'closed';
export interface FunctionOpenness {
  level: OpennessLevel;
  /** Adjustable: the models a caller may pick from (`model` on the call). */
  models?: string[];
  /** Closed: whether a caller who may see the card may call it directly, not only through a bound app or workflow. */
  directCall: boolean;
}
export interface FunctionFloor {
  /** The category of whoever receives the data: "an AI provider in the EU", never a model's name. */
  recipients: string;
  /** ISO 3166 alpha-2 codes, or "EU". */
  countries: string[];
  /** Whether the data is used to train a model. */
  training: boolean;
  /** How long the data is kept: "none", or a duration in words. */
  retention: string;
  /** The categories of personal data the input may hold; empty is none. */
  personalData: string[];
}
export type FunctionBinding = { app: string } | { workflow: { organism: string; ws: string; id: string } };
export interface FunctionVisibility {
  /** Accounts and agents by identity, or `organism:<id>` for every member of an organism. */
  grants: string[];
  /** Use bound to one of the owner's apps or a workspace workflow: people run it through that, and only that. */
  bindings: FunctionBinding[];
}
export interface FunctionQuota { perCaller: number; period: 'day' | 'month'; overflow: 'refuse' | 'caller-pays' }

export interface FunctionContract {
  payers: FunctionPayers;
  runAs: FunctionRunAs;
  openness: FunctionOpenness;
  floor?: FunctionFloor;
  visibility: FunctionVisibility;
  quota?: FunctionQuota;
  sale?: FunctionSale;
}

type Checked<T> = { ok: true; value: T } | { ok: false; status: number; code: string; message: string };
const bad = (message: string, code = 'INVALID_INPUT'): Checked<never> => ({ ok: false, status: 400, code, message });
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const SCOPE_RE = /^[a-z][a-z0-9-]*(?::[a-z0-9*-]+)*$/;
// An app by its name, `<owner>/<name>` or one's own `<name>`, with or without `.html`: references.ts
// resolves it to the stored file name (services/app-record/app-ref.ts, the one rule for an app's name).
const APP_RE = /^(?:[a-z0-9][a-z0-9-]{0,63}\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,120}$/;
const GRANT_RE = /^(?:organism:[A-Za-z0-9-]{1,80}|[A-Za-z0-9:_.#-]{1,120}@[A-Za-z0-9._-]{1,120})$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/;

/**
 * Whether a run of the body acts in the owner's name, for whoever calls it: a workflow or an extension
 * with runAs owner. Its model calls are the owner's too, whatever `payers` says; a prompt body's one
 * model call is paid by the payer.
 */
export const ownerRunsBody = (def: { runAs?: FunctionRunAs; body?: { kind?: unknown } }): boolean =>
  def.runAs?.default === 'owner' && !!def.body && def.body.kind !== 'prompt';

/** Who pays for a run whose caller asked for nothing else. */
export const payerOf = (def: { payers?: FunctionPayers; runAs?: FunctionRunAs; body?: { kind?: unknown } }): Payer => {
  const said = def.payers?.default ?? 'caller';
  return said === 'caller' && ownerRunsBody(def) ? 'owner' : said;
};

/** The phase-1 contract: the caller runs it and pays, level Open, nothing shared. */
export function contractDefaults(): FunctionContract {
  return {
    payers: { allowed: ['caller'], default: 'caller' },
    runAs: { allowed: ['caller'], default: 'caller', ownerScopes: [] },
    openness: { level: 'open', directCall: true },
    visibility: { grants: [], bindings: [] },
  };
}

function strList(v: unknown, field: string, max: number, re: RegExp, words: string): Checked<string[]> {
  if (v === undefined) return { ok: true, value: [] };
  if (!Array.isArray(v) || v.length > max || v.some(x => typeof x !== 'string' || !re.test(x))) return bad(`${field} is a list of at most ${max} ${words}.`);
  return { ok: true, value: [...new Set(v as string[])] };
}

function checkPayers(v: unknown): Checked<FunctionPayers> {
  if (v === undefined) return { ok: true, value: contractDefaults().payers };
  if (!isObj(v) || !Array.isArray(v.allowed) || v.allowed.length === 0) return bad('function.payers is { allowed: [caller | owner | node | buyer], default }.');
  if (v.allowed.some(x => x !== 'caller' && x !== 'owner' && x !== 'node' && x !== 'buyer')) return bad('function.payers.allowed takes caller, owner, node and buyer.');
  // A sold function has one payer: a second one would be a way round its price.
  if (v.allowed.includes('buyer') && v.allowed.some(x => x !== 'buyer')) return bad('function.payers: a sold function (buyer) has no other payer; payers is { allowed: [buyer] }.');
  const allowed = [...new Set(v.allowed as Payer[])];
  const def = (v.default ?? allowed[0]) as Payer;
  if (!allowed.includes(def)) return bad('function.payers.default is one of payers.allowed.');
  return { ok: true, value: { allowed, default: def } };
}

function checkRunAs(v: unknown): Checked<FunctionRunAs> {
  if (v === undefined) return { ok: true, value: contractDefaults().runAs };
  if (!isObj(v) || !Array.isArray(v.allowed) || v.allowed.length === 0) return bad('function.runAs is { allowed: [caller | owner], default, ownerScopes }.');
  if (v.allowed.some(x => x === 'app')) return bad('function.runAs: an app runs a function as its caller with the scopes its grant has; bind the function to the app (visibility.bindings) instead.');
  if (v.allowed.some(x => x !== 'caller' && x !== 'owner')) return bad('function.runAs.allowed takes caller and owner.');
  const allowed = [...new Set(v.allowed as RunAs[])];
  const def = (v.default ?? allowed[0]) as RunAs;
  if (!allowed.includes(def)) return bad('function.runAs.default is one of runAs.allowed.');
  const scopes = strList(v.ownerScopes, 'function.runAs.ownerScopes', 30, SCOPE_RE, 'permission words (memory:write, work:request)');
  if (!scopes.ok) return scopes;
  if (def === 'owner' && scopes.value.length === 0) {
    return bad('function.runAs.ownerScopes names what the function may do in your name (for example memory:read, memory:write); running in your name with no permission word would do nothing.');
  }
  return { ok: true, value: { allowed, default: def, ownerScopes: scopes.value } };
}

function checkFloor(v: unknown): Checked<FunctionFloor | undefined> {
  if (v === undefined) return { ok: true, value: undefined };
  if (!isObj(v)) return bad('function.floor is { recipients, countries, training, retention, personalData }.');
  const recipients = typeof v.recipients === 'string' ? v.recipients.trim() : '';
  if (!recipients || recipients.length > 200) return bad('function.floor.recipients says to whom the data goes, as a category (an AI provider in the EU), at most 200 characters.');
  const countries = strList(v.countries, 'function.floor.countries', 30, /^(?:[A-Z]{2}|EU|EEA)$/, 'country codes (FI, US) or EU');
  if (!countries.ok) return countries;
  if (countries.value.length === 0) return bad('function.floor.countries names at least one country (or EU) the data goes to.');
  if (typeof v.training !== 'boolean') return bad('function.floor.training says whether the data is used to train a model: true or false.');
  const retention = typeof v.retention === 'string' ? v.retention.trim() : '';
  if (!retention || retention.length > 120) return bad('function.floor.retention says how long the data is kept: "none", or a duration in words.');
  const personal = strList(v.personalData, 'function.floor.personalData', 20, /^[a-z][a-z0-9-]{0,59}$/, 'categories of personal data (contact, health); empty is none');
  if (!personal.ok) return personal;
  return { ok: true, value: { recipients, countries: countries.value, training: v.training, retention, personalData: personal.value } };
}

function checkVisibility(v: unknown): Checked<FunctionVisibility> {
  if (v === undefined) return { ok: true, value: contractDefaults().visibility };
  if (!isObj(v)) return bad('function.visibility is { grants, bindings }; set private, owner or public on the capability itself.');
  const grants = strList(v.grants, 'function.visibility.grants', 50, GRANT_RE, 'identities (bob@node, claude#bob@node) or organism:<id>');
  if (!grants.ok) return grants;
  const bindings: FunctionBinding[] = [];
  if (v.bindings !== undefined) {
    if (!Array.isArray(v.bindings) || v.bindings.length > 20) return bad('function.visibility.bindings is a list of at most 20 { app } or { workflow: { organism, ws, id } }.');
    for (const [i, b] of v.bindings.entries()) {
      if (isObj(b) && typeof b.app === 'string' && APP_RE.test(b.app)) bindings.push({ app: b.app });
      else if (isObj(b) && isObj(b.workflow) && [b.workflow.organism, b.workflow.ws, b.workflow.id].every(x => typeof x === 'string' && ID_RE.test(x))) {
        const w = b.workflow as { organism: string; ws: string; id: string };
        bindings.push({ workflow: { organism: w.organism, ws: w.ws, id: w.id } });
      } else return bad(`function.visibility.bindings[${i}] is { app: '<your app>' } or { workflow: { organism, ws, id } }.`);
    }
  }
  return { ok: true, value: { grants: grants.value, bindings } };
}

function checkOpenness(v: unknown, bindings: FunctionBinding[]): Checked<FunctionOpenness> {
  if (v === undefined) return { ok: true, value: contractDefaults().openness };
  const raw = isObj(v) ? v : { level: v };
  const level = raw.level;
  if (level !== 'open' && level !== 'adjustable' && level !== 'closed') return bad('function.openness.level is open, adjustable or closed.');
  const models = strList(raw.models, 'function.openness.models', 20, MODEL_RE, 'model ids as their provider names them');
  if (!models.ok) return models;
  if (raw.directCall !== undefined && typeof raw.directCall !== 'boolean') return bad('function.openness.directCall is true or false.');
  // A closed function bound to an app is used through the app unless its author says otherwise.
  const directCall = typeof raw.directCall === 'boolean' ? raw.directCall : !(level === 'closed' && bindings.length > 0);
  return { ok: true, value: { level, ...(level === 'adjustable' && models.value.length ? { models: models.value } : {}), directCall } };
}

function checkQuota(v: unknown, payers: FunctionPayers, ownerRuns: boolean): Checked<FunctionQuota | undefined> {
  if (v === undefined) return { ok: true, value: undefined };
  if (!isObj(v)) return bad('function.quota is { perCaller, period: day | month, overflow: refuse | caller-pays }.');
  const n = v.perCaller;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 1_000_000) return bad('function.quota.perCaller is a whole number of calls from 1 to 1 000 000.');
  const period = v.period ?? 'day';
  if (period !== 'day' && period !== 'month') return bad('function.quota.period is day or month.');
  const overflow = v.overflow ?? 'refuse';
  if (overflow !== 'refuse' && overflow !== 'caller-pays') return bad('function.quota.overflow is refuse or caller-pays.');
  if (!ownerRuns && payers.allowed.every(p => p === 'caller')) return bad('function.quota counts calls someone else pays for; with only the caller paying there is nothing to count.');
  if (payers.default === 'buyer') return bad('function.quota: a sold function is paid per run by its buyer, whose contract caps the spend; it takes no quota.');
  return { ok: true, value: { perCaller: n, period, overflow } };
}

/**
 * The price of a sold function. It goes with the payer buyer, both ways, and a sold function is not
 * Open: at Open anyone who may call it reads its instructions, which is what the buyer pays for.
 */
function checkSale(v: unknown, payers: FunctionPayers, level: OpennessLevel): Checked<FunctionSale | undefined> {
  const sold = payers.default === 'buyer';
  if (v === undefined) return sold ? bad('function.sale { price, currency } is the price of one run of a sold function (payers buyer).') : { ok: true, value: undefined };
  if (!sold) return bad('function.sale prices a sold function: set payers { allowed: [buyer] } with it.');
  if (!isObj(v)) return bad('function.sale is { price, currency: EUR | USD }.');
  const price = v.price;
  // Six decimals at most, read with a tolerance: 0.07 * 1e6 is 70000.00000000001 in floating point.
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price > 10_000 || Math.abs(price * 1_000_000 - Math.round(price * 1_000_000)) > 1e-6) {
    return bad('function.sale.price is the price of one run in major units, above 0 and at most 10 000, with at most six decimals (0.02 is two cents).');
  }
  const currency = v.currency ?? 'EUR';
  if (currency !== 'EUR' && currency !== 'USD') return bad('function.sale.currency is EUR or USD.');
  if (level === 'open') return bad('function.openness: a sold function is Adjustable or Closed; at Open anyone who may call it reads its instructions.');
  return { ok: true, value: { price, currency } };
}

/** The who-parts of a definition, or the field that is wrong. */
export function checkContract(raw: Record<string, unknown>): Checked<FunctionContract> {
  const payers = checkPayers(raw.payers);
  if (!payers.ok) return payers;
  const runAs = checkRunAs(raw.runAs);
  if (!runAs.ok) return runAs;
  const visibility = checkVisibility(raw.visibility);
  if (!visibility.ok) return visibility;
  const openness = checkOpenness(raw.openness, visibility.value.bindings);
  if (!openness.ok) return openness;
  const floor = checkFloor(raw.floor);
  if (!floor.ok) return floor;
  if (openness.value.level === 'closed' && !floor.value) {
    return bad('A closed function states its floor: function.floor { recipients, countries, training, retention, personalData }. It never hides these six facts.');
  }
  const quota = checkQuota(raw.quota, payers.value, ownerRunsBody({ runAs: runAs.value, body: isObj(raw.body) ? raw.body : {} }));
  if (!quota.ok) return quota;
  const sale = checkSale(raw.sale, payers.value, openness.value.level);
  if (!sale.ok) return sale;
  return {
    ok: true,
    value: {
      payers: payers.value, runAs: runAs.value, openness: openness.value, visibility: visibility.value,
      ...(floor.value ? { floor: floor.value } : {}), ...(quota.value ? { quota: quota.value } : {}),
      ...(sale.value ? { sale: sale.value } : {}),
    },
  };
}
