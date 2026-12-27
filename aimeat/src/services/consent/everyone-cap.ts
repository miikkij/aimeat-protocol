/**
 * @file src/services/consent/everyone-cap.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A consent to everyone (recipient `*`) is held to the label cap of each record it opens,
 *   when it is given.
 *
 *   WHY. A `*` consent lets every reader, the anonymous one included, read the records its pattern
 *   matches (storage/consent-recipient.ts matchesRecipient), which is what a raise to public does. A
 *   write that widens a record past its label's cap answers 409 LABEL_CAPS_AUDIENCE
 *   (services/classification/audience-cap.ts, which PUT /v1/memory asks through memoryCapRefusal), but
 *   no consent path asked the cap: POST /v1/consent, aimeat_consent_grant, the CLI tool over the same
 *   route and an approved publish request of kind `consent` opened a capped record to everyone
 *   (decision of 2026-12-14). This asks the same rule, audienceCapOf, for every memory record, stored
 *   file and board of the owner that the pattern matches, at the level public and from the level each
 *   has now. The owner's exception with action "audience" lets a record through, as it does for a
 *   write. A consent to a named reader is not asked: this decision changes only `*`.
 *
 *   WHICH ITEMS. The keys a consent read matches: a memory key, `storage:<key>` for a stored file
 *   (services/access-guard.ts) and `board:<id>` for a board (services/boards-read/read-access.ts). An item
 *   that is public already is not raised, so the cap is not asked for it. Records written after the
 *   consent are not asked here.
 * @structure everyoneConsentCapRefusal(ctx, ownerGaii, dataPattern, by, where)
 * @usage
 *   const capped = await everyoneConsentCapRefusal({ storage, config }, fileUnder, pattern, by, where);
 *   if (capped) return capped;   // 409 LABEL_CAPS_AUDIENCE, nothing stored
 * @version-history
 *   2026-12-14 — A knowledge package's records are not counted (a consent to everyone never opens one,
 *     consentToEveryoneKeptOut), so the package's Federation switch is granted again; `domain:*` is asked
 *     as a consent to everyone (change-prover run of 2026-12-14).
 *   2026-12-14 — Initial: a consent to everyone asks the label cap of each record, file and board it
 *     opens, on every grant path and on the approval of a consent request (decision of 2026-12-14).
 */
import type { ContentLabelTarget } from '../../storage/interface.js';
import { consentMatchPattern } from '../../storage/pattern-utils.js';
import { consentToEveryoneKeptOut } from './consent.js';
import {
    audienceCapOf, audienceOfVisibility, LABEL_CAPS_AUDIENCE, type CapCtx, type CapOptions,
} from '../classification/audience-cap.js';
import { boardTarget } from '../classification/containers.js';
import { fileTarget, memoryTarget } from '../classification/labels.js';
import { classificationActiveFor } from '../classification/policy.js';

export type EveryoneCapRefusal = { ok: false; status: 409; code: typeof LABEL_CAPS_AUDIENCE; message: string };

/** One item a consent read matches: its label address, its level now, and how a person names it. */
interface Opened { target: ContentLabelTarget; visibility: unknown; name: string }

/** The literal start of a pattern, up to its first wildcard. */
function literalPrefix(pattern: string): string {
    const i = pattern.indexOf('*');
    return i < 0 ? pattern : pattern.slice(0, i);
}

/** Whether a pattern whose literal start is `prefix` can match a key that starts with `head`. */
const mayReach = (prefix: string, head: string): boolean => prefix.startsWith(head) || head.startsWith(prefix);

/** The owner's memory records, stored files and boards that `pattern` opens to a consent read. */
async function openedBy(ctx: CapCtx, ownerGaii: string, pattern: string): Promise<Opened[]> {
    const { storage } = ctx;
    const prefix = literalPrefix(pattern);
    const out: Opened[] = [];
    // Archived records too: a consent read reads them (getMemory answers them).
    for (const r of await storage.listMemoryMeta(ownerGaii, { ...(prefix ? { prefix } : {}), archived: 'include' })) {
        // A consent to everyone never opens a knowledge package's record (consentToEveryoneKeptOut, the
        // rule the consent read asks), so it is not counted here: the Federation switch of a package
        // grants `packages/<id>/*` to everyone and opens none of its private entries.
        if (consentToEveryoneKeptOut('*', r.key)) continue;
        if (consentMatchPattern(pattern, r.key)) out.push({ target: memoryTarget(ownerGaii, r.key), visibility: r.visibility, name: `the record "${r.key}"` });
    }
    if (mayReach(prefix, 'storage:')) {
        for (const f of await storage.listStorageFiles(ownerGaii)) {
            if (consentMatchPattern(pattern, `storage:${f.key}`)) {
                out.push({ target: fileTarget(ownerGaii, f.key, f.workspaceRef), visibility: f.visibility, name: `the file "${f.key}"` });
            }
        }
    }
    if (mayReach(prefix, 'board:')) {
        for (const b of await storage.listBoards({ ownerGaii })) {
            if (consentMatchPattern(pattern, `board:${b.id}`)) out.push({ target: boardTarget(b), visibility: b.visibility, name: `the board "${b.name}"` });
        }
    }
    return out;
}

/**
 * Null when a consent to everyone on `dataPattern`, filed under `ownerGaii`, opens nothing past a label
 * cap; else the cap's 409 LABEL_CAPS_AUDIENCE for the first item it would open, with the cap's own
 * message after a sentence naming the item. Asked before anything is stored and before the publish gate.
 */
export async function everyoneConsentCapRefusal(
    ctx: CapCtx, ownerGaii: string, dataPattern: string, by: CapOptions['by'], where: string,
): Promise<EveryoneCapRefusal | null> {
    if (ctx.config.classificationMode === 'off') return null;
    // Whether classification applies, once per scope (the owner's, or an organism's for its keys).
    const active = new Map<string, Promise<boolean>>();
    const activeFor = (scope: string): Promise<boolean> => {
        let known = active.get(scope);
        if (!known) { known = classificationActiveFor(ctx.storage, ctx.config, scope); active.set(scope, known); }
        return known;
    };
    for (const item of await openedBy(ctx, ownerGaii, dataPattern)) {
        const from = audienceOfVisibility(item.visibility);
        if (from === 'public' || !(await activeFor(item.target.scope))) continue;
        const cap = await audienceCapOf(ctx, item.target, 'public', { from, by, where });
        if (cap.kind === 'refused') {
            return {
                ok: false, status: cap.status, code: cap.code,
                message: `A consent to everyone on "${dataPattern}" would let anyone read ${item.name}. ${cap.message} `
                    + 'A consent to a named reader (a person, an organism or an agent) is not held to this cap.',
            };
        }
    }
    return null;
}
