/**
 * @file public/views/profile/agents/agent-runtime-source.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The open agent card's Code version line: what code the agent runs, as its runtime last
 *   reported it (PATCH /v1/agents/:name/runtime-source, aimeat_agent_runtime_report), read from
 *   `runtime_source` of GET /v1/agents.
 *
 *   ONLY WHAT THE REPORT CARRIES. Every field but `kind` and `reportedAt` may be missing, and a missing
 *   field is left out. An agent that never reported has no line.
 *
 *   NO LINK ON THE COMMIT. The runtime may run a local commit or a branch nobody pushed, so an address
 *   built from the id could lead nowhere. The full id is in the tooltip, and a press copies it.
 *
 *   The report is the runtime's own statement: this server records it and cannot check it, so the line
 *   ends with when it was reported.
 * @structure runtimeSourceParts(src) · CopyMark({ code, full }) · RuntimeSourceLine({ agent })
 * @usage import { RuntimeSourceLine } from './agent-runtime-source.js';
 *   html`<${RuntimeSourceLine} agent=${agent} />`
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { h } from 'preact';
import { useState, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { dateTime } from '/js/format.js';
import { copyToClipboard, timeAgo } from '/js/utils.js';
import { CardLine } from '/components/OpenCard.js';
import { Mark } from '/components/Mark.js';

const r = (key, vars) => t('profile.agents.runtimeSource.' + key, vars);

/** How much of an id the page shows: git's own short form, and enough of a checksum to compare by eye. */
const COMMIT_CHARS = 7;
const SHA256_CHARS = 12;

/** Where the crew's model calls go: the values the runtime report accepts for `llm`. */
const LLM_ROUTES = ['node', 'machine', 'local'];

/** What runs: the crew file, or the crew definition and its revision. An unknown kind stands as reported. */
function sourceText(src) {
  if (src.kind === 'crew-def') {
    return Number.isInteger(src.definitionRevision)
      ? r('crewDefRevision', { rev: src.definitionRevision }) : r('crewDef');
  }
  const kind = src.kind === 'python' ? r('python') : src.kind;
  return src.file ? `${kind}: ${src.file}` : kind;
}

/**
 * The line's facts in reading order, only those the report carries.
 * `code` is the short form shown as a copyable tag, and `full` what it copies.
 * @returns {Array<{ key: string, text: string, code?: string, full?: string, title?: string }>}
 */
export function runtimeSourceParts(src) {
  if (!src?.kind) return [];
  return [
    src.runtime && { key: 'runtime', text: src.runtime },
    src.commit && { key: 'commit', text: r('commit'), code: src.commit.slice(0, COMMIT_CHARS), full: src.commit },
    { key: 'source', text: sourceText(src) },
    src.sha256 && { key: 'sha256', text: r('sha256'), code: src.sha256.slice(0, SHA256_CHARS), full: src.sha256 },
    LLM_ROUTES.includes(src.llm) && { key: 'llm', text: r('llm.' + src.llm) },
    src.reportedAt && { key: 'reported', text: r('reported', { when: timeAgo(src.reportedAt) }), title: dateTime(src.reportedAt) },
  ].filter(Boolean);
}

/** A shortened id: the tooltip holds the whole of it, and a press copies it. */
function CopyMark({ code, full }) {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    await copyToClipboard(full);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [full]);
  return html`<${Mark} title=${r('copy', { value: full })} onClick=${copy}>${code}${copied ? ' ✓' : ''}<//>`;
}

export function RuntimeSourceLine({ agent }) {
  const parts = runtimeSourceParts(agent?.runtime_source);
  if (parts.length === 0) return null;
  return html`
    <${CardLine} label=${r('label')} part="runtime-source">
      ${parts.map((p) => html`<span key=${p.key} title=${p.title}>${p.text}${p.code ? html` <${CopyMark} code=${p.code} full=${p.full} />` : null}</span>`)}
    <//>
  `;
}
