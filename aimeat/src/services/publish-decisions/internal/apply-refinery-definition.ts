/**
 * @file src/services/publish-decisions/internal/apply-refinery-definition.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner allowed which mail a mail refinery reads and where it files it, which an app
 *   or an agent that may not decide it asked for (services/refinery-record/definition-ask.ts filed it). The
 *   asked fields are written into the owner's definition as the owner, on the version that is read, and
 *   nothing else in the record changes. A definition removed since ends the request `outdated`.
 * @structure applyRefineryDefinition
 * @usage registered in appliers.ts under the kind 'refinery-definition'
 * @version-history
 *   2026-12-23 — A yes to a change that kept the mailbox is not applied when the definition names another
 *     mailbox by then (change prover of portion 42).
 *   2026-12-23 — The request says which fields it is about (`$fields`): the search, the start date and
 *     the kinds are among them when they were asked. A request filed before is about the destination
 *     fields, as it was (security review portion 42, F-c4688abc44).
 *   2026-10-27 — Initial (secaudit2026oct26, refinery/pipeline:loadDefinition:definition-writer-not-bound).
 */
import { updateRecord, UNCHANGED } from '../../record-cas.js';
import { DESTINATION_FIELDS, SELECTION_FIELDS } from '../../refinery-record/definition-change.js';
import type { PublishApplyResult, PublishRequest, PublishStoreCtx } from '../../publish-requests/store.js';

type Json = Record<string, unknown>;
const FIELDS: readonly string[] = [...DESTINATION_FIELDS, ...SELECTION_FIELDS];

export async function applyRefineryDefinition(ctx: PublishStoreCtx, ownerGhii: string, request: PublishRequest): Promise<PublishApplyResult> {
  const key = String(request.target.key ?? '');
  let asked: Json;
  try {
    asked = JSON.parse(String(request.target.fields ?? '')) as Json;
  } catch {
    return { ok: false, reason: 'the asked change could not be read' };
  }
  if (!key.endsWith('.config') || !asked || typeof asked !== 'object') return { ok: false, reason: 'the asked change could not be read' };
  const about = asked.$fields;
  const fields = Array.isArray(about) ? FIELDS.filter((f) => about.includes(f)) : DESTINATION_FIELDS;
  // The question was about one mailbox ($mailbox) that stayed the same, and it named a part of the definition.
  // With another mailbox in the record by now, the yes would put a mailbox under a selection nobody was asked about.
  const mailboxStays = Array.isArray(about) && !(about.includes('connectionId') && SELECTION_FIELDS.every((f) => about.includes(f)));
  let found = true;
  let movedSince = false;
  await updateRecord<Json | null>(ctx.storage, ownerGhii, key,
    (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : null),
    (stored) => {
      if (!stored) { found = false; return UNCHANGED; }
      movedSince = mailboxStays && (stored.connectionId ?? null) !== (asked.$mailbox ?? null);
      if (movedSince) return UNCHANGED;
      const next: Json = { ...stored };
      // Only the fields the request is about, as asked: one the writer left out is left out.
      for (const f of fields) { if (f in asked) next[f] = asked[f]; else delete next[f]; }
      return next;
    }, {
      tag: 'refinery',
      visibility: (rec) => rec?.visibility ?? 'private',
      tags: (rec) => rec?.tags ?? ['refinery'],
    });
  if (!found) return { ok: false, reason: 'the refinery definition was removed after the request was made' };
  if (movedSince) return { ok: false, reason: 'the refinery reads another mailbox since the request was made; the change must be asked for again' };
  return { ok: true };
}
