/**
 * @file visibility-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Profile "Visibility" tab: how people and AIs find the owner's place and what they do
 *   there. The machine room for the AI visibility report (GET /v1/visibility/report), the on-page
 *   behaviour report (GET /v1/visibility/behaviour) and their switches. The owner's AI reads the same
 *   two objects with aimeat_visibility_report and aimeat_visibility_behaviour, so the page and the
 *   chat answer with one set of numbers.
 *
 *   ONE QUESTION AT A TIME, as on the Usage tab: people by where they came from, what the AIs read,
 *   purchases, what AI agents met and what people do on the apps; the settings are a section of their
 *   own under the report (a row that says their state and opens in place). Each part says in
 *   one sentence what its numbers are worth, and the page says plainly what it cannot see: the
 *   question a person asked the AI.
 *
 *   HOW IT EXPLAINS ITSELF (.claude/rules/page-guidance.md): the title's question mark is
 *   concept.ai_visibility (what is counted, what is never seen, when to use What others can see
 *   instead), and the page's start (PageStart) says what the page is for, gives the prompt that has
 *   one's own AI read the same report, and says what happens next. Each setting a label cannot
 *   explain has its own question mark (explain.aiVisibility.*), with facts from the services that
 *   enforce it (services/visibility/visibility-settings.ts, behaviour-settings.ts, behaviour-fixer.ts).
 *
 *   IT BORROWS NOTHING AND INVENTS NOTHING: SettingsPage, PageStart, Tabs, FigureStrip, List, Note,
 *   Check, TextField and HelpLabel; the page writes no class.
 * @structure PARTS · PERIODS · VisibilityTab (default) · the six parts as small functions
 * @usage Registered in views/profile.js as the `visibility` tab; menu entry in landing-page.cards.js.
 * @version-history
 *   v1.4.2 — 2026-12-26 — The title and the path name the page as the view the person uses names it.
 *   v1.4.1 — 2026-12-06 — The answer test is read on its own: a failed read shows its error in its own
 *     section, and the report and the settings load as before.
 *   v1.4.0 — 2026-12-05 — Section "What AIs say about you" (vis-answers, visibility-answers.js): the
 *     answer test's result per service and per question, its switch with the price estimate, and the
 *     run-now action. It stands between the report and the settings.
 *   v1.3.0 — 2026-11-27 — The page leads with where things stand: the four figures (people, sent by an
 *     AI, AI fetches for a person, purchases) stand under the head on every part (SettingsPage strip,
 *     hideZeros), not only on People. Two sections with the contents rail: 01 the visibility report
 *     (vis-report) with the part and period choices, and 02 the settings (vis-settings), which leave
 *     the part bar and become a FoldSection row that says the current state (counting, how many apps
 *     count clicks, the weekly draft). When an analytics tag loads without a cookie banner the settings
 *     come first and open, and the row says so; the AI agents and On your apps tabs carry the attention
 *     mark and the number of findings. With nothing counted, section 01 is one line that says how the
 *     first count arrives, and the part bar is not drawn. No control was removed.
 *   v1.2.0 — 2026-11-08 — The settings explain themselves (question marks): counting
 *     (aiVisibility.counting), the Clarity and GA4 ids (aiVisibility.clarityId, aiVisibility.ga4Id),
 *     the per-app switch through the heading of the app list (aiVisibility.appBehaviour, one question
 *     mark for the whole list) and the weekly corrected draft (aiVisibility.fixer), whose grey hint
 *     the explanation now carries.
 *   v1.1.0 — 2026-11-08 — The page explains itself the designed way (.claude/rules/page-guidance.md):
 *     PageStart under the head and the title's question mark, concept.ai_visibility.
 *   v1.0.1 — 2026-10-11 — A purchase total in morsels reads "pacing N morsels": a morsel is pacing, not a price.
 *   v1.0.0 — 2026-10-09 — Initial (AI visibility, the owner panel for layers A to E), approved by Jouni on the sandbox.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { pageName } from './focus-menu.js';
import { PageSection } from '/components/PageSection.js';
import { FoldSection } from '/components/FoldSection.js';
import { PageStart } from '/components/PageStart.js';
import { Tabs, TabPanel } from '/components/Tabs.js';
import { Note } from '/components/Note.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { List, Row, Name, Num } from '/components/List.js';
import { Row as Line, Space } from '/components/Layout.js';
import { SubHeading } from '/components/SubHeading.js';
import { Check } from '/components/Check.js';
import { TextField } from '/components/TextField.js';
import { HelpLabel } from '/components/HelpTip.js';
import { Action } from '/components/Action.js';
import { apiGet, apiPut, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalText, refusalVars } from '/js/refusal-words.js';
import { AnswerTest } from './visibility-answers.js';
import { ProductFeeds } from './visibility-feeds.js';

// profile.visibility holds the memory visibility words, so this page's text is under profile.aivis.
const v = (key) => t(`profile.aivis.${key}`);

// The parts of the report the part bar chooses. The settings are their own section (vis-settings).
const PARTS = ['people', 'ai', 'purchases', 'agents', 'apps'];
const PERIODS = [7, 30, 90];

const CHANNELS = ['ai', 'search', 'social', 'referral', 'direct', 'internal'];

/** Money in 6-decimal micro-units; a 3.x MORSEL bucket is pacing, said as such and never as money. */
function amount(currency, n) {
  if (/^morsels?$/i.test(String(currency))) return t('pacing.amount', { n });
  return `${(Number(n) / 1e6).toFixed(2)} ${currency}`;
}

