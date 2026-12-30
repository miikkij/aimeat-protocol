/**
 * @file src/storage/providers/postgres-kysely/methods/companies.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Postgres+Kysely implementation of the company registry.
 *   Schema: migrations/0028_companies.sql. Slug lookups compare lower-cased, matching the
 *   unique index — the column keeps the display casing, resolution is case-insensitive.
 * @structure companyMethods — CRUD + slug resolution
 * @usage merged onto PostgresKyselyStorage.prototype in ../index.ts
 * @version-history
 *   2026-12-30 — A value goes to jsonb through jsonText (json-text.ts).
 *   2026-12-27 — The choice allowUnprotected is written over the server it was made for, in one statement.
 *   2026-12-26 — CompanySmtp carries allowUnprotected (migration 0206); setCompanySmtpUnprotected.
 *   2026-12-26 — replaceCompanySignatories: written only over the list the change was made from.
 *   2026-12-23 — vatStatus (migration 0177).
 *   2026-12-20 — CompanySmtp carries authMethod, entraTenantId and entraClientId (migration 0170).
 *   2026-12-16 — patchCompany: one UPDATE of only the columns the patch names (storage/company-patch.ts; portion 17).
 *   v1.3.0 — 2026-12-05 — The company's own e-invoice operator account (set, get; migration 0146): its key
 *     is ciphertext, kept out of CompanyRecord and read only by getCompanyEinvoiceAccount.
 *   v1.3.0 — 2026-12-05 — getCompanyVerification and setCompanyVerification over the columns
 *     "verification" and "signatories" (migration 0148); a list filters by businessId.
 *   v1.2.0 — 2026-12-05 — peppolId (migration 0144): the company's Peppol participant id.
 *   v1.1.0 — 2026-10-18 — frontPageAccess (migration 0106): who may open the front page (V3.10).
 *   v1.0.0 — 2026-08-07 — Company registry + co origin.
 */
import { jsonText } from '../json-text.js';
import { sql, type Selectable, type Updateable } from 'kysely';
import type { CompanyRepository } from '../../../repositories/company.repository.js';
import type {
  CompanyRecord, CompanyPatch, CompanyQuery, CompanyStatus, CompanyFrontPageKind,
} from '../../../../models/company-schemas.js';
import { companyPatchColumns, sameSignatories } from '../../../company-patch.js';
import type { CompanySmtpRecord } from '../../../../models/company-smtp-schemas.js';
import type { CompanyEinvoiceAccountRecord } from '../../../../models/company-einvoice-account-schemas.js';
import type { CompanyVerificationFields } from '../../../../models/company-verification-schemas.js';
import type { Company as CompanyRow, CompanySmtp as CompanySmtpRow } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';

