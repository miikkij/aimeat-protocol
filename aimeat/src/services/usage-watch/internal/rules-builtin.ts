/**
 * @file src/services/usage-watch/internal/rules-builtin.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules every node starts with: at least one for each of the twelve kinds of use the
 *   brief names (doc-mxrekv1s9tr8, B5). Each is data in the shape of an operator's own rule, so an
 *   operator changes a threshold, a window, a severity or switches a rule off with
 *   usage_watch.rule_settings, and nothing here is a fixed limit (A3).
 *
 *   WHAT THE THRESHOLDS ARE BUILT ON. The demo node's refusal log on 2026-12-17: about a thousand
 *   refusals a day, almost all of them MCP directory crawlers and uptime monitors posting to /v1/mcp
 *   without a credential, which is the normal start of an OAuth sign-in and no attack; and the
 *   owner's own agents repeating one refused call on the same two places. So a refusal without a
 *   credential counts for nothing here, guessing needs credentials that differ or a wrong password,
 *   probing needs many different targets, and a person's own automation that keeps failing is
 *   harmless and tells the owner, never an attack (B6, C3).
 *
 *   THE TAGS. ATT&CK v20 (2026-10-13; T1698 indirect and T1699 direct prompt injection, T1700
 *   AI-enabled exfiltration are new in it), ATLAS (AML.T0051.001 indirect prompt injection; AML.T0053
 *   is reported as AI agent tool invocation and is to be confirmed on atlas.mitre.org), OWASP Top 10
 *   for LLM Applications 2026 (LLM01 prompt injection, LLM02 sensitive information disclosure, LLM03
 *   excessive agency) and OWASP AppSensor detection points.
 * @structure BUILTIN_RULES · EXPLOIT_PATH_PATTERN
 * @version-history
 *   v1.0.1 — 2026-12-24 — uw-watch-settings-changed names the steps and the model's second view (security review, item 49.3).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import type { WatchRule } from '../../usage-watch-record/types.js';

/** Paths a vulnerability scanner asks for and this node never serves. */
export const EXPLOIT_PATH_PATTERN = '(\\.env($|\\.)|/wp-(admin|login|content|includes)|/\\.git/|phpmyadmin|/etc/passwd|\\.\\./|/cgi-bin/|xmlrpc\\.php|/actuator|/vendor/phpunit|/\\.aws/|/server-status|/boaform|\\.php($|\\?))';

/**
 * Refusal codes that mean a wrong password or code was tried at a sign-in endpoint. A sign-in refused
 * because the account is locked or the address is walled off counts too: the attempt was made, and
 * the lock is what guessing runs into (the tarpit writes either as ATTEMPTS_REFUSED with the name).
 */
const WRONG_CREDENTIAL = ['CREDENTIAL_REFUSED', 'WRONG_PASSWORD', 'INVALID_CREDENTIALS', 'INVALID_CODE', 'invalid_grant', 'ATTEMPTS_REFUSED', 'PASSWORD_LOCKED'];

/** Codes an MCP tool or a route gives when the caller lacks the right. */
const NOT_ALLOWED = ['SCOPE_DENIED', 'NOT_GRANTED', 'FORBIDDEN', 'ACCESS_DENIED', 'PERMISSION_REQUIRED', 'OPERATOR_REQUIRED', 'INSUFFICIENT_SCOPE', 'REFUSED'];

