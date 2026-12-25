/**
 * @file public/views/profile/data-wallet/extensions.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data Wallet's list of the extensions that keep data about the person in the
 *   person's own memory or read the person's records and files. A row says what is allowed, how much
 *   the extension keeps, and how often it has read and when last. Opened, a row says each thing the
 *   extension asks for with its reason, and its latest reads. The ways of a row: the allow page
 *   (views/extension-allow.js), withdrawing the permission, and deleting what it keeps. Those two are
 *   separate choices: a withdrawal leaves the records, and the deletion names how many there are.
 *   What an earlier installation of the same extension kept is a row of its own, because the
 *   extension that is here now does not read it.
 *
 *   Read with GET /v1/extension-permissions, one extension's latest reads with
 *   GET /v1/extension-permissions/:extension. Read again on the change domains `consent` and `memory`,
 *   never on a timer. The reads are counted from the history the server keeps, so the words say so.
 * @structure useExtensionData({ federated, confirm, toast }) · extensionDataCount(ed) · secExtensionData(ctx, num)
 * @usage const extData = useExtensionData({ federated, confirm, toast }); … ${secExtensionData(ctx, '01.5')}
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-25).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { tn } from '/js/i18n.js';
import { date, dateTime, num, fmtBytes } from '/js/format.js';
import { apiGet, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Desc, When, Cell, Doors, Panel } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Facts } from '/components/Facts.js';
import { Label, Mark } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { areaWords } from '/views/extension-allow.js';
import { x } from './frame.js';

const html = htm.bind(h);
const e = (key, vars) => x('extData.' + key, vars);
const path = (name) => '/v1/extension-permissions/' + encodeURIComponent(name);
/** How many of an extension's latest reads the opened row shows. */
const READS_SHOWN = 10;

export function useExtensionData({ federated, confirm, toast }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState('');
  const [detail, setDetail] = useState(null);

  const loadDetail = useCallback(async (name) => {
    try {
      const r = await apiGet(path(name));
      setDetail(r?.data || null);
    } catch (err) { swallowed('data-wallet: extension detail', err); setDetail({ extension: name, failed: true }); }
  }, []);
  const load = useCallback(async () => {
    if (federated) return;
    try {
      const r = await apiGet('/v1/extension-permissions');
      setRows(r?.data?.extensions || []);
      setFailed(false);
    } catch (err) { swallowed('data-wallet: extension permissions', err); setFailed(true); }
    if (open) await loadDetail(open);
  }, [federated, open, loadDetail]);
  const ref = useRef(null);
  ref.current = load;
  useEffect(() => { ref.current(); }, [federated]);
  useEffect(() => onLiveUpdate(['consent', 'memory'], () => ref.current()), []);

  const toggle = (name) => {
    if (open === name) { setOpen(''); return; }
    setOpen(name); setDetail(null); loadDetail(name);
  };
  const act = async (work, said) => {
    setBusy(true);
    try { toast(said(await work())); } catch (err) { toast(refusalMessage(err, e('failed')), true); }
    await load();
    setBusy(false);
  };
  const withdraw = (r) => confirm(e('withdrawConfirm', { extension: r.extension }),
    () => act(() => apiDelete(path(r.extension)), () => e('withdrawn', { extension: r.extension })),
    { title: e('withdraw'), confirmLabel: e('withdraw') });
  const removeSpace = (r, s) => confirm(
    tn('dwpage.extData.removeConfirm', s.keys, { n: num(s.keys), size: fmtBytes(s.bytes), extension: r.extension, installer: s.installer || e('unknown') }),
    () => act(() => apiDelete(`${path(r.extension)}/space?part=${encodeURIComponent(s.part)}`),
      (res) => tn('dwpage.extData.removed', res?.data?.deleted || 0, { n: num(res?.data?.deleted || 0), extension: r.extension })),
    { danger: true, title: e('remove'), confirmLabel: e('remove') });

  return { rows, failed, busy, open, detail: detail?.extension === open ? detail : null, toggle, withdraw, removeSpace };
}

/** The section's count for the rail. */
export const extensionDataCount = (ed) => (ed?.rows ? String(ed.rows.length) : '');

const keptWords = (s) => tn('dwpage.extData.kept', s.keys, { n: num(s.keys), size: fmtBytes(s.bytes) });

/** What the person allows now, in one line. */
function permissionWords(r) {
  if (!r.installed) return e('gone');
  const on = r.areas.filter((a) => a.allowed).length;
  if (r.state === 'allowed') return e('stateAllowed');
  if (r.state === 'partial') return e('statePartial', { n: on, total: r.areas.length });
  return r.withdrawn_at ? e('stateWithdrawn', { date: date(r.withdrawn_at) }) : e('stateNone');
}

