/**
 * @file public/views/admin/maintenance-tab.backups.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The backups on the admin Maintenance page. A backup is the whole server in one file:
 *   made with one press while the server runs, downloaded with a password, brought from a file, put
 *   back with one press and a question. After a restore the page says what came back and offers the
 *   way back to what was here before. What runs on the server arrives over the live stream
 *   ('node-backups'); nothing here asks on a timer.
 * @structure BackupsSections · RestoreDialog · DownloadDialog · LastRestore
 * @usage <BackupsSections restoreOld={fn} showOk={fn} showErr={fn} />
 * @version-history
 *   v1.2.0 — 2027-01-02 — The latest restore says how many accounts of the backup were erased after it.
 *   v1.1.0 — 2026-12-29 — Says when the server reads a backup for one account (owners-tab.restore.js).
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { h, Fragment } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { dateTime, num } from '/js/format.js';
import { formatBytes } from '/js/utils.js';
import { onLiveUpdate } from '/lib/live-updates.js';
import { getBackups, makeBackup, restoreBackup, removeBackup } from '/js/services/admin.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Cell, Doors } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Mark, Marks, Code } from '/components/Mark.js';
import { Facts } from '/components/Facts.js';
import { FileDrop } from '/components/FileDrop.js';
import { TextField } from '/components/TextField.js';
import { Modal, useConfirm } from '/components/Modal.js';
import { Row as Line, Stack } from '/components/Layout.js';
import { downloadBackupFile, kindOfFile, uploadBackupFile } from './maintenance-tab.backup-files.js';

const html = htm.bind(h);
const B = (key, params) => t('dashboard.backups.' + key, params);
const MIN_PASSWORD = 8;
const STORAGE_NAMES = { 'postgres-kysely': 'PostgreSQL', sqlite: 'SQLite' };

/** What went wrong in the reader's words; the server's own sentence for a problem with no words here. */
function problemWords(p) {
  const key = `dashboard.backups.problem.${p.code}`;
  const words = t(key);
  return words && words !== key ? words : p.message;
}
const share = (job) => Math.min(100, Math.floor((job.done / Math.max(job.of, 1)) * 100));
const names = (list) => html`<${Marks}>${list.map((n) => html`<${Code} key=${n}>${n}<//>`)}<//>`;

/** The password a downloaded backup gets. */
function DownloadDialog({ backup, onClose, onDone }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState('');
  const short = password.length < MIN_PASSWORD;
  async function go() {
    if (short || busy) return;
    setBusy(true);
    try { if (await downloadBackupFile(backup, password)) onDone(); } catch (e) { setRefused(problemWords(e)); }
    setBusy(false);
  }
  return html`
    <${Modal} open onClose=${onClose} title=${B('downloadTitle')} size="sm" footer=${html`
      <${Action} control onClick=${onClose}>${t('common.cancel')}<//>
      <${Loud} control disabled=${short || busy} onClick=${go}>${busy ? B('downloading') : B('download')}<//>`}>
      <${Stack} gap="medium">
        <${Note} kind="caption" size="medium">${B('downloadBody')}<//>
        <${TextField} label=${B('newPassword')} hint=${B('newPasswordHint', { n: MIN_PASSWORD })} value=${password}
          secret autoComplete="new-password" autoFocus onInput=${setPassword} onEnter=${go} />
        ${refused ? html`<${Note} kind="message" error>${refused}<//>` : null}
      <//>
    <//>`;
}

/**
 * The question before a restore, open until the server restarts: it asks for the password of a file
 * that has one, and for the code from the server's log when another server made the file.
 */