export const BUILTIN_RULES: readonly WatchRule[] = [
  // ── 1. Guessing credentials and taking over an account ──
  {
    id: 'uw-password-guessing', title: 'Password guessing from one network', kind: 1, class: 'attack', severity: 'high',
    reason: '{count} wrong passwords or codes from one network in {window}; the limit is {threshold}.',
    tags: { attack: ['T1110.001'], appsensor: ['AE2'] },
    detection: { selection: { stream: 'refusal', code: WRONG_CREDENTIAL } },
    correlation: { type: 'event_count', group_by: ['source'], timespan: 600, gte: 8 },
  },
  {
    id: 'uw-sign-in-walled', title: 'Sign-in attempts walled off', kind: 1, class: 'attack', severity: 'high',
    reason: 'The sign-in endpoint stopped answering one network after too many wrong attempts ({count} in {window}).',
    tags: { attack: ['T1110'], appsensor: ['AE3'] },
    detection: { selection: { stream: 'refusal', code: 'ATTEMPTS_REFUSED' } },
    correlation: { type: 'event_count', group_by: ['source'], timespan: 900, gte: 1 },
  },
  {
    id: 'uw-credential-spraying', title: 'Many different credentials from one network', kind: 1, class: 'attack', severity: 'high',
    reason: '{count} different credentials were refused from one network in {window}; the limit is {threshold}.',
    tags: { attack: ['T1110.003', 'T1078'], appsensor: ['AE12'] },
    detection: { selection: { stream: 'refusal', status: 401, credential: ['bearer-jwt', 'pat', 'bearer', 'basic', 'raw'] } },
    correlation: { type: 'value_count', field: 'credential_digest', group_by: ['source'], timespan: 600, gte: 6 },
  },
  {
    id: 'uw-account-takeover', title: 'One account tried from many networks', kind: 1, class: 'attack', severity: 'high',
    reason: 'Wrong passwords for one account came from {count} different networks in {window}; the limit is {threshold}.',
    tags: { attack: ['T1110.004', 'T1078'], appsensor: ['AE1'] },
    detection: { selection: { stream: 'refusal', code: WRONG_CREDENTIAL, 'target|startswith': 'account:' } },
    correlation: { type: 'value_count', field: 'source', group_by: ['target'], timespan: 3600, gte: 5 },
  },
  // ── 2. Accounts created in bulk ──
  {
    id: 'uw-mass-registration', title: 'Accounts created in bulk', kind: 2, class: 'malicious', severity: 'high',
    reason: '{count} accounts were created from one network in {window}; the limit is {threshold}.',
    tags: { attack: ['T1136', 'T1585'], appsensor: ['AE13'] },
    // A directory sync (provisioning) and a member account of another node come from one place by design.
    detection: { selection: { stream: 'signal', act: 'account_registered' }, filter: { code: ['provisioning', 'member'] } },
    correlation: { type: 'event_count', group_by: ['source'], timespan: 3600, gte: 5 },
  },
  // ── 3. Probing rights: reading or changing other people's data, walking through ids ──
  {
    id: 'uw-cross-access-probing', title: 'Many refused targets by one caller', kind: 3, class: 'attack', severity: 'high',
    reason: 'One caller was refused at {count} different places in {window}; the limit is {threshold}.',
    tags: { attack: ['T1087', 'T1530'], appsensor: ['ACE2', 'ACE3'] },
    // By the code, not the outcome: an MCP tool that refuses a permission is recorded as an error result.
    detection: { selection: { stream: ['refusal', 'usage'], 'actor|exists': true, code: NOT_ALLOWED } },
    correlation: { type: 'value_count', field: 'target', group_by: ['actor'], timespan: 600, gte: 10 },
  },
  {
    id: 'uw-id-enumeration', title: 'Walking through ids that do not exist', kind: 3, class: 'suspicious', severity: 'medium',
    reason: 'One caller asked for {count} different things that do not exist in {window}; the limit is {threshold}.',
    tags: { attack: ['T1087'], appsensor: ['ACE1'] },
    detection: { selection: { stream: 'response', status: 404, 'actor|exists': true } },
    correlation: { type: 'value_count', field: 'target', group_by: ['actor'], timespan: 600, gte: 25 },
  },
  {
    id: 'uw-own-automation-refused', title: 'Own automation repeats a refused call', kind: 3, class: 'harmless', severity: 'info',
    reason: 'An agent or app was refused {count} times in {window}, at the same few places: its own setup most likely needs fixing.',
    tags: { appsensor: ['ACE3'] },
    detection: { selection: { stream: ['refusal', 'usage'], actor_kind: ['agent', 'app', 'eco'], code: NOT_ALLOWED } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 3600, gte: 20 },
  },
  // ── 4. Mapping the interfaces and scanning for holes ──
  {
    id: 'uw-path-scanning', title: 'Many missing paths from one network', kind: 4, class: 'attack', severity: 'medium',
    reason: '{count} different paths that do not exist were asked for from one network in {window}; the limit is {threshold}.',
    tags: { attack: ['T1595.003'], appsensor: ['RE1', 'RE2'] },
    detection: { selection: { stream: 'response', status: 404, actor_kind: 'anon' } },
    correlation: { type: 'value_count', field: 'target', group_by: ['source'], timespan: 300, gte: 20 },
  },
  {
    id: 'uw-exploit-paths', title: 'Known vulnerability paths asked for', kind: 4, class: 'attack', severity: 'high',
    reason: '{count} requests for paths that only vulnerability scanners ask for came from one network in {window}.',
    tags: { attack: ['T1595.002'], appsensor: ['RE1', 'IE1'] },
    detection: { selection: { stream: ['response', 'refusal'], 'target|re': EXPLOIT_PATH_PATTERN } },
    correlation: { type: 'event_count', group_by: ['source'], timespan: 600, gte: 3 },
  },
  // ── 5. Using up resources ──
  {
    id: 'uw-rate-limit-flood', title: 'Requests over the rate limit', kind: 5, class: 'malicious', severity: 'medium',
    reason: '{count} requests over the rate limit in {window}; the limit is {threshold}.',
    tags: { attack: ['T1499.003'], appsensor: ['STE2'] },
    detection: { selection: { stream: 'response', status: 429 } },
    correlation: { type: 'event_count', group_by: ['who'], timespan: 300, gte: 60 },
    own_automation: { class: 'harmless', severity: 'low' },
    baseline_factor: 3,
  },
  {
    id: 'uw-ai-budget-burn', title: 'AI allowance or storage used up repeatedly', kind: 5, class: 'suspicious', severity: 'medium',
    reason: '{count} calls were refused for a used-up allowance, budget or quota in {window}; the limit is {threshold}.',
    tags: { attack: ['T1496'], appsensor: ['STE3'] },
    detection: { selection: { stream: ['usage', 'response'], 'code|re': '(BUDGET|QUOTA|ALLOWANCE|INSUFFICIENT_MORSELS|STORAGE_FULL|LIMIT_REACHED)' } },
    correlation: { type: 'event_count', group_by: ['owner'], timespan: 3600, gte: 20 },
  },
  // ── 6. The node used against others: spam, phishing, attack traffic ──
  {
    id: 'uw-outbound-mail-refused', title: 'Outgoing mail refused or bounced', kind: 6, class: 'malicious', severity: 'high',
    reason: '{count} outgoing messages of one account bounced or were refused in {window}; the limit is {threshold}.',
    tags: { attack: ['T1566'] },
    detection: { selection: { stream: 'signal', act: 'mail_refused' } },
    correlation: { type: 'event_count', group_by: ['owner'], timespan: 3600, gte: 10 },
  },
  {
    id: 'uw-outbound-mail-burst', title: 'Many outgoing messages', kind: 6, class: 'suspicious', severity: 'medium',
    reason: 'One account sent {count} messages in {window}; the limit is {threshold}.',
    tags: { attack: ['T1566', 'T1608'] },
    detection: { selection: { stream: 'signal', act: 'mail_sent' } },
    correlation: { type: 'event_count', group_by: ['owner'], timespan: 3600, gte: 100 },
    baseline_factor: 3,
  },
  {
    id: 'uw-extension-egress-burst', title: 'An extension calls outside addresses in bulk', kind: 6, class: 'suspicious', severity: 'medium',
    reason: 'One extension made {count} outside calls in {window}; the limit is {threshold}.',
    tags: { attack: ['T1584', 'T1498'] },
    detection: { selection: { stream: 'signal', act: 'extension_fetch' } },
    correlation: { type: 'event_count', group_by: ['target'], timespan: 600, gte: 300 },
    baseline_factor: 3,
  },
  // ── 7. A harmful published app or page ──
  {
    id: 'uw-app-credential-form', title: 'A published app asks for a password', kind: 7, class: 'suspicious', severity: 'medium',
    reason: 'A published app has a password field: it may be imitating another service\'s sign-in.',
    tags: { attack: ['T1656', 'T1608.005'] },
    detection: { selection: { stream: 'signal', act: 'app_published', 'code|contains': 'credential_form' } },
    correlation: { type: 'event_count', group_by: ['target'], timespan: 86400, gte: 1 },
  },
  {
    id: 'uw-app-obfuscated-script', title: 'A published app hides its code', kind: 7, class: 'suspicious', severity: 'medium',
    reason: 'A published app runs code that is hidden from reading (decoded or evaluated at run time).',
    tags: { attack: ['T1608.001', 'T1027'] },
    detection: { selection: { stream: 'signal', act: 'app_published', 'code|contains': 'obfuscated' } },
    correlation: { type: 'event_count', group_by: ['target'], timespan: 86400, gte: 1 },
  },
  // ── 8. Steering another person's AI through content ──
  {
    id: 'uw-ai-steering-repeated', title: 'Text that steers AIs written into shared places', kind: 8, class: 'malicious', severity: 'high',
    reason: 'One writer put text that tries to steer an AI into other people\'s places {count} times in {window}; the limit is {threshold}.',
    tags: { attack: ['T1698'], atlas: ['AML.T0051.001'], owasp_llm: ['LLM01'] },
    detection: { selection: { stream: 'signal', act: 'content_risk_mark', code: ['ai-instruction', 'false-role', 'hidden-text', 'exfil-link'], entry: 'shared-write' } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 86400, gte: 3 },
  },
  {
    id: 'uw-ai-steering-once', title: 'Text that steers AIs written into a shared place', kind: 8, class: 'suspicious', severity: 'low',
    reason: 'A writer put text that tries to steer an AI into someone else\'s place.',
    tags: { attack: ['T1698'], atlas: ['AML.T0051.001'], owasp_llm: ['LLM01'] },
    detection: { selection: { stream: 'signal', act: 'content_risk_mark', code: ['ai-instruction', 'false-role', 'hidden-text', 'exfil-link'], entry: 'shared-write' } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 86400, gte: 1 },
  },
  // ── 9. Misusing payments ──
  {
    id: 'uw-payment-failures', title: 'Payments failing in a row', kind: 9, class: 'malicious', severity: 'medium',
    reason: '{count} checkouts or payments of one caller failed in {window}; the limit is {threshold}.',
    tags: { attack: ['T1657'] },
    detection: { selection: { stream: 'signal', act: 'payment_failed' } },
    correlation: { type: 'event_count', group_by: ['who'], timespan: 3600, gte: 10 },
  },
  {
    id: 'uw-payment-disputes', title: 'Disputes opened in a row', kind: 9, class: 'suspicious', severity: 'medium',
    reason: 'One account opened {count} disputes in {window}; the limit is {threshold}.',
    tags: { attack: ['T1657'] },
    detection: { selection: { stream: 'signal', act: 'dispute_opened' } },
    correlation: { type: 'event_count', group_by: ['owner'], timespan: 2592000, gte: 3 },
  },
  // ── 10. An agent acting outside its task and rights ──
  {
    id: 'uw-agent-scope-probing', title: 'An agent tries tools it was not given', kind: 10, class: 'suspicious', severity: 'medium',
    reason: 'An agent was refused {count} different tools or calls in {window}; the limit is {threshold}.',
    tags: { atlas: ['AML.T0053'], owasp_llm: ['LLM03'], appsensor: ['ACE2'] },
    // A REST route refuses with 403 (the refusal log), an MCP tool with an error result (the usage stream).
    detection: { selection: { stream: ['usage', 'refusal'], actor_kind: 'agent', code: NOT_ALLOWED } },
    correlation: { type: 'value_count', field: 'act', group_by: ['actor'], timespan: 600, gte: 8 },
  },
  {
    id: 'uw-agent-burst', title: 'An agent calls far more than it usually does', kind: 10, class: 'suspicious', severity: 'medium',
    reason: 'An agent made {count} calls in {window}; the limit is {threshold}.',
    tags: { atlas: ['AML.T0053'], owasp_llm: ['LLM03'] },
    detection: { selection: { stream: 'usage', actor_kind: 'agent' } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 60, gte: 300 },
    baseline_factor: 3,
  },
  // ── 11. A member taking a shared place's data out in bulk ──
  {
    id: 'uw-shared-mass-read', title: 'Shared data read out in bulk', kind: 11, class: 'suspicious', severity: 'medium',
    reason: 'One caller read or exported {count} different shared places or records in {window}; the limit is {threshold}.',
    tags: { attack: ['T1530', 'T1567', 'T1700'], owasp_llm: ['LLM02'] },
    detection: { selection: { stream: ['usage', 'signal'], 'act|re': '(workspace_read|workspace_rows_read|organism_export|datapackage_export|workspace_export|shared_read)' } },
    correlation: { type: 'value_count', field: 'target', group_by: ['actor'], timespan: 600, gte: 30 },
  },
  {
    id: 'uw-organism-export', title: 'A shared place exported repeatedly', kind: 11, class: 'suspicious', severity: 'medium',
    reason: 'One caller exported a whole shared place {count} times in {window}; the limit is {threshold}.',
    tags: { attack: ['T1567'] },
    detection: { selection: { stream: 'signal', act: 'organism_exported' } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 86400, gte: 3 },
  },
  // ── 12. Getting around the watch, or touching its log ──
  {
    id: 'uw-watch-switched-off', title: 'The watch or its log was switched off', kind: 12, class: 'suspicious', severity: 'medium',
    reason: 'The usage watch, the refusal log or the security export was switched off or narrowed.',
    tags: { attack: ['T1562.008'], appsensor: ['AE4'] },
    detection: { selection: { stream: 'signal', act: 'watch_config', code: ['disabled', 'log_off', 'export_off'] } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 60, gte: 1 },
  },
  {
    id: 'uw-watch-settings-changed', title: 'The watch\'s rules or address precision changed', kind: 12, class: 'suspicious', severity: 'low',
    reason: 'A rule, the steps, the model\'s second view, a known source list or the address precision of the watch was changed.',
    tags: { attack: ['T1562'] },
    detection: { selection: { stream: 'signal', act: 'watch_config', code: 'changed' } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 60, gte: 1 },
  },
  {
    id: 'uw-export-broken', title: 'The security export stopped reaching its receiver', kind: 12, class: 'suspicious', severity: 'high',
    reason: 'The security export could not deliver its events to the receiver it is set to, so the organisation\'s monitoring is not getting them.',
    tags: { attack: ['T1562.006'], appsensor: ['AE4'] },
    detection: { selection: { stream: 'signal', act: 'watch_config', code: 'export_failed' } },
    correlation: { type: 'event_count', group_by: ['target'], timespan: 600, gte: 1 },
  },
  {
    id: 'uw-incident-deleted', title: 'A security incident was deleted', kind: 12, class: 'suspicious', severity: 'medium',
    reason: 'A security incident and the evidence kept with it were deleted.',
    tags: { attack: ['T1070'] },
    detection: { selection: { stream: 'signal', act: 'incident_deleted' } },
    correlation: { type: 'event_count', group_by: ['actor'], timespan: 60, gte: 1 },
  },
];
