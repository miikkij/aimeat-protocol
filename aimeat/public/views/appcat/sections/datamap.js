/**
 * @file public/views/appcat/sections/datamap.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Where this app puts what" (features F338–F340): the app's data map
 *   from GET /v1/datamap/apps/{owner}/{file}, drawn by components/DataMap.js with appcat's own
 *   words for this section (appcat.dataMap.*); the component's own are the top-level `dataMap.*`. Shown on every detail view, a
 *   visitor's included: it tells the person what the app keeps about them. The
 *   read sends the reader's session when there is one: the route decides what it shows, and it
 *   answers the map of an app that is not public only to whoever may see that app. A read the node
 *   refused or that failed says so, and never reads as "no map yet". The shell draws the chapter
 *   line and the headline from `meta`; this is the body.
 *
 *   ABOVE THE MAP, THE AGENTS WHOSE WORK THE APP SHOWS, when the map's rows name any (a row's
 *   `agent`, the tie the agent's page on the home lists from the other side). The names are the
 *   map's, so everybody reads them; the app's owner also reads whether an agent is stopped or gone,
 *   opens it, and may take the tie away (DELETE …/agents/{agent}).
 * @structure meta · agentsOfMap(map) · DataMapSection({ d })
 * @usage const mod = await import('./sections/datamap.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   2026-12-26 — In the new view the section is called "Data map for developers": the four answers for
 *     people stand at the top of the app's page (components/data-map/AppDataAnswer.js).
 *   2026-12-24 — A balancing test is approved as the text this page read, says when its register changed
 *     after the approval, and says when the approval took newer details of the app than the test had
 *     (security review portion 52, F-21a5d03c9a, F-df6df630bc and F-56f93b1dca).
 *   2026-12-22 — The data map's own words come from the top-level `dataMap.*`, their one home; the second
 *     copy under `appcat.` had fallen behind it.
 *   v1.5.0 — 2026-12-22 — The data products made from the app and who reads each (the read's
 *     data_products), beside the ones it reads.
 *   v1.4.2 — 2026-11-28 — A visitor who meets an app with no map reads what that means for them (ask
 *     the owner before giving it personal information); the maker's sentence about the next editor
 *     stays for the owner and the builders.
 *   v1.4.1 — 2026-11-28 — The read sends the reader's session, and a refused or failed read says
 *     "could not be read". Since 2026-10-16 the route answers 404 for an app that is not public
 *     unless the caller may see it, and the section read with no token and showed every failure
 *     as "nobody has written a data map": the owner of every private app read a written map as
 *     missing. "No privacy notice yet" shows only for an app that is recommended one (the read's
 *     privacy_notice_recommended), and an app only its owner opens shows no personal data block
 *     when it has no register.
 *   v1.4.0 — 2026-11-21 — The map's rows show what an outside AI model gets of their regulated data (the read's regulated_ai).
 *   v1.3.1 — 2026-11-14 — An approval by an agent says so, and the owner switches "Only I approve" per test.
 *   v1.3.0 — 2026-11-13 — "Balancing test", for the app's owner: where the test of each register on
 *     legitimate interests stands, its PDF and Excel file, and the owner's approval.
 *   v1.2.0 — 2026-10-24 — "Personal data this app keeps": the app's records of processing as the map
 *     read answers them, and whether it has a privacy notice (plan doc-mvlftkh9zmc9, C1.7).
 *   v1.1.0 — 2026-10-11 — The agents whose work the app shows, above the map
 *     (wish-agentista-sovellukseen-sovelluksen-teko-agentin-j-lkeen-ja-a).
 *   v1.0.0 — 2026-09-27 — Initial: the old catalogue's js/data-map.js on components (appcat detail
 *     builder B).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { DataMap } from '/components/DataMap.js';
import { Facts } from '/components/Facts.js';
import { SubHeading } from '/components/SubHeading.js';
import { Note } from '/components/Note.js';
import { Action, Actions } from '/components/Action.js';
import { Space } from '/components/Layout.js';
import { swallowed } from '/js/swallowed.js';
import { authHeaders, getSession } from '/js/services/auth.js';
import { rememberedView } from '/js/home-view.js';
import { readHomeAgents } from '/js/services/agent-draft.js';
import { untieApp } from '/js/services/agent-ties.js';
import { readBalancingTests, approveBalancingTest, downloadBalancingTest, setOwnerApproves } from '/js/services/balancing-test.js';
import { x, lang } from '/views/appcat/i18n.js';
import { date } from '/js/format.js';
import { t, tOr } from '/js/i18n.js';

const html = htm.bind(h);

/** In the new view the four answers for people stand at the top of the page, so this map says whom it is for. */
export const meta = {
  id: 'datamap',
  get title() { return rememberedView(getSession()?.owner) === 'focus' ? 'dataMap.devTitle' : 'dataMap.title'; },
  show: () => true,
};

