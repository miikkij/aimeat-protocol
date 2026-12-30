/**
 * @file src/services/ai-tools-inventory/program-id.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The id of a client program in the inventory of AI tools: the name the program (or a
 *   person, or the operator's list) stated, in lowercase, with every run of other characters as one
 *   hyphen. One rule for every source, so a registration, an agent's stated program, an onboarding
 *   answer and an imported row that name the same program meet in one row, and the operator's list
 *   of approved programs names the same id the inventory shows. Imports nothing, so the config
 *   schema reads it without an import cycle.
 *
 *   THE NAME IS THE PROGRAM'S OWN STATEMENT. Nothing here proves which program sent it
 *   (storage/types/identity.ts says of the agent's stated program "never for auditing").
 * @structure PROGRAM_ID_MAX · PROGRAM_NAME_MAX · PROGRAM_ID_RE · programIdOf · programNameOf
 * @usage const id = programIdOf('Claude Code'); // 'claude-code'
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import { trimEndOf } from '../../utils/trim-end.js';

export const PROGRAM_ID_MAX = 64;
export const PROGRAM_NAME_MAX = 80;

/** An id as programIdOf writes it. */
export const PROGRAM_ID_RE = /^[a-z0-9](?:[a-z0-9.-]{0,62}[a-z0-9])?$/;

/** The id of a stated program name, or '' when the name holds no letter or digit. */
export function programIdOf(name: unknown): string {
    if (typeof name !== 'string') return '';
    return trimEndOf(name.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
        .replace(/[^a-z0-9.]+/g, '-')
        .replace(/^[-.]+/, '')
        .slice(0, PROGRAM_ID_MAX), '-.');
}

/** The name as it is shown: one line, trimmed, at most PROGRAM_NAME_MAX characters, no control characters. */
export function programNameOf(name: unknown): string {
    if (typeof name !== 'string') return '';
    return Array.from(name).filter((ch) => { const c = ch.codePointAt(0) ?? 0; return c >= 0x20 && c !== 0x7f; })
        .join('').replace(/\s+/g, ' ').trim().slice(0, PROGRAM_NAME_MAX);
}
