/**
 * @file src/services/usage/page.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one read behind the operator's Usage page: whose money paid for the AI on this
 *   node, what it went on, and the one bill the node cannot count by itself.
 *
 *   THE QUESTION THIS ANSWERS, which the page could not. An operator opens Usage to find out what
 *   this is costing THEM. Three separate systems each held part of that and the page showed all
 *   three as peers: the per-owner daily table split by whose key paid, the LLM ledger rollup, and
 *   the AI-apps aggregate. None of them is the operator's bill, because the money the operator
 *   actually pays is the house key and the chat agent's key, and the second of those is spent by a
 *   child process the node hands the key to (services/goose/acp.ts) and never sees again.
 *
 *   SO THE PAYLOAD IS ORGANISED BY WHOSE MONEY IT IS, not by which system counted it. `house` is
 *   the operator's, `own` is other people's own provider accounts, and `ledger` is named as the
 *   third count rather than presented as a fourth fact. The ceiling — the grant times the number of
 *   accounts — is the number an operator would act on and no surface had ever multiplied it out.
 *
 *   NO OUTBOUND CALL UNLESS ASKED. `includeKeySpend` is what reaches the provider, and it is off
 *   for the page's own load: a page that phones a third party on every render stops loading when
 *   that third party is slow. → services/ai/openrouter-key.ts
 *
 *   IT REIMPLEMENTS NOTHING. The models and the people come from getAdminLedger, the same function
 *   GET /v1/admin/ledger calls; the key split comes from the same storage read GET
 *   /v1/admin/usage/house makes. Building either a second time here is how one tool name came to
 *   mean three different things on three surfaces.
 * @structure
 *   - UsagePage and its parts
 *   - buildUsagePage(config, storage, opts) — the whole payload
 * @usage
 *   import { buildUsagePage } from './page.js';
 *   const data = await buildUsagePage(config, storage, { from, to, includeKeySpend: false });
 * @version-history
 *   2026-12-25 — rows_left_out and complete_from say when the oldest use of the window is not in the model
 *     and people figures (security review, item E7).
 *   v1.2.2 — 2026-12-22 — A call an agent reports is in `own`, never in `house` (key-scope.ts; security
 *     review portion 31).
 *   v1.2.1 — 2026-11-01 — The house key is nodeOpenRouterKey: not configured on the own-key choice (ai.region_mode own).
 *   v1.2.0 — 2026-10-09 — The shared chat key is sent to OpenRouter to read its spend only when it is
 *     an OpenRouter key (AIMEAT_GOOSE_PROVIDER=openrouter, or none named and an `sk-or-` key); any
 *     other provider's key stays on the node (secrets audit 2026-10-09, finding 1.6).
 *   v1.1.0 — 2026-10-02 — keys.chat.metered_here is true on the node route (no shared chat key): the
 *     chat's calls go through /v1/llm and are in the house and own figures. It was false on every
 *     node, so a hosted place moved off the shared key would read "one key you cannot see".
 *   v1.0.0 — 2026-09-12 — Initial, with the Usage page's rebuild.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { chatUsesSharedKey } from '../ai-record/chat-shared-key.js';
import { getAdminLedger } from './ledger-admin.js';
import { readKeySpend, type KeySpend } from '../ai/openrouter-key.js';
import { nodeOpenRouterKey } from '../ai/node-openrouter-key.js';

/** How many models get a row of their own before the rest fold into one. */
const TOP_MODELS = 8;

const isoDay = (offsetDays = 0): string =>
  new Date(Date.now() - offsetDays * 86_400_000).toISOString().slice(0, 10);

export interface UsageScopeTotals {
  cost_usd: number;
  calls: number;
  /** Distinct accounts that spent anything on this scope of key. */
  people: number;
}

export interface UsageModelRow {
  model: string;
  providers: string[];
  cost_usd: number;
  total_tokens: number;
  calls: number;
  unpriced_calls: number;
  /** This model's share of the priced bill, 0 to 1. */
  share: number;
}

export interface UsagePage extends Record<string, unknown> {
  from: string;
  to: string;
}

/**
 * Everything the Usage page shows, in one read.
 *
 * @param opts.includeKeySpend ask the provider what the operator's own keys have spent. One
 *   outbound round trip per key, cached for a minute, and never done on a page load.
 */