function RestoreDialog({ backup, view, onClose }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [asked, setAsked] = useState(false);
  const [refused, setRefused] = useState('');
  const reading = view.running?.what === 'restore';
  const problem = asked && !reading && view.last_problem?.id === backup.id ? view.last_problem : null;
  const waiting = asked && view.restore_waiting;
  const needsCode = problem?.code === 'CODE_REQUIRED' || code !== '';
  const missing = (backup.password && !password) || (problem?.code === 'CODE_REQUIRED' && !code);
  async function go() {
    if (missing || reading || waiting) return;
    setRefused('');
    try {
      await restoreBackup(backup.id, { confirm: backup.node_id, ...(password ? { password } : {}), ...(code ? { code } : {}) });
      setAsked(true);
    } catch (e) { setRefused(problemWords(e)); }
  }
  const body = waiting
    ? html`<${Note} kind="caption" size="medium">${view.restarts_itself ? B('restarting') : B('restartNeeded')}<//>`
    : html`
      <${Stack} gap="medium">
        <${Note} kind="caption" size="medium">${B('restoreBody', { when: dateTime(backup.created_at) })}<//>
        ${backup.node_id !== view.node_id ? html`<${Note} kind="aside">${B('otherServer', { node: backup.node_id, here: view.node_id })}<//>` : null}
        ${backup.password ? html`<${TextField} label=${B('password')} hint=${B('passwordHint')} value=${password} secret autoComplete="off" autoFocus onInput=${setPassword} onEnter=${go} />` : null}
        ${problem?.code === 'CODE_REQUIRED' ? html`<${Note} kind="aside">${problemWords(problem)}<//>` : null}
        ${needsCode ? html`<${TextField} label=${B('code')} hint=${B('codeHint')} value=${code} noManager code onInput=${setCode} onEnter=${go} />` : null}
        ${reading ? html`<${Note} kind="caption" size="medium">${B('readingFile', { n: share(view.running) })}<//>` : null}
        ${refused ? html`<${Note} kind="message" error>${refused}<//>` : problem && problem.code !== 'CODE_REQUIRED' ? html`<${Note} kind="message" error>${problemWords(problem)}<//>` : null}
      <//>`;
  return html`
    <${Modal} open onClose=${onClose} title=${waiting ? B('restartingTitle') : B('restoreTitle')} size="sm" footer=${waiting ? null : html`
      <${Action} control onClick=${onClose}>${t('common.cancel')}<//>
      <${Loud} control danger disabled=${missing || reading} onClick=${go}>${B('restore')}<//>`}>${body}<//>`;
}

/** How the last restore went, what it wrote, and the way back. */
function LastRestore({ number, note, back, waitingFiles, onBack }) {
  const rows = note.ok ? [
    { key: 'what', k: B('last.from'), v: note.backup?.created_at ? dateTime(note.backup.created_at) : note.backup?.id, sub: B('last.rows', { tables: num(note.tables), rows: num(note.rows) }) },
    note.erased_again > 0 && { key: 'erased', k: B('last.erased'), v: num(note.erased_again), sub: B('last.erasedSub') },
    note.settings_written.length && { key: 'written', k: B('last.written'), v: names(note.settings_written), sub: B('last.writtenSub', { file: note.env_file || '.env' }) },
    note.settings_unwritten.length && { key: 'unwritten', k: B('last.unwritten'), v: names(note.settings_unwritten), sub: B('last.unwrittenSub') },
    note.settings_kept.length && { key: 'kept', k: B('last.kept'), v: names(note.settings_kept), sub: B('last.keptSub') },
    note.machine_settings.length && { key: 'machine', k: B('last.machine'), v: names(note.machine_settings), sub: B('last.machineSub') },
    note.tables_kept.length && { key: 'tables', k: B('last.tables'), v: names(note.tables_kept), sub: B('last.tablesSub') },
    waitingFiles > 0 && { key: 'files', k: B('last.files'), v: num(waitingFiles), sub: B('last.filesSub') },
    note.set_aside && { key: 'aside', k: B('last.aside'), v: html`<${Code}>${note.set_aside}<//>`, sub: B('last.asideSub') },
  ] : [];
  return html`
    <${Section} num=${number} title=${B('last.title')}
      doors=${note.ok && back ? html`<${Action} small onClick=${() => onBack(back)}>${B('last.back')}<//>` : null}>
      <${Note} kind="lead">${note.ok ? B('last.ok', { when: dateTime(note.at) }) : B('last.failed', { when: dateTime(note.at) })}<//>
      ${note.ok ? html`<${Facts} rows=${rows} />` : html`<${Note} kind="message" error>${note.problem}<//>`}
      ${note.ok && back ? html`<${Note} kind="hint">${B('last.backHint')}<//>` : null}
    <//>`;
}