/** The agents a map's rows name, each once: { name, madeFor }. A row's `agent` is the tie. */
export function agentsOfMap(map) {
  const seen = new Map();
  for (const row of (map && Array.isArray(map.held) ? map.held : [])) {
    if (!row || typeof row.agent !== 'string' || !row.agent) continue;
    seen.set(row.agent, (seen.get(row.agent) || false) || row.madeFor === true);
  }
  return [...seen].map(([name, madeFor]) => ({ name, madeFor }));
}

/**
 * The agents whose work this app shows, from the map's own rows. Everybody reads the names, as the
 * map is public; the app's owner also reads each agent's state (GET /v1/home/agents), opens the
 * agent's page on their home, and may take the tie away.
 */
function TiedAgents({ d, map, onChanged }) {
  const tied = agentsOfMap(map);
  const own = !!d.isOwn;
  const [workers, setWorkers] = useState({});
  const [said, setSaid] = useState(null);
  const names = tied.map((a) => a.name).join(',');
  useEffect(() => {
    if (!own || !names) return undefined;
    let live = true;
    Promise.all(names.split(',').map((name) => readHomeAgents(1, name)
      .then((data) => [name, (data?.workers ?? [])[0] ?? null])
      .catch((err) => { swallowed('appcat datamap: agent state', err); return [name, undefined]; })))
      .then((rows) => { if (live) setWorkers(Object.fromEntries(rows)); });
    return () => { live = false; };
  }, [own, names]);
  if (!tied.length) return null;

  const untie = async (name) => {
    setSaid(null);
    try {
      await untieApp(d.owner, d.filename, name);
      setSaid({ ok: true, text: x('dataMap.agentUntied') });
      onChanged();
    } catch (err) { setSaid({ ok: false, text: err?.message || String(err) }); }
  };
  const words = (a) => {
    const w = workers[a.name];
    const tie = a.madeFor ? x('dataMap.agentMadeFor') : x('dataMap.agentUses');
    if (!own || w === undefined) return tie;
    if (w === null) return `${tie} ${x('dataMap.agentGone')}`;
    return w.stopped ? `${tie} ${x('dataMap.agentStopped')}` : tie;
  };
  return html`
    <${Space} below="part">
      <${SubHeading} level=${3}>${x('dataMap.agentsTitle')}<//>
      <${Facts} wide rows=${tied.map((a) => ({
        k: (own && workers[a.name]?.display_name) || a.name,
        v: words(a),
        state: own && workers[a.name]?.stopped ? 'attention' : undefined,
        action: own ? html`
          <${Actions}>
            ${workers[a.name] ? html`<${Action} small href=${'/v1/home?agent=' + encodeURIComponent(a.name)}>${x('dataMap.agentOpen')}<//>` : null}
            <${Action} small tone="danger" onClick=${() => untie(a.name)}>${x('dataMap.agentUntie')}<//>
          <//>` : undefined,
      }))} />
      ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      <${Note} kind="quiet">${x('dataMap.agentNote')}<//>
    <//>`;
}

/**
 * What personal data the app keeps, as its owner wrote it in the app's records of processing (plan
 * doc-mvlftkh9zmc9, C1.7): one row per register with its data, basis and how long it is kept, and
 * whether the app has a privacy notice. Shown only when the app keeps a register or its map says it
 * holds personal data, so an app with nothing personal says nothing here.
 */
