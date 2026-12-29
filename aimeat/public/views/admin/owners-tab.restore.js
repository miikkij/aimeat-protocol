/**
 * @file public/views/admin/owners-tab.restore.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The dialog that brings one account's lost content back from a backup of the server. Two
 *   steps: the server compares the account with a backup, and the operator restores. What is missing comes
 *   back, all of it unless the operator picks; what is different is replaced only where the operator picks
 *   it (Jouni, 2026-12-29). The work runs on the server and its end arrives over the live stream
 *   ('node-backups'), so the dialog may be closed meanwhile and opened again.
 * @structure RestoreOwnerDialog · Chooser · Found · ItemList · Done
 * @usage <RestoreOwnerDialog row={row} onClose={fn} toBackups={fn} />
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (consumer accounts phase 7).
 */
import { h } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { dateTime } from '/js/format.js';
import { formatBytes } from '/js/utils.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { compareAccount, getAccountRestore, getBackups, restoreAccount } from '/js/services/admin.js';
import { Modal } from '/components/Modal.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Select } from '/components/Select.js';
import { TextField } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Facts } from '/components/Facts.js';
import { SubHeading } from '/components/SubHeading.js';
import { List, Row, Name, Num, More } from '/components/List.js';
import { Stack } from '/components/Layout.js';
import { num } from './shared.js';
import { PAGE, countRows, requestOf, stageOf, total, whose } from './owners-tab.restore.model.js';

const html = htm.bind(h);
const A = (key, params) => t('dashboard.accountRestore.' + key, params);

/** What went wrong in the reader's words; the server's own sentence for a problem with no words here. */
function problemWords(p) {
  for (const key of [`dashboard.accountRestore.problem.${p.code}`, `dashboard.backups.problem.${p.code}`]) {
    const words = t(key);
    if (words && words !== key) return words;
  }
  return p.message;
}

/** A company or a voucher is named by its kind first: "voucher 12". */
function nameOf(item) {
  if (item.kind === 'message') return A('messagesWith', { name: item.name });
  if (item.kind !== 'bookkeeping') return item.name;
  const [what, ...rest] = item.name.split(' ');
  return `${A(`book.${what}`)} ${rest.join(' ')}`;
}

/** What a list says under an item's name: its kind, the agent it belongs to, how much there is of it, when it was written. */
const metaOf = (item) => [A(`kind.${item.kind}`), whose(item.holder) && A('ofAgent', { name: whose(item.holder) }), item.count > 1 && A('records', { n: num(item.count) }),
  item.written_at && A('written', { when: dateTime(item.written_at) })].filter(Boolean).join(' · ');

const kindRows = (counts) => countRows(counts).map(([kind, n]) => ({ key: kind, k: A(`kind.${kind}`), v: num(n) }));

/** One of the two lists. With `picked` every row has a box. */
function ItemList({ name, state, count, comparedAt, picked, onPick }) {
  const [items, setItems] = useState(null);
  const [failed, setFailed] = useState('');
  const read = useCallback(async (offset) => {
    try {
      const page = (await getAccountRestore(name, { state, offset, limit: PAGE })).data.comparison;
      if (page?.compared_at === comparedAt) setItems((now) => [...(offset ? now || [] : []), ...page.items]);
    } catch (e) { setFailed(e.message); }
  }, [name, state, comparedAt]);
  useEffect(() => { setItems(null); read(0); }, [read]);

  if (failed) return html`<${Note} kind="message" error>${failed}<//>`;
  if (!items) return html`<${Note} kind="loading" />`;
  const toggle = (id) => { const next = new Set(picked); if (!next.delete(id)) next.add(id); onPick(next); };
  const open = picked ? items.filter((i) => !picked.has(i.id)) : [];
  const row = (i) => html`
    <${Row} key=${i.id} ...${picked ? { picked: picked.has(i.id), onPick: () => toggle(i.id), pickLabel: nameOf(i) } : {}}>
      <${Name} meta=${metaOf(i)}>${nameOf(i)}<//>
    <//>`;
  return html`
    <${List} cols=${picked ? 'mark-name' : undefined} keepCols scroll="medium" rows=${items} render=${row} />
    <${More} wrap note=${items.length < count ? A('shown', { shown: num(items.length), total: num(count) }) : null} label=${A('more')}
      onMore=${items.length < count ? () => read(items.length) : null}>
      ${picked ? html`<${Action} small onClick=${() => onPick(open.length ? new Set([...picked, ...items.map((i) => i.id)]) : new Set())}>
        ${open.length ? A('pickShown') : A('pickNone')}<//>` : null}
    <//>`;
}

