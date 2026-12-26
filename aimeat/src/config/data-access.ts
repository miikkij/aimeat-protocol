/**
 * @file src/config/data-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may reach an owner's data, and how long the trail of it is kept: the consent
 *   layer's settings (moved here unchanged from config.ts, which is at the line ceiling) and the
 *   classification switch (TARGET-082).
 *
 *   CLASSIFICATION IS OFF BY DEFAULT. Off, no read, write, AI call or export changes. `owner` lets
 *   each owner switch it on for their own content; `all` switches it on for every owner, and an
 *   owner cannot switch it off, because that would dilute the node's setting.
 * @structure ClassificationMode · ClassificationConfig · CLEARANCE_ID_PATTERN · parseAgentClearanceDefault() ·
 *   dataAccessDefaults()
 * @usage
 *   import { dataAccessDefaults } from './data-access.js';
 *   const config = { ...dataAccessDefaults(), ... };
 * @version-history
 *   2026-12-25 — complianceReportRetentionDays (AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS, 1826, five years;
 *     security review, item 52.3; Jouni, 2026-12-24).
 *   2026-12-23 — regulatedAiModes is read by textList: comma-separated, or a JSON array (security review
 *     portion 50, C1).
 *   v1.10.0 — 2026-11-21 — regulatedAiModes (AIMEAT_COMPLIANCE_REGULATED_AI_MODES, `domain=mode`
 *     entries): what an outside AI model gets of a regulated domain's content (feature audit item 1.3).
 *   2026-12-23 — kycListMaxAgeDays (AIMEAT_KYC_LIST_MAX_AGE_DAYS, 3): an older sanctions list clears nobody
 *     (security review portion 44, F-1737fe346c).
 *   v1.9.0 — 2026-11-14 — balancingTest (AIMEAT_COMPLIANCE_BALANCING_TEST: required | optional, the
 *     default | off): whether the node asks for the balancing test of an app on legitimate interests.
 *   v1.9.0 — 2026-11-15 — appPartyMax (AIMEAT_APP_PARTY_MAX, 10 000): the most people one app holds,
 *     now that the parties are rows and not one memory value.
 *   v1.8.0 — 2026-11-02 — secaudit2026nov02d round 13: appPartySignupsPerHour
 *     (AIMEAT_APP_PARTY_SIGNUPS_PER_HOUR, 30) and appPartyPendingHours (AIMEAT_APP_PARTY_PENDING_HOURS,
 *     24); 0 is no limit for each.
 *   v1.9.0 — 2026-11-19 — kycSanctionsSources (AIMEAT_KYC_SANCTIONS_SOURCES) and kycAi (AIMEAT_KYC_AI:
 *     local, the code default | node | off) for customer due diligence (services/kyc/).
 *   v1.8.0 — 2026-11-19 — amlMode (AIMEAT_AML_MODE: report, the code default | none | owners | node):
 *     whether this node or its owners do work the EU anti-money-laundering regulation (2024/1624)
 *     makes an obliged entity's (services/aml/; decision-aml-velvoitteet-ovat-operaattorin-aktivoima-tila).
 *   v1.7.0 — 2026-11-02 — partyPurchasesPerHour (AIMEAT_PARTY_PURCHASES_PER_HOUR, 20, 0 = no limit):
 *     purchases one address may open an hour without a party key (secaudit2026nov02d round 13).
 *   v1.6.0 — 2026-11-01 — The Dataspace Protocol provider's settings (config-dataspace.ts) are spread in
 *     here, beside the other settings of data leaving the node (plan doc-mvwxcas3dom3, D8).
 *   v1.5.0 — 2026-11-01 — partySelfRegistration (AIMEAT_PARTY_SELF_REGISTRATION: off, the default |
 *     apps-ask | on; plan doc-mvwxcas3dom3, D4.3).
 *   v1.4.0 — 2026-11-01 — dataIntermediation (AIMEAT_DATA_INTERMEDIATION: report, the code default |
 *     none | node | owners; plan doc-mvwxcas3dom3, D7.1).
 *   v1.3.0 — 2026-11-01 — shareMaxDays (AIMEAT_SHARE_MAX_DAYS, 365) and partyReadsPerMinute
 *     (AIMEAT_PARTY_READS_PER_MINUTE, 60): the longest named share and an outside party's read rate
 *     (plan doc-mvwxcas3dom3, D2.9, D3.1).
 *   v1.2.0 — 2026-10-18 — agentClearanceDefault (AIMEAT_AGENT_CLEARANCE_DEFAULT): the clearance a new
 *     agent gets, '' = no limit (plan doc-mvdipuyqraas, L2.1).
 *   v1.1.0 — 2026-10-11 — consentMaxPerUser (AIMEAT_CONSENT_MAX_PER_USER) removed: no code read it.
 *   v1.0.0 — 2026-09-29 — Initial. consentEnabled, consentAuditRetentionDays, accountEventWindow,
 *     executionLogRetentionDays and consentMaxPerUser moved from config.ts unchanged;
 *     classificationMode added (AIMEAT_CLASSIFICATION, TARGET-082).
 */

