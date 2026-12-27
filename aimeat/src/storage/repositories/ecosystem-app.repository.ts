/**
 * @file ecosystem-app.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage interface for the GEAI (ecosystem application) principal and its
 *   "hello integration" handshake — the near-copy of the agent + device-auth repositories, minus
 *   tasks. Implemented by both backends (SQLite + MongoDB/Prisma).
 * @structure EcosystemAppRepository — EcosystemApp CRUD + EcoAuth handshake methods
 * @usage Part of the composed `Storage` interface (storage/interface.ts).
 * @version-history
 *   2026-12-25 — deleteRemovedEcosystemAppData: what a removed app left, when its owner says so (security
 *     review portion 54).
 *   2026-12-22 — takeAgentOffAutomationRecipes: a removed agent leaves its owner's recipes in one statement,
 *     so an owner's save of the same recipe at that moment is kept (security review portion 31).
 *   2026-11-04 — setEcosystemAppScopesIf and swapEcosystemAppCapabilityApprovals are required: both
 *     providers implement them (codebase analysis 2026-11-03, item D-e).
 *   v1.3.0 — 2026-10-22 — swapEcosystemAppCapabilityApprovals: the owner's answers to another account's
 *     capability over their outside app, written on the list that was read (secaudit 2026-10).
 *   v1.2.0 — 2026-10-18 — setEcosystemAppScopesIf: the scope list written on the list that was read (check:atomic-writes, boot migrations).
 *   v1.0.0 — 2026-06-14 — Created for ecosystem-apps foundation (chunk 1).
 *   v1.1.0 — 2026-06-15 — Add automation-recipe CRUD (feature B4): per-(owner, app) rule that
 *     materialises an agent task when the app publishes data on a matching memory key glob.
 */
import type { EcosystemAppRecord, EcoAuthorizationRecord, EcoAutomationRecipe, EcoCapabilityApproval } from '../interface.js';

export interface EcosystemAppRepository {
  // ── GEAI principal records (mirror of the agent CRUD, minus tasks) ──
  createEcosystemApp(app: EcosystemAppRecord): Promise<EcosystemAppRecord>;
  getEcosystemApp(geai: string): Promise<EcosystemAppRecord | null>;
  getEcosystemAppByOwnerAndApp(owner: string, app: string): Promise<EcosystemAppRecord | null>;
  getEcosystemAppsByOwner(owner: string): Promise<EcosystemAppRecord[]>;
  updateEcosystemApp(geai: string, updates: Partial<EcosystemAppRecord>): Promise<EcosystemAppRecord | null>;
  /** The scope list written only if the stored one still equals `expected` (agent.repository.ts setAgentScopesIf). */
  setEcosystemAppScopesIf(geai: string, expected: readonly string[], next: string[]): Promise<boolean>;
  /**
   * The capability approvals written only if the stored list still equals `expected`
   * (services/ecosystem/eco-capability-approvals.ts). False when the list changed or the app is gone.
   */
  swapEcosystemAppCapabilityApprovals(geai: string, expected: EcoCapabilityApproval[], next: EcoCapabilityApproval[]): Promise<boolean>;
  deleteEcosystemApp(geai: string): Promise<boolean>;
  /**
   * Delete everything a REMOVED app left under its own identity, as deleteAgent deletes an agent's: the
   * removal keeps it on purpose, and the owner chose to delete it. False, and nothing deleted, while an
   * app record of this identity exists.
   */
  deleteRemovedEcosystemAppData(geai: string): Promise<boolean>;

  // ── "Hello integration" handshake (mirror of the device-auth repository) ──
  createEcoAuth(req: EcoAuthorizationRecord): Promise<void>;
  getEcoAuthByDeviceCode(deviceCode: string): Promise<EcoAuthorizationRecord | null>;
  getEcoAuthByUserCode(userCode: string): Promise<EcoAuthorizationRecord | null>;
  updateEcoAuth(deviceCode: string, updates: Partial<EcoAuthorizationRecord>): Promise<void>;
  countPendingEcoAuthByOwner(ownerName: string): Promise<number>;
  listPendingEcoAuthByOwner(ownerName: string): Promise<EcoAuthorizationRecord[]>;
  cleanupExpiredEcoAuth(): Promise<number>;

  // ── Automation recipes (feature B4): one per (owner, app), keyed by bare owner name ──
  getAutomationRecipe(owner: string, app: string): Promise<EcoAutomationRecipe | null>;
  upsertAutomationRecipe(recipe: EcoAutomationRecipe): Promise<EcoAutomationRecipe>;
  deleteAutomationRecipe(owner: string, app: string): Promise<boolean>;
  listAutomationRecipesByOwner(owner: string): Promise<EcoAutomationRecipe[]>;
  /** Take the agent named `agent` out of every recipe of `owner`, in one statement that changes nothing
   *  else but updatedAt. Answers how many recipes named it. */
  takeAgentOffAutomationRecipes(owner: string, agent: string): Promise<number>;
}
