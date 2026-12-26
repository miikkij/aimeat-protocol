/**
 * @file src/services/outbound/internal/contact-card.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the card of a saved contact may hold: its tags, its links and the owner's word for
 *   the relationship. A card with more than 20 tags or 12 links, or with a link that is too long, is
 *   refused with the limit named, before anything is stored: a card stored cut looks whole to the one
 *   who saved it.
 * @structure checkedTags · normalizeLinks · normalizeRelation
 * @usage const tags = checkedTags(input.tags); // throws OutboundError INVALID_CONTACT over the limit
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of outbound-service.ts, where more tags or links than the limit were
 *     dropped without a word (security review portion 78).
 */
import type { OutboundContactLink } from '../../../models/outbound-schemas.js';
import { OutboundError } from '../outbound-error.js';

/** A contact is a card, not a document. An unbounded field on a row a granted app can write is a
 *  storage hole, so the caps live here rather than in whichever caller happened to think of them. */
const MAX_TAGS = 20;
const MAX_LINKS = 12;
const MAX_LINK_LABEL = 60;
const MAX_LINK_URL = 500;
const MAX_RELATION = 40;

/** Refuse a card part that is over its limit. A card stored cut looks whole to the one who saved it. */
function cardLimit(what: string, max: number, got: number): void {
  if (got > max) throw new OutboundError('INVALID_CONTACT', 400, `${what}; this one has ${got}. Nothing was saved.`);
}

/** The owner's own labels for a contact, at most MAX_TAGS. */
export function checkedTags(raw: string[] | undefined): string[] {
  cardLimit(`A contact holds at most ${MAX_TAGS} tags`, MAX_TAGS, raw?.length ?? 0);
  return raw ?? [];
}

/** Keep only links that are actually addressable, and refuse what is over the limits. */
export function normalizeLinks(raw: OutboundContactLink[] | undefined): OutboundContactLink[] {
  if (!Array.isArray(raw)) return [];
  const out: OutboundContactLink[] = [];
  for (const l of raw) {
    if (!l || typeof l.url !== 'string') continue;
    const url = l.url.trim();
    // http(s) only. A contact link is rendered as an anchor on every surface that shows the
    // address book, so javascript: and data: would be an XSS vector on all of them at once.
    if (!/^https?:\/\//i.test(url)) continue;
    const label = typeof l.label === 'string' ? l.label.trim() : '';
    cardLimit(`The address of a link has at most ${MAX_LINK_URL} characters`, MAX_LINK_URL, url.length);
    cardLimit(`The label of a link has at most ${MAX_LINK_LABEL} characters`, MAX_LINK_LABEL, label.length);
    // Without a label the address is shown, cut to the length of one.
    out.push({ label: label || url.slice(0, MAX_LINK_LABEL), url });
  }
  cardLimit(`A contact holds at most ${MAX_LINKS} links`, MAX_LINKS, out.length);
  return out;
}

/** Trim the owner's own word for a relationship, or drop it. */
export function normalizeRelation(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  return String(raw).trim().slice(0, MAX_RELATION) || null;
}