import { dataspaceDefaults } from './dataspace.js';
import { textList } from './list-text.js';
import { parseAiModeEntry } from '../data/compliance-domains.js';

/** The node's classification switch. */
export type ClassificationMode = 'off' | 'owner' | 'all';

const CLASSIFICATION_MODES: readonly ClassificationMode[] = ['off', 'owner', 'all'];

/**
 * Named here rather than in config-types.ts, for the reason config/decide.ts gives: AimeatConfig
 * extends this interface, and the spread in loadConfig is where the compiler checks the two agree.
 */
export interface ClassificationConfig {
  /** off (default): nothing changes. owner: each owner decides for their own content. all: on for everyone. */
  classificationMode: ClassificationMode;
  /**
   * The clearance a NEW agent gets: the id of the highest classification label it may read (plan
   * doc-mvdipuyqraas, L2.1). '' (the default, decision 10.5) = no limit, today's behaviour. Agents
   * that already exist keep what they have. Matters only while classification is on.
   */
  agentClearanceDefault: string;
}

/** A label id as the classification policy writes one (levels.ts ID); '' is none. */
export const CLEARANCE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** The setting's value, or '' for anything that is not a label id. */
export function parseAgentClearanceDefault(v: unknown): string {
  return typeof v === 'string' && CLEARANCE_ID_PATTERN.test(v) ? v : '';
}

/** An unknown value is `off`, the one that changes nothing. */
export function parseClassificationMode(v: unknown): ClassificationMode {
  return CLASSIFICATION_MODES.find(m => m === v) ?? 'off';
}

