/**
 * @file security-tab.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Admin Security page in the poster face (design canvas "AIMEAT Admin Security",
 *   direction A). One read, GET /v1/admin/security/overview, which the aimeat_admin_security_overview
 *   tool returns too, and six sections in the order an operator asks: what is happening at the door
 *   right now (every number with a sentence and a zone the server decided from this instance's own
 *   history), the numeral strip, who was turned away (grouped, then listed), what was refused and
 *   kept (with the one loud action, Resolve), who holds the keys, what the doors are set to (read as
 *   sentences with a door to change them), the node's classification (security-tab.classification.js,
 *   which reads its own endpoints), and the paste for the operator's own AI.
 * @structure SecurityTab({ switchPage }) — load · alertLine · RightNow · Strip · the sections from
 *   security-tab.refusals.js, security-tab.sections.js and security-tab.classification.js · the
 *   actions (resolve, delete, payload)
 * @version-history
 *   2026-12-24 -- The status sentence says when the account named for the apps left to the operator is not
 *     used (now.custody_account; security review, item 45.2).
 *   2026-12-24 -- The status sentence counts the settings in use outside their allowed range
 *     (now.settings_out_of_range; security review, item 45.3; Jouni, 2026-12-24).
 *   2026-12-23 -- The status sentence says when agents' tool permissions are not enforced
 *     (now.tool_permissions; security review portion 50, F-68dce62546).
 *   2026-12-23 -- The status sentence and the log line say when no refusal is written, because the log's
 *     path names another file (now.log.not_written; security review portion 50, F-9ba4f4fe37).
 *   2026-12-23 -- The status sentence names x402 payments on a test network of a public node
 *     (now.x402_test_network; security review portion 49).
 *   2026-12-21 -- The rate-limit and scope rows read the last seven days with today's count and the
 *     daily mean (counterText); they read a lifetime total labelled "since restart".
 *   2026-12-19 -- The event targets and the operator alerts after the usage watch (security-tab.event-targets.js).
 *   2026-12-17 -- The usage watch after the incidents (security-tab.usage-watch.js): what it found, one
 *     finding with its evidence and decisions, a network's or caller's timeline.
 *   2026-12-05 -- An entry's "rebuild" (a workspace that lost its settings with a deleted account)
 *     deletes nothing, so its confirmation is not a warning.
 *   2026-12-05 -- The section on outside MCP servers after the security classes (security-tab.mcp-gateway.js):
 *     the three settings, the server's own list, the stopped calls, the newest calls and their digests.
 *   2026-12-03 -- The post-quantum section after the settings (security-tab.pq.js): the node's TLS edge,
 *     its signing keys, its own tokens and its pinned peers, from the overview's post_quantum block.
 *   2026-10-28 -- The incidents section gets the app host, so an address of the subdomain incident names
 *     both of its full addresses.
 *   2026-10-28 -- The confirmation of "App only" is not a warning: it removes nothing (Jouni, 2026-10-28).
 *   2026-10-26 -- decideEntry asks with the entry kind's own confirmation (entries.confirm.<kind>) when it
 *     has one, so a capability's 'clear' says it makes the capability private (secaudit2026oct22).
 *   2026-10-25 -- decideEntry: a record an incident names is cleared or deleted after a confirmation
 *     that names it, or kept with one press (secaudit2026oct22).
 *   2026-10-24 — The security classes (TL and NATO packs) after the classification section
 *     (security-tab.packs.js, plan doc-mvlftkh9zmc9 C7.5).
 *   2026-10-18 — An offered limit on who may see classified content is decided from its incident's
 *     row, Apply or Keep as it is, through the same resolve endpoint and { name, resolution } a held
 *     name uses (plan doc-mvdipuyqraas, L5.1).
 *   2026-10-16 — The status sentence names the other test-only settings in force on a public node
 *     (now.test_switches; QA audit D8-01).
 *   v3.4.2 — 2026-10-13 — The status sentence starts with AIMEAT_TEST_MONEY_HANDLER only on a public
 *     node, where it is in force and any buyer can complete a money checkout without paying; a
 *     loopback test node gets no line (ruling decision-testiraha-toimii-julkisella-nodella-kun-operaattori-kytkee-s).
 *   v3.4.1 — 2026-10-11 — The status sentence starts with AIMEAT_TEST_MONEY_HANDLER when it is set:
 *     refused on a node others reach, or in force on a loopback test node.
 *   v3.4.0 — 2026-09-29 — The node's classification has a section before "Ask your AI" (TARGET-082
 *     V5): the switch, the node policy, a waiting proposal, the labels and rules, the audit log.
 *   v3.3.0 — 2026-09-26 — The question before a decision is made of one part per kind of row the name
 *     holds (its rows, its cortexes and ecosystem apps, its app grants and access tokens).
 *   v3.2.0 — 2026-09-26 — The records the update at start left have a section of their own while
 *     such an incident exists, before "Refused and kept", and the open figure of the strip leads there
 *     while one is open; the sections after 02 are numbered as they come. The question before a
 *     decision says what it does to the cortexes and ecosystem apps the name holds.
 *   v3.1.0 — 2026-09-26 — The decision on one name of the incident the update at start opens: asked
 *     first, then POST .../incidents/:id/resolve with { name, resolution }.
 *   v3.0.0 — 2026-09-27 — Library components only: the status is the Verdict with the Readings beside
 *     it, the strip the FigureStrip whose figures are doors (the open incidents in coral), the two
 *     account sections side by side in Columns. The page writes no class, and its own sheet
 *     (admin-security.css) is gone.
 *   v2.1.0 — 2026-09-13 — Compose existing section headings from shared poster B1.
 *  - 2026-09-08: implement the A1-A6 audit reliability and sampling corrections.
 *   v2.0.0 — 2026-09-05 — The poster face and the one read; the Statistics tab's three security
 *     counters become rows here with a sentence each; the emoji heading and the party-popper empty
 *     state go; every admin tab re-reads on a live update, this one included.
 *   v1.1.0 — 2026-08-17 — Refusal-log section: the tail of the auth refusal log as a table
 *     (who was turned away, at which door, from where, with what), plus top-doors/top-IPs
 *     summaries computed from the same rows.
 *   v1.0.0 — 2026-06-09 — Initial: incident list + resolve / delete / download-quarantine.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t, tOr } from '/js/i18n.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { num, fmtUp, Badge, Spinner, useToast, Toast } from './shared.js';
import { useConfirm } from '/components/Modal.js';
import { getSecurityOverview, resolveSecurityIncident, deleteSecurityIncident, resolveHeldName } from '/js/services/admin.js';
import { authHeaders } from '/js/services/auth.js';
import { RefusalsSection, ipText } from './security-tab.refusals.js';
import { HeldSection, IncidentsSection, AccountsSection, SettingsSection, AskAiSection, isHeldIncident, entryLine } from './security-tab.sections.js';
import { ClassificationSection } from './security-tab.classification.js';
import { PacksSection } from './security-tab.packs.js';
import { PostQuantumSection } from './security-tab.pq.js';
import { McpGatewaySection } from './security-tab.mcp-gateway.js';
import { AgentStopSection } from './security-tab.agent-stop.js';
import { UsageWatchSection } from './security-tab.usage-watch.js';
import { EventTargetsSection } from './security-tab.event-targets.js';
import { Section } from '/components/Section.js';
import { Verdict, Readings } from '/components/Readings.js';
import { FigureStrip } from '/components/FigureStrip.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Columns } from '/components/Layout.js';

const html = htm.bind(h);
const S = (key, params) => t('admin.security.' + key, params);

/** Why the account the setting names does not hold the apps left to the operator, and which one does. */
const custodyLine = (c) => S('now.custody.' + c.reason, { named: c.named }) + ' '
  + (c.in_use ? S('now.custody.inUse', { name: c.in_use }) : S('now.custody.none'));

