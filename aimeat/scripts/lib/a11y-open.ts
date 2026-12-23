/**
 * @file scripts/lib/a11y-open.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Opens what a page keeps closed, one thing at a time, so that scripts/a11y-sweep.ts can
 *   check it: every fold, the menus and lists behind a button, the sign-in box in each of its views,
 *   and, on a sandbox only, the forms and dialogs behind buttons named New, Add, Edit and the like.
 *   Each step leaves the page as it found it, or reports that it could not.
 *
 *   WHAT IT PRESSES. A control that says it opens something (aria-haspopup, aria-expanded="false") is
 *   pressed on any node. A button that opens a dialog carries no mark of that, so it is found by the
 *   first word of its label (OPENING_WORDS), and it is pressed only when `pressNamed` is set: the
 *   sweep sets it for a sandbox alone, because a press can write to the node.
 *
 *   ONE OF EACH KIND. A list of 300 rows has 300 equal folds. A page opens the first control of each
 *   kind (its tag and class names), and the top bar's and footer's controls are opened once per
 *   `seen` set and not again on every page. What a page's limit leaves out is returned in `skipped`,
 *   so the report can say it.
 * @structure OPENING_WORDS · openEach(page, options, scan)
 * @usage
 *   const seen = new Set<string>();
 *   const { opened, skipped } = await openEach(page, { seen, pressNamed: true, signedIn: true }, (what) => scan(what));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (wish-accessibility-production-contrast-a-wider-nightly-sweep-ever).
 */
import type { Page } from 'playwright-core';

/** The first word of a button that opens a form or a dialog, in English (the sweep's browser). None
 *  of them ends something: Delete, Remove, Stop, Send and Publish are never pressed. */
const OPENING_WORDS = /^(\+|new|add|create|edit|rename|invite|import|change|connect|search|find|show|see|view|open|details|more|settings|options|filter|choose|pick|set up|how|what|why)\b|^\+/i;

/** How many controls one page opens. The rest are counted and named in the report. */
const PER_PAGE = 14;

export interface OpenOptions {
  /** Kinds opened already in the shared parts of the page (top bar, footer), kept across pages. */
  seen: Set<string>;
  /** Press buttons found by the first word of their label as well: a sandbox only. */
  pressNamed: boolean;
  signedIn: boolean;
  /** Open the sign-in box: a signed-out page of the node. An app's address sends the person to the node to sign in and shows no box. */
  signInBox: boolean;
}

interface Candidate { mark: string; label: string; kind: string; shared: boolean }

const MARK = 'data-a11y-open';
const DIALOG = 'dialog[open], [role="dialog"], [role="alertdialog"], [aria-modal="true"]';

/** Mark the controls that open something and return them, in document order, one of each kind. */
async function candidates(page: Page, pressNamed: boolean): Promise<Candidate[]> {
  return page.evaluate(({ mark, named, words }) => {
    const re = new RegExp(words, 'i');
    const out: { mark: string; label: string; kind: string; shared: boolean }[] = [];
    const kinds = new Set<string>();
    let n = 0;
    for (const e of document.querySelectorAll(`[${mark}]`)) e.removeAttribute(mark);
    for (const e of document.querySelectorAll<HTMLElement>('button, a[role="button"], [aria-haspopup], [aria-expanded]')) {
      if (!e.getClientRects().length || getComputedStyle(e).visibility === 'hidden') continue;
      if ((e as HTMLButtonElement).disabled || e.getAttribute('aria-disabled') === 'true') continue;
      // A real link leaves the page, and a field with a list (a combobox) opens while a person types.
      if ((e.tagName === 'A' && e.getAttribute('href')) || e.tagName === 'INPUT' || e.tagName === 'SELECT') continue;
      const says = e.getAttribute('aria-expanded') === 'false'
        || (e.hasAttribute('aria-haspopup') && e.getAttribute('aria-haspopup') !== 'false' && e.getAttribute('aria-expanded') !== 'true');
      const label = (e.getAttribute('aria-label') || e.textContent || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 60);
      if (!says && !(named && re.test(label))) continue;
      const shared = !!e.closest('nav.topnav, header, footer, .site-footer');
      // A named button's label tells two dialogs apart; a marked control's label is often a row's name.
      const kind = `${e.tagName}.${[...e.classList].sort().join('.')}${says ? '' : `:${label}`}`;
      if (kinds.has(kind)) continue;
      kinds.add(kind);
      n += 1;
      e.setAttribute(mark, String(n));
      out.push({ mark: String(n), label, kind, shared });
    }
    return out;
  }, { mark: MARK, named: pressNamed, words: OPENING_WORDS.source });
}

