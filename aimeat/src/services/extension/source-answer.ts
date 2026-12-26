/**
 * @file src/services/extension/source-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An installed extension's source as one tool answer an AI can read:
 *   aimeat_extension_get with include_source on the node, and GET /v1/extensions/:name?source=true for
 *   the connector and the CLI.
 *
 *   WHY. The answer gave every action's code twice, in the action and in the `scripts` map, with no
 *   limit on its size. An extension with 72 actions that stores 16.5 MB answered 33.8 million
 *   characters, which no client passes to its model.
 *
 *   WHAT IT ANSWERS. `manifest` and `scripts`, each script once, and each action names its file in
 *   `script`. The scripts are taken in the manifest's order while the answer stays inside the node's
 *   answer limit (models/answer-budget.ts); the others are named in `scripts_left_out` with their size,
 *   and `source_complete` says whether any are. One script is read with `script`, from `offset` when it
 *   is longer than one answer. Who may read the source is asked by the caller, before this.
 * @structure ExtensionSource · ExtensionScriptPart · extensionSource() · noSuchScript() · extensionScript()
 * @usage
 *   const src = extensionSource(ext, toolAnswerBudgetChars(config) - JSON.stringify(detail).length);
 *   const one = extensionScript(ext, 'digest.js', 0, toolAnswerBudgetChars(config));
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (wish-kaksi-vikaa-ohjelmailmoitus-kirjoittaa-turhaan-ja-extension-).
 */
import type { ExtensionRecord } from '../../storage/interface.js';
import { manifestOfRecord, scriptFilesOf } from './manifest-export.js';

/** Room kept for the field names, the sentence that says how to go on, and a client's own wrapping. */
const RESERVE_CHARS = 2_000;

export interface ExtensionSource {
  manifest: string;
  scripts: Record<string, string>;
  /** True when `scripts` holds every script, so manifest and scripts install the extension again. */
  source_complete: boolean;
  /** The scripts that did not fit, with their length in characters. Absent when every one did. */
  scripts_left_out?: Array<{ script: string; chars: number }>;
  read_next?: string;
}

export interface ExtensionScriptPart {
  name: string;
  version: string;
  script: string;
  /** The whole script's length in characters. */
  chars: number;
  offset: number;
  content: string;
  /** Where the next part starts. Absent on the last part. */
  next_offset?: number;
}

/** A string's length inside a JSON answer, where a quote and a line break take two characters. */
const jsonChars = (s: string): number => JSON.stringify(s).length;

/** The manifest and the scripts that fit in `room` characters, and the names of the ones that do not. */
export function extensionSource(ext: ExtensionRecord, room: number): ExtensionSource {
  const { manifest, scripts } = manifestOfRecord(ext);
  const names = Object.keys(scripts);
  // The list of left-out names is paid for first, so naming them never takes the answer over the limit.
  let left = room - RESERVE_CHARS - jsonChars(manifest) - names.reduce((n, name) => n + name.length + 40, 0);
  const fits: Record<string, string> = {};
  const leftOut: Array<{ script: string; chars: number }> = [];
  for (const name of names) {
    const code = scripts[name]!;
    const size = jsonChars(code) + jsonChars(name) + 2;
    if (size <= left) { fits[name] = code; left -= size; }
    else leftOut.push({ script: name, chars: code.length });
  }
  if (!leftOut.length) return { manifest, scripts: fits, source_complete: true };
  return {
    manifest, scripts: fits, source_complete: false, scripts_left_out: leftOut,
    read_next: 'The scripts in scripts_left_out did not fit in this answer. Read each one with the same call and script: "<its name>". An update installs every script, so read them all before one.',
  };
}

/** The refusal for a script name the extension does not have, naming the ones it has. */
export function noSuchScript(ext: ExtensionRecord, script: string): string {
  const names = [...new Set(scriptFilesOf(ext).values())];
  const shown = names.slice(0, 50).join(', ') + (names.length > 50 ? ` and ${names.length - 50} more` : '');
  return `Extension "${ext.name}" has no script "${script.slice(0, 200)}". Its scripts: ${shown}.`;
}

/**
 * One script by its name in the manifest, from `offset`, at most `room` characters of answer. Null when
 * the extension has no script of that name.
 */
export function extensionScript(ext: ExtensionRecord, script: string, offset: number, room: number): ExtensionScriptPart | null {
  const { scripts } = manifestOfRecord(ext);
  if (!Object.hasOwn(scripts, script)) return null;
  const code = scripts[script]!;
  const from = Math.min(Math.max(0, Math.trunc(offset) || 0), code.length);
  let end = code.length;
  const limit = Math.max(1, room - RESERVE_CHARS);
  if (Number.isFinite(limit)) {
    end = Math.min(end, from + limit);
    // Escaping makes the text longer than the code: shorten in proportion until it fits.
    for (let size = jsonChars(code.slice(from, end)); size > limit && end > from + 1; size = jsonChars(code.slice(from, end))) {
      end = from + Math.max(1, Math.floor((end - from) * (limit / size) * 0.98));
    }
    // A character outside the basic plane is two units: never end between them.
    if (end < code.length && end > from + 1 && /[\uD800-\uDBFF]/.test(code[end - 1]!)) end -= 1;
  }
  return {
    name: ext.name, version: ext.version, script, chars: code.length, offset: from,
    content: code.slice(from, end),
    ...(end < code.length ? { next_offset: end } : {}),
  };
}