/** The first step: which backup, and its password when it has one. */
function Chooser({ backups, backup, onBackup, password, onPassword, onEnter, onToBackups }) {
  if (!backups) return html`<${Note} kind="loading" />`;
  if (!backups.length) return html`<${Stack} gap="medium"><${Note} kind="aside">${A('noBackups')}<//><${Action} onClick=${onToBackups}>${A('toBackups')}<//><//>`;
  const label = (b) => [dateTime(b.created_at), formatBytes(b.size), b.kind === 'made' ? '' : t(`dashboard.backups.kind.${b.kind}`)].filter(Boolean).join(' · ');
  return html`
    <${Select} label=${A('backup')} hint=${A('backupHint')} value=${backup?.id} options=${backups.map((b) => [b.id, label(b)])} onChange=${onBackup} />
    ${backup?.password ? html`<${Password} value=${password} onInput=${onPassword} onEnter=${onEnter} />` : null}`;
}

const Password = ({ value, onInput, onEnter }) => html`<${TextField} label=${t('dashboard.backups.password')} hint=${t('dashboard.backups.passwordHint')}
  value=${value} secret autoComplete="off" onInput=${onInput} onEnter=${onEnter} />`;

/** What a restore leaves out, with the reason, in words the operator can tell the person. */
function LeftOut({ counts }) {
  const rows = countRows(counts);
  const row = ([why, n]) => html`<${Row} key=${why}><${Name}>${A(`left.${why}`)}<//><${Num}>${num(n)}<//><//>`;
  return rows.length ? html`<div><${SubHeading} level=${3} part>${A('leftTitle')}<//><${List} cols="name-n" keepCols small rows=${rows} render=${row} /></div>` : null;
}

