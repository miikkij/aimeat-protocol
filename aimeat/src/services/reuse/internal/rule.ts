/**
 * @file src/services/reuse/internal/rule.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The permission a person gives their agents in advance to take material into use: which
 *   uses the material must allow, and how much money a calendar month may cost. Inside it an agent
 *   works without asking; past it the take is refused with the address where the person can change it.
 *
 *   ONLY THE PERSON IN PERSON SETS IT, signed in: an agent that could widen its own permission would
 *   have none. An agent may ask, and the ask waits on the person's page. The record is a service record
 *   (services/service-records.ts), so no app or agent that writes the owner's memory reaches it.
 *
 *   MONEY IS COUNTED BEFORE IT IS SPENT. reserve() adds the price to the month in the same write that
 *   checks the limit, so two agents buying at once cannot both pass on the last euro; settle() gives it
 *   back when the purchase did not happen. Two callers that buy the same charge at once share one count. The limit is in one currency, and a price in another one is
 *   refused rather than converted.
 *
 *   Free material needs no rule: its licence says what may be done with it, and the use is recorded.
 * @structure readRule · setRule · clearRule · askRule · reserveSpending · settleSpending · ruleView · RULE_PAGE
 * @usage const held = await reserveSpending(storage, ownerGhii, { amount, currency, terms, key, id }); if (!held.ok) return held;
 *   await settleSpending(storage, ownerGhii, key, id, signed);
 * @version-history
 *   v1.1.0 — 2026-12-24 — A charge is counted once however many callers buy it at the same moment.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import type { Storage } from '../../../storage/interface.js';
import { formatMoneyMajor } from '../../../commerce/money.js';
import { notify } from '../../notify.js';
import { serviceRecords } from '../../service-records.js';
import { usesNotGiven, type ReuseTerms, type ReuseUse } from '../../datapackage/reuse-terms.js';
import { cut, refuse, type ReuseResult, type ReuseRule, type ReuseRuleRecord } from '../contract.js';

/** Where the person gives, changes and takes back the permission. */
export const RULE_PAGE = '/v1/profile?tab=discover&reuse=rule';
const KEY = 'current';
const books = (storage: Storage) => serviceRecords<ReuseRuleRecord>(storage, 'reuse.rule.');
const monthOf = (d = new Date()): string => d.toISOString().slice(0, 7);

type Max = { amount: number; currency: string } | null;

/** The rule as every surface shows it: what is left of this month beside the limit. */
export function ruleView(rec: ReuseRuleRecord | null): Record<string, unknown> {
    const r = rec?.rule ?? null;
    const spent = r && r.spent.month === monthOf() ? r.spent.amount : 0;
    return {
        rule: r ? {
            uses: r.uses, max: r.max, set_at: r.set_at, spent_this_month: spent,
            left_this_month: r.max ? Math.max(0, r.max.amount - spent) : 0,
        } : null,
        asked: rec?.asked ?? null,
        page: RULE_PAGE,
    };
}

export const readRule = (storage: Storage, ownerGhii: string): Promise<ReuseRuleRecord | null> => books(storage).get(ownerGhii, KEY);

/** The person sets the rule. What this month has cost already stays counted. */
export function setRule(storage: Storage, ownerGhii: string, uses: ReuseUse[], max: Max): Promise<ReuseRuleRecord> {
    const month = monthOf();
    return books(storage).update(ownerGhii, KEY, live => {
        const before = live?.rule?.spent;
        const same = before?.month === month && live?.rule?.max?.currency === max?.currency;
        // A purchase that is being made now is settled against the month it was counted in.
        return { rule: { uses, max, set_at: new Date().toISOString(), spent: same ? before! : { month, amount: 0 } }, ...(same && live?.open ? { open: live.open } : {}) };
    });
}

export function clearRule(storage: Storage, ownerGhii: string): Promise<boolean> { return books(storage).delete(ownerGhii, KEY); }

/** An agent asks the person for a permission. The newest ask stands; the person is told once per different ask. */
export async function askRule(
    storage: Storage, ownerGhii: string, ask: { uses: ReuseUse[]; max: Max; why: string; by: string },
): Promise<ReuseRuleRecord> {
    const same = (a: ReuseRuleRecord['asked']): boolean => !!a && a.by === ask.by && a.why === ask.why
        && a.uses.join() === ask.uses.join() && a.max?.amount === ask.max?.amount && a.max?.currency === ask.max?.currency;
    const state = { told: false };
    const rec = await books(storage).update(ownerGhii, KEY, live => {
        state.told = same(live?.asked);
        return state.told ? live! : { ...(live ?? { rule: null }), asked: { ...ask, at: new Date().toISOString() } };
    });
    if (!state.told) {
        const who = ask.by.split('#')[0]!;
        await notify(storage, ownerGhii, {
            type: 'reuse_rule_asked', title: `${who} asks for permission to take material into use`,
            body: cut(ask.why, 300), link: RULE_PAGE,
            i18n: { key: 'reuse_rule_asked', vars: { agent: who, why: cut(ask.why, 300) } },
        });
    }
    return rec;
}

