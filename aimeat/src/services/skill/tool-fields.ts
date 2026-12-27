/**
 * @file src/services/skill/tool-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Holds the calls a skill bound to an app writes out against the app's own tool
 *   manifest when the skill is published, and names every field the manifest does not accept.
 *
 *   WHY. An app's operating guide is the skill bound to it, and an agent writes the calls it makes
 *   from that guide. The guide is prose, the manifest is a schema that refuses unknown fields, and
 *   nothing compared the two: a guide could show a field the tool had never accepted, and every agent
 *   that followed it was refused (2026-11-21, one call in seven to aimeat_app_tool_invoke). Checked at
 *   publish, the author learns it once instead of each reader learning it on a refusal.
 *
 *   WHAT IT READS. A call written the way the node's own skills write them: the tool's name followed
 *   by its input in braces, `claim_heartbeat { id, session, sessionId }` or
 *   `incident_open { title: "…", blocks: ["…"] }`, in any Markdown file of the skill. The keys are
 *   the top-level names before a `:` or a comma; `?` after a name marks it optional and is ignored.
 *   A field written only in a sentence is not read, so a guide that wants this check writes its
 *   calls in that form. Only a tool whose schema refuses extra fields (`additionalProperties: false`)
 *   is held to it, because any other tool accepts the field.
 *
 *   WHAT IT DOES NOT DO. It refuses nothing: the answer names the fields and the publish stands, as
 *   the Agent Skills issues of an existing skill do (standardIssues).
 * @structure skillToolFieldIssues(storage, config, binding, fileTexts) → SkillToolFieldIssue[] · callFieldsIn(text, tool, closes?, stats?) · closingBraces(text) · FIELD_KEY_RE
 * @usage
 *   summary.toolFieldIssues = await skillToolFieldIssues(storage, config, storedBinding, fileTexts);
 * @version-history
 *   2026-12-27 — The fields of an app that opens for some are named only to a publisher who may read them.
 *   v1.0.3 — 2026-12-26 — callFieldsIn takes an optional `stats` counter of the characters it reads, and
 *     the field-name pattern is the exported FIELD_KEY_RE, so a test counts the work instead of timing it.
 *     No change in what is read.
 *   v1.0.2 — 2026-12-26 — The braces of a file are matched in one forward pass (closingBraces), and a
 *     call inside another call's braces is not read again: a file of nested or unclosed openings made
 *     the read take time with the square of its size, on the publish and the freshness request path
 *     (security review portion 70, F-8d8f6180fd).
 *   2026-12-26 — The check takes who reads: the tools of an app only its owner opens are named to the owner alone.
 *   v1.0.1 — 2026-12-07 — The manifest read takes the node config (closed node: signed-in level).
 *   v1.0.0 — 2026-11-21 — Initial (wish-app-ty-kalujen-skeemavirheet-ly-korjaa-kutsun-yhdell-yrityks).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { toolsReadableByAccount } from '../app-record/tools-readable.js';
import { loadPublicToolManifest } from '../app-tools-record/manifest-read.js';
import { logger } from '../../utils/logger.js';

/** One field a skill writes in a call that the bound app's tool does not accept. */
export interface SkillToolFieldIssue {
  path: string;
  tool: string;
  field: string;
  accepted: string[];
  message: string;
}

/** The most issues one publish names: a guide written against the wrong app would otherwise list hundreds. */
const MAX_ISSUES = 50;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * For each `{` in `text` that closes, the index of the `}` that closes it, found in one forward pass.
 * An opening that never closes has no entry. Quotes are not read, as the brace count never read them.
 * One pass per file instead of one scan to the end per call: a file of `a{a{a{…` openings made the
 * old scan take time with the square of its size on the request path (F-8d8f6180fd).
 */
export function closingBraces(text: string): Map<number, number> {
  const closes = new Map<number, number>();
  const open: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 123) open.push(i);
    else if (c === 125) { const at = open.pop(); if (at !== undefined) closes.set(at, i); }
  }
  return closes;
}

/**
 * The field name at the start of one part of a call's input. `\s*(?:\?\s*)?`, not `\s*\??\s*`: the
 * two runs of spaces in the old form backtracked with the square of a long run of spaces; both forms
 * read the same names.
 */
export const FIELD_KEY_RE = /^\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*(?:\?\s*)?(?::|$)/;

