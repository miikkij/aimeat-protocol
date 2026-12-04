/**
 * @file public/views/admin/cultivar-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's Cultivar page: the registry of parts taken out of apps that settled
 *   in use, as four questions an operator has.
 *
 *     01 The parts: does each part's tests pass on this node, how many apps hold a copy and of
 *        which versions, and which parts wait for the operator to offer them to everyone.
 *     02 Waiting for a reading: the apps with a reason to be read for new parts, the strongest
 *        reason first.
 *     03 Behind an urgent version: the apps that hold a version older than one marked urgent.
 *     04 The same thing made twice: pairs of apps whose builders wrote down making the same thing
 *        by hand.
 *     05 Written in three or more apps: a thing that many apps wrote again. It is the app
 *        builder's kit's, not a part, and it lights no sign on an app.
 *
 *   The page's opening sentence and its start row are drawn by the admin shell
 *   (`admin.pageHead.cultivar`, `pageStart.admin.cultivar.*`). One read (GET /v1/admin/cultivar)
 *   feeds all four sections. The only writes are a part's status: offer
 *   it to everyone, take that back, or retire it. Everything else about a part is done by an AI in
 *   chat, and the page names the tools. The page re-reads on the `apps` live event, because a
 *   publish changes which app holds which version.
 * @structure CultivarTab(props) · A(key, params)
 * @usage registered in views/admin.js NAV_GROUPS as { id: 'cultivar', … }
 * @version-history
 *   v1.1.0 — 2026-12-04 — Section 05 (the things three or more apps wrote), and a part's row names
 *     the tests this server's machine cannot judge.
 *   v1.0.0 — 2026-12-04 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { num, Spinner, useToast, Toast } from './shared.js';
import { useConfirm } from '/components/Modal.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Cell, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Marks, Code } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { getCultivarHealth, setPartStatus } from '/js/services/cultivar.js';
import { swallowed } from '/js/swallowed.js';

const html = htm.bind(h);
/** One word of this page. */
export const A = (key, params) => t('admin.cultivar.' + key, params);

const AI_TOOLS = ['aimeat_cultivar_search', 'aimeat_cultivar_get', 'aimeat_cultivar_offer', 'aimeat_cultivar_status'];
const STATUS_TONE = { offered: 'fine', proposed: 'attention', retired: 'off' };
const SIGN_TONE = { 'same-job': 'attention', 'part-leaving': 'attention', settled: 'fine' };
const appLink = (ref) => '/v1/appcat?app=' + encodeURIComponent(ref);

/** A part's tests in a few words, and the tone they have. */
function testsOf(p) {
  if (p.promises) {
    const all = p.promises.passed === p.promises.of;
    return { tone: all ? 'fine' : 'danger', words: A('parts.tests', { passed: num(p.promises.passed), of: num(p.promises.of) }) };
  }
  return { tone: 'off', words: A(p.has_promises === false ? 'parts.testsNone' : 'parts.testsNotRun') };
}

