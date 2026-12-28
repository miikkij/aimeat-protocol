/**
 * @file public/views/profile/data-wallet/delete-account.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Section 07 of the Data Wallet, "Delete my account": what goes, what happens to each app,
 *   which shared places get another owner, what stays, the export first, and the confirmation the
 *   server asks for. The facts are GET /v1/owners/:name/erasure, the same answer the MCP tool
 *   aimeat_account_delete gives, read when the person opens the row (it measures the whole account).
 *   The act is DELETE /v1/owners/:name with the password, or a fresh sign-in when the account has none
 *   from before this one, and a two-step code besides when that is on. The page keeps the secret only in the field, and empties it after each try.
 *   When the account is gone, onAccountDeleted has the profile show that before the session ends.
 * @structure useDeleteAccount({ session, federated, open, confirm, toast, onAccountDeleted }) ·
 *   secDeleteAccount(ctx, num)
 * @usage const del = useDeleteAccount({ … }); … ${secDeleteAccount(ctx, '07')}
 * @version-history
 *   2026-12-28 -- Who gets an app is sent as it was chosen or typed, and the question names them; a live event
 *     reads the section again one read at a time, with a pause between them (security review portion 88).
 *   2026-12-27 -- What stays names the privacy proofs (security review portion 72, item 7).
 *   2026-12-26 -- What stays names the reserved username, on a server that protects account names.
 *   v1.2.0 — 2026-12-26 — What this browser kept under the person's name goes with the account, their
 *     unsent messages included (js/leave-browser.js; Jouni, 2026-12-26).
 *   v1.1.0 — 2026-12-25 — onAccountDeleted also gets the connected accounts whose access the server could not
 *     end at the provider (security review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-24 — Initial (wish-poista-tilini-painike-data-wallet-sivulle-ja-mcp-ty-kaluksi).
 */
import { h } from 'preact';
import htm from 'htm';
import { useState, useEffect, useCallback, useMemo, useRef } from 'preact/hooks';
import { apiGet, apiDelete } from '/js/api.js';
import { logout } from '/js/services/auth.js';
import { leaveBrowser, personOf } from '/js/leave-browser.js';
import { swallowed } from '/js/swallowed.js';
import { refusalCode, refusalMessage } from '/js/refusal-words.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { pacedReload } from '/js/paced-reload.js';
import { Section } from '/components/Section.js';
import { Facts } from '/components/Facts.js';
import { List, Row, Name, Desc, Doors } from '/components/List.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Field, Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Select } from '/components/Select.js';
import { ContactPicker } from '/components/ContactPicker.js';
import { appChoices, oneAtATime } from './deletion-choices.js';
import { staysAfterErasure } from './stays.js';
import { x, n, foldOf } from './frame.js';

const html = htm.bind(h);
const d = (key, vars) => x('del.' + key, vars);
/** The rows of the app list before "show all": an account can have a hundred apps. */
const FIRST_APPS = 8;
/** Live events: each read measures the whole account, and most events are about somebody else's change. */
const REREAD = { waitMs: 1000, pauseMs: 30_000 };
const EMPTY = { password: '', code: '', backup: false, exported: false, duty: false };
/** The kinds of ERASURE_STAYS (services/owner/erasure-preview.ts), each with words under dwpage.del.kept. */
const STAYS = new Set(['records_of_others', 'signed_documents', 'privacy_proofs', 'messages', 'outside', 'request_line', 'name_reserved']);