/** Split on the commas that are not inside brackets, braces or quotes. */
function topLevelParts(body: string): string[] {
  const parts: string[] = [];
  let depth = 0; let quote = ''; let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) { if (c === quote && body[i - 1] !== '\\') quote = ''; continue; }
    if (c === '"' || c === '\'' || c === '`') quote = c;
    else if (c === '[' || c === '{' || c === '(') depth++;
    else if (c === ']' || c === '}' || c === ')') depth--;
    else if (c === ',' && depth === 0) { parts.push(body.slice(start, i)); start = i + 1; }
  }
  parts.push(body.slice(start));
  return parts;
}

/**
 * The top-level field names in every `<tool> { … }` call written in `text`, with no repeats. A part
 * that does not start with a name (a spread `...`, a placeholder `<input>`) is skipped. A call of the
 * same tool written inside another call's braces is part of that call's input and is not read as a
 * call of its own, so each character is split once and the read stays linear in the text's size.
 * `closes` is `closingBraces(text)`, passed in when one text is read for several tools. `stats`, when
 * given, counts one step per call found and one per character of a call's input that is split.
 */
export function callFieldsIn(
  text: string, tool: string, closes: Map<number, number> = closingBraces(text), stats?: { steps: number },
): string[] {
  const found = new Set<string>();
  const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRe(tool)}\`?\\s*\\{`, 'g');
  let readTo = -1;
  for (const m of text.matchAll(re)) {
    if (stats) stats.steps++;
    const open = (m.index ?? 0) + m[0].length - 1;
    if (open < readTo) continue;
    const close = closes.get(open);
    if (close === undefined) continue;
    readTo = close;
    if (stats) stats.steps += close - open - 1;
    for (const part of topLevelParts(text.slice(open + 1, close))) {
      const key = FIELD_KEY_RE.exec(part)?.[1];
      if (key) found.add(key);
    }
  }
  return [...found];
}

/**
 * The fields the skill's calls write that the bound app's tools refuse. Empty for a skill bound to
 * nothing, to something other than an app, or to an app with no tool manifest.
 */
export async function skillToolFieldIssues(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, binding: string | undefined, fileTexts: Record<string, string>,
  reader: string | null,
): Promise<SkillToolFieldIssue[]> {
  const m = typeof binding === 'string' ? /^app:([^/]+)\/(.+)$/.exec(binding) : null;
  if (!m) return [];
  const [, owner, filename] = m;
  // The manifest the tools are called against: the public one aimeat_app_tool_invoke reads
  // (services/app-tools-record/manifest-read.ts), so the check holds the skill to what a caller meets.
  let tools: Array<{ name?: unknown; inputSchema?: Record<string, unknown> }> = [];
  try {
    const manifest = await loadPublicToolManifest(storage, config, owner, filename, reader);
    // An issue names the fields a tool accepts, so it is written only about the tools the publisher may
    // read the description of (services/app-record/tools-readable.ts).
    if (manifest.state === 'ok') {
      tools = await toolsReadableByAccount(storage, config, { ownerName: owner, filename }, manifest.tools as typeof tools, reader && localAccountOf(reader));
    }
  } catch (err) {
    // The check is advice on a publish that stands; a failed read leaves it out and says so in the log.
    logger.warn('skill tool fields: manifest not read', { binding, error: String(err) });
    return [];
  }
  const issues: SkillToolFieldIssue[] = [];
  // Each file's braces are matched once, whatever the number of tools read against it.
  const closesOf = new Map<string, Map<number, number>>();
  for (const tool of tools) {
    const name = typeof tool.name === 'string' ? tool.name : '';
    const schema = tool.inputSchema;
    if (!name || !schema || schema.additionalProperties !== false) continue;
    // By name: a schema stored on PostgreSQL (jsonb) comes back with its keys in another order.
    const accepted = Object.keys((schema.properties as Record<string, unknown> | undefined) ?? {}).sort();
    for (const [path, text] of Object.entries(fileTexts)) {
      if (!/\.md$/i.test(path)) continue;
      let closes = closesOf.get(path);
      if (!closes) { closes = closingBraces(text); closesOf.set(path, closes); }
      for (const field of callFieldsIn(text, name, closes)) {
        if (accepted.includes(field)) continue;
        issues.push({
          path, tool: name, field, accepted,
          message: `${path} writes ${name} with "${field}", which the tool does not accept. Accepted: ${accepted.join(', ') || 'none'}.`,
        });
        if (issues.length >= MAX_ISSUES) return issues;
      }
    }
  }
  return issues;
}