/** The sentence beside the status word: what needs a person, or that nothing does. */
export function alertLine(ov) {
  const parts = [];
  // A test-only setting that moves no real money comes first: it is the one thing here that is never right on a live node.
  // Only on a public node: on a loopback test node (E2E, sandbox) the flag is ordinary and the server marks it healthy.
  const tm = ov.now.test_money_handler;
  if (tm?.zone === 'critical') parts.push(S('now.lineTestMoneyPublic'));
  // The other test-only settings in force on a public node, named (QA audit D8-01).
  const ts = ov.now.test_switches;
  if (ts?.zone === 'critical' && ts.active?.length) parts.push(S('now.lineTestSwitchesPublic', { names: ts.active.join(', ') }));
  // Payments in tokens without value: a warning, the payments go on.
  const net = ov.now.x402_test_network;
  if (net?.active) parts.push(S('now.lineX402TestNetwork', { network: net.network }));
  // A public node that logs agents' tool permissions and does not enforce them.
  if (ov.now.tool_permissions?.zone === 'watch') parts.push(S('now.lineToolPermissionsOff'));
  // A value from Consul or an earlier stored row that the Config page would refuse; the server runs on it.
  const range = ov.now.settings_out_of_range;
  if (range?.zone === 'watch') parts.push(S('now.lineOutOfRange', { n: num(range.items.filter(i => i.range_kind === 'limit').length) }));
  // The account the setting names cannot hold the apps left to the operator.
  const custody = ov.now.custody_account;
  if (custody?.reason) parts.push(custodyLine(custody));
  // The log is on and nothing is written: its path names a file that is not a refusal log.
  const log = ov.now.log;
  if (log?.not_written) parts.push(S('now.logFault.' + log.not_written, { path: log.path }));
  const open = ov.now.open_incidents.value;
  if (open === 1) parts.push(S('now.lineOpenOne'));
  else if (open > 1) parts.push(S('now.lineOpenMany', { n: num(open) }));
  const r = ov.refusals;
  if (r.walled_in_window > 0) {
    parts.push(r.walled_sources.length === 1
      ? S('now.lineWalledOne', { n: num(r.walled_in_window), source: ipText(r.walled_sources[0]) })
      : S('now.lineWalledMany', { n: num(r.walled_in_window), sources: num(r.walled_sources.length) }));
  }
  if (parts.length) return parts.join(' ');
  if (ov.now.status === 'unknown') return S('now.lineUnknown');
  return ov.now.status === 'watch' ? S('now.lineWatch') : S('now.lineQuiet');
}

