/**
 * @file public-workspace-viewer.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public, no-login viewer for an organism workspace's shared document-space pages.
 *   Reads the no-auth endpoint GET /v1/organisms/:id/workspace/public/documents?ws=… (which serves
 *   only PUBLISHED docs the workspace's meta.share marks public) and renders each page's markdown with
 *   the safe Markdown component. A table-of-contents lists the shared pages; [[Wiki links]] jump
 *   between them. The whole-space view renders EVERY shared page stacked in one continuous document
 *   (the TOC scroll-spies + scrolls), so "Print / Save as PDF" captures all pages in one go — there is
 *   no server-side PDF. A single page can still be deep-linked (and isolated) with &type=…&id=….
 *   "Copy AI link" copies the no-auth Markdown-bundle API URL (?format=md) so an agent can read the
 *   raw content directly; drop &format=md for the JSON form.
 * @structure PublicWorkspaceViewer (default export)
 * @usage route /v1/publicworkspaceviewer?org=<id>&ws=<ws>[&type=<space>&id=<docId>[&view=page]]
 * @version-history
 *   v1.7.2 — 2026-12-26 — A page's pictures are found in one pass, and one is asked for only when the
 *     browser resolves its address to a file of this node (js/services/node-file-address.js; security review portions 81 and 82).
 *   v1.7.1 — 2026-12-20 — The document column is a div: the shell's .page-content is the page's one
 *     main region (WCAG 1.3.1).
 *   v1.7.0 — 2026-11-03 — A share for an organism's members refuses a signed-in outsider with 403
 *     SHARE_MEMBERS_ONLY, and the view showed "HTTP 403" in red. It now says who is signed in and that
 *     this account is not a member. A private node's 401 SIGN_IN_REQUIRED opens the sign-in state, not
 *     the password form; only SHARE_PASSWORD_REQUIRED opens that. Any other failure says in words that
 *     the documents did not open and offers Try again (Jouni, 2026-11-03).
 *   v1.6.0 — 2026-10-17 — `&view=page` shows one HTML page alone in the whole browser window, with only
 *     its AI label at the bottom-left, as full screen does; the frame's strip copies that address
 *     (Jouni, 2026-10-17: a link to share that opens only the page).
 *   v1.5.0 — 2026-10-16 — Each page shows the AI label its record says it owes (components/ai-label.js):
 *     above a Markdown page, and in the strip of an HTML page's frame. The read carried the record
 *     and nothing drew it.
 *   v1.4.0 — 2026-10-16 — An HTML page renders in its frame (components/HtmlPageFrame.js) from the
 *     frame_url the read hands out, with Report for a signed-in visitor. A Markdown page's own
 *     pictures load for whoever the share admits (?share= on /v1/pub, with the read's headers).
 *   v1.2.0 — 2026-07-10 — TARGET-025 share access modes: a 401 SHARE_PASSWORD_REQUIRED renders a
 *     password prompt (unlock → X-Share-Token kept in sessionStorage per org+ws, sent on reads);
 *     SHARE_ACCOUNT_REQUIRED renders a sign-in-required state (the read retries with the shell
 *     session's JWT once signed in). The load fetch now attaches the SPA session JWT when present
 *     so members/signed-in visitors pass the gate without a token.
 *   v1.0.0 — 2026-06-09 — Initial: slice 2 of the workspace public-sharing plan.
 *   v1.1.0 — 2026-06-09 — Continuous whole-space render (all pages stacked → print captures everything)
 *     with scroll-spy TOC; "Copy AI link" button exposing the ?format=md Markdown-bundle API URL.
 *   v1.1.1 — 2026-06-19 — JSDoc type annotations for frontend type-checking
 *   v1.1.2 — 2026-07-07 — Fix: in isolated single-page mode (a per-doc "open ↗" deep-link) the TOC
 *     now switches the rendered page instead of only moving the highlight — the visible page follows
 *     `selected`, TOC clicks scroll back to top, and "Copy AI link" tracks the current page.
 *   v1.3.0 — 2026-08-08 — The AI-link copy is a shared <CopyButton>; the local copied state and clipboard handler are
 *       gone, and pwv.copied with them.
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { CopyButton } from '/components/CopyButton.js';
import { Markdown } from '/components/Markdown.js';
import { useViewCSS } from '/components/useViewCSS.js';
import { swallowed } from '/js/swallowed.js';
import { authHeaders, getOwner } from '/js/services/auth.js';
import { HtmlPageFrame } from '/components/HtmlPageFrame.js';
import { AiLabel } from '/components/ai-label.js';
import { PUBLIC_FILES, nodeImages, showImages } from '/js/services/node-file-address.js';

const html = htm.bind(h);

/**
 * A shared Markdown page's own pictures. They are scoped to the workspace's members, so a plain
 * <img> gets nothing for a visitor; asked with the page they are in (?share=) and with the share's
 * token or the session, the node serves them to whoever may read the page (share-file-pass.ts), and
 * they are shown from blob: addresses. A picture that does not load keeps its address. Exported for its
 * test (test/unit/page-file-addresses.test.ts).
 */
