/**
 * @file src/services/federation/network/internal/document-forms.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form of the documents a network's hub signs. The signature says who wrote a document
 *   and nothing about what it holds, so each field a member reads is checked for its own type before the
 *   document is stored or used. A field, a flag or an own-node kind this version does not know is no
 *   problem: a newer hub may send it. What a hub's operator may write is stricter and is rolesProblem()
 *   in services/federation-admin/network-operations.ts.
 * @structure networkRulesProblem() · revocationsProblem() · membershipProblem()
 * @usage const problem = networkRulesProblem(document); if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-6).
 */
import { INPUT_LIMITS } from '../../../../models/input-limits.js';
import { objectValue, textValue, wholeValue } from '../../../../utils/stored-value.js';

const isText = (v: unknown): boolean => textValue(v, INPUT_LIMITS.line) !== undefined;
/** A text that is only shown or may be missing in an older hub's document. */
const isTextOrNone = (v: unknown): boolean => v === undefined || v === null || (typeof v === 'string' && v.length <= INPUT_LIMITS.line);
const isTexts = (v: unknown): boolean => Array.isArray(v) && v.every(isText);
const isCount = (v: unknown): boolean => wholeValue(v) !== undefined;

/** The first name in `names` whose value `fits` refuses. */
const misfit = (doc: Record<string, unknown>, names: readonly string[], fits: (v: unknown) => boolean): string | undefined =>
  names.find(n => !fits(doc[n]));

function roleProblem(raw: unknown): string | null {
  const role = objectValue(raw);
  if (!role || !isText(role.id)) return 'Each role of the rules is an object with its id.';
  const at = `The role "${String(role.id).slice(0, 80)}" of the rules`;
  if (!isTextOrNone(role.name) || !isTextOrNone(role.tier) || !isTextOrNone(role.join)) return `${at} has a name, a tier or a join that is no text.`;
  if (!objectValue(role.flags)) return `${at} has no flags.`;
  if (role.connects_to !== '*' && !isTexts(role.connects_to)) return `${at} has connects_to '*' or a list of role ids.`;
  if (role.calls !== undefined && role.calls !== null && !isTexts(role.calls)) return `${at} has calls that are no list of tool names.`;
  if (role.own_nodes !== undefined && role.own_nodes !== null) {
    const own = objectValue(role.own_nodes);
    if (!own || !isTexts(own.kinds) || !isCount(own.max) || !isText(own.as_role)) return `${at} has own_nodes without its kinds, max and as_role.`;
  }
  return null;
}

/** What is wrong with the form of a network's rules, or null. */
export function networkRulesProblem(doc: Record<string, unknown>): string | null {
  const bad = misfit(doc, ['network', 'hub'], isText) ?? misfit(doc, ['hub_url', 'name', 'issued_at'], isTextOrNone);
  if (bad) return `The network's rules have a \`${bad}\` that is no text.`;
  if (!isCount(doc.version)) return 'The network\'s rules have no version number.';
  if (!Array.isArray(doc.roles)) return 'The network\'s rules have no list of roles.';
  for (const role of doc.roles) {
    const problem = roleProblem(role);
    if (problem) return problem;
  }
  return null;
}

/** What is wrong with the form of a network's list of withdrawals, or null. */
export function revocationsProblem(doc: Record<string, unknown>): string | null {
  const bad = misfit(doc, ['network', 'hub'], isText) ?? misfit(doc, ['issued_at'], isTextOrNone);
  if (bad) return `The network's withdrawals have a \`${bad}\` that is no text.`;
  if (!isCount(doc.version)) return 'The network\'s withdrawals have no version number.';
  return isTexts(doc.serials) ? null : 'The network\'s withdrawals have no list of serials.';
}

/** What is wrong with the form of a membership credential, or null. */
export function membershipProblem(doc: Record<string, unknown>): string | null {
  const bad = misfit(doc, ['network', 'hub', 'node_id', 'node_url', 'public_key', 'role', 'serial', 'expires_at'], isText)
    ?? misfit(doc, ['issued_at', 'owner', 'own_kind'], isTextOrNone);
  if (bad) return `The membership credential has a \`${bad}\` that is no text.`;
  if (doc.tags !== undefined && doc.tags !== null && !isTexts(doc.tags)) return 'The membership credential has tags that are no list of texts.';
  return doc.rules_version === undefined || isCount(doc.rules_version) ? null : 'The membership credential has a rules_version that is no number.';
}
