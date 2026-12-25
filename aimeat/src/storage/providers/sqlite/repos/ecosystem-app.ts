/**
 * @file ecosystem-app.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite (better-sqlite3) implementation of the EcosystemAppRepository — the GEAI
 *   principal records (`ecosystem_apps`) and the "hello integration" handshake requests (`eco_auth`).
 *   Near-copy of the agent + device-auth SQLite repos, minus tasks. JSON columns: scopes, dataAreas,
 *   appCredentials.
 * @structure EcosystemApp CRUD + EcoAuth create/get/update/count/list/cleanup
 * @usage Wired into the SQLite Storage facade (providers/sqlite/index.ts).
 * @version-history
 *   2026-12-25 — cleanupExpiredEcoAuth takes every request past its time, answered or not (security review portion 54).
 *   2026-12-22 — takeAgentOffAutomationRecipes (security review portion 31). Parity with PostgreSQL.
 *   v1.0.0 — 2026-06-14 — Created for ecosystem-apps foundation (chunk 1).
 *   v1.1.0 — 2026-06-15 — Persist the app's declared `capabilities` + `automation` hints (JSON
 *     columns) on both eco_auth and ecosystem_apps for the eco-capability schedule kind.
 *   v1.2.0 — 2026-06-15 — Add automation-recipe CRUD (feature B4): the eco_automation_recipes table
 *     (one per owner+app) with upsert/get/delete/list-by-owner.
 *   v1.3.0 — 2026-06-16 — Persist the app's OWN bilingual Markdown `setup` guide ({ fi, en }) as a
 *     JSON column on both eco_auth and ecosystem_apps (mirrors capabilities/automation).
 *   v1.5.0 — 2026-12-13 — `approvedByPat` on create, update and read: the access token whose session
 *     gave the approval (migration 0163).
 *   v1.4.0 — 2026-10-22 — Read `capabilityApprovals` and write it only by compare-and-swap
 *     (swapEcosystemAppCapabilityApprovals); secaudit 2026-10, capability-invoke ecosystem source.
 */
import type Database from 'better-sqlite3';
import type { EcosystemAppRecord, EcoAuthorizationRecord, EcoAutomationRecipe, EcoCapabilityApproval } from '../../../interface.js';

// ── EcosystemApp (GEAI principal) ────────────────────────────────────────

function deserializeEcosystemApp(row: Record<string, unknown>): EcosystemAppRecord {
  const record: EcosystemAppRecord = {
    geai: row.geai as string,
    app: row.app as string,
    owner: row.owner as string,
    publicKey: row.publicKey as string,
    scopes: row.scopes ? JSON.parse(row.scopes as string) : [],
    status: row.status as EcosystemAppRecord['status'],
    morselBalance: (row.morselBalance as number) ?? 0,
    createdAt: row.createdAt as string,
    lastSeen: row.lastSeen as string,
  };
  if (row.displayName) record.displayName = row.displayName as string;
  if (row.description) record.description = row.description as string;
  if (row.dataAreas) record.dataAreas = JSON.parse(row.dataAreas as string);
  if (row.boundRef) record.boundRef = row.boundRef as string;
  if (row.capabilities) record.capabilities = JSON.parse(row.capabilities as string);
  if (row.automation) record.automation = JSON.parse(row.automation as string);
  if (row.setup) record.setup = JSON.parse(row.setup as string);
  // Set only when the owner was asked something, so a record without approvals reads as before.
  const approvals = row.capabilityApprovals ? JSON.parse(row.capabilityApprovals as string) as EcoCapabilityApproval[] : [];
  if (approvals.length) record.capabilityApprovals = approvals;
  if (row.approvedByPat) record.approvedByPat = row.approvedByPat as string;
  return record;
}

/** The stored text of an approval list, so a compare-and-swap compares the bytes it wrote. */
export function capabilityApprovalsText(list: readonly EcoCapabilityApproval[] | undefined): string {
  return JSON.stringify(list ?? []);
}

/**
 * Write the approval list only if the stored one is still `expected`. The column is left out of
 * createEcosystemApp and updateEcosystemApp on purpose: a reconnect rewrites the row's other columns
 * and keeps what the owner allowed.
 */
