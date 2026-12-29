/**
 * @file public/views/profile/memory-tab/deleted.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Memory page's Deleted page: the entries the person or one of their agents deleted
 *   and that can still be restored, newest first, each with a Restore button. A row opens to what the entry
 *   holds, so a person sees what they get back before they restore it. The list is the server's
 *   (GET /v1/memory/deleted?owner_scope=true), a page at a time, and it holds the person's own entries
 *   and their agents'. The system's own records (notices, meters) are left out until the person asks for
 *   them, because clearing the notifications fills the list with them.
 * @structure Content({ row }) · DeletedPage({ agents, systemSpaces, onRestore })
 * @usage html`<${DeletedPage} agents=${agents} systemSpaces=${[...SYSTEM_SPACES]} onRestore=${restoreDeleted} />`
 * @version-history
 *   v1.0.0 -- 2026-12-29 -- Initial, with the content of an entry in its opened row (Jouni, 2026-12-29).
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { date as fmtDate, num as fmtNum } from '/js/format.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { swallowed } from '/js/swallowed.js';
import { useLoadState, LoadFailed } from '/js/load-state.js';
import { listDeleted, readDeleted } from '/js/services/memory.js';
import { agentLabel } from '/js/services/agents.js';
import { currentGhii } from '/js/services/organisms.js';
import { List, Row, RowOpen, Name, Who, When, Doors, More, SearchLine } from '/components/List.js';
import { Action } from '/components/Action.js';
import { AudienceBadge } from '/components/AudienceBadge.js';
import { Note } from '/components/Note.js';
import { StoredValue } from '/components/StoredValue.js';
import { Tabs } from '/components/Tabs.js';
import { Space, Row as Line } from '/components/Layout.js';

const PAGE = 50;
const w = (key, vars) => t('profile.memory.bin.' + key, vars);

/** What a deleted entry holds, read when its row opens. */
function Content({ row }) {
  const [entry, setEntry] = useState(null);
  const [raw, setRaw] = useState(false);
  const load = useLoadState();
  async function read() {
    try {
      setEntry(await readDeleted(row.key, row.owner_gaii));
      load.ok();
    } catch (err) {
      swallowed('memory deleted entry', err);
      load.fail(err);
    }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { read(); }, []);
  if (load.failed) return html`<${LoadFailed} onRetry=${read} />`;
  return html`
    ${entry ? html`<${Line} gap="small" wrap align="center">
      <${AudienceBadge} value=${entry.visibility || 'private'} />
      <${Action} small soft onClick=${() => setRaw(r => !r)}>${t('profile.memory.cover.' + (raw ? 'showPretty' : 'showRaw'))}<//>
    <//>` : null}
    <${Space} above="small">
      <${StoredValue} value=${entry ? entry.value : undefined} name=${row.key} raw=${raw} loadingLabel=${t('profile.memory.loadingValue')} />
    <//>`;
}

export function DeletedPage({ agents, systemSpaces, onRestore }) {
  const [rows, setRows] = useState(null);
  const [info, setInfo] = useState({ total: 0, graceDays: 0 });
  const [scope, setScope] = useState('own');   // 'own' leaves the system's records out, 'all' shows them
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');        // the row being restored, or 'more'
  const [open, setOpen] = useState('');        // the row whose content is shown
  const load = useLoadState();
  const reads = useRef(0);

  /** Read `limit` rows from `offset`; an answer that a later read overtook is dropped. */
  async function read(offset, limit) {
    const mine = ++reads.current;
    try {
      const got = await listDeleted({ q: q.trim(), exclude: scope === 'own' ? systemSpaces : [], limit, offset });
      if (mine !== reads.current) return;
      setRows(prev => (offset ? [...(prev || []), ...got.items] : got.items));
      setInfo(got);
      load.ok();
    } catch (err) {
      swallowed('memory deleted', err);
      if (mine === reads.current) load.fail(err);
    }
  }
  const again = () => read(0, Math.max(PAGE, rows?.length || 0));

  // The first read is at once; while the person types, the list waits for a pause.
  const typed = useRef(false);
  useEffect(() => {
    const id = setTimeout(() => read(0, PAGE), typed.current ? 250 : 0);
    typed.current = true;
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, scope]);
  const live = useRef(again);
  live.current = again;
  useEffect(() => onLiveUpdate(['memory'], () => live.current()), []);

  // The moment of the delete is part of the row: a key deleted again later holds another content.
  const idOf = (r) => r.owner_gaii + ' ' + r.key + ' ' + r.deleted_at;
  const own = currentGhii();
  const who = (gaii) => {
    if (!gaii || gaii === own) return '';
    return agentLabel((agents || []).find(a => a.gaii === gaii)) || gaii.split('#')[0];
  };
  async function restore(e, r) {
    e.stopPropagation();   // the button stands on a row that opens on a press
    setBusy(idOf(r));
    if (await onRestore(r)) await again();
    setBusy('');
  }
  async function more() {
    setBusy('more');
    await read(rows.length, PAGE);
    setBusy('');
  }

  const row = (r) => {
    const id = idOf(r), holder = who(r.owner_gaii), by = who(r.deleted_by);
    return html`<${Row} key=${id} open=${open === id} onToggle=${() => setOpen(open === id ? '' : id)} panel=${html`<${Content} row=${r} />`}>
      <${Name} asKey meta=${holder ? w('ofAgent', { who: holder }) : null}>${r.key}<//>
      <${Who}>${by || (r.deleted_by ? w('byYou') : '')}<//>
      <${When} at=${r.restorable_until ? w('until', { when: fmtDate(r.restorable_until) }) : null}>${fmtDate(r.deleted_at)}<//>
      <${Doors}>
        <${RowOpen} open=${open === id} />
        <${Action} small row disabled=${!!busy} onClick=${(e) => restore(e, r)}>${w('restore')}<//>
      <//>
    <//>`;
  };
  const left = rows ? info.total - rows.length : 0;
  const empty = q.trim() ? w('noMatch') : info.graceDays > 0 ? w('empty') : w('emptyFinal');
  return html`
    ${info.graceDays > 0 ? html`<${Note} kind="hint">${tn('profile.memory.bin.lead', info.graceDays)}<//>` : null}
    <${SearchLine} text value=${q} placeholder=${w('search')} onInput=${(e) => setQ(e.target.value)} onClear=${() => setQ('')} clearLabel=${w('clear')} />
    <${Space} above="small" below="small">
      <${Tabs} value=${scope} onSelect=${setScope} items=${[{ value: 'own', label: w('scopeOwn') }, { value: 'all', label: w('scopeAll') }]} />
    <//>
    ${load.failed ? html`<${LoadFailed} onRetry=${again} />` : rows === null ? html`<${Note} kind="loading" />` : html`
      <${List} cols="name-who-when-doors" head=${rows.length ? [w('colKey'), w('colBy'), w('colDeleted'), ''] : null} empty=${empty}>${rows.map(row)}<//>
      ${left > 0 ? html`<${More} disabled=${!!busy} label=${t('profile.memory.cover.showMoreKeys', { n: fmtNum(Math.min(PAGE, left)) })} onMore=${more} />` : null}`}`;
}
