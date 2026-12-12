/**
 * @file public/views/appcat/sections/feedback.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The detail section "Feedback": what people told the app's author, and its handling.
 *   The owner sets the channel here (off, on with the mark, or on without it), and the owner and the
 *   builders read every item, answer it, set its status and raise it into the app's wish list. Each
 *   change also goes to the person who gave the feedback, in their Messages thread with the owner;
 *   the node does that, this section only asks (Jouni, 2026-12-12).
 *
 *   ONE SOURCE. GET /v1/apps/<owner>/<file>/feedback answers the items and the switch;
 *   PATCH .../feedback/<id> handles one, POST .../feedback/<id>/roadmap raises it, and the switch is
 *   PATCH /v1/apps/<file> { marks: { feedback } }, the marks endpoint. The list is read again on the
 *   page's live event, so feedback that arrives while the section is open shows up.
 * @structure meta · FeedbackRow · default export FeedbackSection({ d })
 * @usage const mod = await import('./sections/feedback.js'); html`<${mod.default} d=${d} />`
 * @version-history
 *   v1.1.0 — 2026-12-13 — The items are a List (Row, Name, Doors, the handling form in the row's
 *     panel) in place of the afb- classes, so the theme draws them; the sheet is gone.
 *   v1.0.0 — 2026-12-12 — Initial (wish-sovelluksen-palautekanava-k-ytt-j-tai-agentti-antaa-palautet).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPatch, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { Note } from '/components/Note.js';
import { Choice } from '/components/Choice.js';
import { TextArea } from '/components/TextField.js';
import { Action, Actions } from '/components/Action.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Mark, Code } from '/components/Mark.js';
import { statusMark } from '/views/app-feedback.js';
import { x } from '/views/appcat/i18n.js';
import { patchApp, dateText, errorText, noticeKind } from '/views/appcat/sections/app-write.js';
import { buildCtx } from '/views/appcat/sections/build-ctx.js';

const html = htm.bind(h);

export const meta = { id: 'feedback', title: 'feedback.title', show: (d) => !!(d && d.app && (d.isOwn || d.isBuilder)) };

const MODES = ['off', 'on', 'hidden'];

/** The words for where an item stands. */
function statusWords(item) {
  if (item.status === 'fixed') return item.fix_pending ? x('feedback.status.fixPending') : x('feedback.status.fixed', { version: item.fixed_version ?? '' });
  return x(`feedback.status.${item.status}`);
}

/** One item: who gave it, what they said and saw, where it stands, and the build's moves. */
function FeedbackRow({ item, version, busy, onChange, onRaise }) {
  const [open, setOpen] = useState(false);
  const [reply, setReply] = useState('');
  const send = (body) => onChange(item, { ...body, ...(reply.trim() ? { reply: reply.trim() } : {}) }).then((ok) => { if (ok) { setReply(''); setOpen(false); } });
  const ctx = item.context || {};
  const seen = [
    ctx.version ? x('feedback.ctxVersion', { version: ctx.version }) : null,
    ctx.view ? x('feedback.ctxView', { view: ctx.view }) : null,
    ctx.lang ? x('feedback.ctxLang', { lang: ctx.lang }) : null,
    ctx.browser ? ctx.browser : null,
  ].filter(Boolean);
  const marks = [statusMark(item.status, statusWords(item)), item.stale ? html`<${Mark} tone="dim">${x('feedback.stale')}<//>` : null];
  const below = html`
    ${seen.length ? html`<${Note} kind="meta" mono>${seen.join(' · ')}<//>` : null}
    ${item.reply ? html`<${Note} kind="quiet"><b>${x('feedback.youSaid')}</b> ${item.reply}<//>` : null}
    ${item.roadmap_entry_id ? html`<${Note} kind="meta">${x('feedback.onWishList')}<//>` : null}`;
  const panel = html`
    <${TextArea} label=${x('feedback.replyLabel')} rows=${3} value=${reply} onInput=${setReply} maxLength=${2000} hint=${x('feedback.replyHint')} />
    <${Actions}>
      <${Action} small disabled=${busy} onClick=${() => send({ status: 'read' })}>${x('feedback.do.read')}<//>
      <${Action} small disabled=${busy} onClick=${() => send({ status: 'working' })}>${x('feedback.do.working')}<//>
      <${Action} small disabled=${busy} onClick=${() => send({ status: 'fixed' })}>${x('feedback.do.fixed', { version })}<//>
      <${Action} small disabled=${busy} onClick=${() => send({ status: 'fixed', version: 'next' })}>${x('feedback.do.fixedNext')}<//>
      <${Action} small disabled=${busy} onClick=${() => send({ status: 'declined' })}>${x('feedback.do.declined')}<//>
      <${Action} small disabled=${busy || !reply.trim()} onClick=${() => send({})}>${x('feedback.do.reply')}<//>
      <${Action} small onClick=${() => setOpen(false)}>${x('feedback.do.cancel')}<//>
    <//>`;
  return html`
    <${Row} open=${open} panel=${panel} below=${below}>
      <${Name} tag=${marks} desc=${item.text}
        meta=${`${item.by_account}${item.via_agent ? ` · ${x('feedback.viaAgent')}` : ''} · ${dateText(item.at)}`}>${x(`feedback.kind.${item.kind}`)}<//>
      <${Doors}>
        ${open ? null : html`<${Action} small onClick=${() => setOpen(true)}>${x('feedback.handle')}<//>`}
        ${item.roadmap_entry_id ? null : html`<${Action} small disabled=${busy} onClick=${() => onRaise(item)}>${x('feedback.raise')}<//>`}
        ${item.thread ? html`<${Action} small href=${item.thread}>${x('feedback.openThread')}<//>` : null}
      <//>
    <//>`;
}

