/**
 * @file src/services/ai-permission/in-short.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission in short, for what is not a read through the reader:
 *
 *   - permissionLine(): the line in the read of a whole team, and of work that came from another team.
 *   - chatRule(): a prompt a person copies into an AI of their own. The node cannot see which AI gets it,
 *     so the prompt is made only when some AI outside this node may have the material, and it names the
 *     programs when only some may. The strictest of the places it is made from decides.
 *   - everyAiMayRead(): a notice. Whichever AI a person uses reads their notices, so words of a place go
 *     into one only when no AI is left out there.
 * @structure PermissionLine · permissionLine · ChatRule · chatRule · everyAiMayRead · chatRefusal · chatLimit
 * @version-history
 *   v1.2.0 — 2026-12-28 — everyAiMayRead (Jouni, 2026-12-28).
 *   v1.1.0 — 2026-12-28 — permissionLine names a workspace only to a reader who may read it, and gives a reader
 *     outside the organism the number (security review portion 88).
 *   v1.0.1 — 2026-12-26 — chatRule: a rule for "claude" and one for "claude-code" meet in "claude-code", as in the reader.
 *   v1.0.0 — 2026-12-24 — Initial (wish-asiakkaan-lupa-ohjaa-teko-ly).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { TeamLang } from '../../data/team-kit.js';
import { namesProgram, readAiPermission, ruleAt, type AiAllow, type AiPermissionRule } from '../ai-permission-record/record.js';

export interface PermissionLine {
  /** What holds today for the whole organism; null when only some of its workspaces have a rule. */
  allow: AiAllow | null;
  programs: string[]; given_by: string; until: string | null; ended: boolean;
  /** The workspaces the reader may read that have a rule of their own, which holds there in place of this one. */
  own_in_workspaces: string[];
  /** For a reader outside the organism: how many workspaces have a rule of their own. No ids go there. */
  own_workspaces?: number;
}

/**
 * Null when nothing is written down that this reader may know of. `mayRead`: whether the reader may read
 * the workspace, asked for each workspace with a rule of its own. Left out for a reader outside the
 * organism, who gets their number.
 */
export async function permissionLine(storage: Storage, orgId: string, mayRead?: (ws: string) => Promise<boolean>): Promise<PermissionLine | null> {
  const record = await readAiPermission(storage, orgId);
  const live = ruleAt(record, null);
  const all = Object.keys(record.workspaces);
  const readable = mayRead ? await Promise.all(all.map(mayRead)) : [];
  const own = all.filter((_, i) => readable[i]);
  if (!live && !(mayRead ? own : all).length) return null;
  return {
    allow: live?.allow ?? null, programs: live?.rule.programs ?? [], given_by: live?.rule.given_by ?? '', until: live?.rule.until ?? null,
    ended: live?.ended ?? false, own_in_workspaces: own, ...(mayRead ? {} : { own_workspaces: all.length }),
  };
}

export interface ChatRule {
  /** Set when the material may go to no AI outside this node: the rule that says so. */
  refused: Pick<AiPermissionRule, 'given_by' | 'until'> & { ended: boolean } | null;
  /** The programs the prompt may be pasted into, or null for any. */
  programs: string[] | null;
}

/** The programs both rules let in. A program covers its own family (record.ts namesProgram), so the narrower name stays. */
export const inBoth = (a: readonly string[], b: readonly string[]) => [...new Set([...a.filter(p => namesProgram(b, p)), ...b.filter(p => namesProgram(a, p))])];

export async function chatRule(
  storage: Storage, config: Pick<AimeatConfig, 'approvedClients' | 'approvedClientList'>, orgId: string, wsIds: readonly string[],
): Promise<ChatRule> {
  const record = await readAiPermission(storage, orgId);
  let programs: string[] | null = null;
  for (const ws of [null, ...wsIds]) {
    const live = ruleAt(record, ws);
    if (!live) continue;
    const allowed = live.allow === 'named' ? live.rule.programs
      : live.allow === 'approved' ? (config.approvedClients ? [...config.approvedClientList] : null) : [];
    if (allowed) programs = programs ? inBoth(programs, allowed) : allowed;
    if (programs && !programs.length) return { refused: { given_by: live.rule.given_by, until: live.rule.until, ended: live.ended }, programs };
  }
  return { refused: null, programs };
}

/** Whether the rule of this place leaves no AI out: there is none, or it lets in every AI and this node takes in any. An ended rule lets in none. */
export async function everyAiMayRead(storage: Storage, config: Pick<AimeatConfig, 'approvedClients'>, orgId: string, ws: string | null): Promise<boolean> {
  const live = ruleAt(await readAiPermission(storage, orgId), ws);
  return !live || (live.allow === 'approved' && !config.approvedClients);
}

const WORDS: Record<TeamLang, { refused: (giver: string) => string; ended: (day: string, giver: string) => string; next: string; only: (programs: string) => string }> = {
  fi: {
    refused: g => `Tämän tiimin aineistoa ei saa antaa omalle tekoälylle${g ? ` (luvan antaja: ${g})` : ''}.`,
    ended: (d, g) => `Lupa käyttää tekoälyä tämän tiimin aineistoon päättyi ${d}${g ? ` (luvan antaja: ${g})` : ''}.`,
    next: 'Siksi kehotetta ei tehdä. Tiimin vetäjä voi kirjata uuden luvan, kun aineiston omistaja on antanut sen.',
    only: p => `Tämän tiimin aineistoa saa antaa vain näille tekoälyohjelmille: ${p}. Älä liitä kehotetta muihin.`,
  },
  en: {
    refused: g => `This team's material may not be given to an AI of your own${g ? ` (permission given by ${g})` : ''}.`,
    ended: (d, g) => `The permission to use AI on this team's material ended on ${d}${g ? ` (given by ${g})` : ''}.`,
    next: 'That is why no prompt is made. A lead of the team can write down a new permission when the one whose material it is has given it.',
    only: p => `This team's material may be given only to these AI programs: ${p}. Do not paste the prompt into any other.`,
  },
  es: {
    refused: g => `El material de este equipo no se puede dar a una IA propia${g ? ` (permiso dado por ${g})` : ''}.`,
    ended: (d, g) => `El permiso para usar IA con el material de este equipo terminó el ${d}${g ? ` (dado por ${g})` : ''}.`,
    next: 'Por eso no se crea el prompt. Quien dirige el equipo puede anotar un permiso nuevo cuando lo haya dado el dueño del material.',
    only: p => `El material de este equipo solo se puede dar a estos programas de IA: ${p}. No pegues el prompt en ningún otro.`,
  },
};

/** Why no prompt is made, in the reader's language. */
export function chatRefusal(refused: NonNullable<ChatRule['refused']>, lang: TeamLang): string {
  const w = WORDS[lang];
  return `${refused.ended ? w.ended(refused.until ?? '', refused.given_by) : w.refused(refused.given_by)} ${w.next}`;
}
/** The line that says which programs may get the prompt, or null when any may. */
export const chatLimit = (programs: readonly string[] | null, lang: TeamLang): string | null => (programs ? WORDS[lang].only(programs.join(', ')) : null);
