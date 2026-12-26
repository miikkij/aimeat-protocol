/**
 * @file public/views/profile/discover/reuse-folders.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings, Discover, Data and content: the folders of this computer that the person picked
 *   in the AIMEAT Desktop app. They look at the files, choose the licence and who may find the folder,
 *   and share it. Nothing is chosen for them. The files stay on the computer; chosen ones may be kept on
 *   the joined AIMEAT too, so that they can be had while the computer is off.
 *   The address: ?tab=discover&reuse=folders.
 * @structure FoldersPage({ ctx }) · FolderSection · FilesPart
 * @usage html`<${FoldersPage} ctx=${ctx} />`  // discover/reuse.js
 * @version-history
 *   v1.1.0 — 2026-12-26 — The limit of one account and what this computer shares of it; and when the joined AIMEAT
 *     has not heard that a share ended, one line says how many files can still be downloaded there.
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, tn } from '/js/i18n.js';
import { date, fmtBytes, num } from '/js/format.js';
import * as reuse from '/js/services/reuse.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageSection } from '/components/PageSection.js';
import { PageStart } from '/components/PageStart.js';
import { List, Row, Name, Desc, Doors, More } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Choice } from '/components/Choice.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { useConfirm } from '/components/Modal.js';
import { crumb } from './frame.js';

const f = (key, vars) => t('discover.material.folder.' + key, vars);
/** The open licences a person may choose, the most usual first. */
const LICENCES = [['CC-BY-4.0', 'by'], ['CC-BY-SA-4.0', 'bySa'], ['CC-BY-NC-4.0', 'byNc'], ['CC0-1.0', 'cc0']];
const LEFT_OUT = ['secret', 'program', 'hidden', 'system', 'link', 'unreadable'];
const FEDERATION = '/v1/admin?tab=federation';

/** A refusal in the page's language, else the node's own words. */
function wordsOf(err) {
  const key = `discover.material.folder.err.${err?.code}`;
  const words = err?.code ? t(key) : key;
  return words !== key ? words : err?.message || t('discover.material.err.other');
}