const PERMISSION = (message: string, details: Record<string, unknown> = {}) =>
    refuse(403, 'PERMISSION_NEEDED', `${message} Give the person this address, where they decide it: ${RULE_PAGE}`, { ...details, page: RULE_PAGE });

/**
 * Count one purchase of an agent against the person's rule, or refuse it. Nothing is counted when it refuses.
 * `key` names the charge (the offering and the cap that pays for it) and `id` this caller: a second caller of
 * the same charge joins the first, and the month is counted once. Every ok answer is ended by settleSpending.
 */
export async function reserveSpending(
    storage: Storage, ownerGhii: string, buy: { amount: number; currency: string; terms: ReuseTerms; key: string; id: string },
): Promise<ReuseResult<{ month: string }>> {
    const month = monthOf();
    const price = `${formatMoneyMajor(buy.amount)} ${buy.currency}`;
    const state: { no: ReturnType<typeof refuse> | null } = { no: null };
    if (!await readRule(storage, ownerGhii)) return PERMISSION(`This costs ${price}, and the person has not said that you may buy material for them.`, { price: buy.amount, currency: buy.currency });
    await books(storage).update(ownerGhii, KEY, live => {
        state.no = null;
        const keep = live ?? { rule: null };
        const r = keep.rule;
        if (!r?.max) { state.no = PERMISSION(`This costs ${price}, and the person allows free material only.`, { price: buy.amount, currency: buy.currency }); return keep; }
        const missing = usesNotGiven(buy.terms, r.uses);
        if (missing.length) {
            state.no = PERMISSION(`The person allows only material that gives these uses: ${r.uses.join(', ')}. This one does not give ${missing.map(m => m.use).join(', ')}.`, { missing });
            return keep;
        }
        if (r.max.currency !== buy.currency) { state.no = PERMISSION(`This costs ${price}, and the person's limit is in ${r.max.currency}.`, { price: buy.amount, currency: buy.currency }); return keep; }
        // A purchase whose process stopped leaves its mark, and the month that counted it is over.
        const open = Object.fromEntries(Object.entries(keep.open ?? {}).filter(([, o]) => o.month === month));
        const same = open[buy.key];
        if (same) return { ...keep, open: { ...open, [buy.key]: { ...same, by: [...same.by, buy.id] } } };
        const spent = r.spent.month === month ? r.spent.amount : 0;
        if (spent + buy.amount > r.max.amount) {
            state.no = PERMISSION(`This costs ${price}. The person allows ${formatMoneyMajor(r.max.amount)} ${r.max.currency} in a month, and ${formatMoneyMajor(spent)} is used.`,
                { price: buy.amount, currency: buy.currency, limit: r.max.amount, spent });
            return keep;
        }
        return {
            ...keep, rule: { ...r, spent: { month, amount: spent + buy.amount } } satisfies ReuseRule,
            open: { ...open, [buy.key]: { month, amount: buy.amount, by: [buy.id] } },
        };
    });
    return state.no ?? { ok: true, data: { month } };
}

/**
 * One caller of a reserved charge has ended, with the contract signed or not. When the last one has, and none of
 * them signed, the month gets its money back. True for the caller whose signature the charge paid for.
 */
export async function settleSpending(storage: Storage, ownerGhii: string, key: string, id: string, signed: boolean): Promise<boolean> {
    // The person took the permission away meanwhile: there is no month to correct.
    if (!await readRule(storage, ownerGhii)) return signed;
    const state = { first: signed };
    await books(storage).update(ownerGhii, KEY, live => {
        state.first = signed;
        const mark = live?.open?.[key];
        if (!live || !mark) return live ?? { rule: null };
        state.first = signed && !mark.signed;
        const by = mark.by.filter(b => b !== id);
        const others = Object.fromEntries(Object.entries(live.open!).filter(([k]) => k !== key));
        if (by.length) return { ...live, open: { ...others, [key]: { ...mark, by, ...(signed ? { signed: true as const } : {}) } } };
        const r = live.rule;
        const back = !signed && !mark.signed && r?.spent.month === mark.month;
        return {
            rule: back ? { ...r, spent: { month: mark.month, amount: Math.max(0, r.spent.amount - mark.amount) } } : live.rule,
            ...(live.asked ? { asked: live.asked } : {}), ...(Object.keys(others).length ? { open: others } : {}),
        };
    });
    return state.first;
}
