/**
 * @file views/profile/data-wallet/approvals-export.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The approvals export as three pages show it: the Data wallet (a person's own), an
 *   organism's home (its owner or an admin) and the admin Compliance page (the whole server). One
 *   hook that reads and acts, and the parts that draw the state, so the three sections say the same
 *   thing in the same words.
 *
 *   ONE READ. GET <base> answers the current export (or none), the earlier exports with the id of
 *   each one's signed checksum, and the limits (routes/owners/approvals-export.ts). The bases:
 *   /v1/owners/<name>/approvals-export, /v1/organisms/<id>/approvals-export and
 *   /v1/admin/compliance/approvals-export.
 *
 *   NO TIMER. The server says an export changed on the `owner-export` live domain (queued, running,
 *   ready, removed), and the hook reads again then.
 *
 *   WHAT THE STATE SHOWS. Waiting: its place in the queue. Running: that the server writes it. Ready:
 *   the rows in all and per source, the time the rows span, what the row limit cut and the action
 *   that asks for the older rows, the download (a signed link, to the signed-in person only), the
 *   SHA-256 checksum the server signed and the address where anyone checks that signature. Ended:
 *   how it ended.
 * @structure useApprovalsExport · ApprovalsExportState · EarlierExports · ax
 * @usage const apx = useApprovalsExport({ base, confirm, toast });  html`<${ApprovalsExportState} apx=${apx} />`
 * @version-history
 *   v1.1.0 — 2026-12-23 — A ready export says from which time its workflow answers are complete (workflow_answers_from).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 19: the approvals export's pages).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { api, apiGet } from '/js/api.js';
import { num, date, dateTime, fmtBytes } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { Action, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { Facts } from '/components/Facts.js';
import { Readings } from '/components/Readings.js';
import { Mark } from '/components/Mark.js';
import { Row as Line } from '/components/Layout.js';

/** The words the three pages share. */
export const ax = (key, vars) => t('apx.' + key, vars);

/** The six files of an export, in the order the summary lists them. */
const SOURCES = ['ai-decision-reviews', 'organism-approvals', 'team-approvals', 'organism-decision-log', 'workflow-answers', 'action-trail'];
/** The files that can hold rows when the export is of one organism (services/approvals-export/internal/sources.ts). */
const ORGANISM_SOURCES = ['organism-approvals', 'team-approvals', 'organism-decision-log'];
const LOCALES = new Set(['en', 'fi', 'es']);

/**
 * The approvals export of one reach: what the server holds now, and the two acts.
 * @param {{ base: string, enabled?: boolean, confirm: Function, toast?: Function }} opts
 */
export function useApprovalsExport({ base, enabled = true, confirm, toast }) {
  const [plan, setPlan] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  const load = useCallback(async () => {
    if (!enabled || !base) return;
    try {
      const r = await apiGet(base);
      setPlan(r?.data || null);
      setFailed(!r?.data);
      const state = r?.data?.current?.state;
      // "It is in the queue" says nothing once the export moved on; the state says the rest.
      if (state !== 'queued' && state !== 'running') setMsg(null);
    } catch (e) { setFailed(true); swallowed('approvals-export: read', e); }
  }, [base, enabled]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['owner-export'], () => load()), [load]);

  const job = plan?.current || null;
  const run = async (body) => {
    setBusy(true);
    try {
      const lang = LOCALES.has(getLocale()) ? getLocale() : 'en';
      await api(base, { method: 'POST', body: JSON.stringify({ lang, ...body }) });
      setMsg({ text: ax('started') });
      await load();
    } catch (e) { setMsg({ text: refusalMessage(e, ax('failed')), error: true }); }
    setBusy(false);
  };
  /** Queue an export; `body` may hold from, to and organism_id. A ready one is replaced, so the person is asked first. */
  const start = (body = {}) => (job?.state === 'ready' ? confirm(ax('confirmReplace'), () => run(body), { danger: true }) : run(body));
  /** Stop a waiting or running export, or remove a ready one's file. */
  const cancel = () => {
    const ready = job?.state === 'ready';
    confirm(ready ? ax('confirmRemove') : ax('confirmCancel'), async () => {
      setBusy(true);
      try {
        await api(base + '/current', { method: 'DELETE' });
        await load();
        toast?.(ready ? ax('removed') : ax('cancelled'));
      } catch (e) { toast?.(refusalMessage(e, ax('failed')), true); }
      setBusy(false);
    }, { danger: true });
  };
  const live = !!job && (job.state === 'queued' || job.state === 'running');
  return { plan, job, live, earlier: plan?.earlier || [], limits: plan?.limits || {}, failed, busy, msg, start, cancel, reload: load };
}

/** A day in the reader's own form, or nothing. */
const day = (iso) => (iso ? date(iso) : '');

/** The span an export was asked for, in words. */
function spanWords(from, to) {
  // `to` is exclusive: the last moment inside the span is the one before it, so a span that ends at
  // the start of 1 January reads as ending on 31 December.
  const last = to ? day(new Date(Date.parse(to) - 1).toISOString()) : '';
  if (from && to) return ax('span.both', { from: day(from), to: last });
  if (from) return ax('span.from', { from: day(from) });
  if (to) return ax('span.to', { to: last });
  return ax('span.all');
}