const table = (head, rows, empty) => html`
  <${List} keepCols cols=${head.length > 3 ? 'name-n-n-n' : head.length > 2 ? 'name-n-n' : 'name-n'}
    head=${head.map((hd, i) => (i ? { label: hd, num: true } : hd))}
    empty=${empty}
    rows=${rows}
    render=${(row, ri) => html`<${Row} key=${ri}>${row.map((cell, i) => (i
      ? html`<${Num} key=${i}>${cell}<//>`
      : html`<${Name} key=${i}>${cell}<//>`))}<//>`} />`;

function People({ r }) {
  // The channel table lists every channel, so with no person in the period it is its empty line
  // rather than six rows of zeros.
  return html`
    <${SubHeading} level=${3} desc=${v('channelsWhy')}>${v('channelsTitle')}<//>
    ${table([v('colChannel'), v('colPeople')], r.totals.people ? CHANNELS.map((c) => [v(`ch.${c}`), r.channels[c] ?? 0]) : [], v('empty'))}
    <${SubHeading} level=${3} desc=${v('referralsWhy')}>${v('referralsTitle')}<//>
    ${table([v('colAi'), v('colPeople')], r.ai_referrals.map((a) => [a.family, a.people]), v('emptyAi'))}
    <${Note} kind="hint" size="note">${v('notSeen')}<//>
    ${r.totals.opted_out ? html`<${Note} kind="hint" size="note">${v('optedOut').replace('{n}', r.totals.opted_out)}<//>` : null}`;
}

function Ai({ r }) {
  return html`
    <${SubHeading} level=${3} desc=${v('assistantWhy')}>${v('assistantTitle')}<//>
    ${table([v('colAi'), v('colFetches')], r.assistant_fetches.map((a) => [a.family, a.fetches]), v('emptyAi'))}
    <${SubHeading} level=${3} desc=${v('crawlerWhy')}>${v('crawlerTitle')}<//>
    ${table([v('colAi'), v('colFetches')], r.crawler_fetches.map((a) => [a.family, a.fetches]), v('emptyAi'))}
    <${SubHeading} level=${3} desc=${v('pathsWhy')}>${v('pathsTitle')}<//>
    ${table([v('colTarget'), v('colPeople'), v('colAiFetches')],
      r.top_paths.map((p) => [p.target, p.people, Object.values(p.assistant).reduce((n, x) => n + x, 0) + Object.values(p.crawler).reduce((n, x) => n + x, 0)]),
      v('empty'))}
    <${SubHeading} level=${3} desc=${v('discoveryWhy')}>${v('discoveryTitle')}<//>
    ${table([v('colFile'), v('colFetches')], r.discovery.map((d) => [d.doc, d.fetches]), v('empty'))}`;
}