function PersonalData({ records, privacyNotice, noticeRecommended, map }) {
  const personal = (records || []).filter((r) => r.type === 'personal' || r.type === 'pseudonymised');
  const mapSaysPersonal = !!map && Array.isArray(map.held) && map.held.some((row) => row && row.personalData === 'yes');
  if (!personal.length && !mapSaysPersonal) return null;
  // An app only its owner or one organism opens answers to nobody for a notice or a register
  // (the read's privacy_notice_recommended): with neither written, this block has nothing to say.
  if (!personal.length && !privacyNotice && !noticeRecommended) return null;
  const basisWord = (b) => tOr(`admin.compliance.records.basis.${b}`, b);
  // The number and its unit stay on one line.
  const kept = (r) => r.retentionText || (typeof r.retentionMonths === 'number' ? x('dataMap.recordsMonths', { n: String(r.retentionMonths) }).replace(/^(\S+) /, '$1 ') : '');
  return html`
    <${Space} below="part">
      <${SubHeading} level=${3}>${x('dataMap.recordsTitle')}<//>
      ${personal.length ? html`<${Facts} wide rows=${personal.map((r) => ({
        k: r.title,
        v: [(r.dataCategories || []).join(', '),
          (r.legalBasis || []).length ? x('dataMap.recordsBasis', { basis: r.legalBasis.map(basisWord).join(', ') }) : '',
          kept(r) ? x('dataMap.recordsKept', { how: kept(r) }) : ''].filter(Boolean).join(' · '),
      }))} />` : html`<${Note} kind="quiet">${x('dataMap.recordsNone')}<//>`}
      ${privacyNotice ? html`<${Note} kind="quiet">${x('dataMap.recordsPrivacy')}<//>` : null}
      ${!privacyNotice && noticeRecommended ? html`<${Note} kind="hint">${x('dataMap.recordsNoPrivacy')}<//>` : null}
    <//>`;
}

/**
 * The balancing test of the app's registers that rest on legitimate interests, for the app's owner:
 * where each test stands, its PDF and Excel file, and the owner's approval. An app that needs no
 * test (data only its user sees, no such register) shows nothing here. The owner's AI fills the
 * test with them; this block shows the state and holds the approval, which is the person's.
 */
function BalancingTests({ d }) {
  const own = !!d.isOwn;
  const [data, setData] = useState(null);
  const [round, setRound] = useState(0);
  const [said, setSaid] = useState(null);
  useEffect(() => {
    if (!own || !d.filename) return undefined;
    let live = true;
    readBalancingTests(d.filename, lang())
      .then((out) => { if (live) setData(out); })
      .catch((err) => { swallowed('appcat datamap: balancing test', err); });
    return () => { live = false; };
  }, [own, d.filename, round]);
  const items = data?.items || [];
  const special = data?.not_allowed || [];
  if (!own || (!items.length && !special.length)) return null;

  const run = async (work, done) => {
    setSaid(null);
    try {
      const out = await work();
      if (done) { setSaid({ ok: true, text: out?.facts_changed?.length ? x('dataMap.liaFactsChanged') : done }); setRound((n) => n + 1); }
    } catch (err) {
      setSaid({ ok: false, text: err?.message || String(err) });
      // The test was written again after this page read it: show the present one.
      if (err?.status === 409) setRound((n) => n + 1);
    }
  };
  // What is still open in a test: each unanswered question, and the outcome with its summary as one.
  const open = (it) => (it.unfinished?.unanswered?.length || 0) + (it.unfinished?.outcome || it.unfinished?.summary ? 1 : 0);
  const day = (iso) => (iso ? date(iso) : '');
  // The owner's own choice reads in the row as well as on its button, so it shows after a reload.
  const words = (it) => {
    const base = stateWords(it);
    return it.stored && it.ownerApproves ? `${base} ${x('dataMap.liaOnlyMeState')}` : base;
  };
  const stateWords = (it) => {
    if (!it.stored) return x('dataMap.liaNotStarted');
    const state = it.standing?.state;
    if (state === 'draft') return open(it) ? x('dataMap.liaDraftOpen', { n: String(open(it)) }) : x('dataMap.liaDraftReady');
    const who = it.approvedByKind === 'agent' || it.approvedByKind === 'app'
      ? x('dataMap.liaByAgent', { by: it.approvedBy || '' }) : (it.approvedBy || '');
    const approved = x('dataMap.liaApproved', { by: who, date: day(it.approvedAt), review: day(it.reviewAt) });
    if (state === 'reopened') return `${approved} ${x('dataMap.liaReopened')}`;
    if (state === 'review-due') return `${approved} ${x('dataMap.liaReviewDue')}`;
    if (it.standing?.registerChanged) return `${approved} ${x('dataMap.liaRegisterChanged')}`;
    return approved;
  };
  const mayApprove = (it) => it.stored && !open(it)
    && (it.standing?.state === 'draft' || it.standing?.state === 'reopened' || !!it.standing?.registerChanged);
  return html`
    <${Space} below="part">
      <${SubHeading} level=${3}>${x('dataMap.liaTitle')}<//>
      <${Note} kind="quiet">${x('dataMap.liaLead')}<//>
      ${items.length ? html`<${Facts} wide rows=${items.map((it) => ({
        k: it.register_title || it.registerId,
        v: words(it),
        state: !it.stored || it.standing?.state !== 'approved' || it.standing?.registerChanged ? 'attention' : undefined,
        action: it.stored ? html`
          <${Actions}>
            ${mayApprove(it) ? html`<${Action} small onClick=${() => run(() => approveBalancingTest(d.filename, it.id, it.digest), x('dataMap.liaApprovedNow'))}>${x('dataMap.liaApprove')}<//>` : null}
            <${Action} small soft onClick=${() => run(() => setOwnerApproves(d.filename, it.id, !it.ownerApproves), it.ownerApproves ? x('dataMap.liaAgentsMayNow') : x('dataMap.liaOnlyMeNow'))}>${it.ownerApproves ? x('dataMap.liaAgentsMay') : x('dataMap.liaOnlyMe')}<//>
            <${Action} small soft onClick=${() => run(() => downloadBalancingTest(d.filename, it.id, 'pdf'))}>PDF<//>
            <${Action} small soft onClick=${() => run(() => downloadBalancingTest(d.filename, it.id, 'xlsx'))}>Excel<//>
          <//>` : undefined,
      }))} />` : null}
      ${special.map((s) => html`<${Note} kind="hint">${x('dataMap.liaSpecial', { register: s.register?.title || '' })}<//>`)}
      ${said ? html`<${Note} kind="message" error=${!said.ok}>${said.text}<//>` : null}
      ${items.some((it) => !it.stored || it.standing?.state !== 'approved') ? html`<${Note} kind="quiet">${x('dataMap.liaHow', { app: d.filename })}<//>` : null}
    <//>`;
}