/** Section 01: the status word, its sentence, the log line, and the five headline numbers as rows. */
function RightNow({ ov, switchPage }) {
  const n = ov.now;
  const row = (key, zone, value, last) => ({
    key,
    name: S('now.' + key),
    why: S('now.' + key + 'Why'),
    mark: html`<${Badge} type=${zone} label=${zone === 'unknown' ? S('now.word.unknown') : undefined} />`,
    value,
    last,
  });
  const meanText = n.refusals.mean_per_day != null
    ? S('now.refusalsMean', { mean: num(n.refusals.mean_per_day), hours: num(Math.round(n.refusals.readable_hours || 0)) })
    : S('now.refusalsNoMean');
  const topText = n.sources.top_source && n.sources.top_share != null
    ? S('now.sourcesTop', { share: Math.round(n.sources.top_share * 100), source: ipText(n.sources.top_source) })
    : '';
  // A seven-day counter (security-overview.ts counterWindow) with today and the daily mean beside it.
  const counterText = (c) => c.today != null
    ? `${num(c.value)} · ${S('now.counterToday', { today: num(c.today), mean: num(c.mean_per_day) })}`
    : num(c.value);
  const wordTone = n.status === 'open' ? 'danger' : n.status === 'watch' ? 'watch' : undefined;
  const logLine = (n.log.not_written ? S('now.logNotWritten') : n.log.enabled ? S('now.logOn', { mb: Math.round(n.log.max_bytes / 1048576) }) : S('now.logOff'))
    + (n.uptime_seconds != null ? ' · ' + S('now.restarted', { ago: fmtUp(n.uptime_seconds) }) : '');
  return html`
    <${Section} first id="adm-sec-01" num="01" title=${S('now.title')}
      doors=${html`<${Action} small soft onClick=${() => switchPage('metrics')}>${S('now.toMetrics')}<//>`}>
      <${Verdict} word=${S('now.word.' + n.status)} tone=${wordTone} line=${alertLine(ov)} stamp=${logLine}>
        <${Readings} rows=${[
          row('refusals', n.refusals.zone, `${num(n.refusals.value)} · ${meanText}`),
          row('sources', n.sources.zone, topText ? `${num(n.sources.value)} · ${topText}` : num(n.sources.value)),
          row('rateLimit', n.rate_limit_hits.zone, counterText(n.rate_limit_hits)),
          row('scope', n.scope_denials.zone, counterText(n.scope_denials)),
          row('open', n.open_incidents.zone, num(n.open_incidents.value), true),
        ]} />
      <//>
    <//>`;
}

