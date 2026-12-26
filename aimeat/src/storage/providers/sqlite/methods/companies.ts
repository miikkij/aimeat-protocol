/**
 * @file src/storage/providers/sqlite/methods/companies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SQLite (better-sqlite3) implementation of the company registry.
 *   Schema: schema-tables-4.ts. Slug lookups compare lower-cased, matching the unique index.
 * @structure companyMethods — CRUD + slug resolution
 * @usage merged onto SqliteStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-27 — The choice allowUnprotected is written over the server it was made for, in one statement.
 *   2026-12-26 — company_smtp carries allowUnprotected (migration 0206); setCompanySmtpUnprotected.
 *   2026-12-26 — replaceCompanySignatories: written only over the list the change was made from.
 *   2026-12-23 — vatStatus (schema.ts safeAddColumn).
 *   2026-12-20 — company_smtp carries authMethod, entraTenantId and entraClientId (migration 0170).
 *   2026-12-16 — patchCompany: one UPDATE of only the columns the patch names (storage/company-patch.ts; portion 17).
 *   v1.3.0 — 2026-12-05 — The company's own e-invoice operator account (set, get): its key is ciphertext,
 *     kept out of CompanyRecord and read only by getCompanyEinvoiceAccount.
 *   v1.3.0 — 2026-12-05 — getCompanyVerification and setCompanyVerification over the columns
 *     `verification` and `signatories` (schema.ts safeAddColumn); a list filters by businessId.
 *   v1.2.0 — 2026-12-05 — peppolId (schema.ts safeAddColumn): the company's Peppol participant id.
 *   v1.1.0 — 2026-10-18 — frontPageAccess (schema.ts safeAddColumn): who may open the front page (V3.10).
 *   v1.0.0 — 2026-08-07 — Company registry + co origin.
 */
import type { CompanyRepository } from '../../../repositories/company.repository.js';
import type {
  CompanyRecord, CompanyPatch, CompanyQuery, CompanyStatus, CompanyFrontPageKind,
} from '../../../../models/company-schemas.js';
import { companyPatchColumns, sameSignatories } from '../../../company-patch.js';
import type { CompanySmtpRecord } from '../../../../models/company-smtp-schemas.js';
import type { CompanyEinvoiceAccountRecord } from '../../../../models/company-einvoice-account-schemas.js';
import type { CompanyVerificationFields } from '../../../../models/company-verification-schemas.js';
import type { SqliteStorage } from '../index.js';

type Row = Record<string, unknown>;

function toCompany(r: Row): CompanyRecord {
  const s = (k: string): string | null => (r[k] as string | null) ?? null;
  return {
    id: r.id as string,
    slug: r.slug as string,
    ownerGhii: r.ownerGhii as string,
    name: r.name as string,
    description: s('description'),
    descriptionProvenanceId: s('descriptionProvenanceId'),
    organismId: s('organismId'),
    frontPage: { kind: r.frontPageKind as CompanyFrontPageKind, target: (r.frontPageTarget as string) ?? '' },
    frontPageAccess: s('frontPageAccess'),
    businessId: s('businessId'),
    vatId: s('vatId'),
    vatStatus: s('vatStatus') as CompanyRecord['vatStatus'],
    streetAddress: s('streetAddress'),
    postalCode: s('postalCode'),
    city: s('city'),
    country: s('country'),
    email: s('email'),
    phone: s('phone'),
    iban: s('iban'),
    bic: s('bic'),
    einvoiceAddress: s('einvoiceAddress'),
    einvoiceOperator: s('einvoiceOperator'),
    peppolId: s('peppolId'),
    status: r.status as CompanyStatus,
    createdAt: r.createdAt as string,
    updatedAt: r.updatedAt as string,
  };
}

function where(query: CompanyQuery): { sql: string; params: unknown[] } {
  const clauses: string[] = ['1 = 1'];
  const params: unknown[] = [];
  if (query.ownerGhii) { clauses.push('ownerGhii = ?'); params.push(query.ownerGhii); }
  if (query.organismId) { clauses.push('organismId = ?'); params.push(query.organismId); }
  if (query.status) { clauses.push('status = ?'); params.push(query.status); }
  if (query.businessId) { clauses.push('businessId = ?'); params.push(query.businessId); }
  return { sql: clauses.join(' AND '), params };
}

