/**
 * @file public/views/profile/discover/reuse.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Discover page's fourth scope, Material: the same search field asks this AIMEAT, the
 *   other AIMEATs where the person has an account and the open data catalogues, and each result says in
 *   words what its licence allows. A press takes one into use and shows how to read it and the line that
 *   credits its maker; a table is brought into a workspace with its source and licence (reuse-import.js).
 *   A folder on somebody's own computer has a page of its own (reuse-folder.js), and so have the folders
 *   of this computer (reuse-folders.js). A search can be saved, or become a request (reuse-watch.js). Below: what the person has used,
 *   who uses their own material, and what their agents may buy (reuse-mine.js).
 *
 *   The address says where the page opens: ?tab=discover&reuse=find&q=…, &reuse=uses, &reuse=rule,
 *   &reuse=watches, &reuse=folder&folder=…, &reuse=folders.
 * @structure ReuseView(ctx) · Material · ResultRow · TakePanel · DonePanel · TakenPanel
 * @usage html`<${ReuseView} ctx=${ctx} />`  // discover-tab.js, while the scope is material
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 *   v1.1.0 — 2026-12-24 — An item that is a table is brought into a workspace.
 *   v1.2.0 — 2026-12-24 — Folders on people's own computers, and saved searches.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t, getLocale } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { getNodeId } from '/js/services/auth.js';
import { fmtMoney } from '/js/utils.js';
import * as reuse from '/js/services/reuse.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageSection } from '/components/PageSection.js';
import { PageStart } from '/components/PageStart.js';
import { QuestionDesk } from '/components/QuestionDesk.js';
import { List, Row, Name, Desc, Doors, More } from '/components/List.js';
import { Action, Actions, Loud } from '/components/Action.js';
import { Fields, FormActions } from '/components/Field.js';
import { TextField } from '/components/TextField.js';
import { Check } from '/components/Check.js';
import { Choice } from '/components/Choice.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { Hint } from '/components/Hint.js';
import { deskScopes, crumb, rel } from './frame.js';
import { ImportedPanel, PartPick, ProjectPick, errWords, useBring, usePlaces } from './reuse-import.js';
import { FolderPage, folderHref } from './reuse-folder.js';
import { FoldersPage } from './reuse-folders.js';
import { USES, termsWords } from './reuse-terms.js';
import { NotFound, SecWatches } from './reuse-watch.js';
import { SecRule, SecUsers, SecUses, licenceWords, makerWords, placeWords } from './reuse-mine.js';

const m = (key, vars) => t('discover.material.' + key, vars);
const ROWS_SHOWN = 10;
const cutWords = (s) => (s && s.length > 180 ? s.slice(0, 180).replace(/\s+\S*$/, '') + '…' : s || '');
const priceWords = (p) => (p ? m('priceOf', { price: fmtMoney(p.amount, p.currency) }) : m('free'));
/** An open data catalogue is told nothing about a use, so its maker sees neither the purpose nor a name. */
const makerIsTold = (item) => /^(pkg|offer):/.test(item.id);
const web = (v) => (/^https?:\/\//.test(v || '') ? v : undefined);

function TakenPanel({ taken }) {
  const read = taken.read || {};
  const files = (read.works || read.files || []).slice(0, 50);
  return html`
    <${Note} kind="lead">${m('taken')}<//>
    <${Facts} rows=${[
      { k: m('credit'), v: html`${taken.credit} <${Action} small soft copy=${taken.credit} copiedLabel=${t('common.copied')}>${m('copyCredit')}<//>` },
      ...(files.length ? [{ k: m('files'), v: files.map((f) => html`<${Action} key=${f.url} small soft href=${web(f.url)} newTab>${f.title || f.format || f.url}<//>`) }] : []),
      ...(!files.length && web(taken.receipt?.material?.address) ? [{ k: m('open'), v: html`<${Action} small soft href=${web(taken.receipt.material.address)} newTab>${m('openPage')}<//>` }] : []),
    ]} />
    ${read.tool ? html`<${Hint}>${m('askAi', { title: taken.receipt?.material?.title || '' })}<//>` : null}`;
}

function TakePanel({ item, uses, onTaken, onImported, places, project, onProject }) {
  const [form, setForm] = useState({ purpose: '', work: '', name_visible: false });
  const [taking, setTaking] = useState(false);
  const [error, setError] = useState('');
  const { bring, busy: bringing, error: notBrought, part } = useBring(onImported);
  const busy = taking || bringing;
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const said = { id: item.id, purpose: form.purpose.trim(), uses, name_visible: form.name_visible, ...(form.work.trim() ? { work: form.work.trim() } : {}) };
  const take = async () => {
    setTaking(true); setError('');
    try {
      onTaken(await reuse.takeMaterial({
        ...said,
        ...(item.price ? { accept_price: item.price.amount, accept_currency: item.price.currency } : {}),
      }));
    } catch (err) { setError(errWords(err)); }
    setTaking(false);
  };
  const bringIt = (more) => { setError(''); bring({ ...said, ...project, language: getLocale(), ...more }); };
  const named = !!form.purpose.trim();
  const takeOnly = html`<${Action} small disabled=${busy || !named} onClick=${take}>${m('takeOnly')}<//>`;
  return html`
    <${Fields} cols=${2}>
      <${TextField} label=${m('purpose')} value=${form.purpose} maxLength=${500} placeholder=${m('purposeEx')} hint=${m(makerIsTold(item) ? 'purposeHint' : 'purposeHintOwn')} onInput=${(v) => set({ purpose: v })} />
      <${TextField} label=${m('work')} value=${form.work} maxLength=${300} placeholder=${m('workEx')} hint=${m('workHint')} onInput=${(v) => set({ work: v })} />
    <//>
    ${item.importable ? html`<${ProjectPick} places=${places} project=${project} onChange=${onProject} />` : null}
    ${item.price
      ? html`<${Note} kind="hint">${m('buyNote', { price: fmtMoney(item.price.amount, item.price.currency) })}<//>`
      : makerIsTold(item) && html`<${Check} checked=${form.name_visible} onChange=${(v) => set({ name_visible: v })}>${m('nameVisible', { maker: item.maker })}<//>`}
    ${bringing ? html`<${Note} kind="loading">${m('importing')}<//>` : null}
    ${error || notBrought ? html`<${Note} kind="message" error>${error || notBrought}<//>` : null}
    ${part ? html`<${PartPick} key=${part.file} part=${part} disabled=${busy || !named || !project.ws} onBring=${bringIt}>${takeOnly}<//>` : html`<${FormActions}>
      ${item.importable ? html`
        <${Loud} control disabled=${busy || !named || !project.ws} onClick=${() => bringIt()}>${m('import')}<//>
        ${takeOnly}`
        : html`<${Loud} control disabled=${busy || !named} onClick=${take}>${item.price ? m('buy', { price: fmtMoney(item.price.amount, item.price.currency) }) : m('take')}<//>`}
    <//>`}`;
}

