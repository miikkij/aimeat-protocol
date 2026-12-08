/**
 * @file public/views/admin/apps-tab.space.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's dialog "Open the space" on the Apps page (app space phase 4; decision
 *   `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`, item 4). It says first
 *   that every read goes in the app's audit log, which the app's owner sees, and opens nothing until
 *   the operator presses Open. Then it lists the space part by part (GET /v1/apps/{stableId}/space/overview)
 *   and reads one part read-only: the keys under a segment with one key's value
 *   (GET .../space/keys?prefix=, .../space/keys/{key}), the files in a folder (GET .../space/files?folder=),
 *   or the newest rows of a row space (GET .../space/rows/{space}). The node writes each read as
 *   `space.operator_read`; nothing here writes.
 * @structure SpaceDialog({ app, onClose })
 * @usage html`<${SpaceDialog} app=${opening} onClose=${() => setOpening(null)} />`
 * @version-history
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t, tn } from '/js/i18n.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { date, fmtBytes, num } from '/js/format.js';
import { Modal } from '/components/Modal.js';
import { Action, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { List, Row, Name, Desc, Num, When, Doors } from '/components/List.js';
import { JsonValue } from '/components/JsonView.js';

const html = htm.bind(h);
const A = (key, params) => t('admin.apps.space.' + key, params);
const LIMIT = 50;

export function SpaceDialog({ app, onClose }) {
  const [view, setView] = useState(null);
  const [part, setPart] = useState(null);
  const [value, setValue] = useState(null);
  const [failed, setFailed] = useState(false);
  if (!app) return null;
  const base = `/v1/apps/${encodeURIComponent(app.stable_id)}/space`;
  const name = app.manifest?.name || app.filename;

  const read = (path, then) => apiGet(path).then((res) => then(res?.data ?? null)).catch((err) => { swallowed('apps-tab: space read', err); setFailed(true); });
  const open = () => read(base + '/overview', setView);
  const pick = (kind, g) => {
    setValue(null);
    if (kind === 'keys') read(`${base}/keys?prefix=${encodeURIComponent(g.name + '.')}&limit=${LIMIT}`, (d) => setPart({ kind, g, items: d?.items || [] }));
    else if (kind === 'files') read(`${base}/files?folder=${encodeURIComponent(g.name)}&limit=${LIMIT}`, (d) => setPart({ kind, g, items: d?.items || [] }));
    else read(`${base}/rows/${encodeURIComponent(g.name)}?limit=${LIMIT}`, (d) => setPart({ kind, g, items: d?.rows || [] }));
  };
  const group = (kind) => (g) => html`<${Row} key=${kind + g.name}>
    <${Name} code onOpen=${() => pick(kind, g)}>${g.name || A('top')}<//>
    <${Desc}>${A('kind.' + kind)}<//>
    <${Num}>${num(g.count)}<small>${fmtBytes(g.bytes)}</small><//>
    <${When}>${g.changed_at ? date(g.changed_at) : '—'}<//>
    <${Doors}><${Action} small soft onClick=${() => pick(kind, g)}>${A('read')}<//><//>
  <//>`;

  let body;
  if (failed) body = html`<${Note} kind="hint">${A('failed')}<//>`;
  else if (!view) {
    body = html`
      <${Note} kind="aside" tone="disclosure">${A('logged', { name, owner: app.owner })}<//>
      <${Actions}><${Action} onClick=${open}>${A('open')}<//><//>`;
  } else if (!part) {
    body = html`
      <${Note}>${A('summary', { bytes: fmtBytes(view.usage.bytes), keys: tn('appspace.nKeys', view.usage.keys, { n: num(view.usage.keys) }),
        files: tn('appspace.nFiles', view.usage.files, { n: num(view.usage.files) }),
        rows: tn('appspace.nRows', view.usage.rows, { n: num(view.usage.rows) }) })}<//>
      <${List} cols="name-desc-count-when-doors" empty=${A('empty')}>
        ${view.keys.map(group('keys'))}${view.files.map(group('files'))}${view.rows.map(group('rows'))}
      <//>`;
  } else {
    body = html`
      <${Actions}><${Action} small soft onClick=${() => { setPart(null); setValue(null); }}>← ${A('back')}<//><//>
      <${List} cols="name-desc-count-when-doors" empty=${A('empty')}>
        ${part.items.map((it, i) => part.kind === 'rows'
          ? html`<${Row} key=${it.row_id || i}><${Name} code>${it.row_id || String(i + 1)}<//><${Desc} pre>${JSON.stringify(it.body)}<//><${Num}>${''}<//><${When}>${it.created_at ? date(it.created_at) : '—'}<//><${Doors} /><//>`
          : html`<${Row} key=${it.key || it.path}>
              <${Name} code onOpen=${part.kind === 'keys' ? () => read(`${base}/keys/${encodeURIComponent(it.key)}`, setValue) : undefined}>${it.key || it.path}<//>
              <${Desc}>${it.audience || ''}<//>
              <${Num}>${fmtBytes(it.size || 0)}<//>
              <${When}>${it.updated_at || it.created_at ? date(it.updated_at || it.created_at) : '—'}<//>
              <${Doors} />
            <//>`)}
      <//>
      ${value ? html`<${JsonValue} value=${value.value} />` : null}`;
  }
  return html`<${Modal} open=${!!app} onClose=${onClose} size="lg" title=${A('title', { name })}>${body}<//>`;
}

export default SpaceDialog;
