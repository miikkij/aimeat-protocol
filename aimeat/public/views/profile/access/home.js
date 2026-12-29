/**
 * @file public/views/profile/access/home.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The row "Your home" on the Access tab (federation phase 4, plan doc-mxmp8be9l8tj):
 *   the person's persistent identifier, their home and earlier addresses, their move key, and a home
 *   move. One read, GET /v1/identity, which answers the move too; the actions are the routes of
 *   routes/identity/person-move.ts, which the person does signed in themselves:
 *     - on the new server, on a member account: "Move my home here" (POST /v1/identity/move);
 *     - on the old home, when a server asks: the decision box, Move or Refuse, with the move key when
 *       they made one (POST /v1/identity/move/confirm, /move/cancel);
 *     - on the new home, when the move is done: "Everything arrived" (POST /v1/identity/move/arrived);
 *     - on their home: "Make a move key" (POST /v1/identity/move-key), shown once;
 *     - on a new server, without the old home: the account export's account.json and the move key
 *       (POST /v1/identity/move/with-key; federation phase 4, 4.3).
 *   The row reads again on the `aimeat-live-update` event, as the rest of the tab does.
 * @structure useHome({ toast, confirm }) · homeSub(data) · homeDoors(ctx) · homeBlock(ctx)
 * @usage const home = useHome({ toast, confirm }); row('home', x('row.home'), homeSub(home.data), homeDoors(ctx), homeBlock(ctx))
 * @version-history
 *   2026-12-29 — A move with the move key passes on which agents were on a computer the old home's operator runs
 *     (consumer accounts phase 9).
 *   v1.3.0 — 2026-12-25 — The connected accounts and scheduled posts that do not move, and the home computers that
 *     lose their permission, before the move and after it at both homes (security review, decisions of portions
 *     53 and 54).
 *   v1.2.0 — 2026-12-24 — The waiting move says when it took another request's place and which secrets stay;
 *     a done move names what did not move, by reason, and the workflows that wait to be started here
 *     (security review portion 53).
 *   v1.1.0 — 2026-12-14 — Moving here with the move key and the account export (4.3).
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { h, Fragment } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback } from 'preact/hooks';
import { apiGet, apiPost } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { refusalMessage } from '/js/refusal-words.js';
import { List, Row, Name, Desc } from '/components/List.js';
import { Action, Actions } from '/components/Action.js';
import { Mark, Code, Label } from '/components/Mark.js';
import { Note } from '/components/Note.js';
import { Box } from '/components/Box.js';
import { TextField } from '/components/TextField.js';
import { FileDrop } from '/components/FileDrop.js';
import { x, dateWord } from './frame.js';

const html = htm.bind(h);

/** The state of the row and its actions. */
export function useHome({ toast, confirm }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [moveKey, setMoveKey] = useState('');
  const [madeKey, setMadeKey] = useState('');
  const [withKey, setWithKey] = useState('');
  const [exportPick, setExportPick] = useState(null);
  const [left, setLeft] = useState(null);
  const load = useCallback(async () => {
    try {
      const r = await apiGet('/v1/identity');
      if (r?.data && 'person_id' in r.data) setData(r.data);
    } catch (e) { swallowed('access home: identity', e); }
  }, []);
  useEffect(() => {
    void load();
    const handler = () => { void load(); };
    window.addEventListener('aimeat-live-update', handler);
    return () => window.removeEventListener('aimeat-live-update', handler);
  }, [load]);
  const run = async (id, path, body, done) => {
    setBusy(id);
    try {
      const r = await apiPost(path, body);
      if (r?.ok === false) throw r;
      if (done) done(r?.data ?? {});
      await load();
    } catch (e) { toast(refusalMessage(e, x('home.failed')), true); }
    setBusy(false);
  };
  const out = data?.move?.move_out;
  return {
    data, busy, moveKey, setMoveKey, madeKey, withKey, setWithKey, exportPick, left,
    clearMadeKey: () => setMadeKey(''),
    makeMoveKey: () => confirm(x('home.keyConfirm'), () => run('key', '/v1/identity/move-key', {}, (d) => setMadeKey(d.move_key || ''))),
    startMove: () => confirm(x('home.startConfirm', { node: data?.home?.node_id || '' }), () => run('start', '/v1/identity/move', {}, () => toast(x('home.started')))),
    confirmMove: () => confirm(x('home.confirmConfirm', { node: out?.to?.node_id || '' }),
      () => run('confirm', '/v1/identity/move/confirm',
        { request_id: out?.request_id, ...(moveKey.trim() ? { move_key: moveKey.trim() } : {}) },
        (d) => { setMoveKey(''); setLeft(d.left ?? null); toast(x('home.moved')); }), { danger: true }),
    cancelMove: () => run('cancel', '/v1/identity/move/cancel', {}, () => toast(x('home.refused'))),
    /** The account export's account.json: the person's log and the agents with their keys. */
    pickExport: async (file) => {
      try {
        const raw = JSON.parse(await file.text());
        const j = raw && raw.data && raw.data.person_log ? raw.data : raw;
        const log = j?.person_log?.home ?? j?.person_log?.copy ?? null;
        if (!log) { toast(x('home.exportNoLog'), true); return; }
        const agents = (Array.isArray(j.agents) ? j.agents : []).filter(a => a && a.gaii && (a.public_key || a.on_hosted_computer)).map(a => ({
          gaii: a.gaii, public_key: a.public_key, ...(a.on_hosted_computer ? { on_hosted_computer: true } : {}), default_scopes: a.default_scopes ?? null, display_name: a.display_name ?? null, description: a.description ?? null,
        }));
        setExportPick({ name: file.name, log, agents });
      } catch (e) { swallowed('access home: export file', e); toast(x('home.exportBad'), true); }
    },
    moveWithKey: () => confirm(x('home.withKeyConfirm'), () => run('withKey', '/v1/identity/move/with-key',
      { move_key: withKey.trim(), ...(exportPick ? { log: exportPick.log, agents: exportPick.agents } : {}) },
      () => { setWithKey(''); setExportPick(null); toast(x('home.withKeyDone')); }), { danger: true }),
    arrived: () => confirm(x('home.arrivedConfirm'), () => run('arrived', '/v1/identity/move/arrived', {}, () => toast(x('home.arrivedDone')))),
  };
}

