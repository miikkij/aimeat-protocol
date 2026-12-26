/**
 * @file src/services/learned-rules/index-line.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's rules in force as the lines an AI reads when it connects: in the MCP
 *   instructions, in the handbook, and among the directives of an agent that runs on a machine. This is
 *   how one correction reaches every AI the person uses.
 *
 *   A client cuts long instructions, so the handshake carries the rules that fit in HANDSHAKE_CHARS,
 *   the most recently confirmed first, and says how many more the handbook has. The handbook has all.
 *
 *   WHO READS THEM. The person in person and their own agents. A hosted app, an ecosystem app and a
 *   visitor get none: the rules are about the person's own work (mayHearRules, learnedRuleDirectives).
 *
 *   NEVER FAILS A BUILD. Any trouble reading the store answers nothing, and the instructions say what
 *   they said before.
 * @structure HANDSHAKE_CHARS · mayHearRules · rulesInForce · rulesText · learnedRulesLine · learnedRuleDirectives
 * @usage const line = await learnedRulesLine(storage, config, ownerName, identity, { all: true });
 * @version-history
 *   2026-12-26 — learnedRuleDirectives takes the caller's roles: a hosted app resolves to its owner's
 *     identity and was answered as the person (security review portion 62, F-62af2023d7).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { isGEAI, localAccountOf } from '../../utils/gaii.js';
import { listRules } from './internal/store.js';
import { lookAgain } from './view.js';
import type { LearnedRule } from './types.js';

/** How much of the handshake the rules take. A client was measured to cut the whole at about 2 000. */
export const HANDSHAKE_CHARS = 1200;

const HEAD = 'This person\'s rules for every AI they use. They approved each one after correcting an AI. Follow them in all work for them:';
const LOOK = ' [ask them once, when it fits the conversation, whether this still holds]';

/** The identity belongs to this owner's account and is not an outside app. */
export function mayHearRules(identity: string | undefined, owner: string | null): boolean {
  return !!identity && !isGEAI(identity) && localAccountOf(identity) === owner;
}

/** The rules in force, the most recently approved or confirmed first. */
export async function rulesInForce(storage: Storage, ghii: string): Promise<LearnedRule[]> {
  return (await listRules(storage, ghii)).filter(r => r.state === 'approved')
    .sort((a, b) => String(b.confirmed_at).localeCompare(String(a.confirmed_at)));
}

const lineOf = (r: LearnedRule, now: number): string =>
  `- ${r.when ? `${r.when}: ` : ''}${r.text}${lookAgain(r, now) ? LOOK : ''}`;

/** The rules as text: all of them, or as many as fit in `max` characters with a word on the rest. */
export function rulesText(rules: LearnedRule[], max = Infinity, now = Date.now()): string | null {
  if (!rules.length) return null;
  const lines: string[] = [];
  let used = HEAD.length;
  for (const r of rules) {
    const l = lineOf(r, now);
    if (lines.length && used + l.length + 1 > max) break;
    lines.push(l);
    used += l.length + 1;
  }
  const left = rules.length - lines.length;
  return [HEAD, ...lines, ...(left ? [`…and ${left} more: aimeat_handbook_get has them all. Read it before you work for them.`] : [])].join('\n');
}

export async function learnedRulesLine(storage: Storage, config: AimeatConfig, owner: string | undefined, identity: string | undefined, opts: { all?: boolean } = {}): Promise<string | null> {
  if (!owner || !mayHearRules(identity, owner)) return null;
  try {
    return rulesText(await rulesInForce(storage, `${owner}@${config.nodeId}`), opts.all ? Infinity : HANDSHAKE_CHARS);
  } catch (err) {
    logger.warn('learned rules: unread, instructions unchanged', { owner, error: String(err) });
    return null;
  }
}

/**
 * The rules in force as directives of one of the owner's agents, after the rules the owner wrote for
 * agents. `identity` is who asks, by the rule of the instructions (mayHearRules). A hosted app under a
 * grant carries its owner's identity, so a request passes the caller's `roles` too, and an app gets none.
 */
export async function learnedRuleDirectives(storage: Storage, ghii: string, identity: string, roles: readonly string[] = []): Promise<Array<{ id: string; description: string }>> {
  if (roles.includes('app') || !mayHearRules(identity, localAccountOf(ghii))) return [];
  try {
    return (await rulesInForce(storage, ghii)).map(r => ({ id: r.id, description: r.when ? `${r.when}: ${r.text}` : r.text }));
  } catch (err) {
    logger.warn('learned rules: unread, directives without them', { owner: ghii, error: String(err) });
    return [];
  }
}
