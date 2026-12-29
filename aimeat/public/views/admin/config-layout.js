/**
 * @file config-layout.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where the admin Config page shows each setting: the headings of its index in the
 *   order an operator needs them, the groups under each heading in a set order, the groups that
 *   collect settings of several sections, and the parts a group is divided into. Data and the
 *   functions that read it, with no import, so `pnpm check:config-tab` loads this file as it is and
 *   holds it to the config schema in both directions. The stored dot-paths never change here; only
 *   the place on the page does.
 *
 *   WHY THE ORDER IS WRITTEN OUT. Until 2026-12-19 the groups under a heading stood in the order the
 *   settings have in the schema, so the page opened with the path of the ffprobe program and the AI
 *   keys were the ninth group of their heading. Seventeen sections held one or two settings each,
 *   and one heading held fifteen sections with no subject in common.
 *
 *   AN ENTRY is one path as the page shows it (a secret is `<path>_configured`), or a prefix that
 *   ends in `*`: `dataspace.*` is every setting of a section, `ai.node_key_*` every setting whose
 *   path starts so.
 * @structure
 *   - DOMAINS: the headings, and the groups under each, both in the order shown
 *   - START_HERE: the groups an operator sets first, listed at the top of the index
 *   - PAGE_GROUPS: a group that collects single settings of several sections, in its own order
 *   - GROUP_PARTS: a group shown in parts, each part a sub-heading over its settings
 *   - entryMatches / pageRank / groupOfPath / domainOf / groupRank / partsOf
 * @usage import { DOMAINS, groupOfPath, partsOf } from './config-layout.js';
 * @version-history
 *   2026-12-30 — quota.workspace_active_spaces_max in the workspaces part (Jouni, 2026-12-30).
 *   2026-12-26 — site.front_page_view after them: the front page a visitor sees (Jouni, 2026-12-26).
 *   2026-12-26 — site.home_view and site.home_view_choice in the front part (Jouni, 2026-12-26).
 *   2026-12-27 — The group messages, and quota.per_account directly under the quotas (consumer accounts phase 5).
 *   2026-12-26 — quota.structure_lock* in the memory part of the quotas (security review portion 72).
 *   2026-12-24 — The group reuse (the open data catalogues a search asks), under reach.
 *   2026-12-24 — The group home_computers, under Federation.
 *   2026-12-23 -- ai.chat_max_message_kb in the chat part (security review portion 42, F-5572626f9b).
 *   2026-12-23 -- ai.legacy_settings_routes is gone with its setting (security review portion 31, D2).
 *   2026-12-19 -- Initial: DOMAINS, PAGE_GROUPS, pageRank, groupOfPath and domainOf moved here from
 *     config-tab.js; eleven headings in place of eight, the groups in a set order, START_HERE, and
 *     GROUP_PARTS (sections of one or two settings shown as parts of a neighbour, and the five
 *     largest sections divided into parts).
 */

/**
 * The headings of the index and the groups under each, in the order the page shows them. A group
 * is a section of the schema (the first segment of a dot-path), or the name of a PAGE_GROUPS or
 * GROUP_PARTS entry. A section no heading names is shown under `other`, so a missing entry never
 * makes a setting unreachable; `pnpm check:config-tab` refuses it before that happens.
 */
export const DOMAINS = [
  { id: 'server', groups: ['node', 'operator', 'features'] },
  { id: 'ai', groups: ['ai', 'decide', 'content', 'proactive'] },
  { id: 'agents', groups: ['agent', 'mcp', 'connect_tunnel', 'cortex', 'schedules'] },
  { id: 'sign_in', groups: ['registration', 'auth', 'passkey_totp', 'sso', 'eudiw', 'companies', 'account_events'] },
  { id: 'security', groups: ['security', 'usage_watch', 'compliance', 'consents', 'data_out', 'docsign', 'echat'] },
  { id: 'limits', groups: ['quota', 'rate_limits', 'storage'] },
  { id: 'money', groups: ['morsel_policy', 'commerce', 'work', 'help', 'portfolio'] },
  { id: 'communication', groups: ['email', 'push', 'messages', 'support', 'realtime', 'boards'] },
  { id: 'reach', groups: ['site', 'visibility', 'seo', 'app_domains', 'cors_geo', 'themes', 'reuse'] },
  { id: 'apps', groups: ['apps', 'packages', 'extensions', 'connections', 'descriptions'] },
  { id: 'federation', groups: ['federation', 'home_computers', 'personal_nodes', 'monitoring', 'consul'] },
];