/** Close what a press opened: Escape, then the control itself when it still says it is open. */
async function closeAgain(page: Page, c: Candidate): Promise<boolean> {
  const isOpen = () => page.evaluate(({ sel, dlg }) => {
    const e = document.querySelector(sel);
    const dialog = [...document.querySelectorAll(dlg)].some(d => d.getClientRects().length > 0);
    return dialog ? 'dialog' : e?.getAttribute('aria-expanded') === 'true' ? 'control' : '';
  }, { sel: `[${MARK}="${c.mark}"]`, dlg: DIALOG });
  for (let i = 0; i < 3; i++) {
    const open = await isOpen();
    if (!open) return true;
    if (i === 1 && open === 'control') await page.locator(`[${MARK}="${c.mark}"]`).click({ timeout: 1500 }).catch(() => {});
    else await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
  }
  return !(await isOpen());
}

/** The sign-in box in every view it has. A view past the first needs a code or a link that a sweep
 *  does not have, so the views are shown the way the box itself shows them: one displayed, the others not. */
async function signInViews(page: Page, all: boolean, scan: (what: string) => Promise<void>): Promise<number> {
  const shown = await page.evaluate(() => {
    const auth = (window as unknown as { AIMEAT?: { auth?: { showLoginModal?: (o: object) => void } } }).AIMEAT?.auth;
    if (!auth?.showLoginModal) return false;
    auth.showLoginModal({});
    return true;
  });
  if (!shown) return 0;
  await page.waitForSelector('#aimeat-modal-body', { state: 'visible', timeout: 5000 });
  await page.waitForTimeout(400);
  await scan('the sign-in box');
  if (!all) return 1;
  const views = await page.evaluate(() => ['aimeat-tab-register',
    ...[...document.querySelectorAll('[id^="aimeat-"][id$="-view"]')].map(e => e.id)].filter(id => document.getElementById(id)));
  for (const id of views) {
    // No function inside: tsx gives a named one a helper that the page does not have.
    await page.evaluate((show) => {
      for (const v of document.querySelectorAll<HTMLElement>('#aimeat-modal-body, #aimeat-tab-signin, #aimeat-tab-register, [id^="aimeat-"][id$="-view"]')) {
        const on = v.id === show || (v.id === 'aimeat-modal-body' && show === 'aimeat-tab-register');
        v.style.display = on ? '' : 'none';
      }
    }, id);
    await page.waitForTimeout(100);
    await scan(`the sign-in box, ${id.replace(/^aimeat-(tab-)?/, '').replace(/-view$/, '')}`);
  }
  return views.length + 1;
}

/**
 * Open what the page keeps closed and call `scan` after each step with words that say what is open.
 * The page is loaded again when a press left it or could not be closed, so the next step starts from
 * the page itself. Returns how many states were scanned and the labels of what was left out.
 */
export async function openEach(page: Page, o: OpenOptions, scan: (what: string) => Promise<void>): Promise<{ opened: number; skipped: string[] }> {
  let opened = 0;
  const skipped: string[] = [];
  const url = page.url();

  const folds = await page.evaluate(() => {
    const closed = [...document.querySelectorAll('details:not([open])')].filter(d => d.getClientRects().length > 0);
    closed.forEach(d => { (d as HTMLDetailsElement).open = true; });
    return closed.length;
  });
  if (folds) { await page.waitForTimeout(300); await scan(`${folds} fold(s) open`); opened += 1; }

  const list = (await candidates(page, o.pressNamed)).filter(c => {
    const key = `${o.signedIn}|${c.kind}`;
    if (!c.shared) return true;
    if (o.seen.has(key)) return false;
    o.seen.add(key);
    return true;
  });
  for (const c of list.slice(PER_PAGE)) skipped.push(c.label);
  for (const c of list.slice(0, PER_PAGE)) {
    if (!(await page.locator(`[${MARK}="${c.mark}"]`).count())) {
      // The page was loaded again, or drew this part again after its data came: the mark is gone with the
      // old element, and the same kind of control is found again. While the data comes there is none, so wait.
      let again = await candidates(page, o.pressNamed);
      for (let i = 0; i < 16 && !again.some(x => x.kind === c.kind); i++) {
        await page.waitForTimeout(500);
        again = await candidates(page, o.pressNamed);
      }
      const same = again.find(x => x.kind === c.kind);
      if (!same) { skipped.push(c.label); continue; }
      // Every mark was given again, so the rest of the list follows.
      for (const x of list) x.mark = again.find(y => y.kind === x.kind)?.mark ?? 'gone';
    }
    const pressed = await page.locator(`[${MARK}="${c.mark}"]`).click({ timeout: 2000 }).then(() => true, () => false);
    if (!pressed) { skipped.push(c.label); continue; }
    await page.waitForTimeout(450);
    if (page.url() === url) { await scan(`"${c.label}" pressed`); opened += 1; }
    if (page.url() !== url || !(await closeAgain(page, c))) {
      await page.goto(url, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
    }
  }

  // The box takes its colours from the page it opens on, so its first view is checked on every page;
  // its other views once.
  if (o.signInBox) {
    const n = await signInViews(page, !o.seen.has('sign-in'), scan);
    if (n) { o.seen.add('sign-in'); opened += n; }
  }
  return { opened, skipped };
}
