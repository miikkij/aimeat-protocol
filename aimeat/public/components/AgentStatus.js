/**
 * @file public/components/AgentStatus.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who is answering, on whose money, and on which model, as a line of text with the
 *   session reset beside it. Its look is css/components/agent-status.css (the reset button's is
 *   css/components/rail-action.css); the catalogue entry is `agent-status`.
 * @structure StatusBar({ status, onReset })
 * @usage html`<${StatusBar} status=${status} onReset=${reset} />`
 * @version-history
 *   v1.5.2 — 2026-12-11 — The fallbacks say "AI allowance", as en.json does now.
 *   v1.5.1 — 2026-11-15 — The chat.nodeKey fallback says "this server", as en.json does since 2026-09-13.
 *   v1.5.0 — 2026-10-31 — On a node the store sold: no "Your agent" label, and the reset reads "Start
 *     the conversation over" (Jouni's review of v31, K32; the chat asks before it resets).
 *   v1.4.0 — 2026-10-31 — On a node the store sold, the allowance line is the AI credit in euros
 *     (js/ai-credit.js), the number the Home shows (Jouni v27 P6).
 *   v1.3.0 — 2026-10-31 — The model name moved behind the credit's "What answers here" toggle
 *     (components/Credit.js, v27 P7).
 *   v1.2.0 — 2026-10-02 — A person with a key of their own, on the shared chat key, is told the key
 *     does not pay for this chat (the server's own_key.not_covered names the chat).
 *   v1.1.0 — 2026-09-24 — "Use your own key →" is the action link's more tone (Jouni's decision
 *     "Small link").
 *   v1.0.0 — 2026-09-23 — Moved out of views/chat/parts.js with its markup unchanged (UI
 *     consolidation phase 1, a move).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { aiCredit } from '/js/ai-credit.js';
import { customerNode } from '/js/site.js';
import { money, num } from '/js/format.js';

const html = htm.bind(h);
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
/** The allowance figure in the reader's own format with two decimals; the sentence names the currency ("5,00 USD"). */
const usd = (n) => num(n, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Who is answering, on whose money, and on which model.
 *
 * The payer is READ from the server (`status.pays`) rather than worked out here. This component used
 * to decide it from whether the person had a key stored, and told them "running on your own
 * OpenRouter key" while the node's key paid for every turn — a sentence about their own money that
 * described somebody else's. Only the node knows which key a turn is actually spent from, so only
 * the node gets to say.
 *
 * It is a line of text, not a gauge: this is not the thing they came here to look at.
 */
export function StatusBar({ status, onReset }) {
    if (!status) return null;
    // A buyer reads no "Your agent" label and a reset in plain words (Jouni's review of v31, K32).
    const buyer = customerNode();
    const remaining = Number(status.allowance_remaining_usd ?? 0);
    // On a node the store sold, the buyer paid in euros and reads the credit in euros (ai-credit.js).
    const credit = aiCredit(status);
    const payer = {
        own: () => tr('chat.ownKey', 'Running on your own OpenRouter key.'),
        allowance: () => credit
            ? tr('home.credit.chatLine', 'AI allowance left: {amount}.').replace('{amount}', money(credit.eur, 'EUR'))
            : tr('chat.allowance', '{n} USD left of your allowance.').replace('{n}', usd(remaining)),
        node: () => tr('chat.nodeKey', 'This server pays for the conversation, on its own key.'),
    }[status.pays] ?? null;
    // What the person's OWN money is doing while the node pays for this conversation. Shown only
    // when it is not already the subject of the payer line, and worded so it cannot be read as a
    // limit on the chat: it is the allowance for everything else on the node, and a person who is
    // about to run out of it deserves to have seen it coming somewhere they actually look.
    const elsewhere = status.pays === 'node' && !status.has_own_key && remaining > 0
        ? (credit
            ? tr('home.credit.chatElsewhere', 'AI allowance left for everything outside this chat: {amount}.').replace('{amount}', money(credit.eur, 'EUR'))
            : tr('chat.allowanceElsewhere', '{n} USD of your allowance left, for everything outside this chat.')
                .replace('{n}', usd(remaining)))
        : null;
    // The technical identity (a raw GAII like chat#alice@node-id) stays one hover away in the
    // title; a person new to all of this reads "Your agent", which is what it is. The full string
    // remains visible on the Agents tab, where identities are the subject.
    const ownKeyLink = status.pays === 'node' && !status.has_own_key
        ? tr('chat.useOwnKeyLink', 'Use your own key')
        : null;
    // A person who saved a key of their own, on a node where the operator's shared key pays for the
    // chat. Without this line "The house pays" beside a saved key read as "my key is in use" (measured
    // on a hosted node, 2026-10-02). The server says which parts the key misses (status.own_key).
    const ownKeyMissesChat = status.has_own_key
        && (status.own_key?.not_covered ?? []).some((g) => g.part === 'chat')
        ? tr('chat.ownKeyNotForChat', 'Your own key does not pay for this chat. It pays for your apps and your other AI requests through this server.')
        : null;
    return html`
        <div class="poster-agent-status">
            ${buyer ? null : html`<span class="poster-agent-status-who" title=${status.agent_name}>${tr('chat.statusYourAgent', 'Your agent')}</span>`}
            ${payer && html`<span>${payer()}</span>`}
            ${elsewhere && html`<span class="poster-agent-status-note">${elsewhere}</span>`}
            ${ownKeyMissesChat && html`<span class="poster-agent-status-note">${ownKeyMissesChat}</span>`}
            ${ownKeyLink && html`<a class="poster-action poster-action--more poster-agent-status-link" href="/v1/profile?tab=ai">${ownKeyLink} →</a>`}
            ${onReset && html`
                <button type="button" class="poster-action poster-action--quiet poster-rail-action"
                    title=${tr('chat.resetTitle', 'Start a fresh agent session for this conversation. Needed after changing what the agent may do.')}
                    onClick=${onReset}>${buyer ? tr('chat.resetBuyer', 'Start the conversation over') : tr('chat.reset', 'Reset session')}</button>`}
        </div>
    `;
}

export default StatusBar;
