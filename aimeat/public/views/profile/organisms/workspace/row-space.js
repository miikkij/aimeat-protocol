/**
 * @file public/views/profile/organisms/workspace/row-space.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A row space's page in an organism workspace: its rows, newest first, one page at a
 *   time with "Show more" (GET /v1/organisms/:id/workspace/rows/:space with `limit` and `cursor`), and
 *   how many it holds (…/rows/:space/stats). Each row is one line: when it happened, who added it, and
 *   a one-line summary of its body (its name through recordName and up to three short fields); a
 *   press opens its fields as Facts. A workflow run's row (its body has run_id and workflow) says its
 *   title, its status and how many steps produced, and opens the run on the Workflows page. On a live
 *   update the page reads only the rows changed since the newest change it holds (`changed_since`),
 *   so the pages already shown stay; a space that lost rows is read again from the start.
 * @structure RowSpace (component) · summaryOf · factRows · factValue (internal)
 * @usage html`<${RowSpace} orgId=${orgId} wsId=${wsId} ot=${ot} wsT=${wsT} />`
 * @version-history
 *   v1.1.0 -- 2026-12-14 -- A space that names apps says under the rows that every member who uses one of
 *     them reads all its rows through it (security review portion 7, decision 2).
 *   v1.0.0 -- 2026-12-05 -- Initial: a row space showed only a note that the page does not list its rows.
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
import { tOr, tn, localText } from '/js/i18n.js';
import * as orgService from '/js/services/organisms.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { List, Row, Name, When, Who, Doors, More, RowOpen } from '/components/List.js';
import { Facts } from '/components/Facts.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { relTime } from '/views/profile/organisms/helpers.js';
import { recordName, shortActor, workflowsHref, followInPlace } from './helpers.js';

const html = htm.bind(h);

/** Rows read per page, and the most a live update reads of changed rows before it starts over. */
const PAGE = 25;
const CHANGED_MAX = 100;
/** A nested object or list this small shows its first level under its count. */
const SMALL = 8;
/** A string this long or shorter is a short field the summary line may carry. */
const SHORT = 40;
/** The fields a row's name is read from (recordName). */
const NAME_KEYS = ['title', 'name', 'label', 'subject'];

const isScalar = (v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
/** { fi_FI: '…', en_US: '…' }: a value in several languages, shown in the page's language. */
const isLocalized = (v) => isObject(v) && Object.keys(v).length > 0
  && Object.entries(v).every(([k, x]) => /^[a-z]{2}([_-][a-zA-Z]{2})?$/.test(k) && typeof x === 'string');
const shown = (k, v) => !k.startsWith('_') && v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
const isRunRow = (body) => isObject(body) && !!body.run_id && !!body.workflow;
const timeOf = (r) => String(r.updatedAt || r.createdAt || r.occurredAt || '');
const newestFirst = (a, b) => String(b.occurredAt || '').localeCompare(String(a.occurredAt || '')) || String(b.rowId).localeCompare(String(a.rowId));

/** A count in words; the English words when the locale has no such key yet. */
function countWords(key, n, one, other) {
  const s = tn(key, n);
  return s === key ? (n === 1 ? one : other).replace('{n}', String(n)) : s;
}

/** A run's states and the locale words for them (the same table as views/profile/workflows/frame.js RUN_WORDS). */
const RUN_STATE_WORDS = { done: 'run.done', partial: 'run.partial', 'waiting-step': 'run.waiting', running: 'run.running', cancelled: 'run.cancelled', red: 'run.red', stopped: 'run.stopped', refused: 'run.refused' };

/** The field's name: the manifest's label for it, else the field's own name. */
const labelOf = (wsT, ns, k) => (wsT && wsT(`${ns}.${k}`)) || k;

/**
 * The row's body as one line: its name (title, name, label or subject) and up to three short scalar
 * fields as "name value". A workflow run's row: its title, its status and "4/5 steps produced".
 */
export function summaryOf(body, wsT, ns) {
  if (isScalar(body)) return String(body);
  if (!isObject(body)) return '';
  if (isRunRow(body)) {
    return [
      recordName(body, undefined, ['title']) || String(body.workflow),
      // The run's state in the words the Workflows page uses for it, never the engine's own token.
      body.status ? tOr('profile.workflows.cover.' + (RUN_STATE_WORDS[body.status] || 'run.unknown'), String(body.status)) : '',
      Number.isFinite(body.total) ? tOr('organisms.ws.rows.produced', '{n}/{total} steps produced', { n: body.produced ?? 0, total: body.total }) : '',
    ].filter(Boolean).join(' · ');
  }
  const named = NAME_KEYS.some(k => body[k] !== undefined && body[k] !== null);
  const name = named ? recordName(body, undefined, NAME_KEYS) : '';
  const fields = Object.entries(body)
    .filter(([k, v]) => !NAME_KEYS.includes(k) && shown(k, v)
      && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= SHORT && !/\n/.test(v))))
    .slice(0, 3)
    .map(([k, v]) => `${labelOf(wsT, ns, k)} ${String(v)}`);
  return [name, ...fields].filter(Boolean).join(' · ');
}