/** The opened row: what it asks for and why, and its latest reads. */
function panel(ed, r) {
  const d = ed.detail;
  const reads = d?.recent_reads || [];
  return html`
    <${Panel}>
      ${r.areas.length ? html`<${Facts} rows=${r.areas.map((a) => ({
        k: a.allowed ? e('allowed') : e('notAllowed'), v: areaWords(a), sub: a.allowed_purpose || a.purpose,
      }))} />` : null}
      <${Label} block>${e('latestReads')}<//>
      ${!d ? html`<${Note} kind="loading" />` : d.failed ? html`<${Note} kind="quiet">${e('loadFailed')}<//>` : html`
        <${List} cols="when-name-state" dense empty=${e('noReads')} rows=${reads.slice(0, READS_SHOWN)} render=${(it, i) => html`
          <${Row} key=${it.at + i}>
            <${When}>${dateTime(it.at)}<//>
            <${Desc} sub=${e('byAction', { action: it.action })}>${it.key.replace(/^storage:/, '')}<//>
            <${Cell}><${Mark} kind="status" tone=${it.allowed ? 'fine' : 'danger'}>${it.allowed ? e('readServed') : e('readRefused')}<//><//>
          <//>`} />`}
      <${Note}>${e('readsKept')}<//>
    <//>`;
}

function extensionRow(ed, r) {
  const open = ed.open === r.extension;
  const mine = r.spaces.find((s) => s.current);
  const kept = mine ? keptWords(mine) : e('keptNone');
  const reads = r.reads.count ? tn('dwpage.extData.reads', r.reads.count, { n: num(r.reads.count) }) : e('readsNone');
  const answer = r.installed && r.areas.length;
  return html`
    <${Row} key=${r.extension} open=${open} faded=${r.state === 'none'}>
      <${Name} onOpen=${() => ed.toggle(r.extension)} meta=${r.installer ? e('by', { installer: r.installer }) : undefined}
        tag=${r.waiting ? html`<${Mark} kind="status" tone="attention">${e('waiting')}<//>` : null}>${r.extension}<//>
      <${Desc} sub=${`${kept} · ${reads}`}>${permissionWords(r)}<//>
      <${When}>${r.reads.last_at ? e('lastRead', { date: date(r.reads.last_at) }) : ''}<//>
      <${Doors}>
        ${answer ? html`<${Action} small row href=${'/v1/extension-allow?extension=' + encodeURIComponent(r.extension)}>${r.state === 'none' ? e('answer') : e('change')}<//>` : null}
        ${r.state !== 'none' ? html`<${Action} small row disabled=${ed.busy} onClick=${() => ed.withdraw(r)}>${e('withdraw')}<//>` : null}
        ${mine ? html`<${Action} small row tone="danger" disabled=${ed.busy} onClick=${() => ed.removeSpace(r, mine)}>${e('remove')}<//>` : null}
      <//>
      ${open ? panel(ed, r) : null}
    <//>`;
}

/** What an installation that is not here any more kept: the person's records, which nothing reads now. */
function earlierRow(ed, r, s) {
  return html`
    <${Row} key=${r.extension + s.part} faded>
      <${Name} meta=${s.installer ? e('by', { installer: s.installer }) : undefined}>${r.extension}<//>
      <${Desc} sub=${keptWords(s)}>${e('earlier')}<//>
      <${When}>${e('updated', { date: date(s.updated_at) })}<//>
      <${Doors}><${Action} small row tone="danger" disabled=${ed.busy} onClick=${() => ed.removeSpace(r, s)}>${e('remove')}<//><//>
    <//>`;
}

export function secExtensionData(ctx, num2) {
  const ed = ctx.extData;
  const rows = ed.rows;
  return html`
    <${Section} id="dw-extensions" num=${num2} title=${e('title')} count=${rows ? tn('dwpage.extData.count', rows.length, { n: rows.length }) : ''}>
      <${Note} kind="lead">${e('lead')}<//>
      ${rows === null ? (ed.failed ? html`<${Note} kind="quiet">${e('loadFailed')}<//>` : html`<${Note} kind="loading" />`) : html`
        <${List} cols="name-desc-when-doors" head=${[e('colExtension'), e('colPermission'), e('colUsed'), '']}
          empty=${html`<${Note} kind="quiet"><b>${e('emptyTitle')}</b> ${e('emptyBody')}<//>`}>
          ${rows.flatMap((r) => [
            r.installed || r.state !== 'none' || !r.spaces.length ? extensionRow(ed, r) : null,
            ...r.spaces.filter((s) => !s.current).map((s) => earlierRow(ed, r, s)),
          ]).filter(Boolean)}
        <//>`}
    <//>`;
}
