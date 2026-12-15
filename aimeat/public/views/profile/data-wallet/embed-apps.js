/**
 * @file public/views/profile/data-wallet/embed-apps.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Data wallet's section "Applications you allowed": the applications on another
 *   address (a Microservices Central) that an app here showed and that the person allowed. Each one
 *   keeps one private memory record of the person, key `embed.<application host>`, value `{ app, id,
 *   granted, grantedAt, items: { <name>: { value, updatedAt } } }`. A row says the application's
 *   address, what it may do ('identity' its name and an identifier, 'data' a storage area), when it
 *   was allowed, how many items it keeps and their size, and when the newest one changed.
 *
 *   THE RECORD'S SHAPE AND REVOKE LIVE IN THE EMBED LIBRARY, src/static/sdk-libs/embed/: record.js
 *   (isRecord, the write on the version read with expected_version) and index.js
 *   (AIMEAT.embed.revoke). isEmbedRecord is record.js isRecord, and the two actions do what revoke
 *   does: "Take the permission back" writes the record again on its version with `granted: []` and
 *   nothing else changed (POST /v1/memory, visibility private, expected_version), so the stored
 *   items stay; "Remove with its items" deletes the record (DELETE /v1/memory/{key}), as revoke with
 *   `{ forget: true }` does, after the person confirms. A VERSION_CONFLICT (the application wrote the
 *   record in between) reads the list again and tells the person. The library also tells an open
 *   frame of the application; this page has none open.
 *
 *   Read with GET /v1/memory?prefix=embed. on the owner's session, which lists the owner's agents'
 *   records too; only the person's own (an owner_gaii without '#') are rows, since the writes here go
 *   to the person's own identity. Read again on the change domain `memory`, never on a timer.
 * @structure isEmbedRecord(v) · embedRowOf(item) · embedRowsOf(items) · useEmbedApps({ federated, confirm, toast }) ·
 *   embedAppsCount(ea) · secEmbedApps(ctx, num)
 * @usage const embedApps = useEmbedApps({ federated, confirm, toast }); … ${secEmbedApps(ctx, '01.3')}
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial.
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import { tn } from '/js/i18n.js';
import { date, fmtBytes } from '/js/format.js';
import { apiGet, apiPost, apiDelete } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Desc, When, Doors } from '/components/List.js';
import { Action } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { x } from './frame.js';

const html = htm.bind(h);
const e = (key, vars) => x('embed.' + key, vars);
/** embed/rules.js KEY_PREFIX. */
const KEY_PREFIX = 'embed.';
/** The capabilities an application may be allowed (embed/consent.js), each with its words. */
const MAY = ['identity', 'data'];

/**
 * Whether a stored value has the shape of an application record: embed/record.js isRecord, the same
 * test, so the page lists exactly what the library reads and writes.
 * @param {any} v
 * @returns {boolean}
 */
export function isEmbedRecord(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.app === 'string'
    && typeof v.id === 'string' && Array.isArray(v.granted)
    && !!v.items && typeof v.items === 'object' && !Array.isArray(v.items);
}

/** The UTF-8 size of a value as JSON (embed/rules.js jsonBytes). */
function jsonBytes(value) {
  const s = JSON.stringify(value);
  return s === undefined ? 0 : new TextEncoder().encode(s).length;
}

/**
 * One memory list item as a row, or null when it is not an application record. Pure.
 * @param {{ key: string, value: any, version?: number }} item
 * @returns {null | { key: string, host: string, address: string, granted: string[], grantedAt: string,
 *   items: number, bytes: number, newest: string, version: number, record: object }}
 */
export function embedRowOf(item) {
  if (!item || typeof item.key !== 'string' || !item.key.startsWith(KEY_PREFIX)) return null;
  const host = item.key.slice(KEY_PREFIX.length);
  if (!host || !isEmbedRecord(item.value)) return null;
  const record = item.value;
  const names = Object.keys(record.items);
  let bytes = 0;
  let newest = '';
  for (const n of names) {
    const it = record.items[n];
    bytes += jsonBytes(it && it.value);
    if (it && typeof it.updatedAt === 'string' && it.updatedAt > newest) newest = it.updatedAt;
  }
  // The library writes the frame's own origin: https, or http for a developer's localhost page.
  const origin = /^https?:\/\/[^/\s]+/.exec(record.app);
  return {
    key: item.key, host,
    address: origin ? origin[0] + '/' : `https://${host}/`,
    granted: record.granted.filter((g) => typeof g === 'string'),
    grantedAt: typeof record.grantedAt === 'string' ? record.grantedAt : '',
    items: names.length, bytes, newest,
    version: typeof item.version === 'number' ? item.version : 0,
    record,
  };
}