/** The consent layer's settings and the classification switch, from the environment. */
export function dataAccessDefaults() {
  return {
    consentEnabled: process.env.AIMEAT_CONSENT_ENABLED !== 'false',
    consentAuditRetentionDays: parseInt(process.env.AIMEAT_CONSENT_AUDIT_RETENTION_DAYS ?? '365', 10),
    accountEventWindow: parseInt(process.env.AIMEAT_ACCOUNT_EVENT_WINDOW ?? '100', 10),
    executionLogRetentionDays: parseInt(process.env.AIMEAT_EXECUTION_LOG_RETENTION_DAYS ?? '30', 10),
    classificationMode: parseClassificationMode(process.env.AIMEAT_CLASSIFICATION),
    agentClearanceDefault: parseAgentClearanceDefault(process.env.AIMEAT_AGENT_CLEARANCE_DEFAULT),
    // The longest a named share to an outside party may last, in days (services/parties/shares.ts).
    shareMaxDays: positiveInt(process.env.AIMEAT_SHARE_MAX_DAYS, 365, 3650),
    // How many reads one outside party may make a minute; past it 429 (services/parties/read-gate.ts).
    partyReadsPerMinute: positiveInt(process.env.AIMEAT_PARTY_READS_PER_MINUTE, 60, 100_000),
    // How many purchases one address may open an hour without a party key (routes/exchange-party-buy.ts).
    // 0 is no limit; a party buying again with its key is not counted.
    partyPurchasesPerHour: countOrDefault(process.env.AIMEAT_PARTY_PURCHASES_PER_HOUR, 20, 100_000),
    // Whether this node runs a data intermediation service (EU 2022/868), and who provides it
    // (services/data-intermediation/). report, the code default, refuses nothing.
    dataIntermediation: parseDataIntermediationMode(process.env.AIMEAT_DATA_INTERMEDIATION),
    // Whether the node asks for the balancing test of an app on legitimate interests (services/compliance/internal/lia-need.ts).
    // optional, the default: the test is there to use and nothing asks for it.
    balancingTest: parseBalancingTestMode(process.env.AIMEAT_COMPLIANCE_BALANCING_TEST),
    // What an outside AI model gets of a regulated domain's content, per domain (services/compliance/regulated-ai.ts).
    // Empty, the default: every domain is notify, which sends as before and writes a mark.
    regulatedAiModes: parseRegulatedAiModes(process.env.AIMEAT_COMPLIANCE_REGULATED_AI_MODES),
    // Days a stored compliance report is kept, from its own date (services/compliance/stored-reports.ts):
    // five years by default, 0 = no end.
    complianceReportRetentionDays: parseReportRetentionDays(process.env.AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS),
    // Whether this node or its owners do anti-money-laundering obliged work (EU 2024/1624), and who
    // (services/aml/). report, the code default, refuses nothing and lists what it finds.
    amlMode: parseAmlMode(process.env.AIMEAT_AML_MODE),
    // Where the sanctions lists for customer due diligence come from (services/kyc/screening/store.ts):
    // empty = the EU and UN official lists; `eu-fsf=<url>,un=<url>` names them; `none` fetches nothing.
    kycSanctionsSources: (process.env.AIMEAT_KYC_SANCTIONS_SOURCES ?? '').trim(),
    // Days after the last good fetch when a list counts as too old to clear a customer (1-90, default 3).
    kycListMaxAgeDays: positiveInt(process.env.AIMEAT_KYC_LIST_MAX_AGE_DAYS, 3, 90),
    // Which AI models may read customer due diligence data on this server (services/kyc/ai.ts):
    // local (the default) | node | off.
    kycAi: parseKycAi(process.env.AIMEAT_KYC_AI),
    // Whether an app's own users may register as outside parties of its owner (services/app-parties/).
    // off, the default, refuses every signup; a node that shows its content to signed-in accounts only forces off.
    partySelfRegistration: parsePartySelfRegistration(process.env.AIMEAT_PARTY_SELF_REGISTRATION),
    // Signups to apps one network address may make in an hour (routes/app-parties.ts); 0 = no limit.
    appPartySignupsPerHour: wholeNumber(process.env.AIMEAT_APP_PARTY_SIGNUPS_PER_HOUR, 30, 100_000),
    // Hours an unconfirmed app signup keeps its place after its last link (services/app-parties/); 0 = always.
    appPartyPendingHours: wholeNumber(process.env.AIMEAT_APP_PARTY_PENDING_HOURS, 24, 8760),
    // The most people one app holds (services/app-parties/); at least 1.
    appPartyMax: Math.max(1, wholeNumber(process.env.AIMEAT_APP_PARTY_MAX, 10_000, 1_000_000)),
    // The Eclipse Dataspace Protocol provider (services/dataspace/): off, and every list empty, by default.
    ...dataspaceDefaults(),
  };
}

/**
 * Whether people register to an app as its outside parties (plan doc-mvwxcas3dom3, D4.3). off: no
 * signup. apps-ask: an app's owner asks, and the operator approves each app. on: an app's owner
 * opens its signup.
 */
export type PartySelfRegistration = 'off' | 'apps-ask' | 'on';
export const PARTY_SELF_REGISTRATION_MODES: readonly PartySelfRegistration[] = ['off', 'apps-ask', 'on'];

/** An unknown value is `off`, the one that lets nobody register. */
export function parsePartySelfRegistration(v: unknown): PartySelfRegistration {
  return PARTY_SELF_REGISTRATION_MODES.find(m => m === v) ?? 'off';
}

/**
 * The data intermediation setting (plan doc-mvwxcas3dom3, D7.1). report: nothing is refused, the
 * compliance report lists the findings. none: the node intermediates nothing, so an offering that
 * delivers data is not listed to everyone. node: the operator is the provider. owners: an owner or an
 * organism that declared itself a provider may run an open marketplace; everyone else is as none.
 */
export type DataIntermediationMode = 'report' | 'none' | 'node' | 'owners';
export const DATA_INTERMEDIATION_MODES: readonly DataIntermediationMode[] = ['report', 'none', 'node', 'owners'];