export function SharedMarkdown({ org, ws, doc, readHeaders, onWikiLink }) {
  const [text, setText] = useState(doc.markdown || '');
  useEffect(() => {
    let cancelled = false; const made = [];
    const raw = doc.markdown || '';
    setText(raw);
    const files = nodeImages(raw, PUBLIC_FILES);
    if (!files.length) return undefined;
    const ref = [org, ws, doc.type, doc.id].map(encodeURIComponent).join('/');
    const headers = readHeaders();
    (async () => {
      const drawn = new Map();
      for (const { written, file } of files) {
        try {
          const res = await fetch(`${file}${file.includes('?') ? '&' : '?'}share=${encodeURIComponent(ref)}`, { headers });
          if (!res.ok) continue;
          const blobUrl = URL.createObjectURL(await res.blob());
          made.push(blobUrl);
          drawn.set(written, blobUrl);
        } catch (err) { swallowed('public-workspace-viewer: image', err); }
      }
      if (!cancelled) setText(showImages(raw, PUBLIC_FILES, drawn));
    })();
    return () => { cancelled = true; made.forEach(b => URL.revokeObjectURL(b)); };
  }, [org, ws, doc.type, doc.id, doc.markdown, readHeaders]);
  return html`<${Markdown} text=${text} onWikiLink=${onWikiLink} />`;
}

const docKey = (d) => `${d.type}/${d.id}`;
// A DOM-id-safe anchor for each stacked page so the TOC can scroll to it.
const anchorId = (d) => `pwv-doc-${docKey(d).replace(/[^a-zA-Z0-9_-]/g, '-')}`;

function parseParams() {
  const p = new URLSearchParams(window.location.search);
  return { org: p.get('org') || '', ws: p.get('ws') || '', type: p.get('type') || '', id: p.get('id') || '', alone: p.get('view') === 'page' };
}

/** The viewer's address for one page; `alone` shows an HTML page by itself in the whole window. */
const pageAddress = (org, ws, d, alone) => `${window.location.origin}/v1/publicworkspaceviewer?org=${encodeURIComponent(org)}&ws=${encodeURIComponent(ws)}&type=${encodeURIComponent(d.type)}&id=${encodeURIComponent(d.id)}${alone ? '&view=page' : ''}`;

// sessionStorage key for the share token of one workspace (password access mode).
const shareTokenKey = (org, ws) => `aimeat.pwv.st.${org}.${ws}`;

