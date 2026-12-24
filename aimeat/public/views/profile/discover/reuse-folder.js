/**
 * @file public/views/profile/discover/reuse-folder.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Settings, Discover, Data and content: one folder that somebody shares from their own
 *   computer. What the licence allows, whether the computer is connected, and the files. The person says
 *   once what they need them for; then a press downloads a file or brings it into a project, and each use
 *   is recorded. Below: what else the same person shares.
 *   The address: ?tab=discover&reuse=folder&folder=folder:<maker>/<id>.
 * @structure FolderPage({ ctx, id }) · FileRow
 * @usage html`<${FolderPage} ctx=${ctx} id=${id} />`  // discover/reuse.js
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a folder shared from the person's own computer).
 */
import { h } from 'preact';
import { useState, useEffect, useCallback } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { date, fmtBytes, num } from '/js/format.js';
import { swallowed } from '/js/swallowed.js';
import * as reuse from '/js/services/reuse.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageSection } from '/components/PageSection.js';
import { List, Row, Name, Desc, Doors, More } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Mark } from '/components/Mark.js';
import { crumb, rel } from './frame.js';
import { ImportedPanel, PartPick, ProjectPick, errWords, useBring, usePlaces } from './reuse-import.js';
import { licenceWords } from './reuse-mine.js';
import { termsWords } from './reuse-terms.js';

const m = (key, vars) => t('discover.material.' + key, vars);
const f = (key, vars) => m('folder.' + key, vars);
export const folderHref = (id) => `/v1/profile?tab=discover&reuse=folder&folder=${encodeURIComponent(id)}`;
/** The address on this server, whatever host name the reader uses for it. */
const pathOf = (url) => { const u = new URL(url, window.location.href); return u.pathname; };
const lastPart = (id) => id.split('/').pop();

/** The browser saves the file; the page stays. */
function save(url) {
  const a = document.createElement('a');
  a.href = url; a.download = '';
  document.body.appendChild(a); a.click(); a.remove();
}

