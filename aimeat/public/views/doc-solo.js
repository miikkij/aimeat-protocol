/**
 * @file doc-solo.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Standalone single-document view, served at /v1/profile?doc=<org>:<ws>:<type>:<id>.
 *   Opened in its own window by the document "pop out" (⧉) button so several documents — from any
 *   document-space — can sit side by side, each independent (one window never closes another).
 *   Reuses DocumentView / DocumentEditor (view · edit · publish · Draft/Published compare) and shares
 *   the logged-in session via localStorage (same origin). Opens its own SSE connection so it
 *   live-updates on its own (profile.js, which normally bridges SSE, is not mounted here).
 * @structure DocSolo (default export)
 * @version-history
 *   2026-12-25 — A space whose name has a colon in it opens: the name is read against the workspace's own spaces.
 *   2026-12-22 — The next message starts its own time in the toast (components/Toast.js useToastState).
 *   2026-10-16 — The page shows its AI label (the views draw it), and a save carries the editor's "An AI made this" declaration.
 *   2026-10-16 — An HTML page opens in its frame and is edited as HTML (views/profile/organisms/html-page.js).
 *   2026-10-16 — A failed read says the document could not be loaded, with Retry, instead of
 *     "Document not found." (QA audit F6-02).
 *   2026-09-27 — The window is the SoloWindow component, its sentences the quiet line, its toast
 *     the ToastBox; it writes no class (page group G9).
 *   2026-09-14 — The window's toast is the site's shared one (theme.css .toast).
 *   v1.0.0 — 2026-06-09 — Initial: pop-out document window.
 *   v1.0.1 — 2026-06-19 — Import DocumentView/DocumentEditor from their new home
 *     (./profile/organisms/document.js) after the organisms-tab module split.
 */
import { h } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { getSession } from '/js/services/auth.js';
import { connect, disconnect, onUpdate, offUpdate } from '/lib/live-updates.js';
import { useViewCSS } from '/components/useViewCSS.js';
import * as orgService from '/js/services/organisms.js';
import { DocumentView, DocumentEditor } from './profile/organisms/document.js';
import { HtmlPageView, HtmlPageEditor } from './profile/organisms/html-page.js';
import * as htmlPages from '/js/services/html-pages.js';
import { aiDeclarationFor } from '/js/page-authorship.js';
import { SoloWindow } from '/components/SoloWindow.js';
import { ToastBox, useToastState } from '/components/Toast.js';
import { swallowed } from '/js/swallowed.js';
import { LoadFailed } from '/js/load-state.js';

const html = htm.bind(h);

function parseDoc() {
  try {
    const parts = (new URLSearchParams(window.location.search).get('doc') || '').split(':');
    return { org: parts[0] || '', ws: parts[1] || '', rest: parts.slice(2).join(':') };
  } catch { return { org: '', ws: '', rest: '' }; }
}