/** What a take or an import answered; another table of the same dataset is brought with the same words. */
function DonePanel({ taken, onTaken }) {
  const { bring, ...state } = useBring(onTaken);
  if (!taken.ask) return html`<${TakenPanel} taken=${taken} />`;
  // The part chosen for one table says nothing about the next.
  const again = (more) => bring({ ...taken.ask, file: undefined, filter: undefined, ...more });
  return html`<${ImportedPanel} done=${taken} state=${state} onAgain=${again} />`;
}

/** A folder on its maker's own computer: what of it met the words, and whether it can be had now. */
function FolderRow({ item, facts }) {
  const here = item.where === getNodeId();
  const { names, files, matching } = item.folder;
  return html`
    <${Row}>
      <${Name} clip=${2} meta=${facts} desc=${cutWords(item.description)}>${item.title}<//>
      <${Desc} sub=${termsWords(item.terms)}><b>${m(item.connected ? 'folder.rowOn' : 'folder.rowOff')}</b> ${m('folder.rowFiles', { n: matching || files, list: names.map((n) => n.split('/').pop()).slice(0, 3).join(', ') })}<//>
      <${Doors}>
        ${here ? html`<${Action} small row href=${folderHref(item.id)}>${m('folder.open')}<//>`
          : web(item.address) ? html`<${Action} small row href=${web(item.address)} newTab>${m('folder.open')}<//>` : null}
      <//>
    <//>`;
}

