/**
 * @file src/services/ai-permission-record/words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AI is told when a permission keeps an organism's material from it: whose words the
 *   permission is, what it allows, and who can change it. The AI passes it on to its person, so a missing
 *   record never reads as "there is nothing".
 * @structure Barred · whyBarred · barredText
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { LiveRule } from './record.js';

/** Which part of the rule kept the material back. */
export type Barred = 'none' | 'ended' | 'local' | 'named' | 'approved';

const day = (d: string | null): string => d ?? '';

/** The reason in a sentence, for the AI that was refused. `program` is the name it states, or ''. */
export function whyBarred(why: Barred, live: LiveRule, program: string): string {
  const { rule } = live;
  const giver = rule.given_by ? ` (given by ${rule.given_by})` : '';
  const you = program ? `this AI says it is "${program}"` : 'this AI does not say which program it is';
  switch (why) {
    case 'ended': return `The permission to use AI on this material ended on ${day(rule.until)}${giver}, and no new one is written down.`;
    case 'none': return `No AI may be used on this material${giver}.`;
    case 'local': return `Only an AI model that runs on this server's own machine may be used on this material${giver}.`;
    case 'named': return `Only these AI programs may be used on this material${giver}: ${rule.programs.join(', ')}. As the server sees it, ${you}.`;
    case 'approved': return `Only the AI programs this server's operator approved may be used on this material${giver}, and ${you}.`;
  }
}

/** The whole notice: that something was left out, why, and what the person can do. */
export function barredText(why: string, managers: readonly string[]): string {
  const who = managers.length ? managers.join(', ') : 'the people who manage it';
  return `Some material was left out of this answer because of the permission written down for it. ${why} `
    + `Tell your person. ${who} can write down a new permission (aimeat_ai_permission) when the one whose material it is gives it. Do not look for the material another way.`;
}
