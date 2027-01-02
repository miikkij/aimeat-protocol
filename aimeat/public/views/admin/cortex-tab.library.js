/**
 * @file public/views/admin/cortex-tab.library.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Cortex page's part for the libraries the operator adds to the running node
 *   (src/services/cortex-record/library.ts): the section that lists them, and the dialog that adds one or
 *   gives one a new version. A library is a third-party browser library (a chart library, a game
 *   engine, a WebAssembly build) with its files, its licence and the guide an AI reads before it
 *   uses the library in an app.
 *
 *   The dialog writes the manifest from its fields and sends it with the files as one ZIP to the
 *   node's upload address (POST /v1/cortex with mode presigned), which takes a WebAssembly module as
 *   its bytes and has no JSON body limit. A new library is switched on after it is installed; a new
 *   version of a library that is on replaces the files at the bare address, and the earlier version
 *   stays at its own address, which is the cortex mechanism's rule and not this page's.
 * @structure LibrariesSection · LibraryDialog · manifestOf · kindOf
 * @usage html`<${LibrariesSection} number=${n()} rows=${libraries} onAdd=${...} onNewVersion=${...} onOpen=${...} />`
 * @version-history
 *   v1.0.2 — 2027-01-02 — A refused upload's reason is read from the envelope's `error`.
 *   v1.0.1 — 2026-12-26 — A library stored as `<owner>/<name>` can get a new version: the name rule for a
 *     new library refused its slash, so the button stayed off.
 *   v1.0.0 — 2026-12-19 — Initial (wish-kirjastojen-hallinta-operaattorin-valikosta).
 */
import { h } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { apiGet, apiPost } from '/js/api.js';
import { getSession } from '/js/services/auth.js';
import { swallowed } from '/js/swallowed.js';
import { addressOf } from '/js/component-address.js';
import { num } from './shared.js';
import { Modal } from '/components/Modal.js';
import { Section } from '/components/Section.js';
import { List, Row, Name, Doors } from '/components/List.js';
import { Action, Loud } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Hint } from '/components/Hint.js';
import { ErrorNote } from '/components/ErrorNote.js';
import { Fields } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { Select } from '/components/Select.js';
import { FileDrop } from '/components/FileDrop.js';
import { HelpLabel } from '/components/HelpTip.js';
import { zipStore } from './library-zip.js';

const html = htm.bind(h);
const L = (key, params) => t('admin.cortex.lib.' + key, params);

/** The file kinds a library may hold, as the node lists them (LIBRARY_FILE_TYPES). */
const KINDS = ['js', 'mjs', 'css', 'json', 'wasm'];
const NAME = /^[a-z0-9][a-z0-9-]{1,62}$/;
const VERSION = /^\d+\.\d+\.\d+$/;

/** The extension of a file name, lower case. */
export const kindOf = (filename) => {
    const dot = filename.lastIndexOf('.');
    return dot < 0 ? '' : filename.slice(dot + 1).toLowerCase();
};
const isScript = (filename) => ['js', 'mjs'].includes(kindOf(filename));

