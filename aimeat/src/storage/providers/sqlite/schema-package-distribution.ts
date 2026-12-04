/**
 * @file src/storage/providers/sqlite/schema-package-distribution.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The SQLite twin of PostgreSQL migration 0143_package_distribution.sql: AIMEAT groups on
 *   a package repository (types/package-distribution.ts). JSON is TEXT, times are ISO strings. Called
 *   at the end of applySchemaTables4; idempotent on every boot.
 * @structure applyPackageDistributionSchema(db)
 * @version-history
 *   v1.0.0 — 2026-12-04 — Initial
 */
import type Database from 'better-sqlite3';

export function applyPackageDistributionSchema(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS package_distribution_groups (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      ownerKind  TEXT NOT NULL,
      ownerRef   TEXT NOT NULL,
      singleNode TEXT,
      createdAt  TEXT NOT NULL,
      updatedAt  TEXT NOT NULL,
      createdBy  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pkg_dist_groups_owner ON package_distribution_groups(ownerKind, ownerRef);
    CREATE INDEX IF NOT EXISTS idx_pkg_dist_groups_single ON package_distribution_groups(ownerKind, ownerRef, singleNode);

    CREATE TABLE IF NOT EXISTS package_distribution_members (
      groupId TEXT NOT NULL,
      nodeId  TEXT NOT NULL,
      nodeKey TEXT,
      nodeUrl TEXT,
      addedAt TEXT NOT NULL,
      addedBy TEXT NOT NULL,
      PRIMARY KEY (groupId, nodeId)
    );
    CREATE INDEX IF NOT EXISTS idx_pkg_dist_members_node ON package_distribution_members(nodeId);

    CREATE TABLE IF NOT EXISTS package_distribution_packages (
      groupId        TEXT NOT NULL,
      packageGroupId TEXT NOT NULL,
      updatesUntil   TEXT,
      channel        TEXT NOT NULL DEFAULT 'stable',
      terms          TEXT,
      since          TEXT NOT NULL,
      updatedAt      TEXT NOT NULL,
      PRIMARY KEY (groupId, packageGroupId)
    );
    CREATE INDEX IF NOT EXISTS idx_pkg_dist_packages_pkg ON package_distribution_packages(packageGroupId);

    CREATE TABLE IF NOT EXISTS package_served (
      nodeId         TEXT NOT NULL,
      packageGroupId TEXT NOT NULL,
      version        TEXT NOT NULL,
      servedAt       TEXT NOT NULL,
      PRIMARY KEY (nodeId, packageGroupId)
    );
  `);
}