export default function FeedbackSection({ d }) {
  const b = buildCtx(d);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState('open');
  const [busy, setBusy] = useState(false);
  const path = `${b.path}/feedback`;

  const load = () => {
    apiGet(path).then((r) => { setData((r && r.data) || null); setFailed(false); })
      .catch((err) => { swallowed('appcat feedback: read', err); setFailed(true); });
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by the app on purpose
  useEffect(() => { setData(null); load(); }, [d.ref]);
  useEffect(() => {
    // detail.domains is a Set (lib/live-updates.js relayLiveUpdates).
    const onLive = (e) => { const ds = e.detail?.domains; if (ds && !ds.has('app-feedback') && !ds.has('apps')) return; load(); };
    window.addEventListener('aimeat-live-update', onLive);
    return () => window.removeEventListener('aimeat-live-update', onLive);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  if (failed) return html`<${Note} kind="hint" chapter>${x('feedback.loadFailed')}<//>`;
  if (!data) return html`<${Note} kind="loading" />`;

  const setMode = async (mode) => {
    if (busy || mode === data.mode) return;
    setBusy(true);
    try {
      const a = await patchApp(d.filename, { marks: { feedback: mode } });
      const said = a.note || x('feedback.saved');
      d.notice(said, noticeKind(said));
      load();
      d.reload?.();
    } catch (err) {
      const said = errorText(err, x('feedback.saveFailed'));
      d.notice(said, noticeKind(said));
    }
    setBusy(false);
  };

  const change = async (item, body) => {
    setBusy(true);
    try {
      const r = await apiPatch(`${path}/${encodeURIComponent(item.id)}`, body);
      const said = (r && r.data && r.data.meaning) || x('feedback.saved');
      d.notice(said, noticeKind(said));
      load();
      return true;
    } catch (err) {
      // The refusal is shown, and the row stays open with what was typed, so it can be sent again.
      swallowed('appcat feedback: handle', err);
      const said = errorText(err, x('feedback.saveFailed'));
      d.notice(said, noticeKind(said));
      return false;
    } finally { setBusy(false); }
  };

  const raise = async (item) => {
    setBusy(true);
    try {
      const r = await apiPost(`${path}/${encodeURIComponent(item.id)}/roadmap`, {});
      const said = (r && r.data && r.data.meaning) || x('feedback.saved');
      d.notice(said, noticeKind(said));
      load();
      d.reload?.();
    } catch (err) {
      const said = errorText(err, x('feedback.saveFailed'));
      d.notice(said, noticeKind(said));
    }
    setBusy(false);
  };

  const items = (data.items || []).filter((i) => (filter === 'open' ? i.open : true));
  const c = data.counts || { total: 0, open: 0, new: 0, stale: 0 };

  return html`
    <${Note} kind="hint" chapter>${x('feedback.intro')}<//>
    ${d.isOwn ? html`
      <${Choice} label=${x('feedback.modeLabel')} value=${data.mode} onChange=${setMode} disabled=${busy}
        options=${MODES.map((m) => ({ value: m, label: x(`feedback.mode.${m}`) }))} />
      <${Note} kind="hint" chapter>${x(`feedback.mode.${data.mode}Says`)}<//>
      ${data.mode !== 'off' ? html`<${Note} kind="meta" mono>${x('feedback.pageAddress')} <${Code}>${data.feedback_page}<//><//>` : null}`
      : html`<${Note} kind="hint" chapter>${x(`feedback.mode.${data.mode}Says`)}<//>`}
    <${Note} kind="state" tone=${c.open ? 'attention' : undefined}>${x('feedback.counts', { open: c.open, total: c.total, stale: c.stale })}<//>
    ${c.total ? html`
      <${Choice} ariaLabel=${x('feedback.filterLabel')} tone="filter" value=${filter} onChange=${setFilter}
        options=${[['open', x('feedback.filterOpen')], ['all', x('feedback.filterAll')]]} />
      ${items.length
        ? html`<${List} cols="name-doors">${items.map((item) => html`<${FeedbackRow} key=${item.id} item=${item} version=${data.app_version} busy=${busy} onChange=${change} onRaise=${raise} />`)}<//>`
        : html`<${Note} kind="quiet" chapter>${x('feedback.noneOpen')}<//>`}`
      : html`<${Note} kind="quiet" chapter>${x('feedback.none')}<//>`}`;
}
