/**
 * @file crew-consumption.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Crew tab's usage part: what the agent's last runs used, next to its definition.
 *   Reads `consumption` of GET /v1/agents/:name/crew (src/services/crews/consumption.ts): per run the
 *   tokens and LLM calls the agent's runtime reported, the median of the runs listed, the price where
 *   the usage ledger has it, and the definition's run limit (`run_budget`) when it has one.
 *
 *   A price is shown as what it is: the run's price when the ledger priced every call, "at least"
 *   with how many calls it priced when it holds fewer, a dash when it holds none. A caller without
 *   wallet:read gets no prices from the server, and the price column is left out.
 *
 *   A run limit the definition carries is shown even when the runtime has not said it acts on it,
 *   with a line that says so, so the person never reads a limit that nothing enforces as a working one.
 * @structure CrewConsumption({ consumption, runtimeHonoursLimit }) · usd() · priceOf()
 * @usage html`<${CrewConsumption} consumption=${state.consumption} runtimeHonoursLimit=${has} />`
 * @version-history
 *   v1.0.0 -- 2026-12-20 -- Initial (wish-agentin-crew-v-lilehti-n-ytt-ajojen-kulutuksen-ja-ajon-katon).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { num, dateTime } from '/js/format.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { List, Row, Name, Who } from '/components/List.js';
import { Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { Split } from '/components/Layout.js';

const html = htm.bind(h);
const K = 'profile.agents.detail.crew.consumption';

/** US dollars with enough decimals for a run that costs a fraction of a cent. */
export function usd(v) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  return `$${v.toFixed(v > 0 && v < 1 ? 4 : 2)}`;
}

/** One run's price as the ledger knows it: exact, a floor, or unknown. */
export function priceOf(run) {
  const c = run.cost;
  if (!c) return '—';
  if (c.complete) return usd(c.usd);
  return t(`${K}.atLeast`, { usd: usd(c.usd), priced: num(c.priced_calls), calls: num(run.model_calls ?? 0) });
}

const budgetOf = (b) => (b && typeof b === 'object' && !Array.isArray(b) ? b : null);

/** The limits the definition sets, only those it sets: "300,000 tokens, 30 LLM calls". */
function limitText(budget) {
  const parts = [];
  if (typeof budget.tokens === 'number') parts.push(`${num(budget.tokens)} ${t(`${K}.tokensLc`)}`);
  if (typeof budget.model_calls === 'number') parts.push(`${num(budget.model_calls)} ${t(`${K}.callsLc`)}`);
  return parts.join(', ');
}

export function CrewConsumption({ consumption, runtimeHonoursLimit }) {
  const c = consumption;
  const budget = budgetOf(c?.budget);
  return html`
    <${Split} above="none">
      <${SubHeading} desc=${t(`${K}.intro`)}>${t(`${K}.title`)}<//>
      ${!c || !c.runs?.length ? html`<${Note} kind="quiet">${t(`${K}.empty`)}<//>` : html`
        <${FigureStrip} items=${[
          { key: 'tokens', n: c.median.tokens === null ? '—' : num(Math.round(c.median.tokens)), label: t(`${K}.medianTokens`, { n: c.runs.length }) },
          { key: 'calls', n: c.median.model_calls === null ? '—' : num(c.median.model_calls), label: t(`${K}.medianCalls`, { n: c.runs.length }) },
          ...(c.price_visible ? [{ key: 'usd', n: usd(c.median.usd), label: t(`${K}.medianCost`) }] : []),
        ]} />
        ${budget && limitText(budget) && html`
          <${Note}>${t(`${K}.limitLine`, { limit: limitText(budget) })}${runtimeHonoursLimit ? '' : ' ' + t(`${K}.limitNotHonoured`)}<//>`}
        <${List} cols="name-state" keepCols>
          ${c.runs.map((r, i) => html`
            <${Row} key=${r.task || r.at || i}>
              <${Name} meta=${`${r.tokens === null ? '—' : num(r.tokens)} ${t(`${K}.tokensLc`)} · ${r.model_calls === null ? '—' : num(r.model_calls)} ${t(`${K}.callsLc`)}${c.price_visible ? ` · ${priceOf(r)}` : ''}`}>
                ${r.at ? dateTime(r.at) : (r.task || '—')}
              <//>
              <${Who}>${r.outcome === 'budget'
                ? html`<${Mark} kind="status" tone="attention">${t(`${K}.outcome.budget`)}<//>`
                : r.outcome && r.outcome !== 'ok'
                  ? html`<${Mark} kind="status" tone="danger">${t(`${K}.outcome.failed`)}<//>`
                  : html`<${Mark} kind="status" tone="fine">${t(`${K}.outcome.ok`)}<//>`}<//>
            <//>
          `)}
        <//>
        <${Note}>${c.price_visible ? t(`${K}.sources`) : t(`${K}.sourcesNoPrice`)}<//>
      `}
    <//>
  `;
}