export default function DataMapSection({ d }) {
  const [state, setState] = useState({ loading: true, map: null, findings: [], records: [], privacyNotice: false });
  const [round, setRound] = useState(0);
  const owner = d.owner;
  const filename = d.filename;
  useEffect(() => {
    if (!owner || !filename) return undefined;
    let live = true;
    if (round === 0) setState({ loading: true, map: null, findings: [] });
    // The reader's session goes with the read: the route answers the map of an app that is not
    // public only to whoever may see that app, and 404 to everyone else (routes/data-map.ts).
    fetch('/v1/datamap/apps/' + encodeURIComponent(owner) + '/' + encodeURIComponent(filename), { headers: authHeaders() })
      .then((r) => r.json())
      .then((json) => {
        if (!live) return;
        // A refused or failed read is not a missing map: only an answered read may say "nobody has written one".
        if (!json || json.ok !== true) { setState({ loading: false, unread: true, map: null, findings: [], records: [], privacyNotice: false }); return; }
        const data = json.data || {};
        setState({
          loading: false, map: data.data_map || null, findings: data.findings || [],
          records: data.records_of_processing || [], privacyNotice: !!data.privacy_notice,
          noticeRecommended: data.privacy_notice_recommended === true,
          regulatedAi: data.regulated_ai || null,
          products: data.data_products || [], readsNotPublic: data.reads_not_public || 0,
        });
      })
      .catch((err) => {
        swallowed('appcat datamap: read', err);
        if (live) setState({ loading: false, unread: true, map: null, findings: [], records: [], privacyNotice: false });
      });
    return () => { live = false; };
  }, [owner, filename, round]);
  useEffect(() => {
    // A changed map or product definition is `memory`, a published or withdrawn version `files`
    // (detail.domains is a Set, lib/live-updates.js relayLiveUpdates).
    const onLive = (e) => { const ds = e.detail?.domains; if (!ds || ds.has('memory') || ds.has('files')) setRound((n) => n + 1); };
    window.addEventListener('aimeat-live-update', onLive);
    return () => window.removeEventListener('aimeat-live-update', onLive);
  }, []);
  if (state.unread) return html`<${Note} kind="message" error>${x('dataMap.panel.unread')}<//>`;
  return html`
    ${state.map ? html`<${TiedAgents} d=${d} map=${state.map} onChanged=${() => setRound((n) => n + 1)} />` : null}
    ${state.loading ? null : html`<${PersonalData} records=${state.records} privacyNotice=${state.privacyNotice} noticeRecommended=${state.noticeRecommended} map=${state.map} />`}
    ${state.loading ? null : html`<${BalancingTests} d=${d} />`}
    <${DataMap} loading=${state.loading} map=${state.map} findings=${state.findings} regulatedAi=${state.regulatedAi}
      owner=${owner} products=${state.products} readsNotPublic=${state.readsNotPublic}
      say=${(k) => (k === 'dataMap.panel.missing' && !(d.isOwn || d.isBuilder) ? x('dataMap.panel.missingVisitor') : t(k))} />`;
}
