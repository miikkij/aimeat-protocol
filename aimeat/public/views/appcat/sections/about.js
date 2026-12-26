/**
 * @file public/views/appcat/sections/about.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "About" (features F315, F316, F124): read, the description in the page language and
 *   the facts (Category, Tags, Source, Size, Added, Uses extensions, Forked from); edited in place
 *   (the slab's Edit, or the ✏️ in the toolbar), the app's name, its English and Finnish descriptions
 *   with the AI translation between them, the icon and the tags. Save renames and describes the app
 *   on the node (PATCH /v1/apps/{filename} { name, description, descriptions }; no new version, the
 *   link stays), the canonical description the English one, else the Finnish.
 *
 *   Two things kept as the old page did them: "Added" is the moment this page opened the app, not
 *   when it was published (F315), and the icon and the tags live only in this page session until the
 *   next publish (F316): the node is not told.
 * @structure meta (with doors) · AboutSection({ d }) · OwnText({ about })
 * @usage loaded by the detail view: import('./sections/about.js')
 * @version-history
 *   v1.5.1 — 2026-12-26 — "Copied from" says "deleted account" when the source's owner deleted theirs.
 *   v1.5.0 — 2026-12-21 — The Accessibility fact, for every reader: how far the app meets WCAG 2.2 AA,
 *     when and by whom it was checked, and the way to the statement, read from the app's public legal
 *     state (GET /v1/apps/{owner}/{filename}/legal; wish-an-app-s-accessibility-statement-drafted-by-the-node-and-sho).
 *   v1.4.0 — 2026-11-28 — Usability review: the description is no longer repeated over the facts (the
 *     masthead shows it), and the "Markdown for agents" fact is the owner's and the builders' only.
 *   v1.3.0 — 2026-11-06 — The owner's text about the app ("About this app", manifest.about, written in
 *     the Search section) under the facts, as Markdown in the text's own language (TARGET-093).
 *   v1.2.0 — 2026-10-18 — The Edit door is the owner's only.
 *   v1.1.0 — 2026-10-02 — A fact says who answers ?format=md: the app's own extension action
 *     (manifest.formatMd, from aimeat-format-md) or the node's stored page and converted HTML.
 *   v1.0.0 — 2026-09-27 — Initial (appcat detail builder A): the old catalogue's detail.js aboutHtml,
 *     detailAboutEdit/Cancel/Save and detailTranslateDesc.
 */
import { h } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { apiGet, apiPatch } from '/js/api.js';
import { getSession } from '/js/services/auth.js';
import { Action, Loud, Actions } from '/components/Action.js';
import { Note } from '/components/Note.js';
import { Facts } from '/components/Facts.js';
import { SubHeading } from '/components/SubHeading.js';
import { Markdown } from '/components/Markdown.js';
import { Fields } from '/components/Field.js';
import { TextField, TextArea } from '/components/TextField.js';
import { dateTime } from '/js/format.js';
import { x, ownerWord } from '/views/appcat/i18n.js';
import { translateText } from '/views/appcat/ai-calls.js';
import { setSessionEdit } from '/views/appcat/detail-state.js';
import { fmtSize } from '/views/appcat/detail-head.js';
import { dateText } from '/views/appcat/sections/app-write.js';

const html = htm.bind(h);

/** The translation line's tone: grey while it works or says a plain thing, green when done, coral on a failure. */
const REPORT_TONE = { ok: 'ok', err: 'refused' };

export const meta = {
  id: 'about',
  title: 'detail.about',
  show: () => true,
  // The Edit door on the slab, while the editor is shut.
  doors: (d) => (d.aboutEditing || !d.isOwn ? null : html`<${Action} small onClick=${() => d.editAbout(true)}>${x('detail.editDetails')}<//>`),
};