/** The numeral strip: five figures, each a door to the section or the page that explains it. */
function Strip({ ov, switchPage }) {
  const n = ov.now, r = ov.refusals, a = ov.accounts, i = ov.incidents;
  const go = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const cell = (key, onClick, value, label, sub, hot) => ({ key, onClick, n: value, label, sub: sub || undefined, tone: hot ? 'notice' : undefined });
  // The open figure leads to the records to decide while one of those incidents is open.
  const openHeld = i.items.some(x => isHeldIncident(x) && x.status === 'open');
  return html`<${FigureStrip} wrap items=${[
    cell('refusals', () => go('adm-sec-02'), num(n.refusals.value), S('strip.refusals'),
      n.refusals.mean_per_day != null ? S('strip.refusalsSub', { mean: num(n.refusals.mean_per_day) }) : S('strip.refusalsSubNoMean')),
    cell('sources', () => go('adm-sec-02'), num(n.sources.value), S('strip.sources'), r.by_source[0] ? S('strip.sourcesSub', { n: num(r.by_source[0].count) }) : ''),
    cell('open', () => go(openHeld ? 'adm-sec-names' : 'adm-sec-03'), num(i.open), S('strip.open'), S('strip.openSub', { total: num(i.total), resolved: num(i.total - i.open) }), i.open > 0),
    cell('operators', () => switchPage('owners'), num(a.operators.length), S('strip.operators'),
      S('strip.operatorsSub', { total: num(a.owners_total), deactivated: num(a.deactivated.length) })),
    cell('twostep', () => switchPage('ghii'), num(a.two_step_on), S('strip.twoStep'),
      S('strip.twoStepSub', { total: num(a.owners_total), rest: num(Math.max(0, a.owners_total - a.two_step_on)) })),
  ]} />`;
}

