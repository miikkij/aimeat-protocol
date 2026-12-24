/**
 * @file src/services/config/schema-data-access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The config rows for who may reach an owner's data (config/data-access.ts): the
 *   consent layer, the account-events window, the classification switch and the clearance a new
 *   agent gets. Their own file because config-schema.ts is at the line ceiling; spread into the
 *   schema where these rows stood. The Config tab groups each row by its dot path, so the two
 *   `classification.` rows stand together in its Classification section.
 * @structure DATA_ACCESS_CONFIG_FIELDS
 * @usage import { DATA_ACCESS_CONFIG_FIELDS } from './schema-data-access.js';
 * @version-history
 *   2026-12-23 — compliance.kyc_list_max_age_days (AIMEAT_KYC_LIST_MAX_AGE_DAYS, 3; security review portion 44).
 *   2026-12-22 — consent.app_party_signups_per_hour also counts sign-in requests and opened links, each on
 *     its own count (security review portion 30, F-4f3e6f1525).
 *   v1.8.1 — 2026-11-21 — compliance.regulated_ai_modes takes the mode drop.
 *   v1.8.0 — 2026-11-21 — compliance.regulated_ai_modes (AIMEAT_COMPLIANCE_REGULATED_AI_MODES): what an
 *     outside AI model gets of a regulated domain's content; an AI may only make it stricter.
 *   2026-11-04 — classification.mode carries `aiMayOnlyTighten`: off, owner, all from open to strict, and
 *     the refusal an AI gets for a looser value, worded as before (codebase analysis 2026-11-03, item B4).
 *   v1.7.0 — 2026-11-15 — consent.app_party_max (AIMEAT_APP_PARTY_MAX, 10 000): the most people one app holds.
 *   v1.6.0 — 2026-11-02 — consent.app_party_signups_per_hour and consent.app_party_pending_hours
 *     (secaudit2026nov02d round 13).
 *   v1.5.0 — 2026-11-02 — consent.party_purchases_per_hour (secaudit2026nov02d round 13).
 *   v1.4.0 — 2026-11-01 — The `dataspace` rows (config-schema-dataspace.ts; plan doc-mvwxcas3dom3, D8).
 *   v1.3.0 — 2026-11-01 — consent.party_self_registration (plan doc-mvwxcas3dom3, D4.3).
 *   v1.6.0 — 2026-11-19 — compliance.aml_mode (report | none | owners | node; services/aml/).
 *   v1.3.0 — 2026-11-14 — compliance.balancing_test (required | optional | off).
 *   v1.2.0 — 2026-11-01 — consent.data_intermediation (plan doc-mvwxcas3dom3, D7.1).
 *   v1.1.0 — 2026-11-01 — consent.share_max_days and consent.party_reads_per_minute (plan
 *     doc-mvwxcas3dom3, D2.9, D3.1).
 *   v1.0.0 — 2026-10-18 — consent.enabled, account_events.window, consent.audit_retention_days and
 *     classification.mode moved here from config-schema.ts unchanged (max-file-lines);
 *     classification.agent_clearance_default added (plan doc-mvdipuyqraas, L2.1).
 */
import { CLEARANCE_ID_PATTERN, type dataAccessDefaults } from '../../config/data-access.js';
import { aiModesOf, COMPLIANCE_DOMAINS, parseAiModeEntry, REGULATED_AI_MODES } from '../../data/compliance-domains.js';
import type { ConfigFieldShape, TightenOnly } from './field-def.js';
import { oneOf } from './schema-validators.js';
import { DATASPACE_CONFIG_FIELDS } from './schema-dataspace.js';

type DataAccessKey = keyof ReturnType<typeof dataAccessDefaults>;

/**
 * The classification switch (services/classification-run/switch.ts): off, owner, all from open to strict.
 * Turning it off, or from all to owner, gives protection away, so an AI does not make that change.
 */
const CLASSIFICATION_TIGHTEN: TightenOnly = {
  order: ['off', 'owner', 'all'],
  refusal: (from, to) => ({ message: `Changing classification from ${from} to ${to} gives protection away, so an AI does not make it. The operator makes it on the admin Config page, signed in themselves.` }),
};

/**
 * The mode per regulated domain (data/compliance-domains.ts RegulatedAiMode): notify, protect, drop, local,
 * block from open to strict. A change that leaves any domain more open than before gives protection
 * away, so an AI does not make it; a domain no entry names is notify.
 */
const modeRank = (list: unknown, domain: string): number =>
  REGULATED_AI_MODES.indexOf(aiModesOf(Array.isArray(list) ? list as string[] : [])[domain] ?? 'notify');
const REGULATED_AI_TIGHTEN: TightenOnly = {
  order: [],
  loosens: (from, to) => COMPLIANCE_DOMAINS.some(d => modeRank(to, d.id) < modeRank(from, d.id)),
  refusal: () => ({ message: 'That change leaves a regulated data domain more open to an outside AI model, so an AI does not make it. The operator makes it on the admin Config page, signed in themselves.' }),
};