/** The person's own application records as rows, by address. An agent's record (a '#' in its owner) is left out. */
export function embedRowsOf(items) {
  return (Array.isArray(items) ? items : [])
    .filter((it) => it && !String(it.owner_gaii || '').includes('#'))
    .map(embedRowOf).filter(Boolean)
    .sort((a, b) => (a.address < b.address ? -1 : a.address > b.address ? 1 : 0));
}

export function useEmbedApps({ federated, confirm, toast }) {
  const [rows, setRows] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');

  const load = useCallback(async () => {
    if (federated) return;
    try {
      const r = await apiGet('/v1/memory?prefix=' + encodeURIComponent(KEY_PREFIX) + '&limit=1000');
      setRows(embedRowsOf(r?.data?.items));
      setFailed(false);
    } catch (err) { swallowed('data-wallet: embed apps', err); setFailed(true); }
  }, [federated]);
  useEffect(() => { load(); }, [load]);
  const ref = useRef(null);
  ref.current = load;
  useEffect(() => onLiveUpdate(['memory'], () => ref.current()), []);

  /** A write the application made in between: the list is read again and the person is told. */
  const refused = async (err, row) => {
    if (err?.code === 'VERSION_CONFLICT') { toast(e('conflict', { app: row.host }), true); await load(); return; }
    toast(refusalMessage(err, e('failed')), true);
  };

  /** AIMEAT.embed.revoke(origin): `granted` emptied on the version read, the items kept. */
  const revoke = async (row) => {
    setBusy(row.key);
    try {
      await apiPost('/v1/memory', { key: row.key, value: { ...row.record, granted: [] }, visibility: 'private', expected_version: row.version });
      toast(e('revoked', { app: row.host }));
      await load();
    } catch (err) { await refused(err, row); }
    setBusy('');
  };

  /** AIMEAT.embed.revoke(origin, { forget: true }): the record goes, its items and its identifier with it. */
  const remove = (row) => confirm(e('removeConfirm', { app: row.host }), async () => {
    setBusy(row.key);
    try {
      await apiDelete('/v1/memory/' + encodeURIComponent(row.key));
      toast(e('removed', { app: row.host }));
      await load();
    } catch (err) { await refused(err, row); }
    setBusy('');
  }, { danger: true, title: e('remove'), confirmLabel: e('remove') });

  return { rows, failed, busy, revoke, remove, load };
}

/** The section's count for the rail. */
export const embedAppsCount = (ea) => (ea?.rows ? String(ea.rows.length) : '');

/** What a record lets the application do, in words. */
function mayWords(granted) {
  if (!granted.length) return e('mayNone');
  return granted.map((g) => (MAY.includes(g) ? e('may.' + g) : g)).join(', ');
}

function embedRow(ea, r) {
  const allowed = r.granted.length > 0;
  const kept = tn('dwpage.embed.items', r.items, { n: r.items, size: fmtBytes(r.bytes) });
  return html`<${Row} key=${r.key} faded=${!allowed}>
    <${Name} href=${r.address} newTab meta=${r.key}>${r.host}<//>
    <${Desc} sub=${[allowed && r.grantedAt ? e('allowed', { date: date(r.grantedAt) }) : '', kept].filter(Boolean).join(' · ')}>${mayWords(r.granted)}<//>
    <${When}>${r.newest ? e('updatedOn', { date: date(r.newest) }) : e('noItems')}<//>
    <${Doors}>
      ${allowed ? html`<${Action} small row disabled=${!!ea.busy} onClick=${() => ea.revoke(r)}>${e('revoke')}<//>` : null}
      <${Action} small row tone="danger" disabled=${!!ea.busy} onClick=${() => ea.remove(r)}>${e('removeWith')}<//>
    <//>
  <//>`;
}

export function secEmbedApps(ctx, num) {
  const ea = ctx.embedApps;
  const rows = ea.rows;
  return html`
    <${Section} id="dw-embed" num=${num} title=${e('title')} count=${rows ? tn('dwpage.embed.count', rows.length, { n: rows.length }) : ''}>
      <${Note} kind="lead">${e('lead')}<//>
      ${rows === null ? (ea.failed ? html`<${Note} kind="quiet">${e('loadFailed')}<//>` : html`<${Note} kind="loading" />`) : html`
        <${List} cols="name-desc-when-doors" head=${[e('colApp'), e('colMay'), e('colChanged'), '']}
          empty=${html`<${Note} kind="quiet"><b>${e('emptyTitle')}</b> ${e('emptyBody')}<//>`}>
          ${rows.map((r) => embedRow(ea, r))}
        <//>`}
    <//>`;
}