/** The row's line: where the home is. */
export function homeSub(d) {
  if (!d) return x('home.loading');
  return d.member_account ? x('home.subMember', { node: d.home.node_id }) : x('home.subHome', { address: d.address });
}

/** The row's state: a move that waits for the person first, then the move key. */
export function homeDoors(ctx) {
  const d = ctx.home.data;
  if (!d) return null;
  if (d.move?.move_out?.state === 'waiting') return html`<${Mark} kind="status" tone="attention">${x('home.waitsChip')}<//>`;
  if (d.member_account) return html`<${Mark} kind="status" tone="off">${x('home.memberChip')}<//>`;
  return html`<${Mark} kind="status" tone=${d.move_key ? 'fine' : 'off'}>${d.move_key ? x('home.keyChip') : x('home.noKeyChip')}<//>`;
}

/** What one arrival says, by its state. */
function intoLine(into) {
  const c = into.counts || { records: 0, files: 0, agents: 0, morsels: 0 };
  return x(into.by_key ? 'home.into.byKey' : 'home.into.' + into.state, {
    node: into.from.node_id, when: dateWord(into.done_at || into.confirmed_at || into.asked_at),
    records: c.records, files: c.files ?? 0, agents: c.agents, morsels: c.morsels, error: into.error || '',
  });
}

/** Which servers where the person has an account took the move, and which did not yet. */
function toldLine(into) {
  const told = (into.peers || []).filter(p => p.outcome !== 'no_account');
  if (!told.length) return null;
  return x('home.told', { list: told.map(p => `${p.node}: ${x('home.toldOutcome.' + p.outcome)}`).join('; ') });
}

/** Up to ten names, and how many more there are. */
function namesOf(keys) {
  return keys.slice(0, 10).join(', ') + (keys.length > 10 ? ` (+${keys.length - 10})` : '');
}

/** What did not move, one line for each reason, so the person knows what to do again here. */
function notMovedLines(into) {
  return ['refused', 'held', 'secret', 'place'].flatMap(why => {
    const keys = (into.not_moved || []).filter(k => k.why === why).map(k => k.key);
    return keys.length ? [x('home.notMoved.' + why, { list: namesOf(keys), node: into.from.node_id })] : [];
  });
}

/** What the old home keeps: accounts and posts that still work there, an agent's own, and the home computers it no longer lets in. */
function leftLines(left) {
  if (!left) return [];
  const node = left.node_id;
  return [
    left.connected_accounts || left.scheduled_posts ? x('home.left.services', { accounts: left.connected_accounts, posts: left.scheduled_posts, node }) : null,
    left.agent_connected_accounts || left.agent_scheduled_posts ? x('home.left.agents', { accounts: left.agent_connected_accounts, posts: left.agent_scheduled_posts, node }) : null,
    left.home_computers_ended?.length ? x('home.left.homeComputers', { list: namesOf(left.home_computers_ended), node }) : null,
  ].filter(Boolean);
}