/** The editor: name, two descriptions and their translation, icon, tags. */
function Editor({ d }) {
  const m = d.meta;
  const descs = m.descriptions || {};
  const [name, setName] = useState(m.name || '');
  const [en, setEn] = useState(descs.en || m.description || '');
  const [fi, setFi] = useState(descs.fi || '');
  const [icon, setIcon] = useState(m.icon || '');
  const [tags, setTags] = useState((m.tags || []).join(', '));
  const [tr, setTr] = useState(null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef(null);
  const enRef = useRef(null);

  // The editor opens with the name chosen, ready to be typed over (F175).
  useEffect(() => { const el = nameRef.current; if (el) { el.focus(); el.select(); } }, []);

  async function translate(src, dst) {
    const text = (src === 'en' ? en : fi).trim();
    if (!text) { setTr({ text: x('detail.trNeedSource'), tone: '' }); return; }
    if (!getSession()) { setTr({ text: x('detail.aiLoginNeeded'), tone: '' }); return; }
    setTr({ text: x('detail.translating'), tone: 'busy' });
    try {
      const out = await translateText(text, src, dst);
      if (!out) { setTr({ text: '✘ ' + x('detail.trEmpty'), tone: 'err' }); return; }
      if (dst === 'fi') setFi(out); else setEn(out);
      setTr({ text: '✔ ' + x('detail.trDone'), tone: 'ok' });
    } catch (err) {
      setTr({ text: '✘ ' + (err.message || x('detail.trFailed')), tone: 'err' });
    }
  }

  async function save() {
    const newName = name.trim();
    const enDesc = en.trim();
    const fiDesc = fi.trim();
    const descriptions = {};
    if (enDesc) descriptions.en = enDesc;
    if (fiDesc) descriptions.fi = fiDesc;
    const description = enDesc || fiDesc || '';
    const newTags = tags.split(',').map((s) => s.trim()).filter(Boolean);
    if (!newName) { d.notice(x('detail.nameRequired'), 'error'); nameRef.current?.focus(); return; }
    if (d.published && !description) { d.notice(x('detail.descRequired'), 'error'); enRef.current?.focus(); return; }
    if (!getSession()) { d.notice(x('common.loginRequired'), 'error'); return; }
    setSaving(true);
    try {
      await apiPatch('/v1/apps/' + encodeURIComponent(d.filename), { name: newName, description, descriptions });
      // The icon and the tags stay in this page session only, as the old page kept them (F316).
      setSessionEdit(d.ref, { name: newName, description, descriptions, icon: icon.trim(), tags: newTags });
      d.editAbout(false);
      d.reload();
    } catch (err) {
      d.notice(x('common.failed', { msg: err.message || String(err) }), 'error');
    } finally {
      setSaving(false);
    }
  }

  return html`
    <${Fields} plain chapter spaced>
      <${TextField} label=${x('detail.nameLabel')} inputRef=${nameRef} value=${name} onInput=${setName} maxLength=${120} />
      <${TextArea} label=${x('detail.descEn')} inputRef=${enRef} rows=${3} value=${en} onInput=${setEn} maxLength=${2000} />
      <${TextArea} label=${x('detail.descFi')} rows=${3} value=${fi} onInput=${setFi} maxLength=${2000} />
    <//>
    <${Actions} chapter>
      <${Action} small onClick=${() => translate('en', 'fi')}>${x('detail.translateEnFi')}<//>
      <${Action} small onClick=${() => translate('fi', 'en')}>${x('detail.translateFiEn')}<//>
    <//>
    <${Note} kind="report" chapter keep tone=${REPORT_TONE[tr?.tone] || 'busy'}>${tr ? tr.text : ''}<//>
    <${Fields} plain chapter spaced>
      <${TextField} label=${x('detail.iconLabel')} value=${icon} onInput=${setIcon} maxLength=${4} size="mark" />
      <${TextField} label=${x('detail.tagsLabel')} value=${tags} onInput=${setTags} placeholder="tools, productivity" />
    <//>
    <${Note} kind="quiet" chapter>${x('detail.renameHint')}<//>
    <${Actions} chapter>
      <${Loud} control disabled=${saving} onClick=${save}>${x('detail.saveDetails')}<//>
      <${Action} small onClick=${() => d.editAbout(false)}>${x('detail.cancelEdit')}<//>
    <//>`;
}

/**
 * The app's accessibility statement as one fact: null while it is read or when the app's legal state
 * cannot be read (a hidden app answers 404), else the row. The legal state is public, as the pages are.
 */
function useAccessibilityFact(owner, filename) {
  const [row, setRow] = useState(null);
  useEffect(() => {
    if (!owner || !filename) return undefined;
    let live = true;
    apiGet('/v1/apps/' + encodeURIComponent(owner) + '/' + encodeURIComponent(filename) + '/legal')
      .then((res) => { if (live) setRow(accessibilityRow((res && res.data) || {})); })
      // The fact is left out when the state cannot be read (a hidden app answers 404); the rest of About stands.
      .catch((err) => { console.warn('[appcat] the accessibility statement could not be read', err); if (live) setRow(null); });
    return () => { live = false; };
  }, [owner, filename]);
  return row;
}

/** The fact's row from the legal state: the conformance, who checked it and when, and the way to the page. */
function accessibilityRow(data) {
  const page = data.legal && data.legal.accessibility;
  const link = (data.links || []).find((l) => l.kind === 'accessibility');
  const k = x('detail.a11y');
  if (!page) return { k, v: x('detail.a11yMissing') };
  const read = link ? html`<${Action} tone="inline" small href=${link.href} newTab>${x('detail.a11yRead')} →<//>` : null;
  const f = page.statement;
  if (!f) return { k, v: x('detail.a11yPage'), action: read };
  return {
    k,
    v: x('detail.a11y.' + f.conformance),
    sub: x(f.method === 'outside' ? 'detail.a11yCheckedOutside' : 'detail.a11yCheckedSelf', { date: dateText(f.checked) }),
    action: read,
  };
}

export default function AboutSection({ d }) {
  const a11y = useAccessibilityFact(d.owner, d.filename);
  if (d.aboutEditing) return html`<${Editor} d=${d} />`;
  const m = d.meta;
  const bytes = d.work.b64 ? Math.round(d.work.b64.length * 0.75) : 0;
  const f = m.forkedFrom;
  const fmd = (d.manifest && d.manifest.formatMd) || m.formatMd;
  const rows = [
    { k: x('detail.category'), v: m.category || 'utility' },
    { k: x('detail.tags'), v: m.tags && m.tags.length ? m.tags.join(', ') : '—' },
    { k: x('detail.sourceLabel'), v: 'AIMEAT' },
    { k: x('detail.size'), v: bytes ? fmtSize(bytes) : '—' },
    // "Added" is when this page opened the app, as the old page counted it (F315).
    { k: x('detail.created'), v: d.work.shotAt ? dateTime(d.work.shotAt) : '—' },
    { k: x('detail.usesCortex'), v: m.usesCortex && m.usesCortex.length ? m.usesCortex.join(', ') : '—' },
    f && f.owner && f.filename ? { k: x('detail.forkedFrom'), v: ownerWord(f.owner) + '/' + f.filename + (f.version ? ' v' + f.version : '') } : null,
    // Who answers ?format=md: the app's own extension action (aimeat-format-md), or the node's
    // fallback. A builder's fact: the owner and the people building the app read it.
    d.isOwn || d.isBuilder
      ? { k: x('detail.formatMd'), v: fmd ? x('detail.formatMdApp', { extension: fmd.extension, action: fmd.action }) : x('detail.formatMdNode') }
      : null,
    a11y,
  ];
  // The description is not repeated here: the masthead above shows it in the same words
  // (detail-head.js DetailHead's desc), and the page said it twice.
  return html`
    <${Facts} tiles rows=${rows} />
    <${OwnText} about=${m.about} />`;
}

/**
 * The owner's longer text about the app (TARGET-093), the same text the app's own page shows a reader
 * without JavaScript, rendered by the safe Markdown component in the text's own language. Written in
 * the Search section; nothing here when the owner has written none.
 */
function OwnText({ about }) {
  if (!about || !about.text) return null;
  return html`<div lang=${about.lang || undefined}>
    <${SubHeading} level=${4} part="apart">${x('seo.aboutTitle')}<//>
    <${Markdown} text=${about.text} />
  </div>`;
}
