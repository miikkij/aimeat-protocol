/**
 * @file visibility-answers.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Visibility page's section "What AIs say about you": the answer test
 *   (GET /v1/visibility/answer-test, src/services/visibility/answer-test.ts). Once a month the
 *   service asks three AI services about the owner's company and compares the answers with the
 *   company's public facts. The section shows, in this order: what the test does, why it cannot run
 *   when it cannot (no company, no public facts, the operator's switch off), the latest result (a
 *   count per service, then per question the fact and one row per service: what it said, the mark
 *   right, wrong or no information, and for an answer that is not right its source and a suggested
 *   correction), the switch with the price estimate, the run-now action, and the sentence that the
 *   answers come through an API.
 *
 *   The owner's AI reads the same object as `answer_test` of aimeat_visibility_report, and switches
 *   and runs the test with aimeat_visibility_settings_set, so the page and the chat give one answer.
 *
 *   IT WRITES NO CLASS: Note, SubHeading, List, Mark, Check, Select and Action with data. The verdict
 *   words, the kinds of question and the suggestions are said in the reader's language from their
 *   codes; what a service said and the company's own fact are shown as they are.
 * @structure AnswerTest (the section's content) · Result (the latest result) · linesOf (the lines under one answer)
 * @usage html`<${AnswerTest} test=${answers} running=${running} error=${why} message=${done} onSwitch=${…} onCompany=${…} onRun=${…} />`
 *   `error` and `message` are what the last run said (a refusal, or its totals), shown under the run-now action.
 * @version-history
 *   v1.0.1 — 2026-12-07 — hostOf parses with an anchor instead of URL.canParse, which Safari 15.4 lacks.
 *   v1.0.0 — 2026-12-05 — Initial (wish-n-kyvyystesti-mit-teko-lyt-sanovat-yrityksest).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { dateTime } from '/js/format.js';
import { Note } from '/components/Note.js';
import { SubHeading } from '/components/SubHeading.js';
import { List, Row, Name, Num } from '/components/List.js';
import { Mark } from '/components/Mark.js';
import { Check } from '/components/Check.js';
import { Select } from '/components/Select.js';
import { Action } from '/components/Action.js';
import { Row as Line, Space } from '/components/Layout.js';

const a = (key, params) => t(`profile.aivis.at.${key}`, params);

const usd = (n) => `$${Number(n || 0).toFixed(2)}`;

/** The mark's tone for a verdict: right is fine, wrong and no information ask for a look, the rest are grey. */
const TONE = { right: 'fine', wrong: 'attention', none: 'attention', failed: 'off', unchecked: 'off' };