function ResultRow({ item, uses, open, onToggle, taken, onTaken, ...pick }) {
  const facts = [licenceWords(item), makerWords(item.maker, item.where), item.updated ? rel(item.updated) : ''].filter(Boolean).join(' · ');
  if (item.folder) return html`<${FolderRow} item=${item} facts=${facts} />`;
  return html`
    <${Row} open=${open} panel=${taken ? html`<${DonePanel} taken=${taken} onTaken=${onTaken} />` : html`<${TakePanel} item=${item} uses=${uses} onTaken=${onTaken} onImported=${onTaken} ...${pick} />`}>
      <${Name} clip=${2} meta=${facts} desc=${cutWords(item.description)}>${item.title}<//>
      <${Desc} sub=${termsWords(item.terms)}><b>${priceWords(item.price)}</b>${item.importable ? ` ${m('importable')}` : ''}<//>
      <${Doors}>
        ${web(item.address) ? html`<${Action} small row soft href=${web(item.address)} newTab>${m('look')}<//>` : null}
        ${item.own ? null : html`<${Action} small row expanded=${open} onClick=${onToggle}>${taken ? m('inUse') : m('use')}<//>`}
      <//>
    <//>`;
}

/** The part of the page the address names. The Discover tab draws it anew when the address changes. */
export function ReuseView({ ctx }) {
  const p = new URLSearchParams(window.location.search);
  if (p.get('reuse') === 'folder' && p.get('folder')) return html`<${FolderPage} key=${p.get('folder')} ctx=${ctx} id=${p.get('folder')} />`;
  if (p.get('reuse') === 'folders') return html`<${FoldersPage} ctx=${ctx} />`;
  return html`<${Material} ctx=${ctx} />`;
}

