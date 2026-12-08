/**
 * @file public/views/appcat/masthead.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalogue's masthead (features.md F22–F24, F79–F85): the view's name and its mono
 *   line, the one loud control ("+ Create an app", which opens the generate-with-AI dialog), and one
 *   "More" menu: add a finished app (after a sign-in), a portfolio page of your apps (a prompt shown
 *   in the source dialog), export every app as a ZIP, import from a backup ZIP, Help and Settings.
 *   A signed-out visitor gets the name and the line only. The acts keep the old page's routes
 *   (GET /v1/apps/backup; the import dialog reads the file). Drawn with PageHead low, Loud and
 *   CardMenu; no class here.
 * @structure CatMasthead({ view, n, own, me, loaded }) · portfolioPrompt(rows) · exportBackup() · openAdd()
 * @usage html`<${CatMasthead} view=${view} n=${shown} own=${cat.own} me=${cat.me} loaded=${cat.loaded} />`
 * @version-history
 *   v1.3.0 — 2026-12-08 — The head of the Organisation apps view (app space phase 4).
 *   v1.2.1 — 2026-11-28 — The loud action keeps its words on a phone ("+ Create an app"); it shrank
 *     to a bare "+" under 900px.
 *   v1.2.0 — 2026-11-28 — Usability review: the head is named after the view on screen (Your apps,
 *     Community apps, Favourites, …), with the view's count in words under it; every node gets one
 *     loud action ("+ Create an app") and the rest in one "More" menu, where six quiet buttons
 *     crowded the head and one label was cut; a signed-out visitor gets no owner actions at all.
 *   v1.1.0 — 2026-10-31 — On a node the store sold: one main action, "+ Pyydä uusi sovellus
 *     chatissa", the rest in one "Lisää" menu (the "⋯" Jouni drew is left out: no symbol but
 *     ✓ ✗ → ↩ in interface text), and no line under the title: the small line below says the count (Jouni's review
 *     of v31, K39).
 *   v1.0.0 — 2026-09-27 — Initial (appcat, the shell).
 */
import { h } from 'preact';
import { useRef, useState } from 'preact/hooks';
import htm from 'htm';
import { PageHead } from '/components/PageHead.js';
import { Loud, Actions } from '/components/Action.js';
import { CardMenu } from '/components/CardMenu.js';
import { customerNode } from '/js/site.js';
import { getSession, authHeaders } from '/js/services/auth.js';
import { x, xn } from '/views/appcat/i18n.js';
import { notice } from '/views/appcat/store.js';
import { openDialog } from '/views/appcat/dialogs/host.js';
import { signInThen } from '/views/appcat/dialogs/app-io.js';
import { appName, appIcon, appTags, host } from '/views/appcat/model.js';

const html = htm.bind(h);

/** Add a finished app (F80): sign in first when needed, then the Add dialog on its Paste tab. */
export function openAdd() { signInThen(() => openDialog('add', { tab: 'paste' })); }

/**
 * The portfolio page's prompt (F81, render.js generateHomepagePrompt): one line per own app, then what
 * the page must be. The prompt is for an AI, in English, as it was.
 */
export function portfolioPrompt(rows) {
  const lines = rows.map((sa) => {
    const m = sa.manifest || {};
    const url = location.origin + '/v1/apps/' + encodeURIComponent(sa.owner || '') + '/' + encodeURIComponent(sa.filename || '');
    const tags = appTags(sa);
    return '- ' + appIcon(sa) + ' ' + appName(sa) + (m.description ? ' (' + m.description + ')' : '') + ' [URL: ' + url + ']'
      + (tags.length ? ' Tags: ' + tags.join(', ') : '');
  }).join('\n');
  return 'Create a single HTML file that serves as my personal homepage/dashboard.\n\n'
    + 'My apps:\n' + lines + '\n\n'
    + 'Requirements:\n'
    + '- Show each app as a clickable card with its icon and name\n'
    + '- For URL-based apps, clicking opens the URL in a new tab\n'
    + '- For local apps, show a note that they can be opened from the App Launcher\n'
    + '- Modern, responsive design with light theme\n'
    + '- Group apps by their tags if they have tags\n'
    + '- Everything in one self-contained HTML file, no external dependencies\n'
    + '- Add a header with my name/title (I will customize this)\n'
    + '- Make it visually distinctive and professional';
}