/** The ready export: the rows, what was cut, the download, the checksum and where anyone checks it. */
function Ready({ apx }) {
  const job = apx.job;
  const files = job.files || [];
  const total = files.reduce((s, f) => s + (f.bytes || 0), 0);
  const by = job.by_source || {};
  // An export of one organism never holds a person's own rows, so those sources are not listed as zeros.
  const sources = job.organism_id ? ORGANISM_SOURCES : SOURCES;
  const rows = [
    ...sources.map((s) => ({ k: ax('source.' + s), v: num(by[s] || 0) })),
    job.oldest ? { k: ax('rowsFrom'), v: `${day(job.oldest)} – ${day(job.newest)}` } : null,
    { k: ax('asked'), v: spanWords(job.from, job.to) },
  ];
  const stopped = job.read_stopped || [];
  return html`
    <${Box}>
      <${Note} kind="lead">${job.rows ? ax('ready', { rows: num(job.rows), size: fmtBytes(total), until: day(job.expires_at) }) : ax('readyEmpty', { until: day(job.expires_at) })}<//>
      <${Actions}>
        ${files.map((f) => (f.url
          ? html`<${Action} key=${f.n} href=${f.url} download=${f.file} title=${f.file}>${ax('download', { size: fmtBytes(f.bytes) })}<//>`
          : html`<span key=${f.n}>${ax('download', { size: fmtBytes(f.bytes) })}</span>`))}
      <//>
      <${Note} kind="hint">${ax('linkHint')}<//>
      ${job.limit_reached ? html`
        <${Note} kind="state" tone="attention"><b>${ax('cutTitle')}</b> ${ax('cut', { rows: num(job.rows), oldest: day(job.oldest), max: num(job.max_rows) })}<//>
        <${Actions}>
          <${Action} small disabled=${apx.busy} onClick=${() => apx.start({ ...(job.next?.from ? { from: job.next.from } : {}), to: job.next?.to, ...(job.reach === 'node' && job.organism_id ? { organism_id: job.organism_id } : {}) })}>${ax('older')}<//>
        <//>` : null}
      ${stopped.map((s) => html`<${Note} kind="hint" key=${s.source}>${ax('stopped', { source: ax('source.' + s.source), reached: day(s.reached) })}<//>`)}
      ${job.workflow_answers_from ? html`<${Note} kind="hint">${ax('answersFrom', { from: dateTime(job.workflow_answers_from) })}<//>` : null}
      <${Facts} wide rows=${[...rows,
        { k: ax('checksum'), v: job.checksum?.sha256 || '', mono: true, sub: ax('checksumSub') },
        // The address is long: it stands as text that wraps, and the action under it opens it.
        { k: ax('verify'), v: job.checksum?.verify_url || '', mono: true, sub: ax('verifySub'),
          actions: html`<${Action} small href=${job.checksum?.verify_url} target="_blank" rel="noopener">${ax('verifyOpen')}<//>` },
      ]} />
      <${Actions}>
        <${Action} small soft disabled=${apx.busy} onClick=${() => apx.cancel()}>${ax('remove')}<//>
      <//>
    <//>`;
}

/** The export now: waiting, being written, ready, or how it ended. Nothing when there is none. */
export function ApprovalsExportState({ apx }) {
  const job = apx.job;
  if (!job) return null;
  if (job.state === 'queued' || job.state === 'running') {
    return html`
      <${Box}>
        <${Line} gap="large" wrap>
          <span>${job.state === 'queued' ? ax('queued', { place: job.place_in_queue || 1 }) : ax('running')}</span>
          <${Action} small soft disabled=${apx.busy} onClick=${() => apx.cancel()}>${ax('cancel')}<//>
        <//>
      <//>`;
  }
  if (job.state === 'ready') return html`<${Ready} apx=${apx} />`;
  const ended = job.state === 'failed' ? ax('ended.failed', { reason: job.error || '' })
    : job.state === 'expired' ? ax('ended.expired') : ax('ended.cancelled');
  return html`<${Note} kind=${job.state === 'failed' ? 'message' : 'quiet'} error=${job.state === 'failed'}>${ended}<//>`;
}

/**
 * The exports made here before, newest first: when, what was asked, how many rows, and the address
 * that checks each one's signed checksum. The file is gone after its days; the signed record stays.
 * @param {{ apx: any, placeName?: (id: string) => string, empty?: any }} props
 */
export function EarlierExports({ apx, placeName, empty }) {
  const list = apx.earlier || [];
  if (!list.length) return html`<${Note} kind="quiet">${empty || ax('earlierNone')}<//>`;
  const current = apx.job?.state === 'ready' ? apx.job.id : '';
  return html`
    <${Note} kind="hint">${ax('earlierNote', { days: apx.limits?.keep_days || 7 })}<//>
    <${Readings} rows=${list.map((p, i) => ({
      key: p.id,
      name: html`${dateTime(p.made_at)} ${p.id === current ? html`<${Mark} tone="dim">${ax('earlierHere')}<//>` : null} ${p.cut ? html`<${Mark} tone="dim">${ax('earlierCut')}<//>` : null}`,
      why: [ax('earlierRows', { rows: num(p.rows) }), spanWords(p.from, p.to), p.organism && placeName ? placeName(p.organism) : ''].filter(Boolean).join(' · '),
      end: html`<${Action} small soft href=${p.verify_url} target="_blank" rel="noopener">${ax('earlierCheck')}<//>`,
      last: i === list.length - 1,
    }))} />`;
}