function toCompany(r: Selectable<CompanyRow>): CompanyRecord {
  return {
    id: r.id,
    slug: r.slug,
    ownerGhii: r.ownerGhii,
    name: r.name,
    description: r.description ?? null,
    descriptionProvenanceId: r.descriptionProvenanceId ?? null,
    organismId: r.organismId ?? null,
    frontPage: { kind: r.frontPageKind as CompanyFrontPageKind, target: r.frontPageTarget },
    frontPageAccess: r.frontPageAccess ?? null,
    businessId: r.businessId ?? null,
    vatId: r.vatId ?? null,
    vatStatus: (r.vatStatus as CompanyRecord['vatStatus']) ?? null,
    streetAddress: r.streetAddress ?? null,
    postalCode: r.postalCode ?? null,
    city: r.city ?? null,
    country: r.country ?? null,
    email: r.email ?? null,
    phone: r.phone ?? null,
    iban: r.iban ?? null,
    bic: r.bic ?? null,
    einvoiceAddress: r.einvoiceAddress ?? null,
    einvoiceOperator: r.einvoiceOperator ?? null,
    peppolId: r.peppolId ?? null,
    status: r.status as CompanyStatus,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function values(row: CompanyRecord) {
  return {
    slug: row.slug,
    ownerGhii: row.ownerGhii,
    name: row.name,
    description: row.description,
    descriptionProvenanceId: row.descriptionProvenanceId,
    organismId: row.organismId,
    frontPageKind: row.frontPage.kind,
    frontPageTarget: row.frontPage.target,
    frontPageAccess: row.frontPageAccess ?? null,
    businessId: row.businessId,
    vatId: row.vatId,
    vatStatus: row.vatStatus ?? null,
    streetAddress: row.streetAddress,
    postalCode: row.postalCode,
    city: row.city,
    country: row.country,
    email: row.email,
    phone: row.phone,
    iban: row.iban,
    bic: row.bic,
    einvoiceAddress: row.einvoiceAddress,
    einvoiceOperator: row.einvoiceOperator,
    peppolId: row.peppolId ?? null,
    status: row.status,
    updatedAt: row.updatedAt,
  };
}

function toSmtp(r: Selectable<CompanySmtpRow>): CompanySmtpRecord {
  return {
    companyId: r.companyId, ownerGhii: r.ownerGhii, host: r.host, port: r.port, secure: r.secure,
    username: r.username ?? null, passwordEnc: r.passwordEnc ?? null,
    authMethod: r.authMethod === 'entra' ? 'entra' : 'password',
    entraTenantId: r.entraTenantId ?? null, entraClientId: r.entraClientId ?? null,
    fromAddress: r.fromAddress, fromName: r.fromName ?? null, replyTo: r.replyTo ?? null,
    allowUnprotected: r.allowUnprotected,
    createdAt: r.createdAt, updatedAt: r.updatedAt,
  };
}

export const companyMethods: CompanyRepository & ThisType<PostgresKyselyStorage> = {
  async createCompany(this: PostgresKyselyStorage, row: CompanyRecord): Promise<void> {
    await this.db.insertInto('Company')
      .values({ id: row.id, createdAt: row.createdAt, ...values(row) })
      .execute();
  },

  async getCompany(this: PostgresKyselyStorage, id: string): Promise<CompanyRecord | undefined> {
    const r = await this.db.selectFrom('Company').selectAll().where('id', '=', id).executeTakeFirst();
    return r ? toCompany(r) : undefined;
  },

  async getCompanyBySlug(this: PostgresKyselyStorage, slug: string): Promise<CompanyRecord | undefined> {
    const r = await this.db.selectFrom('Company').selectAll()
      .where(sql<boolean>`lower("slug") = ${slug.toLowerCase()}`)
      .executeTakeFirst();
    return r ? toCompany(r) : undefined;
  },

  async listCompanies(this: PostgresKyselyStorage, query: CompanyQuery): Promise<CompanyRecord[]> {
    let q = this.db.selectFrom('Company').selectAll();
    if (query.ownerGhii) q = q.where('ownerGhii', '=', query.ownerGhii);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.status) q = q.where('status', '=', query.status);
    if (query.businessId) q = q.where('businessId', '=', query.businessId);
    q = q.orderBy('createdAt', 'desc');
    if (query.limit !== undefined) q = q.limit(query.limit);
    if (query.offset !== undefined) q = q.offset(query.offset);
    const rows = await q.execute();
    return rows.map(toCompany);
  },

  async countCompanies(this: PostgresKyselyStorage, query: CompanyQuery): Promise<number> {
    let q = this.db.selectFrom('Company').select(sql<number>`count(*)`.as('n'));
    if (query.ownerGhii) q = q.where('ownerGhii', '=', query.ownerGhii);
    if (query.organismId) q = q.where('organismId', '=', query.organismId);
    if (query.status) q = q.where('status', '=', query.status);
    if (query.businessId) q = q.where('businessId', '=', query.businessId);
    const r = await q.executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async updateCompany(this: PostgresKyselyStorage, row: CompanyRecord): Promise<void> {
    await this.db.updateTable('Company').set(values(row)).where('id', '=', row.id).execute();
  },

  async patchCompany(this: PostgresKyselyStorage, id: string, patch: CompanyPatch): Promise<void> {
    const set = Object.fromEntries(companyPatchColumns(patch)) as Partial<Updateable<CompanyRow>>;
    if (!Object.keys(set).length) return;
    await this.db.updateTable('Company').set(set).where('id', '=', id).execute();
  },

  async deleteCompany(this: PostgresKyselyStorage, id: string): Promise<boolean> {
    const r = await this.db.deleteFrom('Company').where('id', '=', id).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async getCompanyVerification(this: PostgresKyselyStorage, companyId: string): Promise<CompanyVerificationFields | undefined> {
    const r = await this.db.selectFrom('Company').select(['verification', 'signatories']).where('id', '=', companyId).executeTakeFirst();
    if (!r) return undefined;
    const json = (v: string | null) => (v ? JSON.parse(v) : null);
    return { verification: json(r.verification), signatories: json(r.signatories) };
  },

  async setCompanyVerification(this: PostgresKyselyStorage, companyId: string, patch: Partial<CompanyVerificationFields>): Promise<void> {
    const set: { verification?: string | null; signatories?: string | null } = {};
    if (patch.verification !== undefined) set.verification = patch.verification ? jsonText(patch.verification) : null;
    if (patch.signatories !== undefined) set.signatories = patch.signatories ? jsonText(patch.signatories) : null;
    if (!Object.keys(set).length) return;
    await this.db.updateTable('Company').set(set).where('id', '=', companyId).execute();
  },

  async replaceCompanySignatories(
    this: PostgresKyselyStorage, companyId: string, expected: CompanyVerificationFields['signatories'], next: CompanyVerificationFields['signatories'],
  ): Promise<boolean> {
    const r = await this.db.selectFrom('Company').select('signatories').where('id', '=', companyId).executeTakeFirst();
    if (!r || !sameSignatories(r.signatories, expected)) return false;
    // On the text just read: a write another connection commits first leaves this one with no row.
    const done = await this.db.updateTable('Company').set({ signatories: next ? jsonText(next) : null })
      .where('id', '=', companyId).where('signatories', 'is not distinct from', r.signatories).executeTakeFirst();
    return Number(done.numUpdatedRows) > 0;
  },

  async setCompanySmtp(this: PostgresKyselyStorage, row: CompanySmtpRecord, opts: { keepUnprotected?: boolean } = {}): Promise<void> {
    const fields = {
      ownerGhii: row.ownerGhii, host: row.host, port: row.port, secure: row.secure,
      username: row.username, passwordEnc: row.passwordEnc,
      authMethod: row.authMethod === 'entra' ? 'entra' : null,
      entraTenantId: row.entraTenantId, entraClientId: row.entraClientId,
      fromAddress: row.fromAddress,
      fromName: row.fromName, replyTo: row.replyTo, updatedAt: row.updatedAt,
    };
    const unprotected = row.allowUnprotected === true && !opts.keepUnprotected;
    const kept = sql<boolean>`CASE WHEN excluded."authMethod" IS NULL
      AND lower(rtrim(trim("CompanySmtp"."host"), '.')) = lower(rtrim(trim(excluded."host"), '.'))
      THEN "CompanySmtp"."allowUnprotected" ELSE FALSE END`;
    await this.db.insertInto('CompanySmtp')
      .values({ companyId: row.companyId, createdAt: row.createdAt, ...fields, allowUnprotected: unprotected })
      .onConflict((oc) => oc.column('companyId').doUpdateSet({ ...fields, allowUnprotected: opts.keepUnprotected ? kept : unprotected }))
      .execute();
  },

  async getCompanySmtp(this: PostgresKyselyStorage, companyId: string): Promise<CompanySmtpRecord | undefined> {
    const r = await this.db.selectFrom('CompanySmtp').selectAll()
      .where('companyId', '=', companyId).executeTakeFirst();
    return r ? toSmtp(r) : undefined;
  },

  async setCompanySmtpUnprotected(this: PostgresKyselyStorage, companyId: string, host: string, allowed: boolean, at: string): Promise<boolean> {
    const r = await this.db.updateTable('CompanySmtp').set({ allowUnprotected: allowed, updatedAt: at })
      .where('companyId', '=', companyId).where('host', '=', host).where('authMethod', 'is', null).executeTakeFirst();
    return Number(r.numUpdatedRows ?? 0) > 0;
  },

  async deleteCompanySmtp(this: PostgresKyselyStorage, companyId: string): Promise<boolean> {
    const r = await this.db.deleteFrom('CompanySmtp').where('companyId', '=', companyId).executeTakeFirst();
    return Number(r.numDeletedRows ?? 0) > 0;
  },

  async setCompanyEinvoiceAccount(this: PostgresKyselyStorage, companyId: string, account: CompanyEinvoiceAccountRecord | null): Promise<void> {
    await this.db.updateTable('Company')
      .set({ einvoiceAccountId: account?.accountId ?? null, einvoiceAccountKeyEnc: account?.keyEnc ?? null })
      .where('id', '=', companyId).execute();
  },

  async getCompanyEinvoiceAccount(this: PostgresKyselyStorage, companyId: string): Promise<CompanyEinvoiceAccountRecord | undefined> {
    const r = await this.db.selectFrom('Company').select(['einvoiceAccountId', 'einvoiceAccountKeyEnc'])
      .where('id', '=', companyId).executeTakeFirst();
    if (!r?.einvoiceAccountId || !r.einvoiceAccountKeyEnc) return undefined;
    return { accountId: r.einvoiceAccountId, keyEnc: r.einvoiceAccountKeyEnc };
  },
};
