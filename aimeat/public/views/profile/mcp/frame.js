/**
 * @file public/views/profile/mcp/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the MCP page's views share: the words (m), relative time, the tool a client id
 *   stands for, the permission word an agent's scopes add up to, the rows the page lists (one per
 *   AI that has spoken over MCP, plus the older per-tool rows until their agent connects again),
 *   the crumb and the cross-page rail links.
 * @structure m · rel · day · toolLabel · initials · mayWord · buildRows · crumb · pageLinks · goTab
 * @usage import { m, buildRows, crumb, pageLinks } from './frame.js';
 * @version-history
 *   2027-01-02 — Cursor is named Grok Build (Cursor), its name since 2026-11-30.
 *   v1.1.0 — 2026-09-26 — The crumb and the rail's page links are data for SettingsPage (Crumb, Rail);
 *     openTab is the Rail's (component plan C9).
 *   v1.0.0 — 2026-09-02 — Initial (design canvas "AIMEAT MCP-sivu", direction A).
 */
import { t } from '/js/i18n.js';
import { openTab } from '/components/Rail.js';
import { date as fmtDate } from '/js/format.js';
import { formatRelativeTime } from '/views/profile/memory-tab/helpers.js';
import { detectTemplate, expandScopes } from '/js/scope-model.js';

export const m = (key, vars) => t('mcppage.' + key, vars);
// The locale() helper here derived the FORMAT from the LANGUAGE. They are different settings:
// /js/format.js reads the reader's own, from their profile, falling back to their browser.
export const day = (iso) => (iso ? fmtDate(iso) : '');
export const rel = (iso) => { if (!iso) return ''; const d = new Date(iso); return Date.now() - d.getTime() > 30 * 864e5 ? day(iso) : formatRelativeTime(iso); };

/** The tool an MCP client id stands for, as a person names it. */
const TOOL_LABELS = {
  claude: 'Claude', 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', 'claude-web': 'claude.ai',
  chatgpt: 'ChatGPT', copilot: 'GitHub Copilot', cursor: 'Grok Build (Cursor)', gemini: 'Gemini', grok: 'Grok',
  codex: 'Codex CLI', vscode: 'VS Code', goose: 'goose', dify: 'Dify', 'aimeat-chat': 'AIMEAT-chat',
};
export function toolLabel(id) {
  const raw = String(id || '').replace(/^mcp-/, '');
  if (!raw || raw === 'unknown') return m('toolUnknown');
  if (TOOL_LABELS[raw]) return TOOL_LABELS[raw];
  const lower = raw.toLowerCase();
  for (const [k, v] of Object.entries(TOOL_LABELS)) if (lower.includes(k)) return v;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** The one- or two-letter mark a row wears. */
export function initials(name) {
  const words = String(name || '').trim().split(/[\s-]+/).filter(Boolean);
  if (!words.length) return '?';
  return (words.length === 1 ? words[0].slice(0, 1) : words[0][0] + words[1][0]).toUpperCase();
}

/**
 * What an agent may do, in the same word the Agents page uses, plus the line under it. The scope
 * list is read the way that page reads it: a missing list is the legacy "everything" default.
 */
export function mayWord(agent) {
  const scopes = agent?.default_scopes ?? ['*'];
  const tpl = detectTemplate(scopes);
  const labelKey = { readonly: 'readOnly', standard: 'standard', full: 'fullAccess', custom: 'custom' }[tpl] || 'custom';
  const word = t('profile.agents.scopeUi.' + labelKey);
  if (tpl === 'full') return { word, full: true, note: m('mayFullNote') };
  const n = expandScopes(scopes).size;
  return { word, full: false, note: m('mayCountNote', { n }) };
}

/**
 * The place's own chat ("chat") and the basic agents every account starts with (tag crew.basic) call
 * MCP from the start: the node talking to itself, never an AI the person connected. The same rule as
 * the server's isOutsideMcpAgent (src/services/situation/journey-state.ts, node-resident-agent.ts), which ticks
 * Home's "Connect your AI", so the page and Home count the same AIs.
 */
export function isNodeResident(a) {
  return !!a && (a.name === 'chat' || String(a.gaii || '').startsWith('chat#') || (Array.isArray(a.tags) && a.tags.includes('crew.basic')));
}

/**
 * The rows the page lists. One per agent that has spoken over MCP (`mcp_last_seen` is set by the
 * MCP door alone), newest first; then the older per-tool session rows whose agent has not yet
 * earned its own row — either it has not connected since the per-agent mark shipped, or it has
 * been deleted. A tool row for an agent that IS in the first group is the same connection seen
 * twice, and is dropped.
 */
export function buildRows(agents, instances) {
  const byGaii = new Map((agents || []).map((a) => [a.gaii, a]));
  const agentRows = (agents || [])
    .filter((a) => a.mcp_last_seen && !isNodeResident(a))
    .map((a) => ({ kind: 'agent', id: a.gaii, agent: a, name: a.name, tool: toolLabel(a.mcp_client), when: a.mcp_last_seen, since: a.created_at }));
  const covered = new Set(agentRows.map((r) => r.id));
  const toolRows = (instances || [])
    .filter((ci) => String(ci.id || '').startsWith('mcp-') || String(ci.app_name || '').startsWith('mcp-'))
    .filter((ci) => !ci.agent_gaii || !covered.has(ci.agent_gaii))
    .filter((ci) => !isNodeResident(byGaii.get(ci.agent_gaii) || { gaii: ci.agent_gaii }))
    .map((ci) => {
      const agent = ci.agent_gaii ? byGaii.get(ci.agent_gaii) || null : null;
      return { kind: 'tool', id: ci.id, agent, name: agent ? agent.name : (ci.agent_gaii ? ci.agent_gaii.split('#')[0] : ''), tool: toolLabel(ci.platform), when: ci.last_seen, since: ci.created_at, gone: !!ci.agent_gaii && !agent };
    });
  return [...agentRows, ...toolRows].sort((a, b) => Date.parse(b.when || 0) - Date.parse(a.when || 0));
}

/** The crumb's steps (components/Crumb.js): the last is the page you are on. */
export function crumb() {
  return [t('nav.profile'), t('profile.landing.menuAutomation'), t('profile.tabs.mcp')];
}

export const goTab = openTab;
/** The sibling pages in the rail, as data (components/Rail.js): each is → … →. */
export function pageLinks() {
  return [
    { tab: 'agents', label: t('profile.tabs.agents') },
    { tab: 'organisms', label: t('profile.tabs.organisms') },
    { href: '/v1/chat', label: t('nav.chat') },
  ];
}
