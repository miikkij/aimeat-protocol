/**
 * @file src/services/compliance/derived.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node can say about the compliance documents from what it already holds, so
 *   a person reviews a filled draft instead of typing an empty form (plan doc-mvlftkh9zmc9, C1.3,
 *   C1.4, C1.6, C4.1, C4.2, C6). Nothing here is stored: a draft becomes a document when a person, or
 *   their AI, writes it back. Every answer the node reads from its own records is marked `evidence`.
 *
 *   - The node's own registers (C1.3): the accounts, the sign-in and security log, the consent
 *     ledger, the AI usage ledger. The node is their controller on every installation.
 *   - An app's register (C1.4, C1.6): read from the app's data map, for an app whose personal data
 *     someone other than its user can read. A key family the map marks as personal data goes in; one
 *     marked `unstated` that others can read is named, because silence is not a considered no.
 *   - The content people keep in their own account, through apps only they see: one node record.
 *   - An organism's register (C1.4): its member list is a personal data register on every organism.
 *     An anti-money-laundering obliged organism also keeps its customer due diligence. Its workspaces are listed as containers for the person or their AI to sort into registers.
 *   - The processors (C4.1): the AI providers whose prompts leave this machine, the mail server and
 *     the hosting, from the configuration, merged with what the operator wrote about each.
 *   - The transfers (C4.2): every processor whose country is outside the EU and the EEA, or unknown.
 *   - The framework verdicts (C6): each framework's answers run through the AI Act's classifier.
 * @structure nodeRegistersDraft() · appRegisterDraft() · organismRegisterDraft() · derivedProcessors() ·
 *   processorsView() · nodeHosting() · storePlaceWords() · envStoreTarget() · nodeStorePlaces() ·
 *   transfersOf() · frameworkVerdicts() · EEA
 * @usage const draft = await appRegisterDraft(storage, 'alice', 'crm.html');
 * @version-history
 *   v1.7.2 — 2026-12-24 — The due diligence register says how long a suspicion is kept (Jouni, 2026-12-24).
 *   v1.7.1 — 2026-12-24 — A data map with a field of another type gives a register from what it does
 *     say, and stops no other app's (F-69c6e23fb5); a place that names a country outside the EU and the
 *     EEA beside a member state is outside (F-3499dd1bb4); the personal-data mark is read by
 *     services/data-map-record/map-read.ts (coherence C2; security review portion 52).
 *   v1.7.0 — 2026-12-06 — nodeHosting(), nodeStorePlaces() and the store words: the hosting and the
 *     node's file stores as one reading, which the privacy proof takes instead of a copy of its own.
 *   v1.6.1 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.6.0 — 2026-11-19 — An organism that declared itself an anti-money-laundering obliged entity
 *     gets the draft register `org-kyc` of its customer due diligence (wish-kyc-aml-aimeatiin-suunnitelma-ja-design).
 *   v1.5.3 — 2026-11-05 — Moved unchanged from src/services/compliance-derived.ts to src/services/compliance/derived.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.5.2 — 2026-11-01 — The note also names the model that reads pictures, when it is another one.
 *   v1.5.1 — 2026-11-01 — A region row's note names the node's default model (Jouni, 2026-11-01 02.54).
 *   v1.5.0 — 2026-11-01 — Each OpenRouter region row carries its transfer basis (eu: adequacy for the
 *     UK and Switzerland; us and any: SCC) with a note, and the own-key choice (ai.region_mode own)
 *     adds a row for each person's own key (Jouni, 2026-11-01).
 *   v1.4.0 — 2026-10-31 — The node's OpenRouter key is one processor per region it can reach (eu, us,
 *     any; ai/openrouter-region.ts regionsInUse), eu and us with their country.
 *   v1.3.0 — 2026-10-29 — An app gets a register only when someone other than its user can read its
 *     personal data (compliance-app-reach.ts) or it keeps regulated data; other data only its owner
 *     sees is in the node's new `node-user-content` record. On aimeat.io every app that kept
 *     anything read as unlawful.
 *   v1.2.0 — 2026-10-28 — An app's register carries its regulated data domains: the ones its map's
 *     personal rows state (evidence), or the ones the map's words point to (proposed), so the label
 *     floor and the DPIA duty can follow employment and health data an app keeps.
 *   v1.1.1 — 2026-10-26 — A map whose `leaves` are sentences gives those sentences as recipients
 *     ("undefined → undefined" on example-outreach).
 *   v1.1.0 — 2026-10-25 — A map row with no personal-data mark is unsaid (or personal when it is
 *     schema:Person) instead of skipped, and its family is read from `key` too; a country written as
 *     a cloud region ("Sweden Central (EU/EEA)") is read for the member state in it.
 *   v1.0.0 — 2026-10-23 — Initial (plan doc-mvlftkh9zmc9, C1.3, C1.4, C1.6, C4.1, C4.2, C6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { nodeAiProviders, NODE_OPENROUTER_ID } from '../ai/providers.js';
import { nodePictureModel, nodeTextModel, regionModeOf, regionsInUse, REGION_COUNTRY, REGION_HOSTS, type OpenRouterRegion } from '../ai/openrouter-region.js';

/** What each region's transfer basis rests on, as the records of processing state it. */
const REGION_TRANSFER_NOTE: Readonly<Record<OpenRouterRegion, string>> = {
  eu: 'Prompts and answers are processed in the EU/EEA, or in the United Kingdom or Switzerland under the EU adequacy decisions. OpenRouter keeps account, billing and security records in the United States under the SCC in its data processing agreement.',
  us: 'Prompts and answers are processed in the United States, under the SCC in OpenRouter\'s data processing agreement.',
  any: 'Prompts and answers can be processed by the model\'s provider in any country; transfers outside the EEA rest on the SCC in OpenRouter\'s data processing agreement.',
};
import { readAppDataMap } from '../data-map/data-map-store.js';
import { appAiSignals } from '../data-map-record/app-signals.js';
import { appReach, type AppReachReading } from './app-reach.js';
import { classifyUseCase, type ComplianceRiskVerdict } from '../compliance-record/register.js';
import { COMPLIANCE_FRAMEWORKS } from '../../data/compliance-frameworks.js';
import { readDoc } from '../compliance-record/docs.js';
import type { ComplianceFrameworkAnswers, ComplianceProcessor, ComplianceRegister } from '../compliance-record/docs-schemas.js';
import { familyOf, heldRows, leavesOf, personalMarkOf, textOf } from '../data-map-record/map-read.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { readNodeStores } from '../file-store/node-file-stores.js';
import type { StoreTarget } from '../file-store/store-target.js';