export default function SecurityTab(props) {
  const { switchPage } = props;
  const [ov, setOv] = useState(null);
  const [failed, setFailed] = useState(false);
  const [toast, showErr, showOk, clearToast] = useToast();
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try {
      const r = await getSecurityOverview();
      if (r?.data?.now) { setOv(r.data); setFailed(false); } else setFailed(true);
    } catch (e) { setFailed(true); showErr((e && e.message) || t('common.error')); }
  // showErr is re-created each render; listing it would re-create load every render (loop).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['security', 'ghii', 'totp', 'config'], () => load()), [load]);

  const resolve = async (id) => {
    try { await resolveSecurityIncident(id); showOk(S('resolved')); load(); }
    catch (e) { showErr((e && e.message) || t('common.error')); }
  };
  const remove = (id) => confirm(
    S('deleteConfirm'),
    async () => { try { await deleteSecurityIncident(id); showOk(S('deleted')); load(); } catch (e) { showErr((e && e.message) || t('common.error')); } },
    { danger: true, title: S('title') },
  );
  // One name of the incident the update at start opened: whose its records are. Both decisions move,
  // keep or settle rows for good, so each asks first and says what it will do to what the name holds.
  const decide = (id, n, resolution) => confirm(
    confirmText(n, resolution),
    async () => { try { await resolveHeldName(id, n.name, resolution); showOk(S('incidents.held.decided')); load(); } catch (e) { showErr((e && e.message) || t('common.error')); } },
    { danger: resolution === 'previous', title: S('title') },
  );
  // One offered limit on who may see classified content: Apply puts it on the classification, Keep
  // leaves it without one. Either can be changed later in the policy, so it asks nothing first.
  const decideCap = async (id, c, resolution) => {
    try { await resolveHeldName(id, c.label, resolution); showOk(S('incidents.held.decided')); load(); }
    catch (e) { showErr((e && e.message) || t('common.error')); }
  };
  // One record an incident names to act on: its action clears or deletes for good, so it asks first
  // and names the record; Keep changes nothing and asks nothing.
  const decideEntry = (id, e, resolution) => {
    const run = async () => {
      try { await resolveHeldName(id, e.id, resolution); showOk(S('incidents.held.decided')); load(); }
      catch (err) { showErr((err && err.message) || t('common.error')); }
    };
    if (resolution === 'keep') return run();
    // A kind whose 'clear' is not "remove from the shared anonymous agent" says what its own does.
    const general = S(resolution === 'clear' ? 'incidents.entries.confirmClear' : 'incidents.entries.confirmDelete', { line: entryLine(e) });
    // Serving an address only at its app address removes nothing, so its confirmation is not a warning.
    return confirm(tOr('admin.security.incidents.entries.confirm.' + e.kind, general, { line: entryLine(e) }), run, { danger: resolution !== 'app_only' && resolution !== 'rebuild', title: S('title') });
  };
  const downloadQuarantine = async (id) => {
    try {
      const res = await fetch(`/v1/admin/security/incidents/${encodeURIComponent(id)}/quarantine`, { headers: authHeaders() });
      if (!res.ok) throw new Error(t('common.error'));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = `quarantine-${id}.zip`;
      document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
    } catch (e) { showErr((e && e.message) || t('common.error')); }
  };

  if (!ov) {
    return html`
      ${toast && html`<${Toast} ...${toast} onDismiss=${clearToast} />`}
      ${failed ? html`<${Note} kind="quiet">${S('loadFailed')}<//>` : html`<${Spinner} />`}`;
  }

  // Sections 01 and 02 always stand first; the rest are numbered as they come, since the records the
  // update at start left have a section only while such an incident exists.
  let counter = 2;
  const n = () => String(++counter).padStart(2, '0');
  const held = ov.incidents.items.filter(isHeldIncident);
  const refused = ov.incidents.items.filter(i => !isHeldIncident(i));
  return html`
    <${ConfirmUI} />${toast && html`<${Toast} ...${toast} onDismiss=${clearToast} />`}
    <${Note} kind="lead">${S('intro')}<//>
    <${RightNow} ov=${ov} switchPage=${switchPage} />
    <${Strip} ov=${ov} switchPage=${switchPage} />
    <${RefusalsSection} ov=${ov} switchPage=${switchPage} onError=${showErr} />
    ${held.length ? html`<${HeldSection} items=${held} number=${n()} onResolve=${resolve} onDelete=${remove} onDecide=${decide} switchPage=${switchPage} />` : null}
    <${IncidentsSection} items=${refused} number=${n()} appHost=${ov.apps?.app_origin?.enabled ? ov.apps.app_origin.host : null} onResolve=${resolve} onDelete=${remove} onPayload=${downloadQuarantine} onDecideCap=${decideCap} onDecideEntry=${decideEntry} />
    <${UsageWatchSection} number=${n()} confirm=${confirm} onOk=${showOk} onError=${showErr} />
    <${EventTargetsSection} number=${n()} confirm=${confirm} switchPage=${switchPage} />
    <${Columns}>
      <${AccountsSection} ov=${ov} number=${n()} switchPage=${switchPage} />
      <${SettingsSection} ov=${ov} number=${n()} switchPage=${switchPage} />
    <//>
    ${ov.post_quantum ? html`<${PostQuantumSection} ov=${ov} number=${n()} switchPage=${switchPage} />` : null}
    <${ClassificationSection} number=${n()} switchPage=${switchPage} confirm=${confirm} onOk=${showOk} onError=${showErr} />
    <${PacksSection} number=${n()} onOk=${showOk} onError=${showErr} />
    <${McpGatewaySection} number=${n()} switchPage=${switchPage} confirm=${confirm} onOk=${showOk} onError=${showErr} />
    <${AgentStopSection} number=${n()} confirm=${confirm} onOk=${showOk} onError=${showErr} switchPage=${switchPage} />
    <${AskAiSection} number=${n()} />`;
}

/**
 * The question before a decision on one held name, from the kinds of row it holds: what moves to the
 * holder or stays with them, or what is settled as a deleted account's and deleted.
 */
function confirmText(n, resolution) {
  const rows = (n.actions || 0) + (n.work || 0) + (n.own_lines || 0) + (n.naming_lines || 0) > 0;
  const installs = (n.cortexes || 0) + (n.ecosystem_apps || 0) > 0;
  const credentials = (n.app_grants || 0) + (n.access_tokens || 0) > 0;
  const ghii = n.holder_ghii || n.name;
  const held = (key) => S('incidents.held.' + key, { name: n.name, ghii });
  if (resolution === 'holder') {
    return [
      held(rows ? 'confirmHolder' : 'confirmHolderKeep'),
      installs ? held('confirmHolderInstalls') : '',
      credentials ? held('confirmHolderCredentials') : '',
    ].filter(Boolean).join(' ');
  }
  return [
    held(rows ? 'confirmPrevious' : 'confirmPreviousDelete'),
    installs ? held('confirmPreviousInstalls') : '',
    credentials ? held('confirmPreviousCredentials') : '',
    held('cannotUndo'),
  ].filter(Boolean).join(' ');
}