function FilesPart({ folder, onChanged }) {
  const [q, setQ] = useState('');
  const [files, setFiles] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback((ask) => reuse.myFolderFiles(folder.id, ask)
    .then((d) => setFiles((cur) => ({ ...d, files: ask.from ? [...cur.files, ...d.files] : d.files })))
    .catch((err) => setError(wordsOf(err))), [folder.id]);
  useEffect(() => { load({}); }, [load, folder.files, folder.kept]);
  const keep = async (x) => {
    setError('');
    try { onChanged(await reuse.changeMyFolder(folder.id, x.kept ? { release: [x.path] } : { keep: [x.path] })); await load(q.trim() ? { q } : {}); }
    catch (err) { setError(wordsOf(err)); }
  };
  if (!files) return error ? html`<${Note} kind="message" error>${error}<//>` : html`<${Note} kind="loading" />`;
  return html`
    <${TextField} search ariaLabel=${f('findFile')} placeholder=${f('findFile')} value=${q} onInput=${(v) => { setQ(v); load(v.trim() ? { q: v } : {}); }} />
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
    <${List} cols="name-desc-doors" empty=${f('noFile')}>
      ${files.files.map((x) => html`<${Row} key=${x.path}>
        <${Name} clip=${2} meta=${[fmtBytes(x.size), date(x.modified)].join(' · ')}>${x.path}<//>
        <${Desc}>${x.kept ? f('isKept') : ''}<//>
        <${Doors}>${folder.state === 'shared' ? html`<${Action} small row soft onClick=${() => keep(x)}>${x.kept ? f('release') : f('keep')}<//>` : null}<//>
      <//>`)}
    <//>
    ${files.next !== null ? html`<${More} onMore=${() => load({ ...(q.trim() ? { q } : {}), from: files.next })} label=${t('discover.cover.showMore', { n: num(files.total - files.files.length) })} />` : null}`;
}

/** A share that ended here before the joined AIMEAT heard of it: how many files can still be downloaded there. */
function endedWords({ title, url, kept }) {
  return kept ? tn('discover.material.folder.endedKept', kept, { title, url }) : f('endedNotHeard', { title, url });
}

function FolderSection({ folder, num: no, first, data, onChanged, onEnded }) {
  const shared = folder.state === 'shared';
  const usable = shared || folder.state === 'chosen';
  const orgOf = (v) => (v || '').split(',').filter((p) => p.startsWith('organism:')).map((p) => p.slice(9));
  const [form, setForm] = useState(() => ({
    title: folder.title || folder.folder, description: folder.description || '', license: folder.license || '', attribution: folder.attribution || '',
    // Before the folder is shared, who finds it is the person's own choice every time, whoever prepared the other words.
    who: shared ? (folder.visibility === 'members' ? 'members' : 'organisms') : '', orgs: shared ? orgOf(folder.visibility) : [],
  }));
  const [state, setState] = useState({ busy: false, error: '', said: '' });
  const [showFiles, setShowFiles] = useState(false);
  const { confirm, ConfirmUI } = useConfirm();
  const set = (patch) => setForm((x) => ({ ...x, ...patch }));
  const orgs = data.organisms || [];
  const audience = form.who === 'members' ? 'members' : form.who === 'organisms' && form.orgs.length ? form.orgs.map((o) => `organism:${o}`).join(',') : '';
  const ready = form.title.trim() && form.license && audience && data.joined;
  const run = async (call, said) => {
    setState({ busy: true, error: '', said: '' });
    try { onChanged(await call()); setState({ busy: false, error: '', said }); }
    catch (err) { setState({ busy: false, error: wordsOf(err), said: '' }); }
  };
  const send = () => run(() => reuse.changeMyFolder(folder.id, {
    title: form.title.trim(), description: form.description.trim(), license: form.license, attribution: form.attribution.trim(), visibility: audience, share: true,
  }), shared ? f('saved') : f('sharedNow'));
  const end = async () => {
    const r = await reuse.endMyFolder(folder.id);
    // This section goes with the folder, so the page keeps the line. A folder that was not shared left nothing there.
    onEnded(shared && r.told === false ? { title: folder.title || folder.folder, url: data.joined?.url || '', kept: r.kept || 0 } : null);
    return r;
  };
  const stop = () => confirm(f('stopAsk', { title: folder.title || folder.folder }), () => run(end, ''), { title: f('stopTitle'), confirmLabel: f('stop'), danger: true });
  const licence = LICENCES.some(([id]) => id === form.license) || !form.license ? [] : [{ value: form.license, label: form.license }];
  const out = LEFT_OUT.filter((k) => folder.left_out?.[k]).map((k) => f('out.' + k, { n: num(folder.left_out[k]) }));
  return html`<${PageSection} id=${`mf-${folder.id}`} num=${no} title=${folder.title || folder.folder} first=${first}>
    <${Facts} rows=${[
      { k: f('state'), v: html`<${Mark} kind="status" tone=${shared ? 'fine' : usable ? 'off' : 'attention'}>${f('state_' + (shared ? 'shared' : usable ? 'chosen' : 'refused'))}<//>`,
        sub: shared ? f('sharedSince', { date: date(folder.shared_at), url: data.joined?.url || '' }) : usable ? undefined : f('refused.' + folder.state) },
      ...(folder.path ? [{ k: f('place'), v: folder.path, mono: true }] : []),
      ...(folder.files !== undefined ? [{ k: t('discover.material.files'), v: `${num(folder.files)} · ${fmtBytes(folder.bytes)}`, sub: folder.too_many ? f('tooMany', { n: num(folder.listed_at_most) }) : undefined,
        action: usable && folder.files ? html`<${Action} small soft expanded=${showFiles} onClick=${() => setShowFiles((v) => !v)}>${showFiles ? f('hideFiles') : f('showFiles')}<//>` : null }] : []),
      ...(out.length ? [{ k: f('leftOut'), v: out.join(', '), sub: f('leftOutHint') }] : []),
      ...(folder.kept ? [{ k: f('keptN'), v: num(folder.kept) }] : []),
    ]} />
    ${usable ? html`
      ${showFiles ? html`<${PageSection} plain first><${FilesPart} folder=${folder} onChanged=${onChanged} /><//>` : null}
      <${PageSection} plain first>
      <${Fields} cols=${2}>
        <${TextField} label=${f('fTitle')} value=${form.title} maxLength=${200} onInput=${(v) => set({ title: v })} />
        <${TextField} label=${f('fCredit')} value=${form.attribution} maxLength=${300} placeholder=${f('fCreditEx')} hint=${f('fCreditHint')} onInput=${(v) => set({ attribution: v })} />
        <${TextArea} wide label=${f('fDesc')} value=${form.description} rows=${3} maxLength=${4000} hint=${f('fDescHint')} onInput=${(v) => set({ description: v })} />
      <${Choice} wide boxed dot cols=${2} name=${`lic-${folder.id}`} label=${f('fLicence')} value=${form.license} onChange=${(v) => set({ license: v })}
        options=${[...LICENCES.map(([id, k]) => ({ value: id, label: f('lic.' + k), hint: f('licHint.' + k) })), ...licence]} />
      <${Choice} wide boxed dot cols=${2} name=${`who-${folder.id}`} label=${f('fWho')} value=${form.who} onChange=${(v) => set({ who: v })}
        options=${[
          { value: 'members', label: f('who.members'), hint: f('whoHint.members', { url: data.joined?.url || '' }) },
          { value: 'organisms', label: f('who.organisms'), hint: f(orgs.length ? 'whoHint.organisms' : data.organisms ? 'whoHint.noOrganisms' : 'whoHint.notConnected', { url: data.joined?.url || '' }), disabled: !orgs.length },
        ]} />
      ${form.who === 'organisms' ? html`<${Choice} wide multi label=${f('fOrgs')} value=${form.orgs} onChange=${(v) => set({ orgs: v })} options=${orgs.map((o) => [o.id, o.name])} />` : null}
      <//>
      <${PageSection} plain first>
      <${FormActions}>
        <${Loud} control disabled=${state.busy || !ready} onClick=${send}>${shared ? f('save') : f('share')}<//>
        <${Action} tone="danger" disabled=${state.busy} onClick=${stop}>${shared ? f('stop') : f('remove')}<//>
      <//>
      ${state.error ? html`<${Note} kind="message" error>${state.error}<//>` : null}
      ${state.said ? html`<${Note} kind="message">${state.said}<//>` : null}
      <//>
      <//>`
      : html`<${FormActions}><${Action} tone="danger" disabled=${state.busy} onClick=${stop}>${f('remove')}<//><//>`}
    <${ConfirmUI} />
  <//>`;
}