/** Sections 03 and 04 of the Maintenance page. `restoreOld(file)` takes the older JSON file. */
export function BackupsSections({ restoreOld, showOk, showErr }) {
  const [view, setView] = useState(null);
  const [failed, setFailed] = useState('');
  const [upload, setUpload] = useState(null);
  const [download, setDownload] = useState(null);
  const [restore, setRestore] = useState(null);
  const { confirm, ConfirmUI } = useConfirm();

  const load = useCallback(async () => {
    try { setView((await getBackups()).data); setFailed(''); } catch (e) { setFailed(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onLiveUpdate(['node-backups'], load), [load]);

  // The restart ended the restore: the dialog that waited for it closes.
  const restoredAt = view?.last_restore?.at;
  useEffect(() => { if (restoredAt) setRestore((r) => (r && r.before !== restoredAt ? null : r)); }, [restoredAt]);

  if (!view) return html`<${Section} num="03" title=${B('title')}><${Note} kind=${failed ? 'message' : 'loading'} error=${!!failed}>${failed || null}<//><//>`;

  const askRestore = (backup) => setRestore({ backup, before: restoredAt });
  const job = view.running;
  // The restore's dialog asks for a missing code; the page itself names only what failed.
  const problem = !restore && view.last_problem?.code !== 'CODE_REQUIRED' && view.last_problem;
  const onPage = view.restore_with === 'page';
  const other = view.backups.length > 0 && view.last_restore ? view.backups.find((b) => b.id === view.last_restore.safety_copy) : null;

  async function make() {
    try { await makeBackup(); await load(); } catch (e) { showErr(problemWords(e)); }
  }
  async function bring([file]) {
    try {
      const kind = await kindOfFile(file);
      if (kind === 'json') { restoreOld(file); return; }
      if (kind === 'other') { showErr(B('problem.NOT_A_BACKUP')); return; }
      setUpload(0);
      const id = await uploadBackupFile(file, setUpload);
      const next = (await getBackups()).data;
      setView(next);
      const brought = next.backups.find((b) => b.id === id);
      if (brought && next.restore_with === 'page') askRestore(brought);
    } catch (e) { showErr(problemWords(e)); }
    setUpload(null);
  }
  function save(backup) {
    if (!backup.password) { setDownload(backup); return; }
    downloadBackupFile(backup).then((done) => { if (done) showOk(B('downloaded')); }, (e) => showErr(problemWords(e)));
  }
  function askRemove(backup) {
    confirm(B('removeAsk', { when: dateTime(backup.created_at) }), async () => {
      try { await removeBackup(backup.id); await load(); } catch (e) { showErr(problemWords(e)); }
    }, { danger: true, confirmLabel: B('remove') });
  }

  const row = (b) => html`
    <${Row} key=${b.id}>
      <${Name} meta=${[formatBytes(b.size), STORAGE_NAMES[b.storage] || b.storage, `AIMEAT ${b.version}`, b.node_id !== view.node_id && b.node_id].filter(Boolean).join(' · ')}>${dateTime(b.created_at)}<//>
      <${Cell} line>
        ${b.kind === 'made' ? null : html`<${Mark} kind="status" tone="off">${B('kind.' + b.kind)}<//>`}
        ${b.password ? html`<${Mark} kind="status" tone="off">${B('hasPassword')}<//>` : null}
      <//>
      <${Doors} menu=${[{ label: B('remove'), danger: true, onClick: () => askRemove(b) }]}>
        <${Action} small onClick=${() => save(b)}>${B('download')}<//>
        ${onPage ? html`<${Action} small disabled=${!!job} onClick=${() => askRestore(b)}>${B('restore')}<//>` : null}
      <//>
    <//>`;

  return html`
    <${Fragment}>
      <${Section} num="03" title=${B('title')}
        doors=${html`<${FileDrop} button=${B('bring')} soft accept=".aimeat-backup,.json" disabled=${upload !== null} onFiles=${bring} />`}>
        <${Note} kind="lead">${B('lead')}<//>
        <${Stack} gap="medium">
          <${Line} wrap gap="medium">
            <${Loud} disabled=${!!job} onClick=${make}>${B('make')}<//>
            <${Note} kind="hint" inline>${job?.what === 'backup' ? B('phase.' + job.phase, { n: share(job) })
              : job?.owner ? B('oneAccount', { name: job.owner })
              : upload !== null ? B('bringing', { n: Math.floor(upload * 100) }) : B('makeHint')}<//>
          <//>
          ${problem ? html`<${Note} kind="message" error>${problemWords(problem)}<//>` : null}
          <${List} cols="name-tag-doors" rows=${view.backups} render=${row} empty=${B('none')} />
          <${Note} kind="hint">${B('keepElsewhere')} ${B('folder')} <${Code}>${view.folder}<//><//>
          ${onPage ? null : html`<${Note} kind="aside">${B('manyProcesses')} <${Code}>aimeat restore FILE<//><//>`}
        <//>
      <//>
      ${view.last_restore ? html`<${LastRestore} number="04" note=${view.last_restore} back=${onPage ? other : null}
        waitingFiles=${view.files_waiting} onBack=${askRestore} />` : null}
      ${download ? html`<${DownloadDialog} backup=${download} onClose=${() => setDownload(null)}
        onDone=${() => { setDownload(null); showOk(B('downloaded')); }} />` : null}
      ${restore ? html`<${RestoreDialog} key=${restore.backup.id} backup=${restore.backup} view=${view} onClose=${() => setRestore(null)} />` : null}
      <${ConfirmUI} />
    <//>`;
}