export function useDeleteAccount({ session, federated, open, confirm, toast, onAccountDeleted }) {
  const [plan, setPlan] = useState(null);
  const [failed, setFailed] = useState(false);
  const [form, setFormState] = useState(EMPTY);
  const [choices, setChoices] = useState({});
  const [allApps, setAllApps] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const owner = session?.owner;
  const path = '/v1/owners/' + encodeURIComponent(owner || '');

  const readPlan = useCallback(async () => {
    if (federated || !owner || !open) return;
    try {
      setPlan((await apiGet(path + '/erasure'))?.data || null);
      setFailed(false);
    } catch (err) { swallowed('data-wallet: what a deletion does', err); setFailed(true); }
  }, [federated, owner, open, path]);
  const ref = useRef(null);
  ref.current = readPlan;
  const { load, waiting } = useMemo(() => oneAtATime(() => ref.current()), []);
  useEffect(() => { load(); }, [load, readPlan]);
  useEffect(() => {
    const reload = pacedReload(load, REREAD);
    const off = onLiveUpdate(['apps', 'organisms', 'agents', 'ghii'], () => { if (!waiting()) reload.soon(); });
    return () => { off(); reload.stop(); };
  }, [load, waiting]);

  const setForm = (patch) => { setMsg(''); setFormState((f) => ({ ...f, ...patch })); };
  const choose = (file, patch) => { setMsg(''); setChoices((c) => ({ ...c, [file]: { ...c[file], ...patch } })); };

  const erase = async (apps) => {
    setBusy(true);
    const secret = {
      ...(plan.confirm.with === 'password' ? { password: form.password } : {}),
      ...(plan.confirm.two_step ? { [form.backup ? 'backup_code' : 'totp_code']: form.code.trim() } : {}),
    };
    const consent = form.exported && form.duty ? { legal_records_consent: { exported: true, accepts_duty: true } } : {};
    let left;
    try {
      const r = await apiDelete(path, { ...secret, ...consent, ...(Object.keys(apps).length ? { apps } : {}) });
      if (r?.ok === false) throw r;
      left = r?.data?.provider_access_left || [];
    } catch (err) {
      setMsg(refusalMessage(err, d('failed')));
      setFormState((f) => ({ ...f, password: '', code: '' }));
      setBusy(false);
      // The ten minutes of a fresh sign-in ran out, the way to confirm changed, or an app is gone: read it again.
      if (['SIGN_IN_AGAIN', 'CONFIRMATION_REQUIRED', 'APP_NOT_FOUND'].includes(refusalCode(err))) load();
      return;
    }
    // First the page that says it, then the sign-out: the end of the session closes this tab.
    onAccountDeleted?.(owner, left);
    leaveBrowser(personOf(session), { account: true });
    try { await logout(); } catch (err) { swallowed('data-wallet: sign-out after the deletion', err); }
  };

  const ask = () => {
    const { apps, gives, missing } = appChoices(plan.apps, choices);
    if (missing) { setMsg(d('giveMissing', { app: missing })); return; }
    const question = [d('ask', { name: owner }), ...gives.map((g) => `${d('giveToFor', { app: g.app })}: ${g.to}.`)].join(' ');
    confirm(question, () => erase(apps), { danger: true, title: d('title'), confirmLabel: d('title') });
  };

  /** A fresh sign-in confirms an account with no password: sign out, and come back to this section. */
  const signInAgain = async () => {
    const back = plan?.page || window.location.href;
    try { await logout(); } catch (err) { swallowed('data-wallet: sign-out', err); toast(d('failed'), true); return; }
    window.location.assign(back);
  };

  return { owner, plan, failed, form, setForm, choices, choose, allApps, showAllApps: () => setAllApps(true), busy, msg, ask, signInAgain };
}

/* ── The parts ────────────────────────────────────────────────────────────────────────────────── */

function goes(plan) {
  const g = plan.goes;
  return html`
    <${Field} label=${d('goesTitle')} group>
      <${Facts} rows=${[
        { k: d('goes.records'), v: n(g.memory_records) },
        { k: d('goes.files'), v: g.files && plan.stays.places.length ? d('goes.filesSome', { n: n(g.files) }) : n(g.files) },
        { k: d('goes.agents'), v: n(g.agents) },
        { k: d('goes.memberships'), v: n(g.organism_memberships) },
        { k: d('goes.also'), v: d('goes.alsoWhat') },
      ]} />
    <//>`;
}

/** Who uses the app, who holds it, and what it keeps on other servers. */
function appWords(a) {
  const words = a.will === 'organism' ? d('app.place', { place: a.organism.name, holder: a.organism.holder })
    : a.other_users?.any ? d('app.used') : d('app.unused');
  const outside = (a.outside || []).map((o) => (o.at ? `${o.what} (${o.at})` : o.what)).filter(Boolean).join('; ');
  return { words, outside: outside ? d('app.outside', { what: outside }) : null };
}

function appRow(del, a) {
  const c = del.choices[a.filename] || {};
  const will = c.will || a.will;
  const { words, outside } = appWords(a);
  return html`
    <${Row} key=${a.app_id} below=${will === 'give' ? html`
      <${Field} label=${d('giveTo')} hint=${d('giveHint')}>
        <${ContactPicker} value=${c.to || ''} valueMode="full" kinds=${['ghii']} excludeIds=${[del.owner]} label=${d('giveToFor', { app: a.filename })}
          onChange=${(to) => del.choose(a.filename, { to })} />
      <//>` : null}>
      <${Name}>${a.filename}<//>
      <${Desc} sub=${outside}>${words}<//>
      <${Doors}>${a.will === 'organism' ? d('will.organism') : html`
        <${Select} fit ariaLabel=${d('willOf', { app: a.filename })} value=${will} disabled=${del.busy}
          onChange=${(v) => del.choose(a.filename, { will: v })}
          options=${['delete', 'operator', 'give'].map((v) => [v, d('will.' + v)])} />`}<//>
    <//>`;
}

function apps(del) {
  const list = [...del.plan.apps].sort((a, b) => Number(!!b.other_users?.any) - Number(!!a.other_users?.any) || a.filename.localeCompare(b.filename));
  if (!list.length) return null;
  const shown = del.allApps ? list : list.slice(0, FIRST_APPS);
  return html`
    <${Field} label=${d('appsTitle')} hint=${d('appsHint')} group>
      <${List} cols="name-desc-doors" head=${[d('colApp'), d('colUse'), d('colWill')]}>${shown.map((a) => appRow(del, a))}<//>
      ${shown.length < list.length ? html`<${Actions}><${Action} small tone="more" onClick=${del.showAllApps}>${d('appsAll', { n: n(list.length) })}<//><//>` : null}
    <//>`;
}