const EVIDENCE = 'evidence' as const;

/** EU and EEA member states, by ISO 3166 alpha-2 code and English name, lower case. */
export const EEA = new Set([
  'at', 'be', 'bg', 'hr', 'cy', 'cz', 'dk', 'ee', 'fi', 'fr', 'de', 'gr', 'hu', 'ie', 'it', 'lv', 'lt', 'lu', 'mt', 'nl', 'pl', 'pt', 'ro', 'sk', 'si', 'es', 'se', 'is', 'li', 'no',
  'austria', 'belgium', 'bulgaria', 'croatia', 'cyprus', 'czechia', 'denmark', 'estonia', 'finland', 'france', 'germany', 'greece', 'hungary', 'ireland', 'italy', 'latvia', 'lithuania', 'luxembourg', 'malta', 'netherlands', 'poland', 'portugal', 'romania', 'slovakia', 'slovenia', 'spain', 'sweden', 'iceland', 'liechtenstein', 'norway', 'suomi',
]);

const src = (fields: string[]) => Object.fromEntries(fields.map(f => [f, EVIDENCE]));

/** C1.3: the registers every node keeps, as a draft. */
export function nodeRegistersDraft(config: Pick<AimeatConfig, 'operator' | 'consentAuditRetentionDays'>): ComplianceRegister[] {
  const controller = [config.operator?.name, config.operator?.email].filter(Boolean).join(', ') || undefined;
  const common = { role: 'controller' as const, controller, reviewEveryMonths: 12 };
  return [
    {
      id: 'node-accounts', title: 'User accounts', type: 'personal', purpose: 'service-operation', ...common,
      legalBasis: ['contract'], subjects: ['account holders'],
      dataCategories: ['account name', 'e-mail address', 'password hash', 'profile', 'sign-in methods'],
      retentionMonths: null, retentionText: 'Until the account is deleted; the person deletes it on their profile.',
      source: 'The person, at registration.',
      answerSources: src(['type', 'purpose', 'role', 'subjects', 'dataCategories', 'retentionText', 'source']),
    },
    {
      id: 'node-security-log', title: 'Sign-in and security log', type: 'personal', purpose: 'service-operation', ...common,
      legalBasis: ['legitimate-interests'], subjects: ['account holders', 'visitors who try to sign in'],
      dataCategories: ['account name', 'IP address', 'time', 'refused requests'],
      source: 'The node, when a request is made.',
      answerSources: src(['type', 'purpose', 'role', 'subjects', 'dataCategories', 'source']),
    },
    {
      id: 'node-consent', title: 'Consent ledger', type: 'personal', purpose: 'service-operation', ...common,
      legalBasis: ['legal-obligation'], subjects: ['account holders'],
      dataCategories: ['who granted what to whom', 'when', 'when revoked'],
      retentionMonths: config.consentAuditRetentionDays ? Math.ceil(config.consentAuditRetentionDays / 30) : null,
      source: 'The person, when they grant or revoke.',
      answerSources: src(['type', 'purpose', 'role', 'subjects', 'dataCategories', 'retentionMonths', 'source']),
    },
    {
      id: 'node-ai-usage', title: 'AI usage ledger', type: 'personal', purpose: 'service-operation', ...common,
      legalBasis: ['contract'], subjects: ['account holders', 'their agents'],
      dataCategories: ['who called which model', 'tokens', 'cost', 'time'],
      source: 'The node, on every AI call it makes.',
      answerSources: src(['type', 'purpose', 'role', 'subjects', 'dataCategories', 'source']),
    },
    {
      // What a person keeps in their own account through an app only they see (compliance-app-reach.ts,
      // `self`). One record for every such app: the app's maker never receives the data, so the app
      // has no register of its own (Jouni, 2026-10-29).
      id: 'node-user-content', title: 'Content people keep in their own account', type: 'personal', purpose: 'service-operation', ...common,
      legalBasis: ['contract'], subjects: ['account holders'],
      dataCategories: ['what the person writes, saves and generates in apps only they and their own agents can read'],
      retentionMonths: null, retentionText: 'Until the person deletes it or their account.',
      source: 'The person, through the apps they use.',
      answerSources: src(['type', 'purpose', 'role', 'subjects', 'dataCategories', 'retentionText', 'source']),
    },
  ];
}

