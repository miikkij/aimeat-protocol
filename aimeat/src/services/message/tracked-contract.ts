/**
 * @file src/services/message/tracked-contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored value of a Tracked Response, the one function that reads it, and the reply
 *   text its template makes.
 *
 *   WHY. A contract is an ordinary memory record (`tracked-response.<id>.latest`) and the spec lets its
 *   owner edit any field, so the value holds what a client sent. The reconciler and the write hook read
 *   the contracts of every account in one pass, so a contract without `tracking` or `delivery` ended the
 *   pass for all of them. This reader answers null for what is no contract, and reads a missing or an
 *   unfit part as empty. It takes nothing from the stored value: `storedContract` writes back only the
 *   parts the node changes.
 *
 *   THE REPLY'S LENGTH. A template is filled in one pass that stops at the length of a message: the
 *   product of a template with many placeholders and a long result had no limit.
 * @structure TrackedResponse and its parts · TRACKED_RESPONSE_STATES · CONTRACT_PREFIX · contractOf() ·
 *   storedContract() · renderReply()
 * @usage const c = contractOf(rec); if (c) … ; const { text, cut } = renderReply(c, result);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial; the types moved here from tracked-response.ts (security review
 *     portion 98, V3-1 and V3-2).
 */
import type { MemoryRecord } from '../../storage/interface.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { MESSAGE_BODY_MAX } from '../../models/message-schemas.js';
import { cutText, dateValue, objectValue, oneOfValue, textValue, wholeValue } from '../../utils/stored-value.js';

export const TRACKED_RESPONSE_STATES = ['watching', 'sent', 'replied', 'awaiting-approval', 'error', 'cancelled'] as const;
export type TrackedResponseState = typeof TRACKED_RESPONSE_STATES[number];

export interface TrackedResponseSource {
  kind: 'message';
  messageId: string;
  conversationId: string;
  peerGhii: string;     // reply recipient
  ownerGhii: string;    // reply sender
  originNodeId: string;
  preview?: string;
}
export interface TrackedResponseWatch {
  key: string;
  condition: { field: string; equals: unknown };
}
export interface TrackedResponseResponse {
  channel: 'message.reply';
  mode: 'auto' | 'approve';
  template?: string;
  inject?: { from?: string; field: string };
}
export interface TrackedResponse {
  type: 'tracked-response';
  spec: string;
  specVersion: number;
  id: string;
  ownerGaii: string;
  title: string;
  state: TrackedResponseState;
  tier?: string;
  source: TrackedResponseSource;
  watch: TrackedResponseWatch;
  references?: Record<string, unknown>;
  response: TrackedResponseResponse;
  tracking: { lastUpdatedAt: string | null; lastTriggeredAt: string | null; attempts: number; lastError: string | null };
  delivery: { sentMessageId: string | null; sentAt: string | null; draftKey: string | null };
  ledger: Array<{ at: string; event: string; [k: string]: unknown }>;
  createdAt: string;
  updatedAt: string;
}

export const SPEC_REF = '/v1/tracked-responses/spec';
export const CONTRACT_PREFIX = 'tracked-response.';
export const LEDGER_CAP = 50;

const id = (raw: unknown): string => textValue(raw, INPUT_LIMITS.id) ?? '';

/**
 * The contract a stored record holds, or null for a record that is not one: its type and its state are
 * asked, every other part reads as empty when it is missing or of another type. A contract whose watch
 * names no key or no condition is listed and never fires; one with no known mode drafts, as a create
 * without a mode does. A field this version does not know is carried on.
 */