export async function buildUsagePage(
  config: AimeatConfig,
  storage: Storage,
  opts: { from?: string; to?: string; includeKeySpend?: boolean } = {},
): Promise<UsagePage> {
  const to = opts.to || isoDay(0);
  const from = opts.from || isoDay(29);

  const [daily, ledger, owners] = await Promise.all([
    storage.queryUsageDailyAllOwners({ from, to }),
    getAdminLedger(storage, { from, to }),
    storage.listOwners(),
  ]);

  // ── Whose key paid ──
  // One pass over the daily rows. `scopes` is the money question; `byDay` is the same split over
  // time, which is the only split on this page worth a chart: the operator's line and everyone
  // else's answer different questions and a per-model stack answered neither.
  const scopes: Record<'house' | 'own', { cost_usd: number; calls: number; people: Set<string> }> = {
    house: { cost_usd: 0, calls: 0, people: new Set() },
    own: { cost_usd: 0, calls: 0, people: new Set() },
  };
  const byDay = new Map<string, { date: string; house_usd: number; own_usd: number }>();
  for (const r of daily) {
    // `node` is what the node paid: a call an agent reports has a scope of its own (key-scope.ts).
    const which = r.apiKeyScope === 'node' ? 'house' : 'own';
    const bucket = scopes[which];
    bucket.cost_usd += r.costUsd || 0;
    bucket.calls += r.calls || 0;
    bucket.people.add(r.ownerGhii);

    let day = byDay.get(r.date);
    if (!day) { day = { date: r.date, house_usd: 0, own_usd: 0 }; byDay.set(r.date, day); }
    if (which === 'house') day.house_usd += r.costUsd || 0;
    else day.own_usd += r.costUsd || 0;
  }

  const grant = config.chatFreeAllowanceUsd || 0;
  const ceiling = grant * owners.length;

  // ── The models, folded ──
  // Everything past the top few becomes one row. The old page drew one chart series per model into
  // a twelve-colour palette that CYCLES, so on a node running eighteen models six of them wore a
  // colour another model already had, in a stacked bar where two same-coloured segments in one
  // stack cannot be separated. A row with a bar has no such ceiling.
  const pricedTotal = ledger.totals.cost_usd || 0;
  const share = (c: number) => (pricedTotal > 0 ? c / pricedTotal : 0);
  const all = ledger.per_model;
  const top: UsageModelRow[] = all.slice(0, TOP_MODELS).map(m => ({
    model: m.model,
    providers: m.providers,
    cost_usd: m.cost_usd,
    total_tokens: m.total_tokens,
    calls: m.calls,
    unpriced_calls: m.unpriced_calls,
    share: share(m.cost_usd),
  }));
  const rest = all.slice(TOP_MODELS);
  const other = rest.length
    ? {
      models: rest.length,
      names: rest.map(m => m.model),
      cost_usd: rest.reduce((a, m) => a + m.cost_usd, 0),
      total_tokens: rest.reduce((a, m) => a + m.total_tokens, 0),
      calls: rest.reduce((a, m) => a + m.calls, 0),
      unpriced_calls: rest.reduce((a, m) => a + m.unpriced_calls, 0),
      share: share(rest.reduce((a, m) => a + m.cost_usd, 0)),
    }
    : null;

  // ── What the unpriced calls actually are ──
  // A call is unpriced when the provider reported no cost, which is overwhelmingly a free or local
  // model rather than a hole in the metering. The old page printed the raw count beside the total
  // with nothing to say which way it cut, so the honest reading — "the total is short by about the
  // price of sixty calls" — was indistinguishable from the alarming one.
  const unpricedTotal = ledger.totals.unpriced_calls || 0;
  const unpricedInTail = other?.unpriced_calls ?? 0;
  const pricedCalls = Math.max(0, (ledger.totals.calls || 0) - unpricedTotal);
  const avgPriced = pricedCalls > 0 ? pricedTotal / pricedCalls : 0;
  // Only the unpriced calls on models that DO otherwise cost something are money we cannot see;
  // a model that never charges has nothing missing.
  const unpricedOnPricedModels = top.reduce(
    (a, m) => a + (m.cost_usd > 0 ? m.unpriced_calls : 0), 0);

  const keys: Record<string, unknown> = {
    house: {
      configured: !!nodeOpenRouterKey(config),
      // The house key is metered per call, so the node's own number is meaningful — and still only
      // covers the calls that reached the metering.
      metered_here: true,
      node_counted_usd: scopes.house.cost_usd,
      spend: null as KeySpend | null,
    },
    chat: {
      configured: !!config.gooseProviderApiKey,
      enabled: !!(config.gooseBin || '').trim(),
      model: config.gooseModel || null,
      // On the shared chat key every turn is spent from that key by a child process, so no figure
      // the node counts includes any of it. Without it (the node route, services/goose/env.ts) each
      // person's turns go through /v1/llm and are metered like any other call: they are already in
      // the house and own figures, and saying "not measured" would be false.
      metered_here: !chatUsesSharedKey(config),
      node_counted_usd: null,
      spend: null as KeySpend | null,
    },
  };

  if (opts.includeKeySpend) {
    // The chat key goes to OpenRouter only when it IS an OpenRouter key. It was sent there whatever
    // AIMEAT_GOOSE_PROVIDER named, so an Anthropic or OpenAI key went to a third party (secrets
    // audit 2026-10-09, finding 1.6).
    const chatProvider = (config.gooseProvider || '').trim().toLowerCase();
    const chatKey = (config.gooseProviderApiKey || '').trim();
    const chatIsOpenRouter = chatProvider === 'openrouter' || (!chatProvider && chatKey.startsWith('sk-or-'));
    const [house, chat] = await Promise.all([
      readKeySpend(config, nodeOpenRouterKey(config), 'house'),
      chatKey && !chatIsOpenRouter
        ? Promise.resolve<KeySpend>({
          ok: false,
          which: 'chat',
          reason: `This key is for ${chatProvider || 'a provider other than OpenRouter'}. This server reads the spend of an OpenRouter key only, so it does not send this key anywhere to ask.`,
        })
        : readKeySpend(config, config.gooseProviderApiKey, 'chat'),
    ]);
    (keys.house as Record<string, unknown>).spend = house;
    // WITHOUT THE SHARED KEY THE CHAT HAS NO KEY OF ITS OWN. Until 2026-09-28 the child process then
    // took whatever key was in its own environment, and this said so. Since the node route the child
    // holds only the person's chat token (goose-env.ts removes OPENROUTER_API_KEY), so its calls are
    // the house key's and people's own keys', already counted above.
    (keys.chat as Record<string, unknown>).spend =
      !chat.ok && !config.gooseProviderApiKey && (config.gooseBin || '').trim()
        ? {
          ok: false,
          which: 'chat',
          reason: 'The chat has no key of its own here: its calls go through this server and are counted on the server\'s key and people\'s own keys.',
        }
        : chat;
  }

  return {
    from,
    to,
    whose_money: {
      house: { cost_usd: scopes.house.cost_usd, calls: scopes.house.calls, people: scopes.house.people.size } as UsageScopeTotals,
      own: { cost_usd: scopes.own.cost_usd, calls: scopes.own.calls, people: scopes.own.people.size } as UsageScopeTotals,
      // Named as a third count rather than shown as a fourth fact. It reads a different table from
      // the two above and is the larger set; saying so is the point.
      ledger: {
        cost_usd: pricedTotal,
        calls: ledger.totals.calls,
        total_tokens: ledger.totals.total_tokens,
        counted_from: 'the LLM usage rollup, which includes calls the per-owner daily table does not',
      },
      grant_usd: grant,
      accounts: owners.length,
      // The arithmetic no surface had ever done: the most the house key can cost before somebody
      // is refused.
      ceiling_usd: ceiling,
      drawn_usd: scopes.house.cost_usd,
    },
    keys,
    models: {
      rows: top,
      other,
      unpriced: {
        calls: unpricedTotal,
        in_the_tail: unpricedInTail,
        on_models_that_charge: unpricedOnPricedModels,
        avg_priced_call_usd: avgPriced,
        // What the missing calls would have cost if they had been priced like the priced ones.
        estimated_missing_usd: unpricedOnPricedModels * avgPriced,
      },
    },
    days: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    people: ledger.per_user,
    // The model and people figures come from the ledger read, which says when it left older use out.
    rows_left_out: ledger.rows_left_out,
    complete_from: ledger.complete_from,
  };
}