export const companyMethods: CompanyRepository & ThisType<SqliteStorage> = {
  async createCompany(this: SqliteStorage, row: CompanyRecord): Promise<void> {
    this.db.prepare(`
      INSERT INTO companies (
        id, slug, ownerGhii, name, description, organismId, frontPageKind, frontPageTarget,
        businessId, vatId, streetAddress, postalCode, city, country, email, phone,
        iban, bic, einvoiceAddress, einvoiceOperator, status, createdAt, updatedAt, descriptionProvenanceId,
        frontPageAccess, peppolId, vatStatus
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      row.id, row.slug, row.ownerGhii, row.name, row.description, row.organismId,
      row.frontPage.kind, row.frontPage.target,
      row.businessId, row.vatId, row.streetAddress, row.postalCode, row.city, row.country,
      row.email, row.phone, row.iban, row.bic, row.einvoiceAddress, row.einvoiceOperator,
      row.status, row.createdAt, row.updatedAt, row.descriptionProvenanceId,
      row.frontPageAccess ?? null, row.peppolId ?? null, row.vatStatus ?? null,
    );
  },

  async getCompany(this: SqliteStorage, id: string): Promise<CompanyRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM companies WHERE id = ?').get(id) as Row | undefined;
    return r ? toCompany(r) : undefined;
  },

  async getCompanyBySlug(this: SqliteStorage, slug: string): Promise<CompanyRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM companies WHERE lower(slug) = ?').get(slug.toLowerCase()) as Row | undefined;
    return r ? toCompany(r) : undefined;
  },

  async listCompanies(this: SqliteStorage, query: CompanyQuery): Promise<CompanyRecord[]> {
    const w = where(query);
    let stmt = `SELECT * FROM companies WHERE ${w.sql} ORDER BY createdAt DESC`;
    if (query.limit !== undefined) { stmt += ' LIMIT ?'; w.params.push(query.limit); }
    if (query.offset !== undefined) { stmt += ' OFFSET ?'; w.params.push(query.offset); }
    const rows = this.db.prepare(stmt).all(...w.params) as Row[];
    return rows.map(toCompany);
  },

  async countCompanies(this: SqliteStorage, query: CompanyQuery): Promise<number> {
    const w = where(query);
    const r = this.db.prepare(`SELECT COUNT(*) AS n FROM companies WHERE ${w.sql}`).get(...w.params) as { n: number };
    return Number(r.n);
  },

  async updateCompany(this: SqliteStorage, row: CompanyRecord): Promise<void> {
    this.db.prepare(`
      UPDATE companies SET
        slug = ?, name = ?, description = ?, organismId = ?, frontPageKind = ?, frontPageTarget = ?,
        businessId = ?, vatId = ?, streetAddress = ?, postalCode = ?, city = ?, country = ?,
        email = ?, phone = ?, iban = ?, bic = ?, einvoiceAddress = ?, einvoiceOperator = ?,
        status = ?, updatedAt = ?, descriptionProvenanceId = ?, frontPageAccess = ?, peppolId = ?,
        vatStatus = ?
      WHERE id = ?
    `).run(
      row.slug, row.name, row.description, row.organismId, row.frontPage.kind, row.frontPage.target,
      row.businessId, row.vatId, row.streetAddress, row.postalCode, row.city, row.country,
      row.email, row.phone, row.iban, row.bic, row.einvoiceAddress, row.einvoiceOperator,
      row.status, row.updatedAt, row.descriptionProvenanceId, row.frontPageAccess ?? null, row.peppolId ?? null,
      row.vatStatus ?? null, row.id,
    );
  },

  async patchCompany(this: SqliteStorage, id: string, patch: CompanyPatch): Promise<void> {
    const set: string[] = [];
    const args: unknown[] = [];
    for (const [column, value] of companyPatchColumns(patch)) { set.push(`${column} = ?`); args.push(value); }
    if (!set.length) return;
    this.db.prepare(`UPDATE companies SET ${set.join(', ')} WHERE id = ?`).run(...args, id);
  },

  async deleteCompany(this: SqliteStorage, id: string): Promise<boolean> {
    const r = this.db.prepare('DELETE FROM companies WHERE id = ?').run(id);
    return r.changes > 0;
  },

  async getCompanyVerification(this: SqliteStorage, companyId: string): Promise<CompanyVerificationFields | undefined> {
    const r = this.db.prepare('SELECT verification, signatories FROM companies WHERE id = ?').get(companyId) as Row | undefined;
    if (!r) return undefined;
    const json = (v: unknown) => (typeof v === 'string' && v ? JSON.parse(v) : null);
    return { verification: json(r.verification), signatories: json(r.signatories) };
  },

  async setCompanyVerification(this: SqliteStorage, companyId: string, patch: Partial<CompanyVerificationFields>): Promise<void> {
    if (patch.verification !== undefined) {
      this.db.prepare('UPDATE companies SET verification = ? WHERE id = ?').run(patch.verification ? JSON.stringify(patch.verification) : null, companyId);
    }
    if (patch.signatories !== undefined) {
      this.db.prepare('UPDATE companies SET signatories = ? WHERE id = ?').run(patch.signatories ? JSON.stringify(patch.signatories) : null, companyId);
    }
  },

  async replaceCompanySignatories(
    this: SqliteStorage, companyId: string, expected: CompanyVerificationFields['signatories'], next: CompanyVerificationFields['signatories'],
  ): Promise<boolean> {
    const r = this.db.prepare('SELECT signatories FROM companies WHERE id = ?').get(companyId) as { signatories: string | null } | undefined;
    if (!r || !sameSignatories(r.signatories, expected)) return false;
    // On the text just read: `IS` also matches a NULL.
    return this.db.prepare('UPDATE companies SET signatories = ? WHERE id = ? AND signatories IS ?')
      .run(next ? JSON.stringify(next) : null, companyId, r.signatories).changes > 0;
  },

  async setCompanySmtp(this: SqliteStorage, row: CompanySmtpRecord, opts: { keepUnprotected?: boolean } = {}): Promise<void> {
    const server = (host: string) => `lower(rtrim(trim(${host}), '.'))`;
    const unprotected = opts.keepUnprotected
      ? `CASE WHEN excluded.authMethod IS NULL AND ${server('company_smtp.host')} = ${server('excluded.host')} THEN company_smtp.allowUnprotected ELSE 0 END`
      : 'excluded.allowUnprotected';
    this.db.prepare(`
      INSERT INTO company_smtp (companyId, ownerGhii, host, port, secure, username, passwordEnc,
                                authMethod, entraTenantId, entraClientId,
                                fromAddress, fromName, replyTo, allowUnprotected, createdAt, updatedAt)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(companyId) DO UPDATE SET
        ownerGhii = excluded.ownerGhii, host = excluded.host, port = excluded.port,
        secure = excluded.secure, username = excluded.username, passwordEnc = excluded.passwordEnc,
        authMethod = excluded.authMethod, entraTenantId = excluded.entraTenantId,
        entraClientId = excluded.entraClientId,
        fromAddress = excluded.fromAddress, fromName = excluded.fromName,
        replyTo = excluded.replyTo, allowUnprotected = ${unprotected}, updatedAt = excluded.updatedAt
    `).run(
      row.companyId, row.ownerGhii, row.host, row.port, row.secure ? 1 : 0,
      row.username, row.passwordEnc, row.authMethod === 'entra' ? 'entra' : null,
      row.entraTenantId, row.entraClientId, row.fromAddress, row.fromName, row.replyTo,
      row.allowUnprotected && !opts.keepUnprotected ? 1 : 0, row.createdAt, row.updatedAt,
    );
  },

  async getCompanySmtp(this: SqliteStorage, companyId: string): Promise<CompanySmtpRecord | undefined> {
    const r = this.db.prepare('SELECT * FROM company_smtp WHERE companyId = ?').get(companyId) as Row | undefined;
    if (!r) return undefined;
    return {
      companyId: r.companyId as string, ownerGhii: r.ownerGhii as string,
      host: r.host as string, port: Number(r.port), secure: Number(r.secure) === 1,
      username: (r.username as string | null) ?? null,
      passwordEnc: (r.passwordEnc as string | null) ?? null,
      authMethod: r.authMethod === 'entra' ? 'entra' : 'password',
      entraTenantId: (r.entraTenantId as string | null) ?? null,
      entraClientId: (r.entraClientId as string | null) ?? null,
      fromAddress: r.fromAddress as string,
      fromName: (r.fromName as string | null) ?? null,
      replyTo: (r.replyTo as string | null) ?? null, allowUnprotected: Number(r.allowUnprotected) === 1,
      createdAt: r.createdAt as string, updatedAt: r.updatedAt as string,
    };
  },

  async setCompanySmtpUnprotected(this: SqliteStorage, companyId: string, host: string, allowed: boolean, at: string): Promise<boolean> {
    return this.db.prepare('UPDATE company_smtp SET allowUnprotected = ?, updatedAt = ? WHERE companyId = ? AND host = ? AND authMethod IS NULL')
      .run(allowed ? 1 : 0, at, companyId, host).changes > 0;
  },

  async deleteCompanySmtp(this: SqliteStorage, companyId: string): Promise<boolean> {
    const r = this.db.prepare('DELETE FROM company_smtp WHERE companyId = ?').run(companyId);
    return r.changes > 0;
  },

  async setCompanyEinvoiceAccount(this: SqliteStorage, companyId: string, account: CompanyEinvoiceAccountRecord | null): Promise<void> {
    this.db.prepare('UPDATE companies SET einvoiceAccountId = ?, einvoiceAccountKeyEnc = ? WHERE id = ?')
      .run(account?.accountId ?? null, account?.keyEnc ?? null, companyId);
  },

  async getCompanyEinvoiceAccount(this: SqliteStorage, companyId: string): Promise<CompanyEinvoiceAccountRecord | undefined> {
    const r = this.db.prepare('SELECT einvoiceAccountId, einvoiceAccountKeyEnc FROM companies WHERE id = ?').get(companyId) as Row | undefined;
    if (!r || !r.einvoiceAccountId || !r.einvoiceAccountKeyEnc) return undefined;
    return { accountId: r.einvoiceAccountId as string, keyEnc: r.einvoiceAccountKeyEnc as string };
  },
};