/** What opens under the row. */
export function homeBlock(ctx) {
  const home = ctx.home;
  const d = home.data;
  if (!d) return null;
  const out = d.move?.move_out;
  const into = d.move?.move_in;
  const busy = !!home.busy;
  // After the move, on the old home: the state says it, and the answer of the confirmation right after the press.
  const leftHere = out && out.state !== 'waiting' ? out.left : home.left;
  return html`
    ${out?.state === 'waiting' ? html`
      <${Box} tone="decide">
        <b>${x('home.waitsTitle', { node: out.to.node_id })}</b> ${x('home.waitsBody', { node: out.to.node_id, address: out.to.address, when: dateWord(out.asked_at) })}
        ${out.replaced ? html`<br /><b>${x('home.replaced', { node: out.replaced.node_id, when: dateWord(out.replaced.asked_at), to: out.to.node_id })}</b>` : null}
        ${out.leaving ? html`<br />${x('home.leaving', out.leaving)}` : null}
        ${out.leaving?.secrets?.length ? html`<br />${x('home.leavingSecrets', { list: namesOf(out.leaving.secrets) })}` : null}
        ${leftLines(out.left).map(line => html`<${Fragment} key=${line}><br />${line}<//>`)}
        ${d.move_key ? html`<${TextField} secret placeholder=${x('home.keyPlaceholder')} ariaLabel=${x('home.keyPlaceholder')} value=${home.moveKey} onInput=${(v) => home.setMoveKey(v)} />` : null}
        <${Actions}>
          <${Action} small tone="danger" disabled=${busy || (d.move_key && !home.moveKey.trim())} onClick=${() => home.confirmMove()}>${x('home.move')}<//>
          <${Action} small soft disabled=${busy} onClick=${() => home.cancelMove()}>${x('home.refuse')}<//>
        <//>
      <//>` : null}
    ${out?.state !== 'waiting' ? leftLines(leftHere).map(line => html`<${Note} key=${line}>${line}<//>`) : null}
    <${List} cols="name-desc" keepCols dense under>
      <${Row}><${Name}>${x('home.identifier')}<//><${Desc}><${Code}>${d.person_id || x('home.none')}<//><//><//>
      <${Row}><${Name}>${x('home.home')}<//><${Desc}>${d.home.node_id}${d.home.url ? ` · ${d.home.url}` : ''}<//><//>
      <${Row}><${Name}>${x('home.addresses')}<//><${Desc}>${(d.addresses || []).join(' → ')}<//><//>
    <//>
    ${into ? html`<${Note}>${intoLine(into)}<//>` : null}
    ${into && toldLine(into) ? html`<${Note}>${toldLine(into)}<//>` : null}
    ${into?.counts?.refused ? html`<${Note} kind="aside" tone="irreversible">${x('home.notTaken', { refused: into.counts.refused, node: into.from.node_id })}<//>` : null}
    ${into ? notMovedLines(into).map(line => html`<${Note} key=${line}>${line}<//>`) : null}
    ${into ? leftLines(into.left).map(line => html`<${Note} key=${line}>${line}<//>`) : null}
    ${into?.workflows_waiting?.length ? html`
      <${Note}>${x('home.workflowsWaiting', { list: into.workflows_waiting.join(', '), node: into.from.node_id })}<//>
      <${Actions}><${Action} small soft href="/v1/profile?tab=workflows">${x('home.openWorkflows')}<//><//>` : null}
    ${into?.state === 'done' && !d.member_account && !into.by_key ? html`<${Actions}><${Action} small disabled=${busy} onClick=${() => home.arrived()}>${x('home.arrived')}<//><//>` : null}
    ${d.member_account && (!into || into.state === 'failed') ? html`
      <${Note}>${x('home.startHint', { node: d.home.node_id })}<//>
      <${Actions}><${Action} small disabled=${busy} onClick=${() => home.startMove()}>${x('home.start')}<//><//>` : null}
    ${(!into || into.state === 'failed') && (d.member_account || ((d.addresses || []).length <= 1 && !d.move_key)) ? html`
      <${Note}>${x('home.withKeyHint')}<//>
      <${FileDrop} button=${x('home.pickExport')} accept=".json" onFiles=${([file]) => file && home.pickExport(file)} />
      ${home.exportPick ? html`<${Note}>${x('home.exportPicked', { name: home.exportPick.name, agents: home.exportPick.agents.length })}<//>` : null}
      <${TextField} secret placeholder=${x('home.keyPlaceholder')} ariaLabel=${x('home.keyPlaceholder')} value=${home.withKey} onInput=${(v) => home.setWithKey(v)} />
      <${Actions}><${Action} small tone="danger" disabled=${busy || !home.withKey.trim() || (!home.exportPick && !d.member_account)} onClick=${() => home.moveWithKey()}>${x('home.withKeyMove')}<//><//>` : null}
    ${!d.member_account && !d.move_key && !home.madeKey ? html`
      <${Note}>${x('home.keyHint')}<//>
      <${Actions}><${Action} small soft disabled=${busy} onClick=${() => home.makeMoveKey()}>${x('home.makeKey')}<//><//>` : null}
    ${home.madeKey ? html`
      <${Label} block>${x('home.keyTitle')}<//>
      <${Note} kind="lead">${x('home.keyBody')}<//>
      <${Code} block>${home.madeKey}<//>
      <${Actions}>
        <${Action} small copy=${home.madeKey} onCopied=${() => ctx.showToast(x('home.keyCopied'))}>${x('copy')}<//>
        <${Action} small soft onClick=${() => home.clearMadeKey()}>${x('home.keyStored')}<//>
      <//>` : null}`;
}
