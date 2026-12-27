/**
 * @file public/js/home-view.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the two views this person uses, for the parts of the shell that draw before
 *   the home has read its state: `classic` (the current view) or `focus` (the new one). The answer
 *   belongs to the account: the server decides it (src/services/home-record/view.ts, `view.active` of GET
 *   /v1/home/state). This is the copy this browser remembers per account, so the settings
 *   menu, Agents and Apps draw in the right view at once, and on pages that never read the home. The
 *   top bar is the same in both views.
 *
 *   Two writers: the home, each time its state answers, and the shell's first read of `home.prefs`
 *   when this browser remembers nothing yet (a new device). Without a remembered view it is `classic`.
 * @structure rememberedView(owner) · rememberView(owner, view) · rememberFromPrefs(owner, prefs) · useHomeView(owner)
 * @usage
 *   const view = useHomeView(session?.owner);   // 'classic' | 'focus'
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (the new view, first batch).
 */
import { useEffect, useState } from 'preact/hooks';
import { swallowed } from '/js/swallowed.js';

const VIEWS = ['classic', 'focus'];
const EVENT = 'aimeat-home-view';
const keyOf = (owner) => `aimeat.home.view.${owner}`;

/** The view this browser remembers for the account, or null when it remembers none. */
export function rememberedView(owner) {
  if (!owner) return null;
  try {
    const v = localStorage.getItem(keyOf(owner));
    return VIEWS.includes(v) ? v : null;
  } catch (err) {
    // Storage refused (a private window): nothing remembered, so the shell draws the current view.
    swallowed('home view: read', err);
    return null;
  }
}

/** Keep the view the server answered, and tell the shell when it changed. */
export function rememberView(owner, view) {
  if (!owner || !VIEWS.includes(view) || rememberedView(owner) === view) return;
  try { localStorage.setItem(keyOf(owner), view); } catch (err) { swallowed('home view: write', err); }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { owner, view } }));
}

/** A browser that remembers nothing takes the person's own choice from their preferences record. */
export function rememberFromPrefs(owner, prefs) {
  if (rememberedView(owner) === null) rememberView(owner, prefs?.view);
}

/** The view of this account, followed as it changes. A visitor and a signed-out page read `classic`. */
export function useHomeView(owner) {
  const [view, setView] = useState(() => rememberedView(owner) ?? 'classic');
  useEffect(() => {
    setView(rememberedView(owner) ?? 'classic');
    const follow = (e) => { if (e.detail?.owner === owner) setView(e.detail.view); };
    window.addEventListener(EVENT, follow);
    return () => window.removeEventListener(EVENT, follow);
  }, [owner]);
  return view;
}
