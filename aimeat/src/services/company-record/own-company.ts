/**
 * @file own-company.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads a company and answers it only to the person who owns it.
 * @structure CompanyError · requireOwnCompany
 * @usage import { CompanyError } from '../company-record/own-company.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from company/company-service.ts unchanged (folder boundaries, phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import type { CompanyRecord } from '../../models/company-schemas.js';

export class CompanyError extends Error {
  constructor(public readonly code: string, public readonly statusCode: number, message: string) {
    super(message);
    this.name = 'CompanyError';
  }
}

/** Fetch + assert ownership. Absent and not-yours answer identically (404). */
export async function requireOwnCompany(storage: Storage, ownerGhii: string, id: string): Promise<CompanyRecord> {
  const company = await storage.getCompany(id);
  if (!company || company.ownerGhii !== ownerGhii) throw new CompanyError('NOT_FOUND', 404, 'Company not found');
  return company;
}
