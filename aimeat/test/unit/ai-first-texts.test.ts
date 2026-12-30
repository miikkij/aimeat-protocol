/**
 * @file test/unit/ai-first-texts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AI first (Jouni, 2026-12-30): an agent that holds the permission acts when the person's
 *   request or its task covers the act. No tool text, handbook or built-in skill tells it to ask its
 *   owner first in every case. A sentence that asks first says in the same sentence, or in the one
 *   before it, when no question is needed ("when your owner's request or your task covers it").
 * @structure sentencesOf · blanketAsks · the rule itself · tool texts · handbooks · built-in skills
 * @usage pnpm vitest run test/unit/ai-first-texts.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-30 -- Initial.
 */
import { describe, it, expect } from 'vitest';
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../src/tool-catalog/definitions.js';
import { V2_ROLES } from '../../src/tool-catalog/surfaces.js';
import { handbookForRole } from '../../src/services/handbooks/index.js';
import { AI_FIRST_MD, withAiFirst } from '../../src/services/handbooks/internal/ai-first.js';
import { BUILTIN_SKILLS } from '../../src/data/builtin-skills.js';

const WHO = '(?:your (?:owner|person|human)|the (?:owner|person|human|user|operator|lead)|them)';
/** A sentence that sends the agent to a person before it acts. */
const ASKS = [
  new RegExp(`(?<![-\\w])(?:ask|confirm with|check with) ${WHO}\\b[^.;:]{0,40}\\b(?:first|before)\\b`, 'i'),
  /\bask first\b/i,
  new RegExp(`\\bwait for (?:their|${WHO}'s) (?:yes|ok|approval)\\b`, 'i'),
  /\bonly (?:on|after) their yes\b/i,
  /\b(?:do not|never|nothing)\b[^.;:]{0,60}\bwithout (?:asking|the (?:owner|person)'s go-ahead)/i,
];
/** What makes the question conditional: the request, the task or what the person already said. */
const COVERED = /\b(?:request|tasks?|covers?|covered|told you|already said|same rule)\b/i;

function sentencesOf(text: string): string[] {
  return text.replace(/\s+/g, ' ').split(/(?<=[.!?:])\s+(?=["'`*(]*[A-Z])/);
}

function blanketAsks(text: string): string[] {
  const all = sentencesOf(text);
  return all.filter((s, i) => ASKS.some(r => r.test(s)) && !COVERED.test(s) && !COVERED.test(all[i - 1] ?? ''));
}

/** Every description in a tool definition: the tool's own and each input field's. */
function textsOf(value: unknown): string[] {
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, v]) =>
    (key === 'description' || key === 'summary') && typeof v === 'string' ? [v] : key === 'zod' ? [] : textsOf(v));
}

/** Sentences that ask for something only the person has. Each names what; the list is not a backlog. */
const ANSWERED: { where: string; has: string; why: string }[] = [
  { where: 'aimeat_app_manage', has: 'Ask the person which one they want', why: 'a choice between named options' },
  { where: 'aimeat_theme_font_save', has: 'Ask the person for the licence', why: 'the licence is a fact the person has' },
  { where: 'aimeat_mcp_grant_set', has: 'Ask the person which tools', why: 'which tools is a fact, asked instead of guessed' },
  { where: 'aimeat_privacy_proof', has: 'Ask the person for the period and the name', why: 'the name a proof is signed in is theirs to give' },
  { where: 'aimeat_team_onboarding_done', has: 'after they said they understood it', why: "the record is the person's own statement" },
  { where: 'aimeat_secret_host_ask', has: 'true: ask the owner first', why: 'names the values of a setting the owner switches' },
  { where: 'handbook:', has: 'which required ones are empty', why: 'the empty fields hold facts the owner has' },
  { where: 'handbook:', has: 'Ask the owner for the period and the name', why: 'the same proof, in the handbook' },
  { where: 'skill:balancing-test', has: 'ask the person for the purpose and the basis', why: 'the purpose and the legal basis are facts' },
  { where: 'skill:aimeat-quote-to-payment', has: 'look in their Sent folder first', why: 'the person looks in their own mailbox' },
];

function unanswered(where: string, text: string): string[] {
  return blanketAsks(text)
    .filter(s => !ANSWERED.some(a => where.startsWith(a.where) && s.includes(a.has)))
    .map(s => `${where}: ${s}`);
}

describe('AI first: no text tells an agent to ask in every case', () => {
  it('the finder sees a blanket question and lets a conditional one pass', () => {
    expect(blanketAsks('Deletes a group. Ask your owner before you delete one.')).toHaveLength(1);
    expect(blanketAsks('It costs money, so ask first.')).toHaveLength(1);
    expect(blanketAsks("Delete one when your owner's request or your task covers it; otherwise ask first.")).toEqual([]);
  });

  it('tool texts', () => {
    expect(CLI_FALLBACK_TOOL_DEFINITIONS.length).toBeGreaterThan(300);
    expect(CLI_FALLBACK_TOOL_DEFINITIONS.flatMap(t => textsOf(t).flatMap(x => unanswered(t.name, x)))).toEqual([]);
  });

  it('handbooks, and each one opens with the rule', () => {
    for (const role of V2_ROLES) {
      const text = handbookForRole(role);
      expect(text.indexOf(AI_FIRST_MD), role).toBeGreaterThan(-1);
      expect(text.indexOf(AI_FIRST_MD), role).toBeLessThan(800); // the chat handbook opens with its tool list
    }
    expect(V2_ROLES.flatMap(role =>
      unanswered(`handbook:${role}`, handbookForRole(role).replace(AI_FIRST_MD, '')))).toEqual([]);
    expect(withAiFirst('no heading')).toBe(`${AI_FIRST_MD}\n\nno heading`);
  });

  it('built-in skills', () => {
    expect(BUILTIN_SKILLS.flatMap(s => unanswered(`skill:${s.name}`, s.skillMd))).toEqual([]);
  });
});