/**
 * C1.4, C1.6: an app's register from its data map. Null when the app has no map: nobody has said
 * what it keeps, which the report names as a gap.
 *
 * Only an app whose personal data someone other than its user can read gets one (`reach` shared,
 * exposed or unknown, compliance-app-reach.ts), or one that keeps regulated data (a domain stated
 * or read from the map's words), whoever reads it. Other data only its owner sees is the person's
 * own account content, in the node's `node-user-content` record, and `unstated` names only the
 * unsaid rows others can read: whether a row only its owner sees is personal asks nothing of the app.
 */
export async function appRegisterDraft(
  storage: Storage, ownerGhii: string, filename: string,
): Promise<{ register: ComplianceRegister | null; unstated: string[]; hasMap: boolean; reach: AppReachReading }> {
  const map = await readAppDataMap(storage, ownerGhii, appDataMapId(filename));
  const reach = appReach(map);
  if (!map) return { register: null, unstated: [], hasMap: false, reach };
  // The regulated domains: stated on a row, or read from the map's words when no row states one.
  // A register whose every domain a row states carries them as evidence; one that rests on a
  // proposal says so, and a person decides before the label floor and the DPIA duty follow it.
  const found = appAiSignals(map).domains;
  // A row only its user sees still needs a record when it holds regulated data (employment, health,
  // children and the rest): TaskGrid kept colleagues' competence ratings in one person's private
  // memory, data about other people that an employer answers for, whoever can read it.
  const regulated = new Set(found.flatMap(d => d.rows));
  const beyondOwner = new Set(reach.rows.filter(r => r.reach !== 'self').map(r => r.what));
  const personal = heldRows(map).filter(r => personalMarkOf(r) === 'yes'
    && ((reach.reach !== 'none' && reach.reach !== 'self' && beyondOwner.has(familyOf(r))) || regulated.has(familyOf(r))));
  const unstated = reach.personalUnstated;
  const keptForever = personal.some(r => r.keptFor === 'until-deleted' || r.keptFor === 'append-only');
  const domains = [...new Set(found.map(d => d.domain))];
  const domainSource = found.some(d => d.source === 'proposed') ? 'proposed' as const : EVIDENCE;
  return {
    hasMap: true, unstated, reach,
    register: personal.length ? {
      id: `app-${appDataMapId(filename).replace(/[^A-Za-z0-9_-]+/g, '-')}`,
      title: textOf(map.what).slice(0, 120) || filename, type: 'personal', role: 'controller',
      purposeText: textOf(map.usedFor).slice(0, 2000) || undefined,
      dataCategories: personal.map(r => `${familyOf(r)}: ${textOf(r.holds)}`.slice(0, 300)),
      recipients: leavesOf(map).map(l => l.text.slice(0, 300)),
      retentionText: keptForever ? 'Kept until deleted (data map).' : undefined,
      ...(domains.length ? { domains } : {}),
      containers: [{ kind: 'app', app: filename }], reviewEveryMonths: 12,
      answerSources: {
        ...src(['type', 'purposeText', 'dataCategories', 'recipients', 'retentionText', 'containers']),
        ...(domains.length ? { domains: domainSource } : {}),
      },
    } : null,
  };
}