/** An unknown value is `report`, the one that refuses nothing. */
export function parseDataIntermediationMode(v: unknown): DataIntermediationMode {
  return DATA_INTERMEDIATION_MODES.find(m => m === v) ?? 'report';
}

/**
 * The balancing test of an app whose record of processing names legitimate interests (GDPR art.
 * 6(1)(f)). required: a missing, unapproved or reopened test is a compliance gap, and a publish, a
 * data map write and a register write say when one is due. optional: the draft, the save, the
 * approval and the files work, and nothing asks for a test. off: no test is drafted or written, and
 * the tests stored before stay readable (a closed environment that does not keep them).
 */
export type BalancingTestMode = 'required' | 'optional' | 'off';
export const BALANCING_TEST_MODES: readonly BalancingTestMode[] = ['required', 'optional', 'off'];

/** An unknown value is `optional`, the default. */
export function parseBalancingTestMode(v: unknown): BalancingTestMode {
  return BALANCING_TEST_MODES.find(m => m === v) ?? 'optional';
}

/** Days a stored compliance report is kept when nothing else is set: five years. */
export const REPORT_RETENTION_DEFAULT = 1826;

/**
 * Whether `v` is a retention time of the stored compliance reports: 0, no end, or 31 to 36500 whole days.
 * Under a month is refused, because the newest monthly report is what tells the schedule which month to
 * write next, and it stays stored until the next one is there.
 */
export const isReportRetentionDays = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && (v === 0 || (v >= 31 && v <= 36_500));

/** The setting's value. One that is no retention time is the default, so a typing error deletes nothing sooner. */
export function parseReportRetentionDays(raw: string | undefined): number {
  const v = raw?.trim() ? Number(raw) : REPORT_RETENTION_DEFAULT;
  return isReportRetentionDays(v) ? v : REPORT_RETENTION_DEFAULT;
}

/**
 * The operator's mode per regulated domain, as `domain=mode` entries (`health=local,export-controlled=block`).
 * An entry with an unknown domain or mode is dropped, so a typo leaves that domain at notify, today's
 * behaviour; the config check (schema-data-access.ts) refuses such an entry when it is saved.
 */
export function parseRegulatedAiModes(v: unknown): string[] {
  const list = typeof v === 'string' ? textList(v) : Array.isArray(v) ? v : [];
  return list.map(e => (typeof e === 'string' ? e.trim() : '')).filter(e => parseAiModeEntry(e) !== null);
}

/**
 * The anti-money-laundering setting (Regulation (EU) 2024/1624; services/aml/). report: nothing is
 * refused, and the compliance report lists what could make this node or an owner an obliged entity.
 * none: neither the node nor its owners do obliged work, so an organism's declaration that it is an
 * obliged entity is refused. owners: an organism that declared itself an obliged entity and named its
 * compliance officer does that work here; the node holds no funds. node: the operator itself is an
 * obliged entity, and every owner's declaration is accepted too.
 */
export type AmlMode = 'report' | 'none' | 'owners' | 'node';
export const AML_MODES: readonly AmlMode[] = ['report', 'none', 'owners', 'node'];

/** An unknown value is `report`, the one that refuses nothing. */
/** Which AI models may read customer due diligence data: local (only a model on this machine), node (the
 * node's allowed models), off (none). Anything else reads as local, the careful one. */
export type KycAi = 'local' | 'node' | 'off';
export const KYC_AI_VALUES: readonly KycAi[] = ['local', 'node', 'off'];
export function parseKycAi(raw: string | undefined): KycAi {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'node' || v === 'off' ? v : 'local';
}

export function parseAmlMode(v: unknown): AmlMode {
  return AML_MODES.find(m => m === v) ?? 'report';
}

/** A whole number from 0 to `max`; anything else is `fallback`. */
function wholeNumber(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : fallback;
}

/** A whole number from 1 to `max`; anything else is `fallback`. */
function positiveInt(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : fallback;
}

/** A whole number from 0 (a limit's "no limit") to `max`, or the fallback for anything else. */
function countOrDefault(raw: string | undefined, fallback: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isInteger(n) && n >= 0 && n <= max ? n : fallback;
}
