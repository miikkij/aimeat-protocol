/**
 * @file src/services/home-link-record/account-contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the two ends agree on when a person connects their home account to their account at the
 *   AIMEAT their home computer joined: the page where they allow it, the text the home computer signs, and
 *   the two questions it asks afterwards (how the permission stands, and that it ends).
 * @structure HOME_ACCOUNT_PAGE · HOME_ACCOUNT_ASK_PATH · AccountRequest · accountRequestText ·
 *   encodeAccountRequest · decodeAccountRequest · accountAskSchema · accountAskFields · AccountStanding
 * @usage const url = `${link.url}${HOME_ACCOUNT_PAGE}?r=${encodeAccountRequest(request)}`;
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (a home account connected to the person's account on the internet).
 */
import { z } from 'zod';
import type { HomeAccountRights } from './account-rights.js';

/** The page where the account holder allows it. */
export const HOME_ACCOUNT_PAGE = '/v1/home-computers/account';
/** Where the home computer asks how the permission stands, and says that it ends. */
export const HOME_ACCOUNT_ASK_PATH = '/v1/federation/home-account';
/** A permission nobody used for this long has ended. */
export const HOME_ACCOUNT_IDLE_DAYS = 90;

/** What a home computer signs with its node key to ask; the approval page carries it. */
export interface AccountRequest {
  /** The AIMEAT the computer joined. */
  to: string;
  node_id: string;
  /** The home account, and when it was made: a later account of the same name is another person. */
  ghii: string;
  created_at: string;
  at: string;
  signature: string;
}

const FIELDS = ['to', 'node_id', 'ghii', 'created_at', 'at'] as const;

/** The text of the request's signature. */
export function accountRequestText(r: Omit<AccountRequest, 'signature'>): string {
  return `aimeat-home-account:v1\n${JSON.stringify(FIELDS.map(f => r[f]))}`;
}

/** The request as one URL parameter. */
export function encodeAccountRequest(r: AccountRequest): string {
  return Buffer.from(JSON.stringify([...FIELDS.map(f => r[f]), r.signature]), 'utf8').toString('base64url');
}

/** The request a URL parameter carries, or null when it is not one. */
export function decodeAccountRequest(text: string): AccountRequest | null {
  if (typeof text !== 'string' || text.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(text)) return null;
  let parts: unknown;
  // eslint-disable-next-line aimeat/no-silent-catch -- not JSON is one of the ways a request is malformed: null is the answer
  try { parts = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')); } catch { return null; }
  if (!Array.isArray(parts) || parts.length !== 6 || parts.some(p => typeof p !== 'string' || !p)) return null;
  const [to, node_id, ghii, created_at, at, signature] = parts as string[];
  return { to, node_id, ghii, created_at, at, signature };
}

/** `status`: how the permission of this home account stands. `end`: the home computer ends it. */
export const accountAskSchema = z.object({
  ask: z.enum(['status', 'end']),
  ghii: z.string().min(3).max(320),
  /** When the home account was made. */
  created_at: z.string().min(10).max(40),
}).strict();
export type AccountAsk = z.infer<typeof accountAskSchema>;

/** The fields the home computer's signature over the question covers. */
export function accountAskFields(a: AccountAsk): Record<string, string> {
  return { asks: `home-account-${a.ask}`, ghii: a.ghii, created_at: a.created_at };
}

/** The answer. `account` is null when this home account has no permission. */
export interface AccountStanding {
  enabled: boolean;
  account: { ghii: string; rights: HomeAccountRights; allowed_at: string } | null;
  /** The organisms the account is in, for the person's map at home; empty without a permission. */
  organisms: unknown[];
}