/** The signed-in account's name: the namespace an operator's library is installed in. */
function accountName() {
    const s = getSession();
    if (!s) return '';
    if (s.owner) return String(s.owner);
    try { return String(JSON.parse(atob(s.jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || ''); }
    catch (err) { swallowed('cortex-tab.library: session name', err); return ''; }
}

/**
 * The manifest of a library, as JSON text (a YAML document, which is what the node reads). The
 * entry script is the lib an app loads; every other file is an asset beside it.
 */
export function manifestOf(f) {
    const exportsList = f.exportsText.split(',').map((s) => s.trim()).filter(Boolean);
    const components = [
        { type: 'prompt', name: 'guide', content: f.guide.trim() },
        { type: 'lib', name: 'main', filename: f.entry, exports: exportsList, api_surface: exportsList.length ? exportsList.join(', ') : 'See the guide.' },
        ...f.files.filter((name) => name !== f.entry).map((name, i) => ({ type: 'lib', name: `file-${i + 1}`, filename: name, asset: true })),
    ];
    return JSON.stringify({
        apiVersion: 'cortex.aimeat.org/v1',
        kind: 'Extension',
        metadata: {
            name: f.name, namespace: f.namespace, shortName: f.title.trim() || f.name,
            description: f.description.trim(), author: f.copyright.trim() || f.namespace, visibility: 'public',
        },
        spec: {
            version: f.version.trim(),
            ...(f.licence.trim() ? { license: f.licence.trim() } : {}),
            ...(f.copyright.trim() ? { copyright: f.copyright.trim() } : {}),
            ...(f.source.trim() ? { source: f.source.trim() } : {}),
            shelf: 'node',
            components,
        },
    }, null, 2);
}

/** The libraries the operator added: what each is, which version serves, and the two things to do with one. */
export function LibrariesSection({ number, rows, busy, onAdd, onNewVersion, onOpen }) {
    const title = L('title');
    return html`
    <${Section} id="adm-cx-libraries" num=${number}
      title=${html`<${HelpLabel} term="concept.nodeLibrary" label=${title}>${title}<//>`}
      doors=${html`<${Loud} disabled=${busy} onClick=${onAdd}>${L('add')}<//>`}>
      <${Note} kind="lead">${L('lead')}<//>
      <${List} cols="name-doors" empty=${L('none')}>
        ${rows.map((e) => html`
          <${Row} key=${addressOf(e)}>
            <${Name} meta=${[e.name, L('version', { v: e.version }),
                e.library?.licence_status === 'unknown' ? L('licenceUnknown') : e.library?.licence,
                L('apps', { n: num(e.used_by?.apps ?? 0) })].filter(Boolean).join(' · ')}
              desc=${e.description}>${e.short_name || e.name}<//>
            <${Doors}>
              <${Action} small row soft disabled=${busy} onClick=${() => onNewVersion(e)}>${L('newVersion')}<//>
              <${Action} small row soft onClick=${() => onOpen(e)}>${L('open')}<//>
            <//>
          <//>`)}
      <//>
    <//>`;
}

/** Add a library, or give `library` (a row of the cortex list) a new version. */
export function LibraryDialog({ library, onClose, onSaved }) {
    const [name, setName] = useState(library?.name || '');
    const [version, setVersion] = useState('');
    const [title, setTitle] = useState(library?.short_name || '');
    const [description, setDescription] = useState(library?.description || '');
    const [picked, setPicked] = useState(/** @type {File[]} */ ([]));
    const [entry, setEntry] = useState('');
    const [exportsText, setExportsText] = useState('');
    const [guide, setGuide] = useState('');
    const [licence, setLicence] = useState(library?.library?.licence || '');
    const [copyright, setCopyright] = useState(library?.library?.copyright || '');
    const [source, setSource] = useState(library?.library?.source || '');
    const [state, setState] = useState({ busy: false, error: '', note: '' });

    // A new version starts from the guide and the entry script the library has now.
    useEffect(() => {
        if (!library) return;
        apiGet(`/v1/library-packs/${encodeURIComponent(library.name)}`).then((r) => {
            const pack = r?.data?.pack;
            if (!pack) return;
            setGuide((g) => g || pack.ai_doc || '');
            const main = (pack.files || []).find((f) => !f.asset);
            if (main) setEntry((e) => e || main.filename);
            setExportsText((x) => x || (pack.exports || []).join(', '));
        }).catch((err) => swallowed('cortex-tab.library: current guide', err));
    }, [library]);

    const scripts = picked.map((f) => f.name).filter(isScript);
    const entryName = scripts.includes(entry) ? entry : (scripts[0] || '');
    const wrongKind = picked.filter((f) => !KINDS.includes(kindOf(f.name))).map((f) => f.name);
    const sameVersion = !!library && version.trim() === library.version;
    // A version goes out under the name the library is stored with, which can be `<owner>/<name>`.
    const ready = (!!library || NAME.test(name)) && VERSION.test(version.trim()) && !sameVersion && !!description.trim()
        && !!guide.trim() && !!entryName && wrongKind.length === 0;

    const save = async () => {
        setState({ busy: true, error: '', note: L('packing') });
        try {
            const files = picked.map((f) => f.name);
            const manifest = manifestOf({
                name, namespace: accountName(), version, title, description, guide, entry: entryName,
                exportsText, files, licence, copyright, source,
            });
            const entries = [{ name: 'manifest.yaml', bytes: new TextEncoder().encode(manifest) }];
            for (const file of picked) entries.push({ name: `libs/${file.name}`, bytes: new Uint8Array(await file.arrayBuffer()) });
            const zip = zipStore(entries);

            const offer = (await apiPost('/v1/cortex', { mode: 'presigned' })).data;
            if (zip.size > offer.max_size_bytes) {
                throw new Error(L('tooLarge', { size: num(Math.ceil(zip.size / 1048576)), max: num(Math.floor(offer.max_size_bytes / 1048576)) }));
            }
            setState({ busy: true, error: '', note: L('uploading') });
            const res = await fetch(offer.upload_url, { method: 'PUT', headers: { 'Content-Type': 'application/zip' }, body: zip });
            // A refusal says why in JSON; anything else (a proxy's page) leaves only the status to show.
            const answer = await res.json().catch((e) => { swallowed('cortex-tab.library: upload answer', e); return {}; });
            if (!res.ok) throw new Error(answer.error?.message || `${res.status}`);
            // A new library is installed switched off; one that was on stays on through an update.
            if (!library) await apiPost(`/v1/cortex/${encodeURIComponent(name)}/activate`);
            onSaved(name);
        } catch (e) {
            setState({ busy: false, error: e.message || String(e), note: '' });
        }
    };

    const footer = html`
      <${Action} onClick=${onClose}>${t('common.cancel')}<//>
      <${Loud} control disabled=${state.busy || !ready} onClick=${save}>${library ? L('saveVersion') : L('addIt')}<//>`;

    return html`<${Modal} open=${true} onClose=${onClose} size="lg"
        title=${library ? L('versionTitle', { name: library.short_name || library.name }) : L('addTitle')} footer=${footer}>
      <${Fields}>
        <${Hint}>${library ? L('versionHint', { v: library.version }) : L('dialogHint')}<//>
        <${Fields} cols=${2}>
          ${!library && html`<${TextField} label=${L('name')} code hint=${L('nameHint')} value=${name} maxLength="63"
            invalid=${!!name && !NAME.test(name)} onInput=${(v) => setName(v.toLowerCase())} />`}
          <${TextField} label=${L('versionField')} code hint=${library ? L('versionFieldNext', { v: library.version }) : L('versionFieldHint')}
            value=${version} maxLength="20" invalid=${(!!version && !VERSION.test(version.trim())) || sameVersion} onInput=${setVersion} />
          <${TextField} label=${L('titleField')} hint=${L('titleHint')} value=${title} maxLength="80" onInput=${setTitle} />
        <//>
        <${TextField} label=${L('description')} hint=${L('descriptionHint')} value=${description} maxLength="300" onInput=${setDescription} />
        <${FileDrop} ink multiple accept=".js,.mjs,.css,.json,.wasm" label=${L('files')} hint=${library ? L('filesHintVersion') : L('filesHint')}
          items=${picked.map((file) => ({ file }))}
          onFiles=${(files) => setPicked([...picked.filter((p) => !files.some((f) => f.name === p.name)), ...files])}
          onRemove=${(i) => setPicked(picked.filter((_, j) => j !== i))} />
        ${wrongKind.length > 0 && html`<${ErrorNote} text=${L('wrongKind', { list: wrongKind.join(', ') })} />`}
        <${Fields} cols=${2}>
          <${Select} label=${L('entry')} hint=${L('entryHint')} value=${entryName} onChange=${setEntry}
            options=${scripts.length ? scripts.map((s) => [s, s]) : [['', L('entryNone')]]} />
          <${TextField} label=${L('exports')} code hint=${L('exportsHint')} value=${exportsText} maxLength="200" onInput=${setExportsText} />
        <//>
        <${TextArea} label=${L('guide')} hint=${L('guideHint')} rows=${6} value=${guide} maxLength="20000" onInput=${setGuide} />
        <${Fields} cols=${2}>
          <${TextField} label=${L('licence')} hint=${L('licenceHint')} value=${licence} maxLength="200" onInput=${setLicence} />
          <${TextField} label=${L('copyright')} hint=${L('copyrightHint')} value=${copyright} maxLength="300" onInput=${setCopyright} />
          <${TextField} label=${L('source')} hint=${L('sourceHint')} value=${source} maxLength="500" onInput=${setSource} />
        <//>
        ${!licence.trim() || !copyright.trim() ? html`<${Note} kind="state" tone="attention" size="small">${L('willBeUnknown')}<//>` : null}
        ${sameVersion && html`<${ErrorNote} text=${L('sameVersion', { v: library.version })} />`}
        ${!ready && !sameVersion && html`<${Note} kind="meta">${L('needs')}<//>`}
        ${state.note && html`<${Note} kind="report" tone="busy">${state.note}<//>`}
        ${state.error && html`<${ErrorNote} text=${state.error} />`}
      <//>
    <//>`;
}