/**
 * Save every own app as a ZIP (F83, F241, F269): the node streams it; the file is named from its
 * Content-Disposition. Resolves when the download has been handed to the browser.
 */
export async function exportBackup() {
  const resp = await fetch('/v1/apps/backup', { headers: authHeaders() });
  if (!resp.ok) throw new Error('HTTP ' + resp.status);
  const cd = resp.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename="([^"]+)"/);
  const blob = await resp.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = m ? m[1] : 'aimeat-apps-backup.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** The head's words for each view: the view's own name, never the page's. */
const VIEW_TITLE = { library: 'view.library', community: 'sec.community', favorites: 'fav.title', building: 'building.title', org: 'orgWall.view', orgapps: 'orgApps.view' };

/**
 * @param {{ view?: string, n?: number, own: any[], me: string|null, loaded: boolean }} props
 */
export function CatMasthead({ view = 'library', n = 0, own, me, loaded }) {
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  const portfolio = () => {
    if (!own.length) { notice(x('homepage.needApps')); return; }
    openDialog('source', { title: x('homepage.title'), text: portfolioPrompt(own), prompt: true });
  };
  const exportAll = async () => {
    if (!getSession()) { notice(x('backup.loginRequired')); return; }
    setBusy(true);
    try { await exportBackup(); } catch (e) { notice(x('backup.exportFailed', { msg: e?.message || String(e) }), 'error'); } finally { setBusy(false); }
  };
  const importPick = () => {
    if (!getSession()) { notice(x('backup.loginRequired')); return; }
    fileRef.current?.click();
  };
  const picked = (e) => {
    const file = e.currentTarget.files && e.currentTarget.files[0];
    e.currentTarget.value = ''; // the same file can be picked again (F84)
    if (file) openDialog('backup-import', { file });
  };
  const buyer = customerNode();
  const title = x(VIEW_TITLE[view] || 'view.library');
  // Under the head, how many apps the view holds, in words. Your apps keeps its fuller line (whose,
  // how many, where); a buyer reads the count on the small line under the head (tools.js CatBand),
  // so the head says it once.
  const line = !loaded ? ''
    : view === 'library' ? (own.length && !buyer ? x('mast.line', { owner: (own[0] && own[0].owner) || me || '', n: own.length, host: host() }) : '')
      : view === 'org' || !n ? '' : xn('mast.count', n);

  // The owner's actions are for a signed-in person: a visitor reads the apps and is offered none.
  if (!me) return html`<${PageHead} low title=${title} line=${line} />`;

  // One loud action and everything else in one "More" menu (Jouni's review of v31, K39, for a buyer;
  // the usability review of 2026-11-28 for every node). A buyer's loud action asks for an app in the
  // chat, and making one by hand moves into the menu.
  const menu = [
    ...(buyer ? [{ label: x('action.createApp'), run: () => openDialog('generate', { mode: 'new' }) }] : []),
    { label: x('action.haveApp'), run: openAdd },
    { label: x('action.portfolio'), run: portfolio },
    { divider: true },
    { label: x('backup.exportAll'), run: exportAll },
    { label: x('backup.importFrom'), run: importPick },
    { divider: true },
    { label: x('action.help'), run: () => openDialog('help') },
    { label: x('action.settings'), run: () => openDialog('settings') },
  ];
  return html`<${PageHead} low title=${title} line=${line} actions=${html`
    ${/* The sign and the words in one line at every width: Loud's \`mark\` hides the words on a
          phone, and a bare "+" said nothing about what it makes. */''}
    ${buyer
      ? html`<${Loud} href="/v1/chat">+ ${x('action.askInChat')}<//>`
      : html`<${Loud} title=${x('action.generate')} onClick=${() => openDialog('generate', { mode: 'new' })}>+ ${x('action.createApp')}<//>`}
    <${Actions} end>
      <${CardMenu} word=${x('action.more')} framed disabled=${busy} label=${x('action.more')} actions=${menu} />
    <//>
    <input type="file" hidden ref=${fileRef} accept=".zip,application/zip,application/x-zip-compressed" onChange=${picked} />`} />`;
}

export default CatMasthead;