/** The groups an operator sets first on a new server, in that order. Each is a group of DOMAINS. */
export const START_HERE = ['node', 'email', 'ai', 'registration', 'quota'];

/**
 * Groups that collect single settings of several sections, in the order they are shown. "Data out"
 * (design canvas "Data ulos", board Admin-Config) holds what decides how data leaves this node. A
 * path named here is shown in this group before any GROUP_PARTS entry is asked.
 */
export const PAGE_GROUPS = {
  data_out: ['consent.data_intermediation', 'consent.party_self_registration', 'consent.app_party_signups_per_hour', 'consent.app_party_pending_hours', 'consent.app_party_max', 'dataspace.*', 'consent.share_max_days'],
};

/**
 * Groups shown in parts. A part is `{ id, paths }`: its settings stand under a sub-heading, in the
 * order of `paths`. A part whose id is the group's own id has no sub-heading: its settings stand
 * directly under the group's title. A part whose id is a section is named by that section's name
 * (dashboard.cfgGroup_<section>) and carries the section's help and action; any other part is named
 * by dashboard.cfgPart_<group>_<part>.
 */
export const GROUP_PARTS = {
  // Sections shown as one group.
  node: [
    { id: 'node', paths: ['node.*'] },
    { id: 'setup', paths: ['setup.*'] },
  ],
  content: [
    { id: 'content_class', paths: ['content_class.*'] },
    { id: 'content_risk', paths: ['content_risk.*'] },
    { id: 'classification', paths: ['classification.*'] },
    { id: 'moderation', paths: ['moderation.*'] },
  ],
  agent: [
    { id: 'agent', paths: ['agent.*'] },
    { id: 'agents', paths: ['agents.*'] },
    { id: 'scopes', paths: ['scopes.*'] },
    { id: 'tasks', paths: ['tasks.*'] },
  ],
  passkey_totp: [
    { id: 'passkey', paths: ['passkey.*'] },
    { id: 'totp', paths: ['totp.*'] },
  ],
  consents: [
    { id: 'consent', paths: ['consent.*'] },
    { id: 'cookies', paths: ['cookies.*'] },
  ],
  storage: [
    { id: 'storage', paths: ['storage.*'] },
    { id: 'file_store', paths: ['file_store.*'] },
  ],
  commerce: [
    { id: 'commerce', paths: ['commerce.*'] },
    { id: 'marketplace', paths: ['marketplace.*'] },
  ],
  seo: [
    { id: 'seo', paths: ['seo.*'] },
    { id: 'indexing', paths: ['indexing.*'] },
  ],
  cors_geo: [
    { id: 'cors', paths: ['cors.*'] },
    { id: 'geo', paths: ['geo.*'] },
  ],
  descriptions: [
    { id: 'csm', paths: ['csm.*'] },
    { id: 'msm', paths: ['msm.*'] },
  ],
  federation: [
    { id: 'federation', paths: ['federation.*'] },
    { id: 'federation_sync', paths: ['federation_sync.*'] },
    { id: 'cross_federation', paths: ['cross_federation.*'] },
  ],
  monitoring: [
    { id: 'stats', paths: ['stats.*'] },
    { id: 'metrics', paths: ['metrics.*'] },
    { id: 'usage', paths: ['usage.*'] },
  ],

  // The five largest sections, each divided into parts.
  ai: [
    { id: 'keys', paths: ['ai.instance_key*', 'ai.providers', 'ai.builtin_providers', 'ai.provider_types', 'ai.provider_egress', 'ai.provider_allowlist', 'ai.fixed_baseurl_overrides'] },
    { id: 'allowance', paths: ['ai.free_allowance_usd', 'ai.model_free_fallback', 'ai.node_key_*', 'ai.free_model_last_resort'] },
    { id: 'models', paths: ['ai.model_default_chat', 'ai.model_default_reasoning', 'ai.model_default_execution', 'ai.model_default_vision', 'ai.model_default_embed', 'ai.recommended_models', 'ai.allowed_models', 'ai.models_locked', 'ai.catalog_*', 'ai.price_overrides', 'ai.calibrator_enabled'] },
    { id: 'region', paths: ['ai.region_mode', 'ai.openrouter_region*'] },
    { id: 'media', paths: ['ai.model_default_image', 'ai.gen_rules', 'ai.model_default_stt', 'ai.stt_*', 'ai.model_default_tts', 'ai.tts_*', 'ai.voice_message_max_seconds'] },
    { id: 'jobs', paths: ['ai.job_*'] },
    { id: 'chat', paths: ['ai.chat_agent_*', 'ai.chat_max_live_threads', 'ai.chat_max_message_kb'] },
    { id: 'transparency', paths: ['ai.label_public', 'ai.provenance', 'ai.provenance_detail', 'ai.cop_*', 'ai.supervisory_*', 'ai.privacy_demo_notice'] },
  ],
  site: [
    { id: 'front', paths: ['site.enabled', 'site.front_page', 'site.default_locale', 'site.home_room_monetise', 'site.home_view', 'site.home_view_choice', 'site.front_page_view', 'site.signage_*', 'site.contacts', 'site.dev_links', 'site.app_badge', 'site.kv'] },
    { id: 'crawlers', paths: ['site.content_signal', 'site.ai_training'] },
    { id: 'links', paths: ['site.learn_url', 'site.exchange_url', 'site.assessment_url', 'site.roadmap_url', 'site.paper_url', 'site.crm_url', 'site.radar_url', 'site.briefing_url', 'site.api_accelerator_url', 'site.playbooks_url', 'site.showcase_url', 'site.incubator_url', 'site.desktop_app_url'] },
    { id: 'store', paths: ['site.store_*', 'site.purchase_*', 'site.build_queue_url', 'site.build_code', 'site.ai_credit_eur_per_usd'] },
    { id: 'templates', paths: ['site.max_template_size_kb', 'site.cache_ttl_seconds', 'site.lb_*'] },
    { id: 'company', paths: ['site.company_*'] },
  ],
  auth: [
    { id: 'methods', paths: ['auth.password_sign_in', 'auth.two_step_required', 'auth.sign_in_lockout', 'auth.app_origin_sign_in_refuse', 'auth.google_*', 'auth.entra_*', 'auth.casdoor_*'] },
    { id: 'sessions', paths: ['auth.access_ttl_seconds', 'auth.refresh_*', 'auth.jwt_ttl_seconds', 'auth.agent_jwt_ttl_seconds', 'auth.agent_v2_token_ttl_seconds', 'auth.eco_jwt_ttl_seconds', 'auth.agent_enrolment_grant_ttl_seconds', 'auth.device_authorize_email_*'] },
    { id: 'dialog', paths: ['auth.sign_in_title_*', 'auth.sign_in_line_*', 'auth.sign_in_band*'] },
  ],
  security: [
    { id: 'sign_in', paths: ['security.login_rate_limit_*', 'security.agent_token_rate_limit_max', 'security.registration_rate_limit_*', 'security.admin_auth_rate_limit_*', 'security.password_lockout_*', 'security.login_tarpit_*', 'security.owner_key_login', 'security.ws_query_token', 'security.admin_setup_open_after_first_operator'] },
    { id: 'logs', paths: ['security.auth_log_*', 'security.siem_*', 'security.ip_precision_*'] },
    { id: 'requests', paths: ['security.json_body_limit_*', 'security.request_body_check'] },
    { id: 'secrets', paths: ['security.secret_*'] },
    { id: 'network', paths: ['security.profile', 'security.trust_proxy', 'security.allow_private_egress', 'security.screenshot_egress'] },
  ],
  quota: [
    { id: 'quota', paths: ['quota.per_account'] },
    { id: 'memory', paths: ['quota.memory_*', 'quota.structure_lock*'] },
    { id: 'files', paths: ['quota.storage_*', 'quota.table_file_*'] },
    { id: 'workspaces', paths: ['quota.ws_rows_*', 'quota.workspace_active_spaces_max', 'quota.workspace_max_versions', 'quota.organism_decision_*', 'quota.approvals_export_max_rows'] },
    { id: 'app_space', paths: ['quota.app_space_*', 'quota.app_max_size_mb', 'quota.max_apps_per_agent'] },
    { id: 'actions', paths: ['quota.max_actions_per_agent', 'quota.min_trust_paid_actions'] },
  ],
};