function Purchases({ r }) {
  const via = (p) => (p.via === 'agent' ? v('viaAgent') : v('viaPage'));
  const from = (p) => (p.channel === 'none' ? v('ch.none') : p.family ? `${v(`ch.${p.channel}`)}: ${p.family}` : v(`ch.${p.channel}`));
  return html`
    <${SubHeading} level=${3} desc=${v('purchasesWhy')}>${v('purchasesTitle')}<//>
    ${table([v('colFrom'), v('colHow'), v('colPurchases'), v('colAmount')],
      r.purchases.map((p) => [from(p), via(p), p.purchases, Object.entries(p.amounts).map(([c, n]) => amount(c, n)).join(', ')]),
      v('emptyPurchases'))}`;
}

function Agents({ r }) {
  const a = r.agents;
  return html`
    <${SubHeading} level=${3} desc=${v('agentsWhy')}>${v('agentsTitle')}<//>
    ${a.findings.length
      ? a.findings.map((f, i) => html`<${Note} key=${i} kind="aside" size="small">${f.text}<//>`)
      : html`<${Note} kind="quiet">${v('emptyAgents')}<//>`}
    <${SubHeading} level=${3}>${v('checkoutsTitle')}<//>
    ${table([v('colAi'), v('colStarted'), v('colCompleted'), v('colStopped')],
      a.checkouts.map((c) => [c.family, c.started, c.completed, c.canceled + c.expired + c.failed]), v('empty'))}
    <${SubHeading} level=${3}>${v('toolsTitle')}<//>
    ${table([v('colAi'), v('colCalls'), v('colOk'), v('colNotOk')],
      a.tool_calls.map((c) => [c.family, c.calls, c.ok, c.refused + c.error]), v('empty'))}`;
}

/** A behaviour finding in the reader's language, from its fields (the server's line is English, for the AI). */
function findingLine(f) {
  const screen = v(`screen.${f.vc}`);
  const key = f.kind === 'dead' ? 'findDead' : f.kind === 'rage' ? 'findRage' : 'findScroll';
  return v(key)
    .replace('{Screen}', screen.charAt(0).toUpperCase() + screen.slice(1))
    .replace('{screen}', screen)
    .replace('{n}', f.count)
    .replace('{element}', f.element || '');
}

function Apps({ b, onFix, fixing }) {
  return html`
    <${SubHeading} level=${3} desc=${v('appsWhy')}>${v('appsTitle')}<//>
    ${b.apps.length ? null : html`<${Note} kind="quiet">${v('emptyApps')}<//>`}
    ${b.apps.map((a) => html`
      <${Space} key=${a.app} below="large">
        <${SubHeading} level=${4} desc=${v('appLine').replace('{views}', a.views).replace('{dead}', a.dead_clicks.reduce((n, d) => n + d.clicks, 0)).replace('{rage}', a.rage_clicks.reduce((n, d) => n + d.clicks, 0))}>${a.app}<//>
        ${a.findings.map((f, i) => html`<${Note} key=${i} kind="aside" size="small">${findingLine(f)}<//>`)}
        ${a.findings.length ? html`
          <${Line} gap="small">
            <${Action} small disabled=${fixing === a.app} onClick=${() => onFix(a.app)}>${fixing === a.app ? v('fixing') : v('fixNow')}<//>
          <//>` : null}
      <//>`)}
    <${Note} kind="hint" size="note">${v('appsPrivacy')}<//>`;
}

function Settings({ s, bs, apps, onSave }) {
  const [clarity, setClarity] = useState(s.clarity_project_id || '');
  const [ga4, setGa4] = useState(s.ga4_measurement_id || '');
  return html`
    <${SubHeading} level=${3} desc=${v('countingWhy')}>${v('countingTitle')}<//>
    <${Check} checked=${s.enabled} onChange=${(on) => onSave('settings', { enabled: on })} help="aiVisibility.counting">${v('countingOn')}<//>
    ${s.node_enabled ? null : html`<${Note} kind="quiet">${v('nodeOff')}<//>`}

    <${SubHeading} level=${3} desc=${v('tagsWhy')}>${v('tagsTitle')}<//>
    <${TextField} label=${v('clarityLabel')} help="aiVisibility.clarityId" value=${clarity} onInput=${setClarity} />
    <${TextField} label=${v('ga4Label')} help="aiVisibility.ga4Id" value=${ga4} onInput=${setGa4} />
    <${Line} gap="small">
      <${Action} small onClick=${() => onSave('settings', { clarity_project_id: clarity.trim() || null, ga4_measurement_id: ga4.trim() || null })}>${v('saveTags')}<//>
    <//>
    ${s.tags_warning ? html`<${Note} kind="aside" size="small">${v('tagsWarning')}<//>` : null}

    <${SubHeading} level=${3} desc=${v('behaviourWhy')}>
      <${HelpLabel} term="aiVisibility.appBehaviour" label=${v('behaviourTitle')}>${v('behaviourTitle')}<//>
    <//>
    ${apps.map((name) => html`
      <${Check} key=${name} checked=${!bs.off_apps.includes(name)} onChange=${(on) => onSave('behaviour', { app: name, app_enabled: on })}>${name}<//>`)}

    <${SubHeading} level=${3} desc=${v('fixerWhy')}>${v('fixerTitle')}<//>
    <${Check} checked=${bs.fixer} onChange=${(on) => onSave('behaviour', { fixer: on })} help="aiVisibility.fixer">${v('fixerOn')}<//>
    ${bs.runs?.length ? html`
      <${SubHeading} level=${4}>${v('runsTitle')}<//>
      ${table([v('colApp'), v('colWhen'), v('colDraft')],
        bs.runs.map((run) => [run.app, run.at.slice(0, 16).replace('T', ' '), run.draft ? v('draftYes') : (run.note || v('draftNo'))]), v('empty'))}` : null}
    <${ProductFeeds} />`;
}

export default function VisibilityTab() {
  const [part, setPart] = useState('people');
  const [days, setDays] = useState(30);
  const [report, setReport] = useState(null);
  const [behaviour, setBehaviour] = useState(null);
  const [settings, setSettings] = useState(null);
  const [bSettings, setBSettings] = useState(null);
  const [apps, setApps] = useState([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [fixing, setFixing] = useState('');
  // The answer test (section vis-answers): its state, estimate and results, and whether a run is in progress.
  const [answers, setAnswers] = useState(null);
  const [answersError, setAnswersError] = useState('');
  const [asking, setAsking] = useState(false);
  // What the last run said, shown under the run-now action: a refusal, or the totals of the result.
  const [asked, setAsked] = useState({ error: '', message: '' });
  // null until the person opens or closes the settings row: until then it is open only while an
  // analytics tag loads without a cookie banner.
  const [settingsOpen, setSettingsOpen] = useState(null);
  const warnFirst = useRef(null);

  const load = useCallback(async () => {
    setError('');
    // The answer test is read on its own: when its read fails, its section says so and the rest of
    // the page still loads.
    apiGet('/v1/visibility/answer-test')
      .then((at) => { setAnswers(at?.data ?? null); setAnswersError(''); })
      .catch((err) => { swallowed('visibility-tab: answer test read failed', err); setAnswersError(err?.message || v('loadFailed')); });
    try {
      const [r, b, s, bs, mine] = await Promise.all([
        apiGet(`/v1/visibility/report?days=${days}`),
        apiGet(`/v1/visibility/behaviour?days=${Math.min(days, 56)}`),
        apiGet('/v1/visibility/settings'),
        apiGet('/v1/visibility/behaviour/settings'),
        // Every app of the owner, so one with no visits yet can be switched off before it has any.
        apiGet('/v1/apps?mine=1&limit=200'),
      ]);
      setReport(r?.data ?? null);
      setBehaviour(b?.data ?? null);
      setSettings(s?.data ?? null);
      setBSettings(bs?.data ?? null);
      setApps((mine?.data?.apps ?? []).map((a) => a.filename).filter(Boolean).sort());
    } catch (err) {
      swallowed('visibility-tab: load failed', err);
      setError(err?.message || v('loadFailed'));
    }
  }, [days]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const handler = () => load();
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);

  const save = async (which, body) => {
    setMessage('');
    try {
      await apiPut(which === 'settings' ? '/v1/visibility/settings' : '/v1/visibility/behaviour/settings', body);
      setMessage(v('saved'));
      await load();
    } catch (err) {
      swallowed('visibility-tab: save failed', err);
      setError(err?.message || v('saveFailed'));
    }
  };

  const fix = async (app) => {
    if (!window.confirm(v('fixConfirm').replace('{app}', app))) return;
    setFixing(app);
    setMessage('');
    try {
      const res = await apiPost('/v1/visibility/behaviour/fix', { app });
      const run = res?.data;
      setMessage(run?.draft ? v('fixDone').replace('{app}', app) : (run?.note || v('draftNo')));
      await load();
    } catch (err) {
      swallowed('visibility-tab: fix failed', err);
      setError(err?.message || v('saveFailed'));
    } finally {
      setFixing('');
    }
  };

  // Run the answer test now. It spends the owner's AI balance, so the person confirms the estimate first.
  const runAnswers = async () => {
    const est = answers?.estimate;
    if (!est || !window.confirm(t('profile.aivis.at.runConfirm', {
      questions: est.questions, company: answers.company?.name || '', usd: `$${Number(est.usd).toFixed(2)}`,
    }))) return;
    setAsking(true);
    setAsked({ error: '', message: '' });
    try {
      const res = await apiPost('/v1/visibility/answer-test/run', {});
      const totals = res?.data?.totals;
      if (totals) setAsked({ error: '', message: t('profile.aivis.at.runDone', { right: totals.right, wrong: totals.wrong, none: totals.none }) });
      await load();
    } catch (err) {
      swallowed('visibility-tab: the answer test did not run', err);
      // The refusal by its code, in the reader's language: the run's own words, then the words of a missing company or facts.
      setAsked({ message: '', error: refusalText(err, ['profile.aivis.at.refusal.', 'profile.aivis.at.block.'], 'profile.aivis.at.runFailed',
        { company: answers.company?.name || '', ...refusalVars(err?.response?.error?.details) }) });
    } finally {
      setAsking(false);
    }
  };

  const ready = report && behaviour && settings && bSettings;

  // What needs the person, from what the page already read: the findings on AI agents and on the
  // apps (the two tabs carry the attention mark and the number), and an analytics tag that loads
  // without a cookie banner (the settings then come first and open).
  const agentFindings = ready ? report.agents.findings.length : 0;
  const appFindings = ready ? behaviour.apps.reduce((n, a) => n + a.findings.length, 0) : 0;
  const tagsWarning = !!(ready && settings.tags_warning);
  const settingsShown = settingsOpen ?? tagsWarning;
  const marked = { agents: agentFindings, apps: appFindings };

  // Nothing counted in the period: no request, no AI agent's call or checkout, no app that reported
  // a visit. Section 01 is then one line, and the part bar is not drawn (every part would be empty).
  const nothing = !!ready && report.totals.requests === 0 && behaviour.apps.length === 0
    && report.agents.tool_calls.length === 0 && report.agents.checkouts.length === 0;

  // The four figures under the head, on every part: the people, those an AI sent, the AI fetches for
  // a person and the purchases. hideZeros: with none of them the strip is not drawn.
  const strip = !ready && !error
    ? html`<${FigureStrip} loading=${4} />`
    : ready ? html`<${FigureStrip} wrap hideZeros items=${[
        { key: 'people', n: report.totals.people, label: v('figPeople') },
        { key: 'fromAi', n: report.channels.ai, label: v('figFromAi') },
        { key: 'fetches', n: report.totals.assistant_fetches, label: v('figAssistant') },
        { key: 'purchases', n: report.totals.purchases, label: v('figPurchases') },
      ]} />` : null;

  // The settings row says the current state in one line: counting, how many apps count clicks and
  // scrolling, the weekly draft, and first the tag warning when there is one.
  const appsOn = apps.filter((name) => !(bSettings?.off_apps || []).includes(name)).length;
  // One short line: a row's state line does not wrap, and four parts ran 100 px past the page at
  // 1440. With a tag warning the line is the warning alone, the one thing that needs the person;
  // else counting and the apps. The weekly draft's state is read in the opened row.
  const settingsState = !ready ? '…' : tagsWarning ? v('stateTagsWarning') : [
    !settings.node_enabled ? v('stateNodeOff') : settings.enabled ? v('stateCountingOn') : v('stateCountingOff'),
    apps.length ? t('profile.aivis.stateApps', { on: appsOn, all: apps.length }) : null,
  ].filter(Boolean).join(' · ');

  // The order: the report first, the settings after it; a tag warning puts the settings first. The
  // order is decided on the first load only, so a save that raises the warning does not move the
  // section the person is working in. The numbers and the rail follow the order.
  if (ready && warnFirst.current === null) warnFirst.current = tagsWarning;
  const order = warnFirst.current ? ['vis-settings', 'vis-report', 'vis-answers'] : ['vis-report', 'vis-answers', 'vis-settings'];
  const labels = { 'vis-report': v('secReport'), 'vis-answers': v('at.title'), 'vis-settings': v('part.settings') };
  const shown = order.map((id, i) => ({ id, label: labels[id], num: String(i + 1).padStart(2, '0') }));
  const numOf = Object.fromEntries(shown.map((s) => [s.id, s.num]));

  const periodTabs = html`
    <${Tabs} tone="filter" label=${v('periodLabel')} value=${days} onSelect=${setDays}
      items=${PERIODS.map((d) => ({ value: d, label: v('days').replace('{n}', d) }))} />`;
  const controls = html`
    <${Line} wrap align="start" justify="between" gap="medium" below="large">
      ${nothing ? null : html`
        <${Tabs} tone="filter" label=${v('partLabel')} value=${part} onSelect=${setPart}
          items=${PARTS.map((p) => ({ value: p, label: v(`part.${p}`), count: marked[p] || undefined, attention: !!marked[p] }))} />`}
      ${periodTabs}
    <//>`;

  const reportSection = html`
    <${PageSection} key="vis-report" id="vis-report" num=${numOf['vis-report']} first=${order[0] === 'vis-report'} title=${v('secReport')}>
      ${controls}
      ${!ready && !error ? html`<${Note} kind="loading">${v('loading')}<//>` : null}
      ${ready && !report.counting ? html`<${Note} kind="quiet">${v('countingOff')}<//>` : null}
      ${ready && nothing && report.counting ? html`<${Note} kind="quiet">${t('profile.aivis.emptyAll', { n: days })}<//>` : null}
      ${ready && !nothing ? html`<${TabPanel} value=${`${part}-${days}`} label=${v(`part.${part}`)}>
        ${part === 'people' ? html`<${People} r=${report} />` : null}
        ${part === 'ai' ? html`<${Ai} r=${report} />` : null}
        ${part === 'purchases' ? html`<${Purchases} r=${report} />` : null}
        ${part === 'agents' ? html`<${Agents} r=${report} />` : null}
        ${part === 'apps' ? html`<${Apps} b=${behaviour} onFix=${fix} fixing=${fixing} />` : null}
      <//>` : null}
    <//>`;

  // What AI services say about the owner's company (the answer test), in its own file.
  const answersSection = html`
    <${PageSection} key="vis-answers" id="vis-answers" num=${numOf['vis-answers']} title=${v('at.title')}>
      ${answersError && !answers ? html`<${Note} kind="message" error>${answersError}<//>` : null}
      ${answers ? html`<${AnswerTest} test=${answers} running=${asking} error=${asked.error} message=${asked.message}
        onSwitch=${(on) => save('settings', { answer_test: on })}
        onCompany=${(slug) => save('settings', { answer_test_company: slug })}
        onRun=${runAnswers} />` : null}
      ${!answers && !answersError ? html`<${Note} kind="loading">${v('loading')}<//>` : null}
    <//>`;

  // The settings are changed seldom, so they are a row that says their state and opens in place.
  const settingsSection = html`
    <${FoldSection} key="vis-settings" id="vis-settings" num=${numOf['vis-settings']} wrap title=${v('part.settings')} sub=${settingsState}
      open=${settingsShown} onToggle=${() => setSettingsOpen(!settingsShown)}>
      ${ready ? html`<${Settings} s=${settings} bs=${bSettings} apps=${apps} onSave=${save} />` : null}
    <//>`;

  return html`
    <${SettingsPage}
      crumb=${[t('nav.profile'), t('profile.landing.menuBusiness'), pageName('visibility', 'profile.tabs.visibility')]}
      title=${pageName('visibility', 'profile.aivis.title')}
      help="concept.ai_visibility"
      desc=${v('intro')}
      strip=${strip}
      start=${html`<${PageStart} id="visibility" />`}
      railTitle=${t('profile.landing.railTitle')}
      sections=${shown}>
      ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      ${message ? html`<${Note} kind="message">${message}<//>` : null}
      ${order.map((id) => (id === 'vis-report' ? reportSection : id === 'vis-answers' ? answersSection : settingsSection))}
    <//>`;
}