function handedOn(plan) {
  if (!plan.organisms_handed_on.length) return null;
  return html`
    <${Field} label=${d('placesTitle')} group>
      <${Facts} rows=${plan.organisms_handed_on.map((o) => ({ key: o.id, k: o.name, v: o.next_owner ? d('nextOwner', { name: o.next_owner }) : d('noNextOwner') }))} />
    <//>`;
}

/** The export's state in one line, with the way to the section that makes it. */
function exportFirst(ctx) {
  const state = ctx.exportJob?.state;
  const key = state === 'ready' ? 'ready' : state === 'queued' || state === 'running' ? 'running' : 'none';
  return html`
    <${Field} label=${d('exportTitle')} group>
      <${Note} kind="lead">${d('export.' + key)}<//>
      <${Actions}><${Action} small onClick=${() => ctx.goToPart('dw-export')}>${d('export.go')}<//><//>
    <//>`;
}

/** The fields of the confirmation: the password or a new sign-in, and the code when two-step sign-in is on. */
function proof(del) {
  const { with: method, two_step: twoStep, within_minutes: minutes, recent } = del.plan.confirm;
  const f = del.form;
  const first = method === 'password'
    ? html`<${TextField} secret autoComplete="current-password" label=${d('password')} hint=${d('passwordHint')} value=${f.password}
      disabled=${del.busy} onInput=${(v) => del.setForm({ password: v })} onEnter=${twoStep ? undefined : del.ask} />`
    : html`
      <${Note} kind="lead">${recent ? d('signIn.recent', { n: minutes }) : d('signIn.again', { n: minutes })}<//>
      ${recent ? null : html`<${Actions}><${Action} small onClick=${del.signInAgain}>${d('signIn.go')}<//><//>`}`;
  // Before the new sign-in a code would only be typed for nothing.
  const code = twoStep && (method === 'password' || recent) ? html`
      <${TextField} key=${f.backup ? 'backup' : 'code'} code size="medium" autoComplete=${f.backup ? 'off' : 'one-time-code'} inputMode=${f.backup ? undefined : 'numeric'}
        label=${f.backup ? d('backup') : d('code')} hint=${f.backup ? d('backupHint') : d('codeHint')} value=${f.code}
        disabled=${del.busy} onInput=${(v) => del.setForm({ code: v })} onEnter=${del.ask} />
      <${Actions}><${Action} small soft onClick=${() => del.setForm({ backup: !f.backup, code: '' })}>${f.backup ? d('useCode') : d('useBackup')}<//><//>` : null;
  return html`${first}${code}`;
}

function confirmation(del) {
  const { plan, form: f } = del;
  const deletes = plan.apps.some((a) => (del.choices[a.filename]?.will || a.will) === 'delete');
  const legal = plan.legal_records === 'export-and-consent' && deletes;
  const proven = (plan.confirm.with === 'password' ? !!f.password : !!plan.confirm.recent) && (!plan.confirm.two_step || !!f.code.trim());
  const ready = proven && (!legal || (f.exported && f.duty));
  return html`
    ${plan.only_operator ? html`<${Note} kind="aside" tone="irreversible">${d('onlyOperator')}<//>` : null}
      ${legal ? html`
        <${Field} label=${d('legalTitle')} hint=${d('legalHint')} group>
          <${Check} checked=${f.exported} disabled=${del.busy} onChange=${(v) => del.setForm({ exported: v })}>${d('legalExported')}<//>
          <${Check} checked=${f.duty} disabled=${del.busy} onChange=${(v) => del.setForm({ duty: v })}>${d('legalDuty')}<//>
        <//>` : null}
      ${proof(del)}
      <${FormActions}>
        <${Loud} control danger disabled=${del.busy || !ready} onClick=${del.ask}>${del.busy ? d('busy') : d('title')}<//>
        ${del.msg ? html`<${Note} kind="message" error>${del.msg}<//>` : null}
      <//>`;
}

export function secDeleteAccount(ctx, num) {
  const del = ctx.del;
  const { plan } = del;
  return html`
    <${Section} ...${foldOf(ctx, 'dw-delete')} id="dw-delete" num=${num} title=${d('title')} sub=${d('sub')}>
      <${Note} kind="lead">${d('lead')}<//>
      ${!plan ? (del.failed ? html`<${Note} kind="quiet">${d('loadFailed')}<//>` : html`<${Note} kind="loading" />`) : html`
        <${Fields}>
        ${exportFirst(ctx)}
        ${goes(plan)}
        ${apps(del)}
        ${handedOn(plan)}
        ${staysAfterErasure(plan.stays.places, plan.stays.other.filter((s) => STAYS.has(s.id)).map((s) => ({ id: s.id, name: d('kept.' + s.id + '.name'),text: d('kept.' + s.id + '.what') })))}
        ${confirmation(del)}
        <//>`}
    <//>`;
}