/** The id of the part that holds the settings of a divided group no part names. */
export const OTHER_PART = 'other';

/** Whether `entry` (a path, or a prefix that ends in `*`) names `path`. */
export function entryMatches(entry, path) {
  return entry.endsWith('*') ? path.startsWith(entry.slice(0, -1)) : entry === path;
}

/** The place of `path` in a list of entries, or -1 when no entry names it. */
export function pageRank(list, path) {
  return list.findIndex((e) => entryMatches(e, path));
}

/** The part of `group` that names `path`: its place in the group's parts, or -1. */
function partRank(group, path) {
  return (GROUP_PARTS[group] || []).findIndex((part) => pageRank(part.paths, path) >= 0);
}

/**
 * The group the page shows `path` in: a PAGE_GROUPS entry that names it, else a GROUP_PARTS entry
 * that names it, else its section.
 */
export function groupOfPath(path) {
  for (const [g, list] of Object.entries(PAGE_GROUPS)) if (pageRank(list, path) >= 0) return g;
  for (const g of Object.keys(GROUP_PARTS)) if (partRank(g, path) >= 0) return g;
  return path.split('.')[0];
}

/** The heading a group stands under, `other` when no heading names it. */
export function domainOf(group) {
  for (const d of DOMAINS) if (d.groups.includes(group)) return d.id;
  return 'other';
}