// URL.canParse is Safari 17 and the served code runs on Safari 15.4: an anchor parses the address
// without throwing, and a source that is not an absolute address is shown as the service gave it.
const hostOf = (url) => {
  if (!/^https?:\/\//i.test(String(url ?? ''))) return url;
  const a = document.createElement('a');
  a.href = url;
  return a.hostname ? a.hostname.replace(/^www\./, '') : url;
};

/** The lines under one answer: for a right answer one sentence; else the source, the suggestion and the service's own note. */
function linesOf(answer) {
  if (answer.verdict === 'right') return [a('lineRight')];
  if (answer.verdict === 'failed') return [answer.note].filter(Boolean);
  const lines = [];
  if (answer.verdict === 'unchecked') lines.push(a('lineUnchecked'));
  if (answer.verdict === 'wrong') {
    lines.push(answer.source
      ? html`${a('lineSource')} <${Action} tone="link" href=${answer.source} newTab>${hostOf(answer.source)}<//>`
      : a('lineNoSource'));
  }
  if (answer.suggestion) lines.push(a(`suggest.${answer.suggestion.code}`, { host: answer.source ? hostOf(answer.source) : '' }));
  return lines;
}

function Result({ record }) {
  const nameOf = Object.fromEntries(record.services.map((s) => [s.id, s.name]));
  const said = (answer) => {
    const service = nameOf[answer.service] || answer.service;
    if (answer.verdict === 'failed') return a('rowFailed', { service });
    if (answer.verdict === 'none') return a('rowNone', { service });
    return a('rowSaid', { service, said: answer.said || '' });
  };
  return html`
    <${SubHeading} level=${3} desc=${a('latestDesc', {
      company: record.company.name,
      date: dateTime(record.ran_at, { day: 'numeric', month: 'numeric', year: 'numeric' }),
      usd: usd(record.cost_usd),
    })}>${a('latestTitle')}<//>
    <${List} labels cols="name-n-n-n"
      head=${[a('colService'), { label: a('colRight'), num: true }, { label: a('colWrong'), num: true }, { label: a('colNone'), num: true }]}
      rows=${record.services}
      render=${(s) => html`<${Row} key=${s.id}>
        <${Name} meta=${s.model}>${s.name}<//>
        <${Num}>${s.right}<//><${Num}>${s.wrong}<//><${Num}>${s.none}<//>
      <//>`} />
    ${record.questions.map((q) => html`
      <${Space} key=${q.kind} above="large">
        <${SubHeading} level=${4} rule desc=${a('factLine', { fact: q.fact })}>${a(`kind.${q.kind}`)}<//>
        <${List}
          rows=${q.answers}
          render=${(answer) => html`<${Row} key=${answer.service}>
            <${Name} desc=${linesOf(answer)}
              end=${html`<${Mark} kind="status" tone=${TONE[answer.verdict] || 'off'}>${a(`verdict.${answer.verdict}`)}<//>`}>${said(answer)}<//>
          <//>`} />
      <//>`)}`;
}

export function AnswerTest({ test, busy, running, error, message, onSwitch, onCompany, onRun }) {
  const blocker = test.blocker;
  const blockWords = !blocker ? null
    : blocker.code === 'FEATURE_DISABLED' ? a('nodeOff')
      : a(`block.${blocker.code}`, { company: blocker.company || '' });
  const withFacts = test.companies.filter((c) => c.public_facts);
  const estimate = test.estimate;
  const canRun = !blocker && test.enabled && !running && !busy;
  return html`
    <${Note} kind="lead">${a('lead')}<//>
    ${blocker ? html`
      <${Note} kind="state" tone="attention">${blockWords}<//>
      ${blocker.link ? html`<${Line} gap="small" below="large"><${Action} small href=${blocker.link}>${a('toCompanies')}<//><//>` : null}` : null}

    ${test.latest ? html`<${Result} record=${test.latest} />`
      : (blocker ? null : html`<${Note} kind="quiet">${a('noRunYet')}<//>`)}

    ${test.months.length > 1 ? html`
      <${Space} above="large">
        <${SubHeading} level=${4}>${a('historyTitle')}<//>
        <${List} labels cols="name-n-n-n"
          head=${[a('colMonth'), { label: a('colRight'), num: true }, { label: a('colWrong'), num: true }, { label: a('colNone'), num: true }]}
          rows=${test.months.slice(1)}
          render=${(m) => html`<${Row} key=${m.month}><${Name}>${m.month}<//><${Num}>${m.right}<//><${Num}>${m.wrong}<//><${Num}>${m.none}<//><//>`} />
      <//>` : null}

    <${Space} above="large">
      ${withFacts.length > 1 ? html`
        <${Select} fit label=${a('companyLabel')} value=${test.company?.slug || ''} disabled=${busy || running}
          onChange=${(slug) => onCompany(slug)} options=${withFacts.map((c) => [c.slug, c.name])} />` : null}
      <${Check} checked=${test.enabled} disabled=${busy || test.node_enabled === false} onChange=${(on) => onSwitch(on)}
        help="aiVisibility.answerTest"
        hint=${a('estimate', { usd: usd(estimate.usd), questions: estimate.questions, calls: estimate.calls })}>${a('switchLabel')}<//>
      <${Line} gap="small" above="small">
        <${Action} small disabled=${!canRun} onClick=${onRun}>${running ? a('running') : a('runNow')}<//>
      <//>
      ${!test.enabled && !blocker && test.latest ? html`<${Note} kind="hint" size="small">${a('runNeedsSwitch')}<//>` : null}
      ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      ${message ? html`<${Note} kind="message">${message}<//>` : null}
    <//>
    <${Space} above="large"><${Note} kind="aside" size="small">${a('apiNote')}<//><//>`;
}