/** One value of an opened row: a scalar as it is, a list of scalars joined, a nested thing by its count. */
function factValue(v, wsT, ns, depth) {
  if (isScalar(v)) return String(v);
  if (isLocalized(v)) return localText(v);
  if (Array.isArray(v)) {
    if (v.every(isScalar)) return v.join(', ');
    const words = countWords('organisms.ws.rows.items', v.length, '{n} item', '{n} items');
    if (depth > 0 || v.length > SMALL) return words;
    return html`${words}<${Facts} rows=${v.map((it, i) => ({
      key: String(i), k: String(i + 1),
      v: isObject(it) ? (summaryOf(it, wsT, ns) || countWords('organisms.ws.rows.fields', Object.keys(it).length, '{n} field', '{n} fields')) : factValue(it, wsT, ns, depth + 1),
    }))} />`;
  }
  if (isObject(v)) {
    const keys = Object.keys(v);
    const words = countWords('organisms.ws.rows.fields', keys.length, '{n} field', '{n} fields');
    if (depth > 0 || keys.length > SMALL) return words;
    return html`${words}<${Facts} rows=${factRows(v, wsT, ns, depth + 1)} />`;
  }
  return '';
}

/** Every field of a row's body as a Facts row. */
function factRows(obj, wsT, ns, depth = 0) {
  return Object.entries(obj).filter(([k, v]) => shown(k, v))
    .map(([k, v]) => ({ key: k, k: labelOf(wsT, ns, k), v: factValue(v, wsT, ns, depth) }));
}

/**
 * The rows of one row space. `ot` is the space as the manifest declares it; `wsT` the manifest's
 * own words, for the fields' labels.
 */
/** The apps the organism named on this row space (`owner/filename`), as the server normalises them (services/workspace-rows/row-space.ts). */
function appsOf(ot) {
  return Array.isArray(ot.apps) ? ot.apps.filter((a) => typeof a === 'string' && a.includes('/')).map((a) => a.trim().toLowerCase()) : [];
}

