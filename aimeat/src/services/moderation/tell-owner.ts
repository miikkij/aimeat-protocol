/**
 * @file src/services/moderation/tell-owner.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Tells the owner of content what a moderator decided about it, why, and how to appeal; and
 *   tells a person who appealed what came of it. The notice says what happened to the content and nothing
 *   more: "hidden" only when the content is hidden, "deleted" only when it was deleted.
 *
 *   The words are the person's own language (locales, notiftext.flag_* and notiftext.appeal_*). On a node
 *   with moderation.binding_decisions on, the decision also goes by mail, because the act then holds
 *   against the person's own account. Nothing here throws: the decision is made already.
 *
 *   A REPORTED MESSAGE has one reader, so a notice about it names who reported it. Its sender is told nothing
 *   while the decision changes nothing for them, and otherwise neither that it is a message nor which one
 *   (Jouni, 2026-12-28).
 * @structure DecisionEffect · decisionHides() · tellContentOwner() · tellAppellant()
 * @usage await tellContentOwner({ storage, config }, flag, 'hidden');
 * @version-history
 *   v1.2.0 — 2026-12-28 — The sender of a reported message is told nothing of a decision that changes nothing for
 *     them, and no notice names the message (security review portion 85, A-8).
 *   v1.1.0 — 2026-12-28 — An accepted appeal names the other decisions that still stand against the content
 *     (security review portion 85, H-9).
 *   v1.0.0 — 2026-12-27 — Initial: moved from review.ts, with the effect of the decision, the moderator's reason,
 *     an owner for every kind of content, the mail and the appeal's outcome (consumer accounts phase 5, rows 4 and 10).
 */
import type { AimeatConfig } from '../../config.js';
import type { AppealRecord, FlagRecord, Storage } from '../../storage/interface.js';
import { createT } from '../../i18n.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { sendMail } from '../mail-gate.js';
import { nodeContext } from '../node/context.js';
import { notifWords, recipientLocale } from '../notifications/recipient-words.js';
import { notify } from '../notify.js';
import { getContentOwner } from './target.js';

interface Deps { storage: Storage; config: AimeatConfig }

/** What a decision did to the content: it is hidden, deleted, switched off, or nothing changed for a reader. */
export type DecisionEffect = 'hidden' | 'deleted' | 'stopped' | 'noted';

/** The kinds that have nothing to hide from readers: a message has one reader, and a link is not this node's content. */
const NOTHING_TO_HIDE: ReadonlySet<string> = new Set(['message', 'link']);

/** Does a decision against this kind hide the content on this node? Without hide_closed_content, a board post and a memory record. */
export function decisionHides(config: Pick<AimeatConfig, 'hideClosedContent'>, targetType: string): boolean {
    if (NOTHING_TO_HIDE.has(targetType)) return false;
    return config.hideClosedContent || targetType === 'board_post' || targetType === 'memory';
}

const EFFECT_WORDS: Record<DecisionEffect, string> = {
    hidden: 'is hidden from others', deleted: 'was deleted', stopped: 'was switched off', noted: 'was judged to break the rules of this server',
};

async function tell(deps: Deps, ghii: string, type: string, i18n: { key: string; vars: Record<string, string> }, fallback: { title: string; body: string }): Promise<void> {
    const { storage, config } = deps;
    await notify(storage, ghii, { type, ...fallback, i18n });
    if (!config.bindingDecisions) return;
    const name = localAccountOf(ghii);
    const person = name ? await storage.getGHIIByOwner(name) : null;
    if (!person) return;
    const words = await notifWords(storage, ghii, i18n, fallback);
    await sendMail(nodeContext().email, { kind: 'owner', account: person }, {
        form: 'notification', subject: words.title, body: `${words.body}\n\n${config.baseUrl.replace(/\/+$/, '')}/v1/profile`,
    });
}

/** Tell the owner of flagged content what was decided against it, why, and how to appeal. */
export async function tellContentOwner(deps: Deps, flag: Pick<FlagRecord, 'id' | 'targetType' | 'targetId' | 'reason' | 'reviewNote' | 'contentOwner'>, effect: DecisionEffect): Promise<void> {
    const message = flag.targetType === 'message';
    if (message && effect === 'noted') return;
    try {
        const owner = flag.contentOwner ?? await getContentOwner(deps.storage, flag.targetType, flag.targetId, deps.config.nodeId);
        if (!owner) return;
        const ghii = ownerGhiiOf(owner);
        const t = createT(await recipientLocale(deps.storage, ghii));
        // The word for a message is a general one in every language: "one item".
        const kind = t(`notiftext.flag_kind.${flag.targetType}`);
        const target = message ? 'content' : flag.targetType;
        const reason = flag.reviewNote || t(`notiftext.flag_reason.${flag.reason}`);
        await tell(deps, ghii, 'flag_actioned',
            { key: `flag_${effect}`, vars: { kind, reason, flag: flag.id, target } },
            {
                title: 'A moderator acted on your content',
                body: `Your content (${message ? 'one item' : target.replace('_', ' ')}) ${EFFECT_WORDS[effect]}. The reason: ${reason}. You can appeal once, in your own words: ask your AI to appeal flag ${flag.id}, or POST /v1/flags/${flag.id}/appeal.`,
            });
    } catch (err) {
        logger.warn('moderation: the content owner could not be told of a decision', { flag: flag.id, error: String(err) });
    }
}

/**
 * Tell the person who appealed whether the decision stands, with the note of whoever decided. `stillHeldBy`
 * names the other decisions against the same content, which an accepted appeal does not withdraw.
 */
export async function tellAppellant(
    deps: Deps, appeal: Pick<AppealRecord, 'id' | 'flagId' | 'appealedBy' | 'reviewNote'>, decided: 'upheld' | 'overturned', stillHeldBy: string[] = [],
): Promise<void> {
    try {
        const ghii = appeal.appealedBy.includes('@') ? ownerGhiiOf(appeal.appealedBy) : `${appeal.appealedBy}@${deps.config.nodeId}`;
        const note = appeal.reviewNote ?? '';
        const other = stillHeldBy.join(', ');
        const key = `appeal_${decided}${other ? '_other' : ''}${note ? '_note' : ''}`;
        const said = decided === 'upheld' ? 'The decision against your content stands.'
            : other ? `The decision was withdrawn (flag ${appeal.flagId}), but another decision against the same content still stands (flag ${other}).`
                : 'The decision against your content was withdrawn.';
        await tell(deps, ghii, 'appeal_decided', { key, vars: { flag: appeal.flagId, ...(other ? { other } : {}), ...(note ? { note } : {}) } }, {
            title: decided === 'overturned' ? 'Your appeal was accepted' : 'Your appeal was not accepted',
            body: said + (note ? ` The moderator wrote: ${note}` : ''),
        });
    } catch (err) {
        logger.warn('moderation: the person who appealed could not be told of the decision', { appeal: appeal.id, error: String(err) });
    }
}
