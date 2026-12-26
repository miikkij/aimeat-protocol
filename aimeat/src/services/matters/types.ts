/**
 * @file src/services/matters/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes, limits and refusals of a shared matter: one thing two people settle
 *   together, each through their own AI (services/matters/). The record is described here once; the
 *   REST routes, the MCP tool and the page all receive what view.ts builds from it.
 *
 *   WHAT IS SHARED AND WHAT IS NOT. Everything in `Matter` is read by both people. What one person's
 *   AI must remember without telling the other (a limit, a wish) is in `MatterMine.note`, a record of
 *   that person alone, and no answer to the other person is built from it. A matter in state `draft`
 *   is the starter's alone as well, until they send it (work.ts).
 * @structure Matter · MatterPerson · MatterPoint · MatterClaim · MatterWork · MatterProposal ·
 *   MatterAgreement · MatterMine · MatterRefusal · MatterResult · limits · text · matterId
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ReturnWhy } from '../../models/matter-schemas.js';

export interface MatterDeps { storage: Storage; config: AimeatConfig }

export const MAX_TITLE = 200;
export const MAX_GOAL = 2000;
export const MAX_TEXT = 4000;
export const MAX_NOTE = 8000;
export const MAX_POINTS = 200;
export const MAX_ITEMS = 40;
/** The whole matter as JSON, well under one memory value's limit (memoryMaxValueSizeKb, 1024 by default). */
export const MAX_RECORD_CHARS = 400_000;
/** Matters one person may start in 24 hours, their AIs' included. */
export const STARTS_PER_DAY = 20;
/**
 * Matters one starter may hold with one other person that the person has not joined: still invited,
 * or said no to (a no ends the matter and keeps it in the list's reads until its time ends). The other
 * person's list shows 100 (view.ts LIST_MAX), so a starter cannot fill it past what it shows
 * (security review portion 69, F-e95baaa12b).
 */
export const UNANSWERED_WITH_ONE = 100;
/** An open matter nobody touched for this many days is named as quiet in the list. */
export const QUIET_DAYS = 21;
/** A matter is deleted this long after its last change. The agreement stays in each person's memory. */
export const OPEN_TTL_HOURS = 180 * 24;
export const CLOSED_TTL_HOURS = 365 * 24;
/** Work nobody sent: the sender's own private text, kept this long after its last change. */
export const DRAFT_TTL_HOURS = 30 * 24;
/** The reasons of the newest returns one matter keeps. */
export const MAX_RETURNS = 50;

/** Who wrote something: the person, the principal it came through, and whether that was an AI. */
export interface MatterBy { person: string; via: string; ai: boolean; at: string }

export interface MatterPerson {
  ghii: string;
  name: string;
  state: 'invited' | 'in' | 'declined' | 'left';
  at: string;
}

/** Something one person's side told or asked. A withdrawn point keeps its place and loses its words. */
export interface MatterPoint {
  id: string;
  kind: 'info' | 'question';
  text: string;
  /** What the point rests on, in the sender's own words ("the price list of March"). */
  basis?: string;
  by: MatterBy;
  answer?: { text: string; by: MatterBy };
  withdrawn?: boolean;
}

export interface MatterTask { id: string; what: string; who: string; due?: string; done_at?: string }

/** One thing the work says. Without `source` it is the sender's own word. */
export interface MatterClaim { text: string; source?: string }

/** Work one person hands to the other (work.ts). */
export interface MatterWork {
  /** The work itself, when it is short enough to read here. */
  text?: string;
  /** Where the work is: an address, or a document's place on this node. */
  refs: string[];
  claims: MatterClaim[];
  /** What the sender says the work rests on. Needed before it is sent. */
  rests_on: string;
}

export interface MatterProposal {
  rev: number;
  summary: string;
  decisions: string[];
  tasks: MatterTask[];
  /** Present when the proposal hands work over: the sender's yes is their sign-off, the other's takes it forward. */
  work?: MatterWork;
  by: MatterBy;
  agreed: Record<string, MatterBy>;
  /** `why` groups the reason, on a return of work. */
  returned?: { reason: string; why?: ReturnWhy; by: MatterBy };
}

export interface MatterAgreement extends Omit<MatterProposal, 'returned'> { at: string; hash: string }

export interface Matter {
  id: string;
  title: string;
  goal: string;
  /** `draft`: work its sender has not sent. Only the starter's side reads it (store.ts personIn). */
  state: 'draft' | 'open' | 'agreed' | 'done' | 'ended';
  /** The two people, the one who started it first. */
  people: MatterPerson[];
  points: MatterPoint[];
  proposal: MatterProposal | null;
  agreement: MatterAgreement | null;
  /** The last revision number given to a proposal, so an agreed one is never numbered again. */
  last_rev: number;
  /** When work first went to the other person in this matter, and why it came back each time. */
  sent_at?: string;
  returns?: Array<{ why: ReturnWhy; at: string }>;
  created_at: string;
  updated_at: string;
  ended?: { reason: string; by: MatterBy };
}

/** One person's own record of a matter: whose record it is, and the note only they and their AIs read. */
export interface MatterMine { owner: string; note: string }

export interface MatterRefusalAnswer { ok: false; status: number; code: string; message: string }
export type MatterResult<T> = { ok: true; data: T } | MatterRefusalAnswer;

/** Thrown inside a conditional write, where it stops the write, and turned into an answer outside it. */
export class MatterRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/** Run one operation and answer its refusal; any other error passes through. */
export async function answering<T>(run: () => Promise<T>): Promise<MatterResult<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    if (err instanceof MatterRefusal) return { ok: false, status: err.status, code: err.code, message: err.message };
    throw err;
  }
}

/** A trimmed string; refused when it is longer than `max`, so nothing a person agreed to is cut unseen. */
export function text(raw: unknown, field: string, max: number, required = false): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (required && !s) throw new MatterRefusal(400, 'INVALID_INPUT', `${field} is needed.`);
  if (s.length > max) throw new MatterRefusal(400, 'INVALID_INPUT', `${field} is ${s.length} characters; the most is ${max}.`);
  return s;
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567';
export function newId(prefix: string, length: number): string {
  return prefix + [...randomBytes(length)].map(b => BASE32[b % 32]).join('');
}
export const isMatterId = (id: string): boolean => /^mt_[a-z2-7]{20}$/.test(id);