function PartsSection({ number, parts, waiting, onStatus, busy }) {
  const [shown, setShown] = useState(null);
  return html`
    <${Section} id="adm-cv-parts" num=${number} title=${A('parts.title')} count=${parts.length ? num(parts.length) : undefined}>
      ${waiting.length ? html`<${Note} kind="state" tone="attention">${A('parts.waiting', { n: num(waiting.length), names: waiting.join(', ') })}<//>` : null}
      <${List} cols="name-kind-state-doors" labels apart empty=${A('parts.none')}
        head=${[A('parts.colPart'), A('parts.colUse'), A('parts.colTests'), '']}>
        ${parts.map((p) => {
          const tests = testsOf(p);
          const held = A(p.held_by.apps === 1 ? 'parts.heldBy_one' : 'parts.heldBy', { n: num(p.held_by.apps) });
          // A part its owner keeps for their own apps is offered to nobody, whatever its status says.
          const own = p.reach === 'own' && p.status !== 'retired';
          return html`
            <${Row} key=${p.name} open=${shown === p.name} onToggle=${() => setShown(shown === p.name ? null : p.name)} panel=${html`
                <${Facts} rows=${[
                  { key: 'job', k: A('parts.job'), v: p.job },
                  { key: 'by', k: A('parts.offeredBy'), v: p.offered_by, mono: true },
                  { key: 'reach', k: A('parts.reach'), v: A('reach.' + p.reach) + (p.organism ? ' · ' + p.organism : '') },
                  { key: 'use', k: A('parts.inUse'), v: p.versions_in_use.length
                    ? p.versions_in_use.map((v) => A(v.apps === 1 ? 'parts.versionApps_one' : 'parts.versionApps', { version: num(v.version), n: num(v.apps) })).join(' · ')
                    : A('parts.inUseNone') },
                  ...(p.held_by.changed_with_a_reason || p.held_by.changed_without_a_reason ? [{ key: 'changed', k: A('parts.changed'),
                    v: A('parts.changedCounts', { reason: num(p.held_by.changed_with_a_reason), none: num(p.held_by.changed_without_a_reason) }) }] : []),
                  ...(p.promises && p.promises.failed.length ? [{ key: 'failed', k: A('parts.failed'), v: p.promises.failed.join(' · ') }] : []),
                  // A test about the machine (a frame time), on a server whose machine cannot show it: counted nowhere.
                  ...(p.promises && p.promises.unjudged && p.promises.unjudged.length ? [{ key: 'unjudged', k: A('parts.unjudged'), v: p.promises.unjudged.join(' · ') }] : []),
                  // The node's own sentence for why a run did not happen; a part with no tests says so in its mark.
                  ...(p.not_run && p.has_promises !== false ? [{ key: 'notrun', k: A('parts.notRunWhy'), v: p.not_run }] : []),
                  ...(p.urgent.length ? [{ key: 'urgent', k: A('parts.urgent'), v: p.urgent.map((u) => A('parts.urgentRow', { version: num(u.version), why: u.why })).join(' · ') }] : []),
                ]} />`}>
              <${Name} meta=${A(p.versions === 1 ? 'parts.versions_one' : 'parts.versions', { n: num(p.versions) }) + ' · ' + held}
                tag=${html`<${Mark} kind="status" tone=${own ? 'off' : STATUS_TONE[p.status] || 'off'}>${A(own ? 'status.own' : 'status.' + p.status)}<//>`}>${p.name}<//>
              <${Cell}>${A('use.' + p.use)}<//>
              <${Cell}><${Mark} kind="status" tone=${tests.tone}>${tests.words}<//><//>
              <${Doors}>
                ${p.status === 'proposed' && p.reach === 'node'
                  ? html`<${Action} small row disabled=${busy} onClick=${() => onStatus(p, 'offered')}>${A('parts.offer')}<//>` : null}
                ${p.status === 'offered' && p.reach === 'node'
                  ? html`<${Action} small row disabled=${busy} onClick=${() => onStatus(p, 'proposed')}>${A('parts.withdraw')}<//>` : null}
                ${p.status !== 'retired'
                  ? html`<${Action} small row disabled=${busy} onClick=${() => onStatus(p, 'retired')}>${A('parts.retire')}<//>` : null}
              <//>
            <//>`;
        })}
      <//>
    <//>`;
}

/** What a sign rests on, in the page's language, from the facts the node sent. */
function signLine(row) {
  const f = row.sign.facts || {};
  if (row.sign.state === 'same-job' && f.same_job && f.same_job.length) {
    return A('queue.sameJob', { mine: f.same_job[0].mine, name: f.same_job[0].name, app: f.same_job[0].app });
  }
  if (row.sign.state === 'part-leaving' && f.removed) {
    const kb = num(Math.max(1, Math.round(f.removed.bytes / 1024)));
    // A removal with no version is the app's unpublished draft.
    return f.removed.version === null
      ? A('queue.leavingDraft', { kb, from: num(f.removed.from_version) })
      : A('queue.leaving', { kb, version: num(f.removed.version), from: num(f.removed.from_version) });
  }
  return A('queue.settled', { weeks: num(f.weeks_used), of: num(f.of_weeks) });
}

function QueueSection({ number, queue, appsRead }) {
  return html`
    <${Section} id="adm-cv-queue" num=${number} title=${A('queue.title')} count=${queue.length ? num(queue.length) : undefined}>
      <${Note} kind="hint" size="small">${A('queue.hint', { n: num(appsRead) })}<//>
      <${List} cols="name-state" labels apart empty=${A('queue.none')} head=${[A('queue.colApp'), A('queue.colSign')]}>
        ${queue.map((row) => html`
          <${Row} key=${row.app}>
            <${Name} href=${appLink(row.app)} meta=${signLine(row)}>${row.app}<//>
            <${Cell}><${Mark} kind="status" tone=${SIGN_TONE[row.sign.state] || 'off'}>${A('sign.' + row.sign.state)}<//><//>
          <//>`)}
      <//>
    <//>`;
}

function BehindSection({ number, behind }) {
  return html`
    <${Section} id="adm-cv-behind" num=${number} title=${A('behind.title')} count=${behind.length ? num(behind.length) : undefined}>
      <${List} cols="name-kind-words" labels apart empty=${A('behind.none')} head=${[A('behind.colApp'), A('behind.colPart'), A('behind.colWhy')]}>
        ${behind.map((b) => html`
          <${Row} key=${b.app + ' ' + b.part}>
            <${Name} href=${appLink(b.app)} meta=${A('copy.' + b.copy)}>${b.app}<//>
            <${Cell}>${b.part} · ${b.holds.version === null ? A('behind.unknownVersion') : A('behind.holds', { version: num(b.holds.version) })} → ${A('behind.urgent', { version: num(b.urgent.version) })}<//>
            <${Cell}>${b.urgent.why}<//>
          <//>`)}
      <//>
    <//>`;
}