export const DATA_ACCESS_CONFIG_FIELDS: ConfigFieldShape<DataAccessKey>[] = [
  { key: 'consentEnabled', dotPath: 'consent.enabled', envVar: 'AIMEAT_CONSENT_ENABLED', type: 'boolean', validate: v => typeof v === 'boolean', immutable: false, description: 'Consent layer enabled' },
  { key: 'accountEventWindow', dotPath: 'account_events.window', envVar: 'AIMEAT_ACCOUNT_EVENT_WINDOW', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 10, immutable: false, description: 'Events kept in an account live "what has happened" window before the oldest are archived', range: '10-10000' },
  { key: 'shareMaxDays', dotPath: 'consent.share_max_days', envVar: 'AIMEAT_SHARE_MAX_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 3650, immutable: false, description: 'The longest a named share of a data package to an outside party may last, in days. A share made without an end gets this many days; a later end is refused', range: '1-3650' },
  { key: 'partyReadsPerMinute', dotPath: 'consent.party_reads_per_minute', envVar: 'AIMEAT_PARTY_READS_PER_MINUTE', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100000, immutable: false, description: 'How many reads one outside party may make in a minute. Past it the read is refused with 429 and written to the owner\'s read log', range: '1-100000' },
  { key: 'partyPurchasesPerHour', dotPath: 'consent.party_purchases_per_hour', envVar: 'AIMEAT_PARTY_PURCHASES_PER_HOUR', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100000, immutable: false, description: 'How many purchases of a data package one address may open in an hour without an account or a party key. Past it the opening is refused with 429. A party buying again with its key is not counted. 0: no limit', range: '0-100000' },
  { key: 'dataIntermediation', dotPath: 'consent.data_intermediation', envVar: 'AIMEAT_DATA_INTERMEDIATION', type: 'string', ...oneOf('report', 'none', 'node', 'owners'), immutable: false, description: 'Whether this server runs a data intermediation service (EU Data Governance Act 2022/868) and who provides it. report: nothing is refused, and the Compliance page lists what could count as intermediation. none: the server intermediates no data, so an offering that delivers data is not listed to everyone. node: the operator is the provider and keeps the notification record. owners: an owner or organism that declared itself a provider may list data to everyone; everyone else is as none' },
  { key: 'partySelfRegistration', dotPath: 'consent.party_self_registration', envVar: 'AIMEAT_PARTY_SELF_REGISTRATION', type: 'string', ...oneOf('off', 'apps-ask', 'on'), immutable: false, description: 'Whether people may register to an app as its outside parties: an app\'s own users with no account on this server, who sign in with an e-mail link and see only what the app gives them. off: nobody registers. apps-ask: an app\'s owner asks, and the operator approves each app. on: an app\'s owner opens its signup. A server that shows its content to signed-in accounts only is always off' },
  { key: 'appPartySignupsPerHour', dotPath: 'consent.app_party_signups_per_hour', envVar: 'AIMEAT_APP_PARTY_SIGNUPS_PER_HOUR', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100000, immutable: false, description: 'How many times one network address may sign up to this server\'s apps in an hour, counted over every app. The same number, each on its own count, holds for asking for a sign-in link to an app and for opening one. Past it the request is refused with 429 until the hour has passed. 0: no limit', range: '0-100000' },
  { key: 'appPartyPendingHours', dotPath: 'consent.app_party_pending_hours', envVar: 'AIMEAT_APP_PARTY_PENDING_HOURS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 8760, immutable: false, description: 'How many hours a person who signed up to an app and never opened the mailed link keeps a place in the app\'s list of registered people, counted from the last link sent. After that the next signup to the app removes them, and their place counts no more toward the app\'s limit of people (consent.app_party_max). They can sign up again. 0: they keep the place until the app\'s owner removes them', range: '0-8760' },
  { key: 'appPartyMax', dotPath: 'consent.app_party_max', envVar: 'AIMEAT_APP_PARTY_MAX', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 1000000, immutable: false, description: 'The most people one app holds: the people who registered to it with an e-mail address and no account on this server, counted with the signups still waiting for their link. Past it a new signup is refused with 429 and the app\'s owner sees the app as full. A lower value does not remove anybody; it stops new signups until the app holds fewer', range: '1-1000000' },
  { key: 'regulatedAiModes', dotPath: 'compliance.regulated_ai_modes', envVar: 'AIMEAT_COMPLIANCE_REGULATED_AI_MODES', type: 'object', list: true, validate: v => Array.isArray(v) && v.every(e => parseAiModeEntry(e) !== null), refusal: 'Write each entry as domain=mode: a domain id such as health, and one of notify, protect, drop, local or block.', aiMayOnlyTighten: REGULATED_AI_TIGHTEN, immutable: false, description: 'What an AI model outside this server gets of a regulated data domain\'s content, one domain=mode entry per domain (health=local). notify (the default for a domain no entry names): the content goes as before, and each time a mark is written. protect: names, personal identity codes, phone numbers, e-mail and street addresses and bank account numbers are replaced with stable stand-ins first. drop: the same details are removed first, and the rest goes. local: only a model on this server reads it. block: no model reads it, a local one neither. A register may make its own data stricter, never more open. An exception in the Data Wallet opens protect, drop and local for one item; it does not open block, and such an attempt is marked as exceptional. An AI may only make this stricter' },
  { key: 'balancingTest', dotPath: 'compliance.balancing_test', envVar: 'AIMEAT_COMPLIANCE_BALANCING_TEST', type: 'string', ...oneOf('required', 'optional', 'off'), immutable: false, description: 'The balancing test of an app whose record of processing names legitimate interests (GDPR art. 6(1)(f)). required: a missing, unapproved or reopened test is a compliance gap, and publishing the app, writing its data map or its register says when one is due. optional (the default): the draft, the approval and the files work, and nothing asks for a test. off: no test is drafted or written; tests stored before stay readable.' },
  { key: 'amlMode', dotPath: 'compliance.aml_mode', envVar: 'AIMEAT_AML_MODE', type: 'string', ...oneOf('report', 'none', 'owners', 'node'), immutable: false, description: 'Whether this server or its owners do work the EU anti-money-laundering regulation (2024/1624) gives an obliged entity, and who. report (the default): nothing is refused, and the Compliance page lists what could make this server or an owner an obliged entity. none: neither the server nor its owners do obliged work, so an organism\'s declaration that it is an obliged entity is refused. owners: an organism that declared itself an obliged entity and named its compliance officer does that work here; the server holds no funds. node: the operator is an obliged entity itself and keeps its own declaration; owners\' declarations are accepted too' },
  { key: 'kycSanctionsSources', dotPath: 'compliance.kyc_sanctions_sources', envVar: 'AIMEAT_KYC_SANCTIONS_SOURCES', type: 'string', validate: v => typeof v === 'string' && (v === '' || v === 'none' || /^(?:(?:eu-fsf|un)=https?:\/\/[^,\s]+)(?:,(?:eu-fsf|un)=https?:\/\/[^,\s]+)?$/.test(v)), immutable: false, description: 'Where the sanctions lists for customer due diligence come from. Empty (the default): the EU consolidated financial sanctions list and the UN Security Council consolidated list, fetched once a day from their official addresses. none: nothing is fetched, and screening answers that no list is available. eu-fsf=<url>,un=<url>: other addresses for one or both, which may be on a private network', range: 'empty | none | eu-fsf=<url>,un=<url>' },
  { key: 'kycListMaxAgeDays', dotPath: 'compliance.kyc_list_max_age_days', envVar: 'AIMEAT_KYC_LIST_MAX_AGE_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 90, immutable: false, description: 'After how many days without a successful fetch a sanctions list counts as too old. A customer screened against such a list gets the answer that screening is not complete, with the age of the list, and is not cleared; a hit found in it still counts. The lists are fetched every day, so the default of 3 days means three failed nights in a row', range: '1-90' },
  { key: 'kycAi', dotPath: 'compliance.kyc_ai', envVar: 'AIMEAT_KYC_AI', type: 'string', ...oneOf('local', 'node', 'off'), immutable: false, description: 'Which AI models on this server may read customer due diligence data (customer cards, screening results, suspicion reports) when a person asks the server for help with them. local (the default): only a model that runs on this machine. node: any model this server allows. off: none; the work is done without the server\'s AI. A person\'s own AI connected over MCP is the person\'s choice and is not covered' },
  { key: 'consentAuditRetentionDays', dotPath: 'consent.audit_retention_days', envVar: 'AIMEAT_CONSENT_AUDIT_RETENTION_DAYS', type: 'number', validate: v => typeof v === 'number' && Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 3650, immutable: false, description: 'Consent audit log retention in days', range: '1-3650' },
  { key: 'classificationMode', dotPath: 'classification.mode', envVar: 'AIMEAT_CLASSIFICATION', type: 'string', ...oneOf('off', 'owner', 'all'), aiMayOnlyTighten: CLASSIFICATION_TIGHTEN, immutable: false, description: 'Classification: off (nothing changes), owner (each owner decides for their own content) or all (on for every owner)' },
  // ── The Eclipse Dataspace Protocol provider, section `dataspace` ── config-schema-dataspace.ts
  ...DATASPACE_CONFIG_FIELDS,
  { key: 'agentClearanceDefault', dotPath: 'classification.agent_clearance_default', envVar: 'AIMEAT_AGENT_CLEARANCE_DEFAULT', type: 'string', validate: v => v === '' || (typeof v === 'string' && CLEARANCE_ID_PATTERN.test(v)), refusal: 'Write the id of a classification in this server\'s policy, such as sisainen, or leave it empty for no limit.', immutable: false, description: 'The highest classification a NEW agent may read, written as the classification\'s id (for example sisainen for Internal). Content classified higher is hidden from the agent and counted. Empty: no limit. Agents that already exist keep what they have, and the owner can change it on the agent\'s page. Matters only while classification is on' },
];