/** Bring one file into a project, in the row's panel. */
function BringPanel({ file, said, places, project, onProject, onUsed }) {
  const [done, setDone] = useState(null);
  const { bring, busy, error, part } = useBring((d) => { setDone(d); onUsed(); });
  // The folder knows its files by their path, whatever the answer calls them.
  const go = (more) => bring({ ...said, ...project, language: getLocale(), ...more, file: file.path });
  const ready = !!said.purpose && !!project.ws && !busy;
  if (done) return html`<${ImportedPanel} done=${done} state=${{ busy, error, part: null }} onAgain=${go} />`;
  return html`
    <${ProjectPick} places=${places} project=${project} onChange=${onProject} hint=${f('importHint')} />
    ${said.purpose ? null : html`<${Note} kind="hint">${f('purposeFirst')}<//>`}
    ${busy ? html`<${Note} kind="loading">${m('importing')}<//>` : null}
    ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
    ${part ? html`<${PartPick} part=${part} disabled=${!ready} onBring=${go} />`
      : html`<${FormActions}><${Loud} control disabled=${!ready} onClick=${() => go()}>${m('import')}<//><//>`}`;
}

export function FolderPage({ ctx, id }) {
  const [info, setInfo] = useState(null);
  const [gone, setGone] = useState('');
  const [files, setFiles] = useState({ list: [], total: 0, next: null });
  const [q, setQ] = useState('');
  const [form, setForm] = useState({ purpose: '', work: '', name_visible: false });
  const [taken, setTaken] = useState({ base: '', urls: {}, credit: '' });
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState('');
  const [project, setProject] = useState({ organism_id: '', ws: '' });
  const [more, setMore] = useState([]);
  const places = usePlaces();
  const maker = info?.maker;

  const load = useCallback(async (ask = {}) => {
    try {
      const d = await reuse.lookAt({ id, ...ask });
      setInfo(d); setGone('');
      setFiles((cur) => ({ total: d.folder.total, next: d.folder.next, list: ask.from ? [...cur.list, ...d.folder.files] : d.folder.files }));
    } catch (err) { setGone(errWords(err)); }
  }, [id]);
  useEffect(() => { load(); }, [load]);
  // The computer connects and leaves, and files change: the first part of the list is read again.
  useEffect(() => {
    const again = () => load(q ? { q } : {});
    window.addEventListener('aimeat-live-update', again);
    return () => window.removeEventListener('aimeat-live-update', again);
  }, [load, q]);
  useEffect(() => {
    if (!maker) return;
    reuse.sharedBy(maker).then((d) => setMore((d?.items || []).filter((i) => i.id !== id))).catch((err) => swallowed('discover folder: more', err));
  }, [maker, id]);

  const said = { id, purpose: form.purpose.trim(), name_visible: form.name_visible, ...(form.work.trim() ? { work: form.work.trim() } : {}) };
  const urlOf = (file) => taken.urls[file.path] || (taken.base ? `${taken.base}/${lastPart(file.id)}` : '');
  /** Take one file or the whole folder. Answers the addresses, or null with the reason on the page. */
  const take = async (file) => {
    setBusy(file?.path || 'all'); setError('');
    try {
      const d = await reuse.takeMaterial({ ...said, ...(file ? { file: file.path } : {}) });
      const first = d.read.files[0];
      const left = d.read.left_today_bytes;
      if (file && left !== undefined && left < file.size && !file.kept_here) setError(m(file.size > d.read.daily_limit_bytes ? 'err.LARGER_THAN_DAILY_LIMIT' : 'err.DAILY_TRANSFER_LIMIT'));
      else if (file) save(pathOf(first.url));
      setTaken((cur) => (file
        ? { ...cur, urls: { ...cur.urls, [file.path]: pathOf(first.url) }, credit: cur.credit || d.credit }
        : { ...cur, base: pathOf(first.url).replace(/\/[^/]+$/, ''), credit: d.credit }));
    } catch (err) { setError(errWords(err)); }
    setBusy('');
  };

  const page = (body, title = f('title')) => html`
    <${SettingsPage} name="dv" page
      crumb=${crumb({ ...ctx, pickView: () => ctx.setScope('own') }, [t('discover.scope.material'), title])}
      title=${title} help="concept.sharedFolder" desc=${info?.description || ''}
      rail=${{ title: t('discover.cover.railTitle'), groups: [{ label: m('title'), items: [{ back: true, key: 'back', label: f('back'), href: '/v1/profile?tab=discover&reuse=find' }] }] }}>
      ${body}
    <//>`;
  if (gone && !info) return page(html`<${Note} kind="message" error>${gone}<//>`);
  if (!info) return page(html`<${Note} kind="loading" />`);

  const { connected, last_seen } = info.folder;
  const can = (file) => connected || file.kept_here;
  const ready = !!said.purpose && !busy;
  return page(html`
    <${PageSection} id="df-take" num="01" title=${f('secTake')} first=${true}>
      <${Facts} rows=${[
        { k: f('maker'), v: info.maker },
        { k: f('licence'), v: html`${info.terms.url ? html`<${Action} small soft href=${info.terms.url} newTab>${info.terms.name || licenceWords(info)}<//>` : licenceWords(info)}`, sub: termsWords(info.terms) },
        { k: f('computer'), v: html`<${Mark} kind="status" tone=${connected ? 'fine' : 'off'}>${connected ? f('on') : f('off')}<//>`, sub: connected ? undefined : [last_seen ? f('seen', { when: rel(last_seen) }) : '', f('offHint')].filter(Boolean).join(' ') },
        ...(taken.credit ? [{ k: m('credit'), v: html`${taken.credit} <${Action} small soft copy=${taken.credit} copiedLabel=${t('common.copied')}>${m('copyCredit')}<//>` }] : []),
      ]} />
      <${PageSection} plain first>
      <${Fields} cols=${2}>
        <${TextField} label=${m('purpose')} value=${form.purpose} maxLength=${500} placeholder=${m('purposeEx')} hint=${m('purposeHint')} onInput=${(v) => setForm((x) => ({ ...x, purpose: v }))} />
        <${TextField} label=${m('work')} value=${form.work} maxLength=${300} placeholder=${m('workEx')} hint=${m('workHint')} onInput=${(v) => setForm((x) => ({ ...x, work: v }))} />
      <//>
      <${Check} checked=${form.name_visible} onChange=${(v) => setForm((x) => ({ ...x, name_visible: v }))}>${m('nameVisible', { maker: info.maker })}<//>
      <//>
    <//>
    <${PageSection} id="df-files" num="02" title=${m('files')} count=${num(files.total)}
      doors=${taken.base ? null : html`<${Action} small disabled=${!ready} onClick=${() => take(null)}>${f('takeAll')}<//>`}>
      ${taken.base ? html`<${Note} kind="message">${f('allTaken')}<//>` : !said.purpose ? html`<${Note} kind="hint">${f('purposeFirst')}<//>` : null}
      <${TextField} search ariaLabel=${f('findFile')} placeholder=${f('findFile')} value=${q} onInput=${(v) => { setQ(v); load(v.trim() ? { q: v } : {}); }} />
      ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
      <${List} cols="name-desc-doors" empty=${f('noFile')}>
        ${files.list.map((x) => {
          const url = urlOf(x);
          const dir = x.path.split('/').slice(0, -1).join(' / ');
          return html`<${Row} key=${x.path} open=${open === x.path}
              panel=${html`<${BringPanel} file=${x} said=${said} places=${places} project=${project} onProject=${setProject} onUsed=${() => {}} />`}>
            <${Name} clip=${2} meta=${[dir, fmtBytes(x.size), date(x.modified)].filter(Boolean).join(' · ')}>${x.path.split('/').pop()}<//>
            <${Desc}>${x.table ? f('isTable') : ''}${!connected && x.kept_here ? ` ${f('keptHere')}` : ''}<//>
            <${Doors}>
              ${url ? html`<${Action} small row href=${url} download=${true} disabled=${!can(x)}>${f('again')}<//>`
                : html`<${Action} small row disabled=${!ready || !can(x)} onClick=${() => take(x)}>${busy === x.path ? f('taking') : f('download')}<//>`}
              <${Action} small row soft expanded=${open === x.path} disabled=${!can(x)} onClick=${() => setOpen(open === x.path ? '' : x.path)}>${m('import')}<//>
            <//>
          <//>`;
        })}
      <//>
      ${files.next !== null ? html`<${More} onMore=${() => load({ ...(q.trim() ? { q } : {}), from: files.next })} label=${t('discover.cover.showMore', { n: num(files.total - files.list.length) })} />` : null}
    <//>
    ${more.length ? html`<${PageSection} id="df-more" num="03" title=${f('moreOf', { maker: info.maker })} count=${more.length}>
      <${List} cols="name-desc-doors">
        ${more.map((i) => html`<${Row} key=${i.id}>
          <${Name} clip=${2} meta=${licenceWords(i)} href=${i.folder ? folderHref(i.id) : `/v1/profile?tab=discover&reuse=find&q=${encodeURIComponent(i.title)}`}>${i.title}<//>
          <${Desc}>${i.description}<//>
          <${Doors}><//>
        <//>`)}
      <//>
    <//>` : null}`, info.title);
}