function PairsSection({ number, pairs }) {
  return html`
    <${Section} id="adm-cv-pairs" num=${number} title=${A('pairs.title')} count=${pairs.length ? num(pairs.length) : undefined}>
      <${Note} kind="hint" size="small">${A('pairs.hint')}<//>
      <${List} cols="name-name" labels apart empty=${A('pairs.none')} head=${[A('pairs.colOne'), A('pairs.colOther')]}>
        ${pairs.map((p) => html`
          <${Row} key=${p.a + ' ' + p.b}>
            <${Name} href=${appLink(p.a)} meta=${p.job_a}>${p.a}<//>
            <${Name} href=${appLink(p.b)} meta=${p.job_b}>${p.b}<//>
          <//>`)}
      <//>
    <//>`;
}

/** The things three or more apps wrote again: the app builder's kit's, never a part and never a sign. */
function ManySection({ number, many }) {
  const [shown, setShown] = useState(null);
  return html`
    <${Section} id="adm-cv-many" num=${number} title=${A('many.title')} count=${many.length ? num(many.length) : undefined}>
      <${Note} kind="hint" size="small">${A('many.hint')}<//>
      <${List} cols="name-state" labels apart empty=${A('many.none')} head=${[A('many.colThing'), A('many.colApps')]}>
        ${many.map((m) => {
          const key = m.name + ' ' + m.apps[0];
          return html`
            <${Row} key=${key} open=${shown === key} onToggle=${() => setShown(shown === key ? null : key)}
              panel=${html`<${Facts} rows=${[{ key: 'apps', k: A('many.colApps'), v: m.apps.join(' · ') }]} />`}>
              <${Name} meta=${m.what}>${m.name}<//>
              <${Cell}><${Mark}>${A('many.apps', { n: num(m.apps.length) })}<//><//>
            <//>`;
        })}
      <//>
    <//>`;
}

export default function CultivarTab() {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, showErr, showOk, clearToast] = useToast();
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try {
      const r = await getCultivarHealth();
      setData(r.data);
      setFailed(false);
    } catch (e) {
      swallowed('cultivar-tab: load', e);
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['apps'], () => load()), [load]);

  const toSection = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const write = async (p, status) => {
    setBusy(true);
    try {
      await setPartStatus(p.name, status);
      showOk(A('done.' + status, { part: p.name }));
      await load();
    } catch (e) {
      swallowed('cultivar-tab: status', e);
      showErr((e && e.message) || t('common.error'));
    }
    setBusy(false);
  };
  const onStatus = (p, status) => (status === 'retired'
    ? confirm(A('retireAsk', { part: p.name, n: num(p.held_by.apps) }), () => write(p, status), { danger: true, title: A('parts.retire'), confirmLabel: A('parts.retire') })
    : write(p, status));

  if (!data) {
    return html`${failed ? html`<${Note} kind="quiet" role="alert">${A('loadFailed')}<//>` : html`<${Spinner} />`}`;
  }
  const failing = data.parts.filter((p) => p.promises && p.promises.passed !== p.promises.of).length;
  return html`
    <${ConfirmUI} />${toast && html`<${Toast} ...${toast} onDismiss=${clearToast} />`}
    <${FigureStrip} wrap items=${[
      { key: 'parts', n: num(data.parts.length), label: A('strip.parts'), onClick: () => toSection('adm-cv-parts') },
      { key: 'failing', n: num(failing), label: A('strip.failing'), tone: failing > 0 ? 'warn' : undefined, onClick: () => toSection('adm-cv-parts') },
      { key: 'waiting', n: num(data.waiting_for_the_operator.length), label: A('strip.waitingYou'), tone: data.waiting_for_the_operator.length > 0 ? 'notice' : undefined, onClick: () => toSection('adm-cv-parts') },
      { key: 'queue', n: num(data.queue.length), label: A('strip.queue'), onClick: () => toSection('adm-cv-queue') },
      { key: 'behind', n: num(data.behind_urgent.length), label: A('strip.behind'), tone: data.behind_urgent.length > 0 ? 'warn' : undefined, onClick: () => toSection('adm-cv-behind') },
    ]} />
    <${PartsSection} number="01" parts=${data.parts} waiting=${data.waiting_for_the_operator} onStatus=${onStatus} busy=${busy} />
    <${QueueSection} number="02" queue=${data.queue} appsRead=${data.apps_read} />
    <${BehindSection} number="03" behind=${data.behind_urgent} />
    <${PairsSection} number="04" pairs=${data.same_job} />
    <${ManySection} number="05" many=${data.in_many_apps || []} />
    <${Note} kind="aside" size="small">
      <b>${A('ai.title')}</b> ${A('ai.text')}
      <${Marks}>${AI_TOOLS.map((n) => html`<${Code} key=${n}>${n}<//>`)}<//>
    <//>`;
}