/**
 * The record of processing every anti-money-laundering obliged organism keeps for its customer due
 * diligence (services/kyc/; AMLR art. 19–28, 77). The law is its legal basis, so a person reviews it
 * rather than decides it.
 */
function kycRegisterDraft(organismId: string): ComplianceRegister {
  return {
    id: 'org-kyc', title: 'Customer due diligence (anti-money-laundering)', type: 'personal',
    // The schema has no purpose value for a legal obligation; the customers are the subjects.
    purpose: 'customer', role: 'controller',
    purposeText: 'Knowing the customer as the anti-money-laundering regulation requires: identifying customers and their beneficial owners, screening them against sanctions, rating their risk and reporting suspicions (Regulation (EU) 2024/1624, art. 19–28, 69).',
    legalBasis: ['legal-obligation'],
    subjects: ['customers', 'beneficial owners of customers', 'representatives'],
    dataCategories: [
      'name, birth date, nationality, address',
      'identity document or bank identification (method, level, time)',
      'beneficial ownership',
      'purpose of the relationship and source of funds',
      'PEP status',
      'sanctions screening results',
      'risk rating and its grounds',
      'suspicions and reports to the FIU (officers only)',
    ],
    retentionMonths: 60,
    retentionText: 'Five years after the relationship ends (AMLR art. 77), longer only with the compliance officer\'s recorded ground (at most ten years); a suspicion at least five years and as long as the customer\'s card; then purged by the server.',
    source: 'The customer, public registers, the EU and UN sanctions lists.',
    recipients: ['Financial Intelligence Unit (Rahanpesun selvittelykeskus), when a suspicion is reported'],
    containers: [{ kind: 'organism', organism_id: organismId }], reviewEveryMonths: 12,
    answerSources: src(['type', 'purpose', 'purposeText', 'role', 'legalBasis', 'subjects', 'dataCategories', 'retentionMonths', 'retentionText', 'source', 'recipients', 'containers']),
  };
}

