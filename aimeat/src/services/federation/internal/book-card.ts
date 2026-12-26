/**
 * @file src/services/federation/internal/book-card.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What another node says about itself on its node card (GET /v1/federation/node-card), read
 *   into a known shape. The card is the peer's own JSON, and the primary signs it into the directory
 *   every node mirrors and shows, so a field of a wrong type there stopped the Federation page of the
 *   whole network, and a card could name a person of another node as its operator (security review
 *   portion 46, F-319b599352).
 *
 *   A CARD IS REPAIRED, NOT REFUSED. A field of a wrong shape or over its size is dropped or cut and the rest
 *   of the card stays, so a node on another version, or one with one bad field, is still in the
 *   directory. Only a card that is not an object or names no node (or another node than the one that
 *   was asked) answers null. A field this version does not know stays as it is.
 *
 *   THE SAME OBJECT WHEN NOTHING WAS WRONG. The signature of a primary is over the book as it was sent, so a
 *   book whose cards are all right is kept as it is, signature included.
 * @structure NodeCardOperator · NodeCardResources · NodeCard · parseNodeCard() · cleanNodes()
 * @usage const card = parseNodeCard(body.data, peer.nodeId, peer.url); if (card?.listed) nodes.push(card);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial; the card types moved from book.ts (security review portion 46).
 */

export interface NodeCardOperator { ghii: string; display_name: string; avatar: string | null }
export interface NodeCardResources { actions: number; agents: number; boards: number; csms: number; highlights: string[] }

export interface NodeCard {
  node_id: string;
  url: string;
  listed: boolean;
  software_version?: string;
  node_type?: string;
  capabilities?: string[];
  settings?: Record<string, unknown>;
  operators?: NodeCardOperator[];
  resources?: NodeCardResources;
  node_card_hash?: string;
  computed_at?: string;
}

const MAX = {
  id: 200, url: 2048, version: 64, type: 40, capability: 100, capabilities: 100,
  settingsBytes: 16 * 1024, operators: 50, name: 200, highlights: 10, highlight: 200, hash: 128, date: 40,
} as const;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The text as it is, cut to `max`; undefined when it is no text. */
const text = (v: unknown, max: number): string | undefined =>
  typeof v !== 'string' ? undefined : v.length > max ? v.slice(0, max) : v;

/** The list itself when every entry is right, else a list of the right ones. */
function list<T>(v: unknown, max: number, one: (item: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.slice(0, max).map(one).filter((x): x is NonNullable<typeof x> => x !== undefined) as T[];
  return out.length === v.length && out.every((x, i) => x === v[i]) ? v as T[] : out;
}

function webUrl(v: unknown): string | undefined {
  if (typeof v !== 'string' || v.length > MAX.url || !URL.canParse(v)) return undefined;
  return /^https?:$/.test(new URL(v).protocol) ? v : undefined;
}

/** One operator, a person of the card's own node; null for anybody else. */
function operator(v: unknown, nodeId: string): NodeCardOperator | undefined {
  if (!isObject(v) || typeof v.ghii !== 'string') return undefined;
  const suffix = `@${nodeId}`;
  if (v.ghii.length > MAX.id * 2 || !v.ghii.endsWith(suffix) || v.ghii.length === suffix.length) return undefined;
  const display_name = text(v.display_name, MAX.name) ?? v.ghii;
  const avatar = typeof v.avatar === 'string' ? v.avatar : null;
  return v.display_name === display_name && v.avatar === avatar ? v as unknown as NodeCardOperator : { ghii: v.ghii, display_name, avatar };
}

function resources(v: unknown): NodeCardResources | undefined {
  if (!isObject(v)) return undefined;
  const count = (n: unknown): number => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0);
  const out = {
    actions: count(v.actions), agents: count(v.agents), boards: count(v.boards), csms: count(v.csms),
    highlights: list(v.highlights, MAX.highlights, h => text(h, MAX.highlight)) ?? [],
  };
  const same = (Object.keys(out) as Array<keyof typeof out>).every(k => out[k] === v[k]);
  return same ? v as unknown as NodeCardResources : out;
}

/**
 * The card in its known shape: `raw` itself when every field is right, a repaired copy when one is not,
 * null when it is no card of `expectNodeId` (or of any node, without it). `peerUrl` stands in for an
 * address that is none.
 */
export function parseNodeCard(raw: unknown, expectNodeId?: string, peerUrl?: string): NodeCard | null {
  if (!isObject(raw)) return null;
  const nodeId = raw.node_id;
  if (typeof nodeId !== 'string' || !nodeId || nodeId.length > MAX.id) return null;
  if (expectNodeId !== undefined && nodeId !== expectNodeId) return null;

  const fields: Record<string, unknown> = {
    url: webUrl(raw.url) ?? peerUrl ?? '',
    listed: raw.listed === undefined ? undefined : raw.listed === true,
    software_version: text(raw.software_version, MAX.version),
    node_type: text(raw.node_type, MAX.type),
    capabilities: list(raw.capabilities, MAX.capabilities, c => text(c, MAX.capability)),
    settings: isObject(raw.settings) && JSON.stringify(raw.settings).length <= MAX.settingsBytes ? raw.settings : undefined,
    operators: list(raw.operators, MAX.operators, o => operator(o, nodeId)),
    resources: resources(raw.resources),
    node_card_hash: text(raw.node_card_hash, MAX.hash),
    computed_at: text(raw.computed_at, MAX.date),
  };
  if (Object.entries(fields).every(([k, v]) => raw[k] === v)) return raw as unknown as NodeCard;
  const out: Record<string, unknown> = { ...raw };
  for (const [k, v] of Object.entries(fields)) if (v === undefined) delete out[k]; else out[k] = v;
  return out as unknown as NodeCard;
}

/** Every card of a book in its known shape, one per node id: `nodes` itself when all of them are right. */
export function cleanNodes(nodes: unknown): NodeCard[] {
  const seen = new Set<string>();
  return list(nodes, Number.MAX_SAFE_INTEGER, raw => {
    const card = parseNodeCard(raw);
    if (!card || seen.has(card.node_id)) return undefined;
    seen.add(card.node_id);
    return card;
  }) ?? [];
}
