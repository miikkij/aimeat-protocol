/**
 * @file src/services/home/welcome.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome a new account finds on its home, and the rule that ends it.
 *
 *   The welcome says where the home is, what the top menu holds (Messages, Apps) and how to start:
 *   connect an AI of their own, or use the node's own chat while it has credit. It has no close
 *   button. It stays until an AI of the person's own acknowledges it by writing the memory record
 *   `home.welcome` with `acknowledged: true` (wish-uuden-k-ytt-j-n-tervetuloviesti-kotin-kym-ss,
 *   Jouni 2026-12-10). Two code paths write it: the handbook section below asks a connected AI to
 *   do it after it has told the person the same things, and the home page gives the person a
 *   prompt to copy into an AI that is already connected. The write itself teaches the person that
 *   their AI acts here.
 *
 *   The record is read in owner scope (services/owner-scope/memory.ts getOwnerScopeMemory): the owner's
 *   own namespace first, then every agent of theirs, so an agent needs no memory:write-as-owner
 *   scope to write it. Another owner's record is never read.
 *
 *   ONLY A NEW ACCOUNT. An account older than WELCOME_DAYS never gets the welcome, so a node that
 *   takes this code does not greet every person who has used it for months. A new person who
 *   never connects an AI loses it after the same days.
 * @structure WELCOME_KEY · WELCOME_DAYS · deriveWelcome(record, accountCreatedAt, nowMs) ·
 *   readWelcome(storage, config, owner, accountCreatedAt) · welcomeHandbookSection(homeUrl) ·
 *   welcomeHandbookFor(storage, config, owner)
 * @usage
 *   const welcome = await readWelcome(storage, config, owner, ghiiRecord?.createdAt ?? null);
 * @version-history
 *   v1.1.0 — 2026-12-26 — `newAccount`: the account is younger than WELCOME_DAYS, also after the
 *     welcome is acknowledged. The new home shows its two starting steps to such an account.
 *   v1.0.0 — 2026-12-10 — Initial (wish-uuden-k-ytt-j-n-tervetuloviesti-kotin-kym-ss).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { getOwnerScopeMemory } from '../owner-scope/memory.js';
import { logger } from '../../utils/logger.js';

/** The record an AI of the person writes to acknowledge the welcome. */
export const WELCOME_KEY = 'home.welcome';
/** How many days after the account was made the welcome is shown at most. */
export const WELCOME_DAYS = 30;

export interface HomeWelcome {
    /** Whether the home shows the welcome now. */
    open: boolean;
    /** When an AI acknowledged it, as the record says; null while it is open or was never shown. */
    acknowledgedAt: string | null;
    /** The identity that wrote the record (an agent's GAII, or the owner's GHII); null without one. */
    acknowledgedBy: string | null;
    /** The account is younger than WELCOME_DAYS, whether or not the welcome was acknowledged. */
    newAccount: boolean;
}

/**
 * The pure decision. Open while the account is younger than WELCOME_DAYS and no record says
 * `acknowledged: true`. A record with any other value (false, a string, no field) keeps it open:
 * only the exact acknowledgement ends it, so a half-written record does not hide it.
 */
export function deriveWelcome(
    record: Pick<MemoryRecord, 'value' | 'ownerGaii' | 'updatedAt'> | null,
    accountCreatedAt: string | null,
    nowMs: number,
): HomeWelcome {
    const value = record && record.value && typeof record.value === 'object' && !Array.isArray(record.value)
        ? record.value as Record<string, unknown> : null;
    const created = accountCreatedAt ? Date.parse(accountCreatedAt) : NaN;
    // An account with no readable creation time is treated as new: the welcome is the safe side,
    // since one acknowledgement ends it.
    const young = Number.isNaN(created) || nowMs - created < WELCOME_DAYS * 24 * 60 * 60 * 1000;
    if (value && value.acknowledged === true) {
        const at = typeof value.acknowledged_at === 'string' && value.acknowledged_at ? value.acknowledged_at : record!.updatedAt;
        return { open: false, acknowledgedAt: at ?? null, acknowledgedBy: record!.ownerGaii ?? null, newAccount: young };
    }
    return { open: young, acknowledgedAt: null, acknowledgedBy: null, newAccount: young };
}

/** The welcome for one owner. */
export async function readWelcome(
    storage: Storage, config: AimeatConfig, owner: string, accountCreatedAt: string | null,
): Promise<HomeWelcome> {
    const record = await getOwnerScopeMemory(storage, config.nodeId, owner, WELCOME_KEY);
    return deriveWelcome(record, accountCreatedAt, Date.now());
}

/**
 * What a connected AI reads in its handbook while the welcome is open: tell the person what the
 * welcome says, then write the record. The same facts as the page's welcome, so the person hears
 * them once from either.
 */
export function welcomeHandbookSection(homeUrl: string): string {
    return [
        '## This person has just started here',
        '',
        `Their home (${homeUrl}) shows a welcome message until an AI of theirs acknowledges it. `
        + 'After you have answered what they asked first, tell them in a few sentences, in their language:',
        '- Home is the page they see when they sign in: what their AI and agents did, and what waits for them.',
        '- The top menu has Messages (what people and AIs wrote to them), Apps (the apps they and their AI make here) and Chat (this node\'s own chat).',
        '- What you can do for them here now, and one thing to try first.',
        '',
        `Then acknowledge the welcome once: call aimeat_memory_write with key \`${WELCOME_KEY}\` and value `
        + '`{"acknowledged": true, "acknowledged_at": "<the time now, ISO 8601>"}`. '
        + 'The welcome leaves their home when that record exists. Tell them it is done.',
    ].join('\n');
}

/** The section for an owner whose welcome is open, or null; a handbook never fails over it. */
export async function welcomeHandbookFor(
    storage: Storage, config: AimeatConfig, owner: string | undefined,
): Promise<string | null> {
    if (!owner) return null;
    try {
        const ghii = await storage.getGHIIByOwner(owner);
        if (!ghii) return null;
        const welcome = await readWelcome(storage, config, owner, ghii.createdAt ?? null);
        return welcome.open ? welcomeHandbookSection(`${config.baseUrl}/v1/home`) : null;
    } catch (err) {
        logger.warn('home-welcome: handbook section skipped after a failed read', { owner, error: String(err) });
        return null;
    }
}