/**
 * C1.4: an organism's member register, and its workspaces as containers to sort. An organism that
 * declared itself an anti-money-laundering obliged entity (a `declaration` in its compliance document
 * `aml`) also gets its customer due diligence register. `obliged` says so when the caller already
 * knows; otherwise, given `nodeId`, the organism's `aml` document is read. With neither, the organism
 * counts as not obliged, as before.
 */
export async function organismRegisterDraft(
  storage: Storage, organismId: string, opts: { obliged?: boolean; nodeId?: string } = {},
): Promise<ComplianceRegister[]> {
  const organism = await storage.getOrganism(organismId);
  if (!organism) return [];
  const obliged = opts.obliged ?? (opts.nodeId
    ? (await readDoc(storage, opts.nodeId, 'aml', { kind: 'organism', organismId })).items.some(i => i.type === 'declaration')
    : false);
  return [{
    id: 'org-members', title: `Members of ${organism.name}`.slice(0, 300), type: 'personal', purpose: 'member', role: 'controller',
    legalBasis: ['contract'], subjects: ['members', 'invited people'],
    dataCategories: ['account name', 'role', 'membership status', 'invitations'],
    retentionText: 'While the membership lasts, and until the organism is deleted.',
    containers: [{ kind: 'organism', organism_id: organismId }], reviewEveryMonths: 12,
    answerSources: src(['type', 'purpose', 'role', 'subjects', 'dataCategories', 'retentionText', 'containers']),
  }, ...(obliged ? [kycRegisterDraft(organismId)] : [])];
}

/** The host of a provider's base URL, or '' when it has none or it does not parse. */
function hostOf(baseUrl: string | undefined | null): string {
  if (!baseUrl || !URL.canParse(baseUrl)) return '';
  return new URL(baseUrl).host;
}

/** C4.1: the processors the configuration names. The operator adds the contract, country and basis. */
export function derivedProcessors(config: AimeatConfig): ComplianceProcessor[] {
  const out: ComplianceProcessor[] = [];
  for (const p of nodeAiProviders(config)) {
    if (!p.leaves) continue;
    // The node's OpenRouter key is one processor per region it can reach, each with its own country
    // (ai/openrouter-region.ts). `any` keeps the id the single entry had, so what the operator wrote
    // about it stays attached.
    if (p.id === NODE_OPENROUTER_ID) {
      const model = nodeTextModel(config);
      const picture = nodePictureModel(config);
      for (const r of regionsInUse(config)) {
        // The transfer basis each region stands on (Jouni, 2026-11-01): the EU region is the EU/EEA,
        // with the United Kingdom and Switzerland under adequacy decisions; the United States and any
        // country rest on the SCC in OpenRouter's data processing agreement, which also covers the
        // account and billing records OpenRouter keeps in the United States whatever the region.
        out.push({
          id: r === 'any' ? 'ai-node-openrouter' : `ai-node-openrouter-${r}`,
          name: `This node's OpenRouter key (${REGION_HOSTS[r]})`, service: 'ai', host: REGION_HOSTS[r],
          ...(r === 'any' ? {} : { country: REGION_COUNTRY[r] }),
          transferBasis: r === 'eu' ? 'adequacy' : 'scc',
          // The model is not a processor; the note names it so the record says what runs there.
          notes: `${REGION_TRANSFER_NOTE[r]}${model ? ` The node's default model for the chat and the agents is ${model}.` : ''}${picture ? ` Pictures are read by ${picture}.` : ''}`,
          answerSources: src(r === 'any' ? ['name', 'service', 'host', 'transferBasis'] : ['name', 'service', 'host', 'country', 'transferBasis']),
        });
      }
      continue;
    }
    const host = hostOf(p.baseUrl);
    out.push({ id: `ai-${p.id}`.replace(/[^A-Za-z0-9._-]+/g, '-'), name: p.title || p.id, service: 'ai', ...(host ? { host } : {}), answerSources: src(['name', 'service', 'host']) });
  }
  // The own-key choice (ai.region_mode own): the node holds no AI key; each person's own OpenRouter
  // key runs under that person's own agreement, which the record names so the register is complete.
  if (regionModeOf(config) === 'own' && !out.some(p => p.id.startsWith('ai-node-openrouter'))) {
    out.push({
      id: 'ai-person-openrouter', name: 'Each person\'s own OpenRouter key', service: 'ai', host: REGION_HOSTS.any,
      transferBasis: 'scc',
      notes: 'The node holds no shared AI key (ai.region_mode own). Each person adds their own OpenRouter key and uses it under their own agreement with OpenRouter, Inc. (United States); the region is their own choice in their AI settings.',
      answerSources: src(['name', 'service', 'host', 'transferBasis']),
    });
  }
  if (config.smtpHost) out.push({ id: 'email-smtp', name: config.smtpHost, service: 'email', host: config.smtpHost, answerSources: src(['name', 'service', 'host']) });
  const op = config.operator;
  if (op?.hostingName) {
    out.push({
      id: 'hosting', name: op.hostingName, service: 'hosting', ...(op.hostingLocation ? { country: op.hostingLocation } : {}),
      ...(op.hostingUrl ? { host: op.hostingUrl } : {}), answerSources: src(['name', 'service', 'country', 'host']),
    });
  }
  return out;
}