export function swapEcosystemAppCapabilityApprovals(
  db: Database.Database, geai: string, expected: EcoCapabilityApproval[], next: EcoCapabilityApproval[],
): boolean {
  const r = db.prepare('UPDATE ecosystem_apps SET capabilityApprovals = ? WHERE geai = ? AND capabilityApprovals = ?')
    .run(capabilityApprovalsText(next), geai, capabilityApprovalsText(expected));
  return Number(r.changes ?? 0) > 0;
}

export function createEcosystemApp(db: Database.Database, app: EcosystemAppRecord): EcosystemAppRecord {
  try {
    db.prepare(
      `INSERT INTO ecosystem_apps (geai, app, owner, displayName, description, publicKey, scopes, dataAreas, boundRef, status, morselBalance, capabilities, automation, setup, createdAt, lastSeen, approvedByPat)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      app.geai, app.app, app.owner,
      app.displayName ?? null, app.description ?? null,
      app.publicKey,
      JSON.stringify(app.scopes ?? []),
      app.dataAreas ? JSON.stringify(app.dataAreas) : null,
      app.boundRef ?? null,
      app.status, app.morselBalance ?? 0,
      app.capabilities ? JSON.stringify(app.capabilities) : null,
      app.automation ? JSON.stringify(app.automation) : null,
      app.setup ? JSON.stringify(app.setup) : null,
      app.createdAt, app.lastSeen,
      app.approvedByPat ?? null,
    );
    return app;
  } catch (err: unknown) {
    if (err instanceof Error && err.message?.includes('UNIQUE constraint failed')) throw new Error('NAME_TAKEN', { cause: err });
    throw err;
  }
}

export function getEcosystemApp(db: Database.Database, geai: string): EcosystemAppRecord | null {
  const row = db.prepare('SELECT * FROM ecosystem_apps WHERE geai = ?').get(geai) as Record<string, unknown> | undefined;
  return row ? deserializeEcosystemApp(row) : null;
}

export function getEcosystemAppByOwnerAndApp(db: Database.Database, owner: string, app: string): EcosystemAppRecord | null {
  const row = db.prepare('SELECT * FROM ecosystem_apps WHERE owner = ? AND app = ?').get(owner, app) as Record<string, unknown> | undefined;
  return row ? deserializeEcosystemApp(row) : null;
}

export function getEcosystemAppsByOwner(db: Database.Database, owner: string): EcosystemAppRecord[] {
  const rows = db.prepare('SELECT * FROM ecosystem_apps WHERE owner = ?').all(owner) as Record<string, unknown>[];
  return rows.map(r => deserializeEcosystemApp(r));
}

export function updateEcosystemApp(db: Database.Database, geai: string, updates: Partial<EcosystemAppRecord>): EcosystemAppRecord | null {
  const existing = getEcosystemApp(db, geai);
  if (!existing) return null;
  const updated = { ...existing, ...updates };
  db.prepare(
    `UPDATE ecosystem_apps SET app = ?, owner = ?, displayName = ?, description = ?, publicKey = ?,
     scopes = ?, dataAreas = ?, boundRef = ?, status = ?, morselBalance = ?, capabilities = ?, automation = ?, setup = ?, createdAt = ?, lastSeen = ?,
     approvedByPat = ?
     WHERE geai = ?`
  ).run(
    updated.app, updated.owner,
    updated.displayName ?? null, updated.description ?? null,
    updated.publicKey,
    JSON.stringify(updated.scopes ?? []),
    updated.dataAreas ? JSON.stringify(updated.dataAreas) : null,
    updated.boundRef ?? null,
    updated.status, updated.morselBalance ?? 0,
    updated.capabilities ? JSON.stringify(updated.capabilities) : null,
    updated.automation ? JSON.stringify(updated.automation) : null,
    updated.setup ? JSON.stringify(updated.setup) : null,
    updated.createdAt, updated.lastSeen,
    updated.approvedByPat ?? null,
    geai,
  );
  return updated;
}

export function deleteEcosystemApp(db: Database.Database, geai: string): boolean {
  const result = db.prepare('DELETE FROM ecosystem_apps WHERE geai = ?').run(geai);
  return result.changes > 0;
}

// ── EcoAuth (hello-integration handshake) ────────────────────────────────

function deserializeEcoAuth(row: Record<string, unknown>): EcoAuthorizationRecord {
  return {
    deviceCode: row.deviceCode as string,
    userCode: row.userCode as string,
    ownerName: row.ownerName as string,
    app: row.app as string,
    displayName: row.displayName as string | undefined,
    description: row.description as string | undefined,
    status: row.status as EcoAuthorizationRecord['status'],
    publicKey: row.publicKey as string | undefined,
    scopes: row.scopes ? JSON.parse(row.scopes as string) : undefined,
    dataAreas: row.dataAreas ? JSON.parse(row.dataAreas as string) : undefined,
    boundRef: row.boundRef as string | undefined,
    createdAt: row.createdAt as string,
    expiresAt: row.expiresAt as string,
    lastPolledAt: row.lastPolledAt as string | undefined,
    pollInterval: row.pollInterval as number,
    approvedBy: row.approvedBy as string | undefined,
    validationResult: row.validationResult ? JSON.parse(row.validationResult as string) : undefined,
    capabilities: row.capabilities ? JSON.parse(row.capabilities as string) : undefined,
    automation: row.automation ? JSON.parse(row.automation as string) : undefined,
    setup: row.setup ? JSON.parse(row.setup as string) : undefined,
    appCredentials: row.appCredentials ? JSON.parse(row.appCredentials as string) : undefined,
  };
}

export function createEcoAuth(db: Database.Database, req: EcoAuthorizationRecord): void {
  db.prepare(
    `INSERT INTO eco_auth (deviceCode, userCode, ownerName, app, displayName, description, status, publicKey, scopes, dataAreas, boundRef, createdAt, expiresAt, lastPolledAt, pollInterval, approvedBy, validationResult, capabilities, automation, setup, appCredentials)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    req.deviceCode, req.userCode, req.ownerName, req.app,
    req.displayName ?? null, req.description ?? null,
    req.status, req.publicKey ?? null,
    req.scopes ? JSON.stringify(req.scopes) : null,
    req.dataAreas ? JSON.stringify(req.dataAreas) : null,
    req.boundRef ?? null,
    req.createdAt, req.expiresAt, req.lastPolledAt ?? null,
    req.pollInterval, req.approvedBy ?? null,
    req.validationResult ? JSON.stringify(req.validationResult) : null,
    req.capabilities ? JSON.stringify(req.capabilities) : null,
    req.automation ? JSON.stringify(req.automation) : null,
    req.setup ? JSON.stringify(req.setup) : null,
    req.appCredentials ? JSON.stringify(req.appCredentials) : null,
  );
}

export function getEcoAuthByDeviceCode(db: Database.Database, deviceCode: string): EcoAuthorizationRecord | null {
  const row = db.prepare('SELECT * FROM eco_auth WHERE deviceCode = ?').get(deviceCode) as Record<string, unknown> | undefined;
  return row ? deserializeEcoAuth(row) : null;
}

export function getEcoAuthByUserCode(db: Database.Database, userCode: string): EcoAuthorizationRecord | null {
  const row = db.prepare('SELECT * FROM eco_auth WHERE userCode = ?').get(userCode) as Record<string, unknown> | undefined;
  return row ? deserializeEcoAuth(row) : null;
}

export function updateEcoAuth(db: Database.Database, deviceCode: string, updates: Partial<EcoAuthorizationRecord>): void {
  const fields: string[] = [];
  const values: unknown[] = [];
  if (updates.status !== undefined) { fields.push('status = ?'); values.push(updates.status); }
  if (updates.scopes !== undefined) { fields.push('scopes = ?'); values.push(JSON.stringify(updates.scopes)); }
  if (updates.dataAreas !== undefined) { fields.push('dataAreas = ?'); values.push(JSON.stringify(updates.dataAreas)); }
  if (updates.boundRef !== undefined) { fields.push('boundRef = ?'); values.push(updates.boundRef); }
  if (updates.lastPolledAt !== undefined) { fields.push('lastPolledAt = ?'); values.push(updates.lastPolledAt); }
  if (updates.pollInterval !== undefined) { fields.push('pollInterval = ?'); values.push(updates.pollInterval); }
  if (updates.approvedBy !== undefined) { fields.push('approvedBy = ?'); values.push(updates.approvedBy); }
  if ('appCredentials' in updates) { fields.push('appCredentials = ?'); values.push(updates.appCredentials ? JSON.stringify(updates.appCredentials) : null); }
  if (fields.length === 0) return;
  values.push(deviceCode);
  db.prepare(`UPDATE eco_auth SET ${fields.join(', ')} WHERE deviceCode = ?`).run(...values);
}

export function countPendingEcoAuthByOwner(db: Database.Database, ownerName: string): number {
  const row = db.prepare(
    `SELECT COUNT(*) as cnt FROM eco_auth WHERE ownerName = ? AND status = 'pending' AND expiresAt > ?`
  ).get(ownerName, new Date().toISOString()) as { cnt: number };
  return row.cnt;
}

export function listPendingEcoAuthByOwner(db: Database.Database, ownerName: string): EcoAuthorizationRecord[] {
  const rows = db.prepare(
    `SELECT * FROM eco_auth WHERE ownerName = ? AND status = 'pending' AND expiresAt > ? ORDER BY createdAt DESC`
  ).all(ownerName, new Date().toISOString()) as Record<string, unknown>[];
  return rows.map(deserializeEcoAuth);
}

export function cleanupExpiredEcoAuth(db: Database.Database): number {
  const result = db.prepare(
    // Every state: a poll after the time marks a request 'expired', and it was then never removed.
    `DELETE FROM eco_auth WHERE expiresAt <= ?`
  ).run(new Date().toISOString());
  return result.changes;
}

// ── Automation recipes (feature B4) ──────────────────────────────────────

function deserializeRecipe(row: Record<string, unknown>): EcoAutomationRecipe {
  return {
    id: row.id as string,
    owner: row.owner as string,
    app: row.app as string,
    trigger: JSON.parse(row.trigger as string),
    agents: row.agents ? JSON.parse(row.agents as string) : [],
    organism: (row.organism as string | null) ?? null,
    email: !!row.email,
    requireApproval: !!row.requireApproval,
    enabled: !!row.enabled,
    createdAt: row.createdAt as string,
    updatedAt: row.updatedAt as string,
  };
}

export function getAutomationRecipe(db: Database.Database, owner: string, app: string): EcoAutomationRecipe | null {
  const row = db.prepare('SELECT * FROM eco_automation_recipes WHERE owner = ? AND app = ?').get(owner, app) as Record<string, unknown> | undefined;
  return row ? deserializeRecipe(row) : null;
}

export function upsertAutomationRecipe(db: Database.Database, recipe: EcoAutomationRecipe): EcoAutomationRecipe {
  db.prepare(
    `INSERT INTO eco_automation_recipes (id, owner, app, trigger, agents, organism, email, requireApproval, enabled, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(owner, app) DO UPDATE SET
       trigger = excluded.trigger,
       agents = excluded.agents,
       organism = excluded.organism,
       email = excluded.email,
       requireApproval = excluded.requireApproval,
       enabled = excluded.enabled,
       updatedAt = excluded.updatedAt`
  ).run(
    recipe.id, recipe.owner, recipe.app,
    JSON.stringify(recipe.trigger),
    JSON.stringify(recipe.agents ?? []),
    recipe.organism ?? null,
    recipe.email ? 1 : 0,
    recipe.requireApproval ? 1 : 0,
    recipe.enabled ? 1 : 0,
    recipe.createdAt, recipe.updatedAt,
  );
  // Return the persisted row (the existing id wins on conflict).
  return getAutomationRecipe(db, recipe.owner, recipe.app) ?? recipe;
}

export function deleteAutomationRecipe(db: Database.Database, owner: string, app: string): boolean {
  const result = db.prepare('DELETE FROM eco_automation_recipes WHERE owner = ? AND app = ?').run(owner, app);
  return result.changes > 0;
}

export function listAutomationRecipesByOwner(db: Database.Database, owner: string): EcoAutomationRecipe[] {
  const rows = db.prepare('SELECT * FROM eco_automation_recipes WHERE owner = ?').all(owner) as Record<string, unknown>[];
  return rows.map(deserializeRecipe);
}

export function takeAgentOffAutomationRecipes(db: Database.Database, owner: string, agent: string): number {
  return db.prepare(
    `UPDATE eco_automation_recipes
     SET agents = (SELECT json_group_array(value) FROM json_each(eco_automation_recipes.agents) WHERE value <> ?), updatedAt = ?
     WHERE owner = ? AND EXISTS (SELECT 1 FROM json_each(eco_automation_recipes.agents) WHERE value = ?)`,
  ).run(agent, new Date().toISOString(), owner, agent).changes;
}