export function contractOf(rec: Pick<MemoryRecord, 'key' | 'value'> | null | undefined): TrackedResponse | null {
  const v = objectValue(rec?.value);
  const state = oneOfValue(v?.state, TRACKED_RESPONSE_STATES);
  if (!v || !state || v.type !== 'tracked-response') return null;
  const source = objectValue(v.source) ?? {};
  const watch = objectValue(v.watch) ?? {};
  const condition = objectValue(watch.condition) ?? {};
  const response = objectValue(v.response) ?? {};
  const inject = objectValue(response.inject);
  const injected = textValue(inject?.field, INPUT_LIMITS.id);
  const tracking = objectValue(v.tracking) ?? {};
  const delivery = objectValue(v.delivery) ?? {};
  const ledger = Array.isArray(v.ledger) ? v.ledger.slice(-LEDGER_CAP) : [];
  return {
    ...v,
    type: 'tracked-response',
    spec: textValue(v.spec, INPUT_LIMITS.url) ?? SPEC_REF,
    specVersion: wholeValue(v.specVersion) ?? 1,
    // The key names the contract; the value's own id is a copy of it that a client can leave out.
    id: textValue(v.id, INPUT_LIMITS.id) ?? idInKey(rec!.key),
    ownerGaii: id(v.ownerGaii),
    title: cutText(v.title, INPUT_LIMITS.title) ?? '',
    state,
    tier: textValue(v.tier, INPUT_LIMITS.name),
    source: {
      ...source, kind: 'message',
      messageId: id(source.messageId), conversationId: id(source.conversationId),
      peerGhii: id(source.peerGhii), ownerGhii: id(source.ownerGhii), originNodeId: id(source.originNodeId),
      preview: cutText(source.preview, INPUT_LIMITS.line),
    },
    watch: {
      ...watch, key: textValue(watch.key, INPUT_LIMITS.key) ?? '',
      condition: { ...condition, field: id(condition.field), equals: condition.equals },
    },
    references: objectValue(v.references) ?? {},
    response: {
      ...response, channel: 'message.reply', mode: response.mode === 'auto' ? 'auto' : 'approve',
      template: typeof response.template === 'string' ? response.template : undefined,
      inject: injected ? { from: textValue(inject!.from, INPUT_LIMITS.id), field: injected } : undefined,
    },
    tracking: {
      ...tracking, lastUpdatedAt: dateValue(tracking.lastUpdatedAt) ?? null, lastTriggeredAt: dateValue(tracking.lastTriggeredAt) ?? null,
      attempts: wholeValue(tracking.attempts) ?? 0, lastError: cutText(tracking.lastError, INPUT_LIMITS.line) ?? null,
    },
    delivery: {
      ...delivery, sentMessageId: textValue(delivery.sentMessageId, INPUT_LIMITS.id) ?? null,
      sentAt: dateValue(delivery.sentAt) ?? null, draftKey: textValue(delivery.draftKey, INPUT_LIMITS.key) ?? null,
    },
    ledger: ledger.filter(e => objectValue(e) !== undefined) as TrackedResponse['ledger'],
    createdAt: dateValue(v.createdAt) ?? '',
    updatedAt: dateValue(v.updatedAt) ?? '',
  };
}

/** `tracked-response.<id>.latest` → `<id>`. */
function idInKey(key: string): string {
  return key.slice(CONTRACT_PREFIX.length).replace(/\.latest$/, '');
}

/**
 * The value stored for a changed contract: `was` with the parts the node writes. What the owner wrote
 * (the title, the watch, the response, the references) is stored as it was, also where this version
 * reads it as empty or shorter.
 */
export function storedContract(c: TrackedResponse, was: unknown): TrackedResponse {
  const raw = (objectValue(was) ?? {}) as unknown as TrackedResponse;
  const { ownerGhii, peerGhii, conversationId } = c.source;
  return {
    ...raw,
    ownerGaii: c.ownerGaii, state: c.state, tracking: c.tracking, delivery: c.delivery,
    source: { ...objectValue(raw.source) as unknown as TrackedResponseSource, ownerGhii, peerGhii, conversationId },
    ledger: c.ledger.slice(-LEDGER_CAP), updatedAt: new Date().toISOString(),
  };
}

const DEFAULT_TEMPLATE = 'Done — {{title}}. {{result}}';

/** The reply the contract's template makes, at most the length of a message; `cut` says that it had more. */
export function renderReply(c: TrackedResponse, result: string): { text: string; cut: boolean } {
  const template = c.response.template || DEFAULT_TEMPLATE;
  const values: Record<string, string> = { title: c.title, result, sourcePreview: c.source.preview || '' };
  let text = '';
  let at = 0;
  // Each part is appended up to one character past the limit, so the work ends with the limit and not
  // with the template: a template of many placeholders costs no more than a message.
  const add = (part: string): boolean => { text += part.slice(0, MESSAGE_BODY_MAX + 1 - text.length); return text.length <= MESSAGE_BODY_MAX; };
  const holes = /\{\{(title|result|sourcePreview)\}\}/g;
  for (let m = holes.exec(template); m; m = holes.exec(template)) {
    if (!add(template.slice(at, m.index)) || !add(values[m[1]!]!)) break;
    at = m.index + m[0].length;
  }
  if (text.length <= MESSAGE_BODY_MAX) add(template.slice(at));
  return text.length > MESSAGE_BODY_MAX ? { text: cutText(text, MESSAGE_BODY_MAX)!, cut: true } : { text, cut: false };
}