/** The processors as one list: the derived ones with what the operator wrote merged over, then the operator's own. */
export function processorsView(derived: ComplianceProcessor[], stored: ComplianceProcessor[]): Array<ComplianceProcessor & { derived: boolean }> {
  const byId = new Map(stored.map(p => [p.id, p]));
  const merged = derived.map(d => ({ ...d, ...(byId.get(d.id) ?? {}), derived: true }));
  const ids = new Set(derived.map(d => d.id));
  return [...merged, ...stored.filter(p => !ids.has(p.id)).map(p => ({ ...p, derived: false }))];
}

/**
 * Where the node is hosted, as the processor list states it: the derived `hosting` row with what
 * the operator wrote about it merged over. The privacy proof reads this, so a proof and the records
 * of processing name the same hosting.
 */
export async function nodeHosting(deps: { storage: Storage; config: AimeatConfig }): Promise<{ name: string | null; location: string | null }> {
  const stored = await readDoc(deps.storage, deps.config.nodeId, 'processors', { kind: 'node' });
  const hosting = processorsView(derivedProcessors(deps.config), (stored as { items?: ComplianceProcessor[] } | null)?.items ?? [])
    .find(p => p.service === 'hosting');
  return { name: hosting?.name || null, location: hosting?.country || null };
}

/** A store's place without the names that identify it: the kind, and for S3 the host or the region. */
export function storePlaceWords(t: StoreTarget): { kind: 's3' | 'azure'; host: string | null; region: string | null } {
  if (t.kind === 'azure') return { kind: 'azure', host: null, region: null };
  const host = t.endpoint && URL.canParse(t.endpoint) ? new URL(t.endpoint).host : null;
  return { kind: 's3', host, region: host ? null : t.region || null };
}

/** The store the environment names (file_store.* settings), as a target; null when none is set. */
export function envStoreTarget(config: AimeatConfig, kind: string): StoreTarget | null {
  if (kind === 's3') {
    return { kind: 's3', endpoint: config.fileStoreS3Endpoint ?? '', region: config.fileStoreS3Region || 'us-east-1', bucket: config.fileStoreS3Bucket, addressing: 'auto' };
  }
  if (kind === 'azure') return { kind: 'azure', account: '', container: '', endpoint: '' };
  return null;
}

