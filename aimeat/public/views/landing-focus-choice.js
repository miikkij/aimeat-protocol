/**
 * @file landing-focus-choice.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which front page this reader sees: `classic` (the layout the operator arranges) or
 *   `focus` (landing-focus.js). A visitor sees the operator's choice (site.front_page_view); a
 *   signed-in person sees the view they use (js/home-view.js).
 *
 *   A layout the operator saved is their own page, so a person whose own view is the new one still
 *   sees that layout until the operator chooses the new front page. A node the store sold keeps its
 *   owner's start page. An operator's own HTML front page never reaches this decision: the server
 *   answers with it first (routes/bootstrap.ts).
 *
 *   Pure: no import and no window, so the unit test calls it as it is.
 * @structure frontPageView({ setting, signedIn, ownView, customerNode, source })
 * @usage
 *   frontPageView({ setting: 'focus', signedIn: false })                      // 'focus'
 *   frontPageView({ setting: 'classic', signedIn: true, ownView: 'focus' })   // 'wait'
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */

/**
 * @param {{ setting: string, signedIn: boolean, ownView?: string, customerNode?: boolean,
 *   source?: 'default'|'stored'|null }} p `source` is where the layout came from
 *   (views/surface/renderer.js): null when it could not be read, left out while it is on its way.
 * @returns {'classic'|'focus'|'wait'} `wait`: the answer depends on the layout, which is not read yet.
 */
export function frontPageView({ setting, signedIn, ownView, customerNode = false, source }) {
  if (customerNode) return 'classic';
  const wanted = signedIn ? ownView : setting;
  if (wanted !== 'focus') return 'classic';
  if (setting === 'focus') return 'focus';
  if (source === undefined) return 'wait';
  return source === 'stored' ? 'classic' : 'focus';
}
