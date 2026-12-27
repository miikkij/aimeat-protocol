/**
 * @file src/config/home-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's two choices about the view of the signed-in pages: which view a new
 *   account starts with, and whether a person may change it. `classic` is the view that was there
 *   first, `focus` is the new one, whose home shows the overview, then what waits for the person and
 *   what was finished while they were away. services/home-record/view.ts decides which one an account sees.
 *   A third choice, `frontPageView`, is the front page a visitor sees, with the same two values
 *   (public/views/landing-focus-choice.js decides it in the browser).
 *
 *   Its own file because config.ts and config-types.ts are at the line ceiling.
 * @structure HOME_VIEWS · HomeView · HomeViewConfig · homeViewDefaults()
 * @usage import { homeViewDefaults } from './home-view.js';  const config = { ...homeViewDefaults(), … };
 * @version-history
 *   v1.1.0 — 2026-12-26 — frontPageView: the front page a visitor sees (Jouni, 2026-12-26).
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26: the new view is a choice, the old one stays).
 */

export const HOME_VIEWS = ['classic', 'focus'] as const;
export type HomeView = (typeof HOME_VIEWS)[number];

export interface HomeViewConfig {
  /** The view a new account starts with, and the one everybody sees when people do not choose. */
  homeView: HomeView;
  /** A person may choose the view in their home settings. Off: every account sees `homeView`. */
  homeViewChoice: boolean;
  /** The front page a visitor without a session sees. A signed-in person sees it in their own view. */
  frontPageView: HomeView;
}

export function homeViewDefaults(): HomeViewConfig {
  return {
    homeView: process.env.AIMEAT_HOME_VIEW === 'focus' ? 'focus' : 'classic',
    homeViewChoice: process.env.AIMEAT_HOME_VIEW_CHOICE !== 'false',
    frontPageView: process.env.AIMEAT_FRONT_PAGE_VIEW === 'focus' ? 'focus' : 'classic',
  };
}