export default function DocSolo() {
  useViewCSS('/css/views/profile.css');
  const session = getSession();
  const { org, ws, rest } = parseDoc();
  const [doc, setDoc] = useState(undefined);   // undefined=loading, null=not found, 'failed'=the read failed, object=the page
  const [ot, setOt] = useState(null);
  const type = ot?.name || '';
  const id = ot ? rest.slice(ot.name.length + 1) : '';
  const [mode, setMode] = useState('view');
  const [busy, setBusy] = useState(false);
  const [toast, say] = useToastState();
  const showToast = useCallback((msg) => say(msg, 'info'), [say]);

  const load = useCallback(async () => {
    if (!session || !org || !ws || !rest) { setDoc(null); return; }
    try {
      const w = await orgService.getWorkspace(org, ws);
      if (!w) { setDoc(null); return; }
      // The space's name and the document's id may each hold a colon: the longest declared name wins.
      const objectType = (w.manifest?.objectTypes || []).filter(o => o.name && rest.startsWith(o.name + ':')).sort((a, b) => b.name.length - a.name.length)[0];
      setOt(objectType || null);
      if (!objectType) { setDoc(null); return; }
      // Merge drafts over published, exactly like the workspace document index.
      const byId = new Map();
      for (const d of (w.objects?.[objectType.name] || [])) byId.set(d.id, { ...d, _draft: false, _published: true });
      for (const d of (w.drafts?.[objectType.name] || [])) { const pub = byId.get(d.id); byId.set(d.id, { ...d, _draft: true, _published: !!pub, _pub: pub || null }); }
      setDoc(byId.get(rest.slice(objectType.name.length + 1)) || null);
    } catch (err) {
      // A failed read is not "Document not found.": it says it could not load and offers Retry. A
      // document already on screen stays when a reload fails.
      swallowed('doc-solo', err);
      setDoc(prev => (prev && typeof prev === 'object' ? prev : 'failed'));
    }
  }, [session, org, ws, rest]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (doc?.title || doc?.id) document.title = `${doc.title || doc.id} — AIMEAT`; }, [doc?.title, doc?.id]);

  // Standalone window — open our own SSE so the document live-updates independently.
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => {
    if (!session) return;
    const notify = () => { window.dispatchEvent(new CustomEvent('aimeat-live-update')); loadRef.current(); };
    connect(() => getSession()?.jwt); onUpdate(notify);
    return () => { offUpdate(notify); disconnect(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- One SSE connection per session owner; session is re-read each render (fresh identity) so keying on it would reconnect every render; session?.owner is the stable signal.
  }, [session?.owner]);

  const save = useCallback(async (page) => {
    if (!ot) return;
    const docId = String(page.id || id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
    setBusy(true);
    try {
      // An HTML page goes through the drafts route, which checks it and writes its text.
      const r = typeof page.html === 'string'
        ? await htmlPages.writeHtmlPage(org, ws, ot.name, docId, { title: page.title, html: page.html, ...(page.files ? { files: page.files } : {}) }, { aiProvenance: aiDeclarationFor(page) })
        : await orgService.writeDraft(org, ws, ot.namespace, docId, { id: docId, title: page.title, markdown: page.markdown }, { aiProvenance: aiDeclarationFor(page) });
      if (r?.ok === false) showToast(r?.error?.message || (t('organisms.docRejected') || 'Document rejected'));
      else { showToast(t('organisms.pageSaved') || 'Document saved'); await load(); setMode('view'); }
    } catch (e) { showToast((e && e.message) || 'Failed to save'); }
    finally { setBusy(false); }
  }, [ot, org, ws, id, load, showToast]);

  const publish = useCallback(async () => {
    if (!ot || !doc) return;
    setBusy(true);
    try { const r = await orgService.publishDraft(org, ws, ot.namespace, doc.id); showToast((t('organisms.published') || 'Published') + (r?.data?.version ? ` v${r.data.version}` : '')); await load(); }
    catch (e) { showToast((e && e.message) || 'Failed to publish'); }
    finally { setBusy(false); }
  }, [ot, doc, org, ws, load, showToast]);

  if (!session) return html`<${SoloWindow} message=${t('organisms.loginToView') || 'Sign in to view this document.'} />`;
  if (doc === undefined) return html`<${SoloWindow} message=${t('profile.loading') || 'Loading…'} />`;
  if (doc === 'failed') return html`<${SoloWindow}><${LoadFailed} onRetry=${load} /><//>`;
  if (doc === null || !ot) return html`<${SoloWindow} message=${t('organisms.docNotFound2') || 'Document not found.'} />`;

  const isHtml = typeof doc.html === 'string';
  return html`
    <${SoloWindow}>
      ${mode === 'edit'
        ? (isHtml
          ? html`<${HtmlPageEditor} key=${'hed-' + doc.id} page=${doc} busy=${busy} onSave=${save} onCancel=${() => setMode('view')} />`
          : html`<${DocumentEditor} key=${'ed-' + doc.id} orgId=${org} page=${doc} busy=${busy} onSave=${save} onCancel=${() => setMode('view')} />`)
        : (isHtml
          ? html`<${HtmlPageView} key=${'hview-' + doc.id} orgId=${org} wsId=${ws} space=${type} page=${doc} busy=${busy} onEdit=${() => setMode('edit')} onPublish=${publish} />`
          : html`<${DocumentView} key=${'view-' + doc.id} page=${doc} busy=${busy} onEdit=${() => setMode('edit')} onPublish=${publish} onWikiLink=${() => { }} />`)}
      <${ToastBox} toast=${toast} />
    <//>`;
}
