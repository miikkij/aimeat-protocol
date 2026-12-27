/**
 * @file src/services/home-record/view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which view of the signed-in pages an account sees. The person's own choice is the
 *   field `view` of their home.prefs memory record, the record every other choice about the home is
 *   in, so their AI reads and writes it as it does the rest.
 *
 *   An account that never chose sees the view that was there first, whatever the operator's default
 *   is: the default is for new accounts, so an account made while it is `focus` gets that written
 *   as its choice when it is made (stampNewAccountView), and the pages of the people who were here
 *   before do not change under them. With the choice off, every account sees the operator's view.
 * @structure HomeViewAnswer · chosenView(prefs) · resolveHomeView(config, prefs) · readHomeView() ·
 *   stampNewAccountView()
 * @usage const view = await readHomeView(storage, config, ghii);  // { active, default, personal_choice }
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (Jouni, 2026-12-26).
 */
import { HOME_VIEWS, type HomeView, type HomeViewConfig } from '../../config/home-view.js';
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export const HOME_PREFS_KEY = 'home.prefs';

export interface HomeViewAnswer {
  /** The view this account sees now. */
  active: HomeView;
  /** The operator's view: what a new account starts with. */
  default: HomeView;
  /** Whether the person may choose. */
  personal_choice: boolean;
}

/** The view a home.prefs record names, or null when it names none this node knows. */
export function chosenView(prefs: unknown): HomeView | null {
  const view = prefs && typeof prefs === 'object' ? (prefs as Record<string, unknown>).view : null;
  return HOME_VIEWS.find((v) => v === view) ?? null;
}

export function resolveHomeView(config: HomeViewConfig, prefs: unknown): HomeViewAnswer {
  return {
    active: config.homeViewChoice ? chosenView(prefs) ?? 'classic' : config.homeView,
    default: config.homeView,
    personal_choice: config.homeViewChoice,
  };
}

/** The view of one account. `ghii` is the full identity: home.prefs is an owner record. */
export async function readHomeView(storage: Storage, config: HomeViewConfig, ghii: string): Promise<HomeViewAnswer> {
  const prefs = config.homeViewChoice ? await storage.getMemory(ghii, HOME_PREFS_KEY) : null;
  return resolveHomeView(config, prefs?.value);
}

/**
 * A new account starts with the operator's view. Nothing is written while the default is the first
 * view, because that is what an account without a choice sees anyway.
 */
export async function stampNewAccountView(storage: Storage, config: HomeViewConfig, ghii: string): Promise<void> {
  if (config.homeView === 'classic') return;
  await updateRecord<Record<string, unknown>>(
    storage, ghii, HOME_PREFS_KEY,
    (v) => (v && typeof v === 'object' && !Array.isArray(v) ? { ...(v as Record<string, unknown>) } : {}),
    (cur) => (chosenView(cur) ? UNCHANGED : { ...cur, view: config.homeView }),
    { tag: 'home' },
  );
}