/** The second step: what is missing and what is different. */
function Found({ name, found, all, onAll, missing, onMissing, replace, onReplace }) {
  const gone = total(found.missing);
  const other = total(found.changed);
  return html`
    <${Note} kind="lead">${gone || other ? A('foundLead', { when: dateTime(found.backup.created_at) }) : A('foundNone', { when: dateTime(found.backup.created_at) })}<//>
    ${gone ? html`<${Stack} gap="small">
      <${SubHeading} level=${3} part>${A('missingTitle', { n: num(gone) })}<//>
      <${Check} checked=${all} hint=${A(all ? 'allHint' : 'pickHint')} onChange=${onAll}>${A('all')}<//>
      <${ItemList} key=${`missing-${all}`} name=${name} state="missing" count=${gone} comparedAt=${found.compared_at} picked=${all ? null : missing} onPick=${onMissing} />
    <//>` : null}
    ${other ? html`<${Stack} gap="small">
      <${SubHeading} level=${3} part>${A('changedTitle', { n: num(other) })}<//>
      <${Note} kind="hint">${A('changedHint')}<//>
      <${ItemList} name=${name} state="changed" count=${other} comparedAt=${found.compared_at} picked=${replace} onPick=${onReplace} />
      ${replace.size ? html`<${Note} kind="aside">${A('replaceWarn')}<//>` : null}
    <//>` : null}
    <${LeftOut} counts=${found.left_out} />`;
}

/** What the restore did. */
function Done({ result }) {
  const added = total(result.added);
  const replaced = total(result.replaced);
  const refused = result.not_written.map((i) => ({ key: i.id, k: nameOf(i), v: A(`reason.${i.reason}`) }));
  const more = result.not_written_count - refused.length;
  return html`
    <${Note} kind="lead">${added || replaced ? A('doneLead', { when: dateTime(result.backup.created_at) }) : A('doneNone')}<//>
    ${added ? html`<div><${SubHeading} level=${3} part>${A('added', { n: num(added) })}<//><${Facts} flush rows=${kindRows(result.added)} /></div>` : null}
    ${replaced ? html`<div><${SubHeading} level=${3} part>${A('replaced', { n: num(replaced) })}<//><${Facts} flush rows=${kindRows(result.replaced)} /></div>` : null}
    ${refused.length ? html`<div><${SubHeading} level=${3} part>${A('notWritten', { n: num(result.not_written_count) })}<//><${Facts} flush rows=${refused} />
      ${more > 0 ? html`<${Note} kind="hint">${A('notWrittenMore', { n: num(more) })}<//>` : null}</div>` : null}
    ${result.unknown_ids.length ? html`<${Note} kind="aside">${A('unknown', { n: num(result.unknown_ids.length) })}<//>` : null}
    <${LeftOut} counts=${result.left_out} />`;
}

export function RestoreOwnerDialog({ row, onClose, toBackups }) {
  return row ? html`<${Dialog} key=${row.name} name=${row.name} onClose=${onClose} toBackups=${toBackups} />` : null;
}

function Dialog({ name, onClose, toBackups }) {
  const [backups, setBackups] = useState(null);
  const [view, setView] = useState(null);
  const [backupId, setBackupId] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState(false);
  const [all, setAll] = useState(true);
  const [missing, setMissing] = useState(new Set());
  const [replace, setReplace] = useState(new Set());
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const body = useRef(null);

  const load = useCallback(async () => {
    try { setView((await getAccountRestore(name, { limit: 1 })).data); } catch (e) { setRefused(e.message); }
  }, [name]);
  useEffect(() => {
    load();
    // One account comes back only from a backup this server made.
    getBackups().then(({ data }) => {
      const own = data.backups.filter((b) => b.node_id === data.node_id);
      setBackups(own);
      setBackupId((now) => now || own[0]?.id || '');
    }, (e) => setRefused(e.message));
  }, [load]);
  useEffect(() => onLiveUpdate(['node-backups'], load), [load]);

  const comparedAt = view?.comparison?.compared_at;
  useEffect(() => { setAll(true); setMissing(new Set()); setReplace(new Set()); }, [comparedAt]);

  const stage = view ? stageOf(view, again) : 'loading';
  // The button that was pressed is gone at the next step: the keyboard goes to what replaced it.
  const before = useRef(stage);
  useEffect(() => {
    if (before.current !== stage && before.current !== 'loading') body.current?.focus();
    before.current = stage;
  }, [stage]);

  const chosen = stage === 'found' ? view.comparison.backup.id : backupId;
  const backup = backups?.find((b) => b.id === chosen);
  const locked = !!backup?.password && !password;
  const gone = total(view?.comparison?.missing);
  const picks = (all ? gone : missing.size) + replace.size;
  const problem = !again && view?.last_problem && !view.running ? view.last_problem : null;

  async function send(call) {
    if (busy) return;
    setBusy(true); setRefused('');
    try { await call(); setAgain(false); await load(); } catch (e) { setRefused(problemWords(e)); }
    setBusy(false);
  }
  const compare = () => { if (backup && !locked) send(() => compareAccount(name, { backup: backup.id, ...(password ? { password } : {}) })); };
  const restore = () => { if (picks && !locked) send(() => restoreAccount(name, requestOf({ backup: chosen, password, all, missing, replace }))); };
  const restart = () => { setRefused(''); setAgain(true); };

  const close = html`<${Action} control onClick=${onClose}>${stage === 'working' || stage === 'done' ? t('common.close') : t('common.cancel')}<//>`;
  const footer = {
    choose: html`${close}<${Loud} control disabled=${!backup || locked || busy} onClick=${compare}>${A('compare')}<//>`,
    found: html`${close}${total(view?.comparison?.missing) + total(view?.comparison?.changed)
      ? html`<${Loud} control danger=${replace.size > 0} disabled=${!picks || locked || busy} onClick=${restore}>${picks ? A('restore', { n: num(picks) }) : t('dashboard.backups.restore')}<//>` : null}`,
  }[stage] || close;
  const back = stage === 'found' || stage === 'done' ? html`<${Action} control onClick=${restart}>${A('again')}<//>` : null;

  return html`
    <${Modal} open size="lg" onClose=${onClose} title=${A('title', { name })} footer=${footer} footerStart=${back}>
      <div ref=${body} tabindex="-1">
        <${Stack} gap="medium">
          ${stage === 'loading' && !refused ? html`<${Note} kind="loading" />` : null}
          ${stage === 'choose' ? html`<${Note} kind="lead">${A('lead')}<//>
            <${Chooser} backups=${backups} backup=${backup} onBackup=${(id) => { setBackupId(id); setPassword(''); }}
              password=${password} onPassword=${setPassword} onEnter=${compare} onToBackups=${toBackups} />` : null}
          ${stage === 'working' ? html`<${Note} kind="loading">${A(view.running.what === 'account_check' ? 'comparing' : 'restoring')}<//>
            <${Note} kind="hint">${A('mayClose')}<//>` : null}
          ${stage === 'found' ? html`<${Found} name=${name} found=${view.comparison} all=${all} onAll=${setAll} missing=${missing} onMissing=${setMissing}
            replace=${replace} onReplace=${setReplace} />
            ${backup?.password && gone + total(view.comparison.changed) ? html`<${Password} value=${password} onInput=${setPassword} onEnter=${restore} />` : null}` : null}
          ${stage === 'done' ? html`<${Done} result=${view.last_restore} />` : null}
          ${refused || problem ? html`<${Note} kind="message" error>${refused || problemWords(problem)}<//>` : null}
        <//>
      </div>
    <//>`;
}