/**
 * The node's own file stores, outside its database: the stores the operator added and the one the
 * environment names, as places, and whether files stay in the database. The one reading of where
 * the node keeps files; the privacy proof states it.
 */
export async function nodeStorePlaces(deps: { storage: Storage; config: AimeatConfig }): Promise<{
  stores: Array<{ kind: 's3' | 'azure'; host: string | null; region: string | null }>; filesInDatabase: boolean;
}> {
  const { config } = deps;
  const nodeStores = await readNodeStores(deps);
  const stores = nodeStores.stores.map(e => storePlaceWords(e.target));
  const env = envStoreTarget(config, config.fileStore === 's3' || config.fileStore === 'azure' ? config.fileStore : '');
  if (env) stores.push(storePlaceWords(env));
  return { stores, filesInDatabase: !nodeStores.default && !env };
}

/** A text's words, lower case, with one space around each, so a name of several words is found whole. */
const asWords = (text: string): string => ` ${text.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean).join(' ')} `;

/** Regions that are part of the EU though they have a code of their own, and the codes of the EU itself. */
const EU_REGION_CODES = new Set(['ax', 'gf', 'gp', 'mq', 'yt', 're', 'mf', 'ic', 'ea', 'eu', 'ez']);

/** The names of the countries outside the EU and the EEA, as asWords writes them: the runtime's own list, and the short names people write. */
const OUTSIDE_NAMES: readonly string[] = (() => {
  const names = new Intl.DisplayNames('en', { type: 'region', fallback: 'none' });
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  const found = letters.flatMap(a => letters.map(b => a + b)).flatMap(code => {
    const name = names.of(code)?.toLowerCase();
    return !name || EEA.has(code.toLowerCase()) || EEA.has(name) || EU_REGION_CODES.has(code.toLowerCase()) ? [] : [asWords(name)];
  });
  return [...new Set([...found, ...['us', 'usa', 'america', 'uk', 'great britain', 'england', 'scotland', 'wales', 'northern ireland', 'turkey'].map(asWords)])];
})();

/**
 * Is a country, as written, inside the EU or the EEA? Unknown when nothing is written. A place is
 * written with the country in it ("Sweden Central (EU/EEA)", "Helsinki, Finland"), so a member state's
 * name anywhere in the text as a whole word counts; a two-letter code counts only as the whole text,
 * because "it" or "no" inside a sentence is not Italy or Norway. A text that also names a country
 * outside is outside, because a part of the data goes there: "United States and Ireland".
 */
export function inEea(country: string | undefined): boolean | null {
  const text = country?.trim().toLowerCase();
  if (!text) return null;
  if (EEA.has(text)) return true;
  const words = asWords(text);
  return words.split(' ').some(word => word.length > 2 && EEA.has(word)) && !OUTSIDE_NAMES.some(name => words.includes(name));
}

/** C4.2: every processor outside the EU and the EEA, or whose country nobody wrote. */
export function transfersOf(processors: ComplianceProcessor[]): Array<{ processor: string; country: string | null; basis: string | null; known: boolean }> {
  return processors
    .filter(p => inEea(p.country) !== true)
    .map(p => ({ processor: p.id, country: p.country ?? null, basis: p.transferBasis ?? null, known: inEea(p.country) !== null }));
}

/** C6: each framework the scope answers, with its verdict and the obligations of that verdict. */
export function frameworkVerdicts(doc: ComplianceFrameworkAnswers, scope: 'node' | 'organism'): Array<{
  id: string; name: { fi: string; en: string; es: string }; laws: string[]; verdict: ComplianceRiskVerdict; obligations: string[];
}> {
  return COMPLIANCE_FRAMEWORKS.filter(f => f.scopes.includes(scope)).map(f => {
    const verdict = classifyUseCase({ id: f.id, title: f.name.en, answers: doc.answers?.[f.id] ?? {} }, f.questionnaire);
    return { id: f.id, name: f.name, laws: f.laws, verdict, obligations: f.obligations[verdict.class] ?? [] };
  });
}