export function RowSpace({ orgId, wsId, ot, wsT }) {
  const [rows, setRows] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [stats, setStats] = useState(null);
  const [phase, setPhase] = useState('loading');   // 'loading' | 'ready' | 'error'
  const [why, setWhy] = useState('');
  const [busyMore, setBusyMore] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  // What the live update reads against, kept beside the state so the event handler sees it now.
  const held = useRef({ rows: [], cursor: null, count: null, mark: '' });
  const space = ot.name;
  const ns = ot.namespace;

  const keep = (list, next) => {
    const mark = list.reduce((m, r) => (timeOf(r) > m ? timeOf(r) : m), '');
    held.current = { ...held.current, rows: list, cursor: next, mark };
    setWhy('');
    setRows(list);
    setCursor(next);
  };

  useEffect(() => {
    let alive = true;
    const readStats = async () => {
      const s = await orgService.getWorkspaceRowStats(orgId, wsId, space);
      if (alive && s) { held.current.count = s.rows; setStats(s); }
      return s;
    };
    const readFirst = async () => {
      try {
        const page = await orgService.listWorkspaceRows(orgId, wsId, space, { limit: PAGE });
        if (!alive) return;
        keep(page.rows, page.cursor);
        setPhase('ready');
      } catch (e) {
        if (!alive) return;
        setWhy((e && e.message) || '');
        setPhase('error');
      }
    };
    // A live update: the rows changed since the newest change this page holds, merged in place.
    // A space that now holds fewer rows (a delete, retention) is read again from its first page.
    const refresh = async () => {
      const before = held.current.count;
      const s = await readStats();
      if (!alive) return;
      const h0 = held.current;
      if (!h0.mark || (s && before !== null && s.rows < before)) { await readFirst(); return; }
      try {
        const page = await orgService.listWorkspaceRows(orgId, wsId, space, { limit: CHANGED_MAX, changedSince: h0.mark });
        if (!alive || !page.rows.length) return;
        if (page.cursor) { await readFirst(); return; }
        const h1 = held.current;
        const byId = new Map(h1.rows.map(r => [r.rowId, r]));
        const oldest = h1.rows.length ? h1.rows[h1.rows.length - 1].occurredAt : '';
        for (const r of page.rows) {
          // A changed row this page shows is replaced; a new one joins when it falls inside the pages
          // shown (all of the space is shown, or it is not older than the oldest row shown).
          if (byId.has(r.rowId) || !h1.cursor || String(r.occurredAt) >= String(oldest)) byId.set(r.rowId, r);
        }
        keep([...byId.values()].sort(newestFirst), h1.cursor);
      } catch (e) { setWhy((e && e.message) || ''); }
    };
    setPhase('loading');
    readStats();
    readFirst();
    const off = onLiveUpdate(['organisms'], refresh);
    return () => { alive = false; off(); };
  }, [orgId, wsId, space]);

  const loadMore = async () => {
    if (!held.current.cursor || busyMore) return;
    setBusyMore(true);
    try {
      const page = await orgService.listWorkspaceRows(orgId, wsId, space, { limit: PAGE, cursor: held.current.cursor });
      const seen = new Set(held.current.rows.map(r => r.rowId));
      keep([...held.current.rows, ...page.rows.filter(r => !seen.has(r.rowId))], page.cursor);
    } catch (e) {
      setWhy((e && e.message) || '');
    } finally { setBusyMore(false); }
  };

  const toggle = (id) => setOpen(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  if (phase === 'loading') return html`<${Note} kind="loading" />`;
  if (phase === 'error') {
    return html`<${Note} kind="quiet" role="alert">${tOr('organisms.ws.rows.readFailed', 'The rows could not be read: {why}', { why: why || '-' })}<//>`;
  }

  const total = stats ? stats.rows : null;
  return html`
    <${List} cols="when-who-name-doors" keepCols
      empty=${tOr('organisms.ws.rows.none', 'No rows yet. Members, their AIs and workflows add rows here, and each row is kept as it was written.')}>
      ${rows.map(r => {
        const isOpen = open.has(r.rowId);
        const body = r.body;
        const runHref = isRunRow(body) ? workflowsHref(orgId, wsId, String(body.workflow), String(body.run_id)) : null;
        return html`
          <${Row} key=${r.rowId} open=${isOpen} onToggle=${() => toggle(r.rowId)}
            panel=${isObject(body) ? html`<${Facts} wide rows=${factRows(body, wsT, ns)} />` : html`<${Note} kind="quiet">${summaryOf(body, wsT, ns) || r.rowId}<//>`}>
            <${When}>${r.occurredAt ? relTime(r.occurredAt) : ''}<//>
            <${Who}>${shortActor(r.createdBy)}<//>
            <${Name} clip>${summaryOf(body, wsT, ns) || r.rowId}<//>
            <${Doors}>
              ${runHref ? html`<${Action} small row href=${runHref}
                onClick=${(e) => { e.stopPropagation(); followInPlace(runHref)(e); }}>${tOr('organisms.ws.rows.openRun', 'Open the run')}<//>` : null}
              <${RowOpen} open=${isOpen} />
            <//>
          <//>`;
      })}
    <//>
    ${rows.length ? html`<${More} label=${tOr('organisms.ws.rows.more', 'Show more')} onMore=${cursor ? loadMore : undefined} disabled=${busyMore}
      note=${total !== null ? tOr('organisms.ws.rows.shown', '{n} of {total} shown', { n: rows.length, total }) : ''} />` : null}
    ${why && phase === 'ready' ? html`<${Note} kind="quiet" role="alert">${tOr('organisms.ws.rows.readFailed', 'The rows could not be read: {why}', { why })}<//>` : null}
    <${Hint}>${tOr('organisms.ws.rows.hint', 'Rows are added to the end of the space. Your AI reads and filters them with the row tools.')}<//>
    ${appsOf(ot).length ? html`<${Hint}>${tOr('organisms.ws.rows.appsReadAll', 'Apps named on this space: {apps}. Every member who uses one of these apps reads all rows of this space through it, also without access to this workspace.', { apps: appsOf(ot).join(', ') })}<//>` : null}`;
}