/** The place of a group under its heading; a group no heading names comes last. */
export function groupRank(group) {
  for (const d of DOMAINS) {
    const i = d.groups.indexOf(group);
    if (i >= 0) return i;
  }
  return Number.MAX_SAFE_INTEGER;
}

/**
 * A group's settings as the page shows them: `[{ id, own, items }]`, one entry per part that has a
 * setting, in the order of GROUP_PARTS, each part's settings in the order of its entries (the
 * order they came in decides between two settings of one entry). `own` says the part carries the
 * group's own name and takes no sub-heading. A group with no parts is one part of its own; a
 * PAGE_GROUPS group keeps the order of its list. A setting of a divided group that no part names
 * stands last, in the part OTHER_PART, so it stays on the page.
 * @template {{ path: string }} T
 * @param {string} group
 * @param {T[]} items
 * @returns {Array<{ id: string, own: boolean, items: T[] }>}
 */
export function partsOf(group, items) {
  const flat = PAGE_GROUPS[group];
  if (flat) return [{ id: group, own: true, items: [...items].sort((a, b) => pageRank(flat, a.path) - pageRank(flat, b.path)) }];
  const parts = GROUP_PARTS[group];
  if (!parts) return [{ id: group, own: true, items }];
  const out = parts.map((part) => ({
    id: part.id,
    own: part.id === group,
    items: items.filter((it) => partRank(group, it.path) === parts.indexOf(part))
      .sort((a, b) => pageRank(part.paths, a.path) - pageRank(part.paths, b.path)),
  }));
  const rest = items.filter((it) => partRank(group, it.path) < 0);
  if (rest.length > 0) out.push({ id: OTHER_PART, own: false, items: rest });
  return out.filter((part) => part.items.length > 0);
}