export function FoldersPage({ ctx }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [ended, setEnded] = useState(null);
  const load = useCallback(() => reuse.myFolders().then((d) => { setData(d); setError(''); }).catch((err) => setError(wordsOf(err))), []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    window.addEventListener('aimeat-live-update', load);
    return () => window.removeEventListener('aimeat-live-update', load);
  }, [load]);
  const folders = data?.folders || [];
  return html`
    <${SettingsPage} name="dv" page
      crumb=${crumb({ ...ctx, pickView: () => ctx.setScope('own') }, [t('discover.scope.material'), f('mine')])}
      title=${f('mine')} help="concept.sharedFolder" desc=${f('mineDesc')} start=${html`<${PageStart} id="sharedFolders" />`}
      rail=${{ title: t('discover.cover.railTitle'), groups: [{ label: t('discover.material.title'), items: [{ back: true, key: 'back', label: f('back'), href: '/v1/profile?tab=discover&reuse=find' }] }] }}>
      ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      ${!data ? (error ? null : html`<${Note} kind="loading" />`) : html`
        ${data.joined ? null : html`<${Note} kind="aside">${f('notJoined')} <${Action} small soft href=${FEDERATION}>${f('join')}<//><//>`}
        ${data.joined && !data.organisms ? html`<${Note} kind="hint">${f('notConnected', { url: data.joined.url })} <${Action} small soft href=${FEDERATION}>${f('connect')}<//><//>` : null}
        ${ended ? html`<${Note} kind="aside" role="status">${endedWords(ended)}<//>` : null}
        ${folders.length ? null : html`<${Note} kind="lead">${f(data.desktop ? 'pickFirst' : 'needsDesktop')}<//>`}
        ${folders.map((x, i) => html`<${FolderSection} key=${x.id} folder=${x} num=${String(i + 1).padStart(2, '0')} first=${i === 0} data=${data} onChanged=${load} onEnded=${setEnded} />`)}
        ${folders.length ? html`<${Note} kind="hint">${f('pickMore')}<//>` : null}
        ${folders.length ? html`<${Note} kind="hint">${f('limit', { n: num(data.shared_files), max: num(data.file_limit) })}<//>` : null}`}
    <//>`;
}