function Material({ ctx }) {
  const params = new URLSearchParams(window.location.search);
  const [query, setQuery] = useState(() => ctx.q.trim());
  const [uses, setUses] = useState([]);
  const [free, setFree] = useState(false);
  const [found, setFound] = useState(null);         // null while the places are asked
  const [error, setError] = useState('');
  const [open, setOpen] = useState('');
  const [all, setAll] = useState(false);
  const [taken, setTaken] = useState({});           // item id → what the take or the import answered
  const [project, setProject] = useState({ organism_id: '', ws: '' });   // stays for the next item
  const orgs = usePlaces();
  const [mine, setMine] = useState({ uses: null, users: null, rule: null, watches: null });
  // Null where no folder can be shared: the server is not a person's own computer, or the reader does not run it.
  const [computer, setComputer] = useState(null);

  const loadWatches = useCallback(() => reuse.watches().then((d) => setMine((prev) => ({ ...prev, watches: d }))).catch((err) => swallowed('discover reuse: watches', err)), []);
  useEffect(() => { reuse.myFolders().then((d) => setComputer(d?.desktop ? d : null)).catch((err) => swallowed('discover reuse: folders', err)); }, []);
  const loadMine = useCallback(() => {
    loadWatches();
    reuse.myUses().then((d) => setMine((prev) => ({ ...prev, uses: d }))).catch((err) => swallowed('discover reuse: uses', err));
    reuse.myUsers().then((d) => setMine((prev) => ({ ...prev, users: d }))).catch((err) => swallowed('discover reuse: users', err));
    reuse.getRule().then((d) => setMine((prev) => ({ ...prev, rule: d }))).catch((err) => swallowed('discover reuse: rule', err));
  }, [loadWatches]);
  useEffect(() => { loadMine(); }, [loadMine]);
  // Only what is stored here is read again on an event; a search asks other servers and waits for a press.
  useEffect(() => {
    window.addEventListener('aimeat-live-update', loadMine);
    return () => window.removeEventListener('aimeat-live-update', loadMine);
  }, [loadMine]);

  // The address names a section: go there once, when its data stands.
  const target = useRef({ uses: 'dm-uses', rule: 'dm-rule', users: 'dm-users', watches: 'dm-watches' }[params.get('reuse')] || '');
  useEffect(() => {
    if (!target.current || !mine.uses || !mine.users || !mine.rule || !mine.watches) return;
    document.getElementById(target.current)?.scrollIntoView({ block: 'start' });
    target.current = '';
  }, [mine]);

  const usesKey = uses.join();
  useEffect(() => {
    if (!query) { setFound(null); return undefined; }
    let alive = true;
    setFound(null); setError(''); setOpen(''); setAll(false);
    reuse.findMaterial({ q: query, uses: usesKey ? usesKey.split(',') : [], free })
      .then((d) => { if (alive) setFound(d || { items: [], asked: [], unreached: [] }); })
      .catch((err) => { if (alive) { setFound({ items: [], asked: [], unreached: [] }); setError(errWords(err)); } });
    return () => { alive = false; };
  }, [query, usesKey, free]);

  const items = found?.items || [];
  const places = (list) => (list || []).map((p) => placeWords(p.where)).join(', ');
  const shown = all ? items : items.slice(0, ROWS_SHOWN);
  // Another AIMEAT the person has not let this one search for them: the address where they allow it.
  const toAllow = (found?.unreached || []).filter((p) => web(p.allow_url));
  const sections = [
    { id: 'dm-find', label: m('secFind'), count: found && query ? items.length : '' },
    { id: 'dm-uses', label: m('secUses'), count: mine.uses?.total ?? '' },
    { id: 'dm-users', label: m('secUsers'), count: mine.users?.materials?.length ?? '' },
    { id: 'dm-rule', label: m('secRule'), count: '' },
    { id: 'dm-watches', label: m('secWatches'), count: mine.watches?.watches?.length ?? '' },
  ].map((s, i) => ({ ...s, num: String(i + 1).padStart(2, '0') }));

  return html`
    <${SettingsPage} name="dv"
      crumb=${crumb({ ...ctx, pickView: () => ctx.setScope('own') }, [t('discover.scope.material')])}
      title=${m('title')} help="concept.reuse" desc=${m('desc')}
      actions=${computer ? html`<${Actions}><${Action} href="/v1/profile?tab=discover&reuse=folders">${m('folder.mine')}<//><//>` : null}
      start=${html`<${PageStart} id="reuse" />`}
      strip=${html`<${QuestionDesk} value=${ctx.q} placeholder=${m('ask')} onInput=${(v) => ctx.setQ(v)} onEnter=${() => setQuery(ctx.q.trim())}
        scopes=${deskScopes(ctx)} scope="material" onScope=${(s) => ctx.setScope(s)} hint=${m('hint')} />`}
      railTitle=${t('discover.cover.railTitle')} sections=${sections}>
      <${PageSection} id="dm-find" num="01" title=${m('secFind')} count=${found && query ? m('foundN', { n: items.length }) : ''} first=${true}>
        <${Choice} multi label=${m('usesLabel')} value=${uses} onChange=${setUses} options=${USES.map((u) => [u, m('use_' + u)])} />
        <${Check} checked=${free} onChange=${setFree}>${m('freeOnly')}<//>
        ${error ? html`<${Note} kind="message" error>${error}<//>` : null}
        ${!query ? html`<${Note} kind="quiet">${m('begin')}<//>`
          : !found ? html`<${Note} kind="loading">${m('asking')}<//>`
            : html`
              <${List} cols="name-desc-doors" empty=${m('none')}>
                ${shown.map((i) => html`<${ResultRow} key=${i.id} item=${i} uses=${uses} open=${open === i.id} taken=${taken[i.id]}
                  places=${orgs} project=${project} onProject=${setProject}
                  onToggle=${() => setOpen(open === i.id ? '' : i.id)} onTaken=${(d) => { setTaken((prev) => ({ ...prev, [i.id]: d })); loadMine(); }} />`)}
              <//>
              ${items.length > ROWS_SHOWN ? html`<${More} onMore=${() => setAll((v) => !v)} label=${all ? t('discover.cover.showFewer') : t('discover.cover.showMore', { n: items.length - ROWS_SHOWN })} />` : null}
              ${found.asked?.length ? html`<${Hint}>${m('askedPlaces', { list: places(found.asked) })}${found.unreached?.length ? ` ${m('unreachedPlaces', { list: places(found.unreached) })}` : ''}<//>` : null}
              ${toAllow.length ? html`<${Actions}>${toAllow.map((p) => html`<${Action} key=${p.where} small soft href=${p.allow_url} newTab>${m('allowPlace', { where: p.where })}<//>`)}<//>` : null}
              ${error ? null : html`<${NotFound} key=${query} q=${query} uses=${uses} free=${free} watches=${mine.watches?.watches} onWatched=${loadWatches} />`}`}
      <//>
      <${SecUses} data=${mine.uses} onChanged=${loadMine} />
      <${SecUsers} data=${mine.users} />
      <${SecRule} data=${mine.rule} onSaved=${(d) => setMine((prev) => ({ ...prev, rule: d }))} />
      <${SecWatches} data=${mine.watches} onChanged=${loadWatches} />
    <//>`;
}