export default function PublicWorkspaceViewer() {
  useViewCSS('/css/views/public-workspace-viewer.css');
  const { org, ws, type, id, alone } = parseParams();
  const [docs, setDocs] = useState(undefined); // undefined = loading, [] = none/unavailable, array = loaded
  const [selected, setSelected] = useState(null);
  const [error, setError] = useState(false);   // true when the read failed for a reason no gate below names
  const [gate, setGate] = useState(null);      // null | 'password' | 'account' | 'members' — the refusal from the share's access mode
  const [pw, setPw] = useState('');
  const [unlockErr, setUnlockErr] = useState(null);
  const [unlockBusy, setUnlockBusy] = useState(false);

  // The headers every read of this share carries: the SPA session JWT when signed in (members and
  // account-mode visitors pass the gate) and the stored share token when this workspace was
  // unlocked with a password. The pictures of a shared page are read with the same ones.
  const readHeaders = useCallback(() => {
    const headers = /** @type {Record<string, string>} */ ({ ...authHeaders() });
    let st = null;
    try { st = sessionStorage.getItem(shareTokenKey(org, ws)); } catch { /* storage unavailable */ }   // eslint-disable-line aimeat/no-silent-catch -- storage unavailable
    if (st) headers['X-Share-Token'] = st;
    return headers;
  }, [org, ws]);

  // Report an HTML page to the people who run this node. Reporting needs an account.
  const reportPage = useCallback(async (d) => {
    const auth = authHeaders();
    if (!auth || !Object.keys(auth).length) return 'signin';
    try {
      const res = await fetch('/v1/flags', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetType: 'memory', targetId: `workspace-page:${org}/${ws}/${d.type}/${d.id}`, reason: 'inappropriate',
          description: `Shared HTML page "${d.title || d.id}" at ${pageAddress(org, ws, d, false)}`,
        }),
      });
      return res.ok || res.status === 409;
    } catch (err) { swallowed('public-workspace-viewer: report', err); return false; }
  }, [org, ws]);

  const load = useCallback(async () => {
    if (!org || !ws) { setDocs([]); return; }
    setError(false);
    try {
      const headers = readHeaders();
      const res = await fetch(`/v1/organisms/${encodeURIComponent(org)}/workspace/public/documents?ws=${encodeURIComponent(ws)}`, { headers });
      if (res.status === 404) { setDocs([]); setGate(null); return; }
      if (res.status === 401 || res.status === 403) {
        const body = await res.json().catch(err => { swallowed('public-workspace-viewer', err); return null; });
        // SIGN_IN_REQUIRED is a private node's own refusal of a signed-out visitor (index-start.ts).
        const next = ({ SHARE_PASSWORD_REQUIRED: 'password', SHARE_ACCOUNT_REQUIRED: 'account', SIGN_IN_REQUIRED: 'account', SHARE_MEMBERS_ONLY: 'members' })[body?.error?.code];
        if (next) { setGate(next); setDocs([]); return; }
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const list = Array.isArray(body?.data?.documents) ? body.data.documents : [];
      setGate(null);
      setDocs(list);
      const want = type && id ? `${type}/${id}` : null;
      setSelected(
        (want && list.some(d => docKey(d) === want)) ? want
          : (list[0] ? docKey(list[0]) : null),
      );
    } catch (e) {
      swallowed('public-workspace-viewer: load', e);
      setGate(null);
      setError(true);
      setDocs([]);
    }
  }, [org, ws, type, id, readHeaders]);

  // Exchange the typed password for a share token (kept per org+ws in sessionStorage), then reload.
  const unlock = useCallback(async (e) => {
    if (e) e.preventDefault();
    if (!pw || unlockBusy) return;
    setUnlockBusy(true); setUnlockErr(null);
    try {
      const res = await fetch(`/v1/organisms/${encodeURIComponent(org)}/workspace/share/unlock`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ws, password: pw }),
      });
      if (res.status === 429) { setUnlockErr(t('pwv.passwordTooMany') || 'Too many attempts. Try again in a few minutes.'); return; }
      const body = await res.json().catch(err => { swallowed('public-workspace-viewer: PublicWorkspaceViewer', err); return null; });
      if (!res.ok || !body?.data?.share_token) { setUnlockErr(t('pwv.passwordWrong') || 'Wrong password.'); return; }
      try { sessionStorage.setItem(shareTokenKey(org, ws), body.data.share_token); } catch { /* storage unavailable */ }   // eslint-disable-line aimeat/no-silent-catch -- storage unavailable
      setPw(''); setDocs(undefined); setGate(null);
      await load();
    // eslint-disable-next-line aimeat/no-silent-catch -- a browser API refusing here IS the answer
    } catch {
      setUnlockErr(t('pwv.passwordWrong') || 'Wrong password.');
    } finally {
      setUnlockBusy(false);
    }
  }, [org, ws, pw, unlockBusy, load]);

  useEffect(() => { load(); }, [load]);

  // Mark the body while this view is mounted so the print stylesheet can hide the SPA shell chrome
  // (the global nav lives outside this component) without a `:has()` dependency.
  useEffect(() => {
    document.body.classList.add('pwv-active');
    return () => document.body.classList.remove('pwv-active');
  }, []);

  // A doc is "isolated" (single-page mode) only when the link explicitly deep-links one page via
  // &type=&id=. The plain whole-space link renders EVERY page stacked (continuous document) so the
  // browser print captures all of them at once.
  const isSingle = Array.isArray(docs) && !!type && !!id && docs.some(d => docKey(d) === `${type}/${id}`);
  const current = Array.isArray(docs) ? docs.find(d => docKey(d) === selected) : null;
  // Isolated single-page mode shows ONE page at a time, but the TOC must still be able to switch
  // which one: follow `selected` (seeded from the &type=&id= deep-link, then updated on every TOC
  // click) instead of pinning to the URL, so clicking another shared page actually swaps the page.
  const visibleDocs = Array.isArray(docs) ? (isSingle ? (current ? [current] : []) : docs) : [];
  useEffect(() => {
    if (current?.title) document.title = `${current.title} — AIMEAT`;
  }, [current?.title]);

  // Scroll a page into view and mark it active (TOC click + initial deep-link land).
  const goTo = useCallback((d) => {
    setSelected(docKey(d));
    // Whole-space view: the page is already rendered — scroll it into view.
    const el = document.getElementById(anchorId(d));
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    // Isolated single-page view: the picked page renders on the next tick; jump back to the top.
    setTimeout(() => (document.querySelector('.page-content') || window).scrollTo({ top: 0, behavior: 'smooth' }), 0);
  }, []);

  // On first load of the whole-space view, if a page was deep-linked, scroll to it.
  const didLand = useRef(false);
  useEffect(() => {
    if (didLand.current || isSingle || !Array.isArray(docs) || docs.length === 0) return;
    if (type && id) {
      const hit = docs.find(d => docKey(d) === `${type}/${id}`);
      if (hit) { didLand.current = true; setTimeout(() => goTo(hit), 0); }
    }
  }, [docs, isSingle, type, id, goTo]);

  // Scroll-spy: highlight the TOC entry for the page currently in view (whole-space mode only).
  useEffect(() => {
    if (isSingle || !Array.isArray(docs) || docs.length === 0) return;
    const obs = new IntersectionObserver((entries) => {
      const top = entries.filter(e => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (top) setSelected(/** @type {HTMLElement} */ (top.target).dataset.pwvKey);
    }, { rootMargin: '-10% 0px -75% 0px', threshold: 0 });
    docs.forEach(d => { const el = document.getElementById(anchorId(d)); if (el) obs.observe(el); });
    return () => obs.disconnect();
  }, [docs, isSingle]);

  // [[Wiki links]] jump to another shared page by (case-insensitive) title.
  const onWikiLink = useCallback((title) => {
    if (!Array.isArray(docs)) return;
    const want = String(title).split('#')[0].trim().toLowerCase();
    const hit = docs.find(d => String(d.title).trim().toLowerCase() === want);
    if (hit) goTo(hit);
  }, [docs, goTo]);

  // The no-auth Markdown-bundle API URL — paste it to an AI agent to read the raw content directly.
  // Single-page link when isolated, whole-space bundle otherwise; drop &format=md for the JSON form.
  const aiLink = isSingle && current
    ? `${window.location.origin}/v1/organisms/${encodeURIComponent(org)}/workspace/public/document?ws=${encodeURIComponent(ws)}&type=${encodeURIComponent(current.type)}&id=${encodeURIComponent(current.id)}&format=md`
    : `${window.location.origin}/v1/organisms/${encodeURIComponent(org)}/workspace/public/documents?ws=${encodeURIComponent(ws)}&format=md`;
  if (docs === undefined) {
    return html`<div class="pwv-container"><div class="pwv-state">${t('pwv.loading') || 'Loading…'}</div></div>`;
  }

  const retry = () => { setDocs(undefined); setGate(null); load(); };

  if (error) {
    return html`
      <div class="pwv-container">
        <div class="pwv-empty pwv-gate">
          <h2>${t('pwv.errorTitle')}</h2>
          <p>${t('pwv.errorDesc')}</p>
          <button class="btn-primary btn-sm" onClick=${retry}>${t('pwv.errorRetry')}</button>
        </div>
      </div>
    `;
  }

  if (gate === 'members') {
    const who = getOwner();
    return html`
      <div class="pwv-container">
        <div class="pwv-empty pwv-gate">
          <h2>${t('pwv.membersTitle')}</h2>
          <p>${who ? t('pwv.membersDescAs', { name: who }) : t('pwv.membersDesc')}</p>
          <button class="btn-outline btn-sm" onClick=${retry}>${t('pwv.membersRetry')}</button>
        </div>
      </div>
    `;
  }

  if (gate === 'password') {
    return html`
      <div class="pwv-container">
        <div class="pwv-empty pwv-gate">
          <div class="pwv-empty-icon">🔑</div>
          <h2>${t('pwv.passwordTitle') || 'This share is password-protected'}</h2>
          <p>${t('pwv.passwordDesc') || 'Enter the password you received to open the shared documents.'}</p>
          <form class="pwv-gate-form" onSubmit=${unlock}>
            <input type="password" class="pwv-gate-input" autocomplete="off" autofocus
              placeholder=${t('pwv.passwordPlaceholder') || 'Password'}
              value=${pw} disabled=${unlockBusy}
              onInput=${e => setPw(e.target.value)} />
            <button type="submit" class="btn-primary btn-sm" disabled=${unlockBusy || !pw}>
              ${unlockBusy ? (t('pwv.passwordOpening') || 'Opening…') : (t('pwv.passwordOpen') || 'Open')}
            </button>
          </form>
          ${unlockErr ? html`<p class="pwv-gate-err">${unlockErr}</p>` : null}
        </div>
      </div>
    `;
  }

  if (gate === 'account') {
    return html`
      <div class="pwv-container">
        <div class="pwv-empty pwv-gate">
          <div class="pwv-empty-icon">👤</div>
          <h2>${t('pwv.accountTitle') || 'Sign in to view this share'}</h2>
          <p>${t('pwv.accountDesc') || 'The owner shares these documents with signed-in users only. Sign in from the top-right corner of this page, then try again.'}</p>
          <button class="btn-primary btn-sm" onClick=${retry}>
            ${t('pwv.accountRetry') || 'I signed in, try again'}
          </button>
        </div>
      </div>
    `;
  }

  if (!org || !ws || docs.length === 0) {
    return html`
      <div class="pwv-container">
        <div class="pwv-empty">
          <div class="pwv-empty-icon">🔒</div>
          <h2>${t('pwv.unavailableTitle') || 'Nothing to show here'}</h2>
          <p>${t('pwv.unavailableDesc') || 'This workspace has no publicly shared documents, or the link is incomplete.'}</p>
        </div>
      </div>
    `;
  }

  // The page alone (view=page): an HTML page fills the whole window, as full screen shows it, with
  // only its AI label at the bottom-left. Any other page opens in the usual view.
  if (alone && isSingle && current && current.kind === 'html' && current.frame_url) {
    return html`<${HtmlPageFrame} fill src=${current.frame_url} title=${current.title || ''} text=${current.markdown || ''}
      provenance=${current.ai_provenance ? { record: current.ai_provenance.record, recordUrl: current.ai_provenance.record_url } : null} />`;
  }

  return html`
    <div class="pwv-container">
      <aside class="pwv-toc">
        <div class="pwv-toc-head">${t('pwv.sharedDocuments') || 'Shared documents'}</div>
        <nav class="pwv-toc-list">
          ${docs.map(d => html`
            <button
              class="pwv-toc-item ${docKey(d) === selected ? 'pwv-active' : ''}"
              onClick=${() => goTo(d)}
            >${d.title || d.id}</button>
          `)}
        </nav>
      </aside>

      <div class="pwv-main">
        <div class="pwv-bar">
          <span class="pwv-badge">${t('pwv.publicBadge') || 'Public document'}</span>
          <div class="pwv-bar-actions">
            <${CopyButton} text=${aiLink} className="btn-outline btn-sm pwv-action"
              label=${t('pwv.copyAiLink') || 'Copy AI link (Markdown)'} />
            <button class="btn-outline btn-sm pwv-action" onClick=${() => window.print()}>
              ${t('pwv.print') || 'Print / Save as PDF'}
            </button>
          </div>
        </div>
        ${visibleDocs.length > 0
          ? visibleDocs.map(d => html`
              <article class="pwv-doc" id=${anchorId(d)} data-pwv-key=${docKey(d)}>
                ${d.kind === 'html'
                  ? html`<${HtmlPageFrame} src=${d.frame_url || null} title=${d.title || ''} text=${d.markdown || ''} onReport=${() => reportPage(d)} windowUrl=${pageAddress(org, ws, d, true)}
                      provenance=${d.ai_provenance ? { record: d.ai_provenance.record, recordUrl: d.ai_provenance.record_url } : null} />`
                  : html`
                    <${AiLabel} variant="block" record=${d.ai_provenance?.record} recordUrl=${d.ai_provenance?.record_url} />
                    <${SharedMarkdown} org=${org} ws=${ws} doc=${d} readHeaders=${readHeaders} onWikiLink=${onWikiLink} />`}
              </article>
            `)
          : html`<div class="pwv-state">${t('pwv.selectDocument') || 'Select a document.'}</div>`
        }
      </div>
    </div>
  `;
}
