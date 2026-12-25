/**
 * @file src/storage/repositories/action.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-interface segment for action definitions — the CRUD contract each backend
 *   must implement for provider-owned actions (create, get, list, delete, list/count by provider, update).
 *
 * @structure
 *   - ActionRepository: interface with createAction, getAction, listActions, deleteAction,
 *     listActionsByProvider, countActionsForProviders, updateAction
 *
 * @version-history
 *   v1.2.0 — 2026-12-25 — listActions leaves private actions out unless `includePrivate` asks for them.
 *   v1.1.0 — 2026-09-09 — deleteActionsByProvider deleted: no caller.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { ActionRecord } from '../interface.js';

export interface ActionRepository {
  createAction(action: ActionRecord): Promise<ActionRecord>;
  getAction(id: string, providerGaii: string): Promise<ActionRecord | null>;
  /**
   * The published actions. A private one (ActionRecord.visibility) is left out unless `includePrivate`
   * asks for it: a reader that asks answers only for the action's own account, or for the operator.
   */
  listActions(opts?: { search?: string; category?: string; includePrivate?: boolean }): Promise<ActionRecord[]>;
  deleteAction(id: string, providerGaii: string): Promise<boolean>;
  listActionsByProvider(gaii: string): Promise<ActionRecord[]>;
  /** COUNT of actions across MANY provider GAIIs in one query (owner-scope "services used" figure). */
  countActionsForProviders(providerGaiis: string[]): Promise<number>;
  updateAction(id: string, providerGaii: string, updates: Partial<ActionRecord>): Promise<ActionRecord | null>;
}
