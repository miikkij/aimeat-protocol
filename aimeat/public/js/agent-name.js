/**
 * @file public/js/agent-name.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent name as a person types it. An agent name is 3 to 64 characters of
 *   lowercase letters, numbers and hyphens, and starts and ends with a letter or a number (the
 *   server's rule: validateAgentName in src/utils/gaii.ts). People type "Credential Manager" and
 *   the create call is refused, so the field corrects the name while it is typed: a capital becomes
 *   lowercase, an accented letter loses its accent, a space, an underscore or a dot becomes a hyphen,
 *   and any other character is not accepted. The field reports a dropped character and a name that
 *   is still too short at once. Reserved names stay with the server, which refuses them on create.
 *   Two fields read it: the MCP OAuth consent page (oauth-consent.html) and the home path's agent
 *   step (views/home/step-agent.js).
 * @structure AGENT_NAME_MAX · typedAgentName · finishedAgentName · isAgentName · correctAgentNameField
 * @usage
 *   import { correctAgentNameField, finishedAgentName, isAgentName } from '/js/agent-name.js';
 *   input.addEventListener('input', () => { const { dropped } = correctAgentNameField(input); … });
 *   typedAgentName('Credential Manager') // "credential-manager"
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-agentin-nimikentt-korjaa-nimen-kirjoittaessa).
 */

export const AGENT_NAME_MAX = 64;
const AGENT_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/**
 * The name as the field shows it while the person types. A hyphen at the end stays, so the next
 * word can follow it; finishedAgentName removes it.
 * @param {unknown} raw
 * @returns {string}
 */
export function typedAgentName(raw) {
  return String(raw ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s_.]+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+/, '')
    .slice(0, AGENT_NAME_MAX);
}

/**
 * The name that is sent: the typed name without a hyphen at the end.
 * @param {unknown} raw
 * @returns {string}
 */
export function finishedAgentName(raw) {
  return typedAgentName(raw).replace(/-+$/, '');
}

/**
 * Whether the server accepts the name by its form (reserved names excepted).
 * @param {unknown} name
 * @returns {boolean}
 */
export function isAgentName(name) {
  return typeof name === 'string' && AGENT_RE.test(name);
}

/**
 * Corrects the field's value in place and keeps the caret where the person was typing.
 * `dropped` is true when a character the name cannot hold was removed (not when a character was
 * only changed, such as a capital to lowercase).
 * @param {HTMLInputElement} input
 * @returns {{ value: string, dropped: boolean }}
 */
export function correctAgentNameField(input) {
  const raw = input.value;
  const value = typedAgentName(raw);
  if (value === raw) return { value, dropped: false };
  const caret = input.selectionStart ?? raw.length;
  const caretAfter = typedAgentName(raw.slice(0, caret)).length;
  // A dropped character: the corrected text is shorter than the text with only the allowed changes.
  const changedOnly = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[\s_.]+/g, '-');
  const dropped = /[^a-zA-Z0-9-]/.test(changedOnly);
  input.value = value;
  const at = Math.min(caretAfter, value.length);
  input.setSelectionRange(at, at);
  return { value, dropped };
}
