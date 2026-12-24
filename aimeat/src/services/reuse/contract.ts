/**
 * @file src/services/reuse/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of content reuse: one item a search finds, the receipt of one use, and the
 *   permission a person gives their agents in advance. /v1/reuse and the MCP tool aimeat_reuse speak
 *   these on every surface.
 *
 *   AN ITEM'S ID IS ALL A CALLER NEEDS TO TAKE IT. It says where the item is:
 *     pkg:alice/prices             a data package of this node
 *     pkg:alice@other-node/prices  a data package of another node where the person has an account
 *     offer:of-123                 something on sale on this node (offer:of-123@other-node elsewhere)
 *     folder:alice/ab12cd34ef56    a folder on alice's own computer; with /<16 hex> after it, one file of it
 *     avoindata:<name>             a dataset of avoindata.suomi.fi
 *     europa:<id>                  a dataset of data.europa.eu
 * @structure ReuseDeps · ReuseResult · ReuseItem · ReceiptProject · Receipt · UseEntry · MaterialUses · ReuseRule · ItemId ·
 *   parseItemId · itemIdOn · localItemId · REUSE_LIMITS · refuse
 * @usage const id = parseItemId('pkg:alice@other-node/prices', config.nodeId);  // { kind: 'pkg', node: 'other-node', ... }
 * @version-history
 *   v1.3.0 — 2026-12-24 — A receipt knows the projects the material was brought into and its newer version.
 *   v1.2.0 — 2026-12-24 — `folder:` ids: a folder shared from a person's own computer.
 *   v1.1.0 — 2026-12-24 — `importable` and COPY_KEYWORD, for a table imported into a project.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ReuseTerms, ReuseUse } from '../datapackage/reuse-terms.js';

export interface ReuseDeps { storage: Storage; config: AimeatConfig }

export interface ReuseRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }
export type ReuseResult<T> = { ok: true; data: T } | ReuseRefusal;

export const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): ReuseRefusal =>
    ({ ok: false, status, code, message, ...(details ? { details } : {}) });

/** The open data catalogues a search asks, by the word that starts their ids. */
export const CATALOGUES = ['avoindata', 'europa'] as const;
export type CatalogueName = typeof CATALOGUES[number];

/** The keyword of a package that is a project's copy of material from elsewhere: a search shows the original. */
export const COPY_KEYWORD = 'project-copy';

export const REUSE_LIMITS = {
    /** Items one search answers with: the default and the most. */
    items: 10, itemsMax: 50,
    /** Characters. */
    purpose: 500, work: 300, description: 400, query: 500,
    /** Receipts one stored record holds before the month gets another record. */
    receiptsPerRecord: 500,
    /** The newest uses a maker's record keeps in full; `total` counts all of them. */
    usesKept: 500,
    /** Accounts one material tells about a withdrawal or a changed licence. */
    holders: 5000,
    /** Projects and earlier versions one receipt remembers. */
    projects: 20, versions: 10,
} as const;

/** What one charge costs, as a person reads it. */
export interface ReusePrice { amount: number; currency: string; per: string; plan_id?: string }

/** One thing a search found, from whichever place. */
export interface ReuseItem {
    id: string;
    title: string;
    description: string;
    /** data: a table; content: pictures, texts or sounds; service: something that answers with data when called. */
    kind: 'data' | 'content' | 'service';
    /** Where it was found: this node, another node, or a catalogue's name. */
    where: string;
    maker: string;
    terms: ReuseTerms;
    /** Null: free. */
    price: ReusePrice | null;
    updated: string | null;
    /** The page or the file a person opens. */
    address?: string;
    formats?: string[];
    /** A catalogue's dataset: the country it is about, as two letters; `eu` for the whole of Europe. */
    country?: string;
    /** Can action import bring it into a project: `yes` for a table on this node, `probably` for a file a catalogue lists. */
    importable?: 'yes' | 'probably';
    /** The caller's own. */
    own?: true;
    score?: number;
    /** A folder on somebody's own computer: how many files it has, and the ones that met the search. */
    folder?: { files: number; bytes: number; matching: number; names: string[] };
    /** A folder: is its computer connected now? False: only the files its owner keeps here can be had. */
    connected?: boolean;
}

/** Who let the node fetch new versions into a project by itself; each fetch runs as that maker is then. */
export interface AutoFetch {
    /** The principal, and whether it is an agent or an app: what services/schedule/actor.ts asks. */
    by: string; agent: boolean; app?: string;
    at: string;
    /** Rounds in a row that failed for a reason that may pass. */
    failed?: number;
}

/** A project an import brought the material into, and what was asked of it, so a new version comes in the same way. */
export interface ReceiptProject {
    organism_id: string; ws: string;
    space?: string; language?: string;
    /** The file of a dataset that was read, by its address. A file of a folder is named by the material's id. */
    file?: string;
    sheet?: string; filter?: string; columns?: string[];
    /** What the project has now: the version, and the licence of the file it was read from. */
    version: string | null; licence: string | null;
    auto?: AutoFetch;
}

/** One use, kept by the account that uses the material. */
export interface Receipt {
    id: string;
    at: string;
    material: {
        id: string; title: string; maker: string; where: string;
        /** The exact version taken into use: a content hash, or the catalogue's date of change. */
        version: string | null;
        address?: string;
    };
    purpose: string;
    /** What it was used in, in the user's words: the newsletter, the game. */
    work: string | null;
    uses: ReuseUse[];
    /** The terms as they were on that day. */
    terms: ReuseTerms;
    credit: string;
    /** The principal that took it: the person or one of their agents. */
    by: string;
    name_visible: boolean;
    paid?: { contract: string; price: ReusePrice };
    /** The maker's node counted this use. False for a catalogue, which has no way to be told. */
    maker_told: boolean;
    projects?: ReceiptProject[];
    /** A version newer than the one in use, found by the daily round (./updates.ts). */
    newer?: { version: string; at: string };
    /** When the person was last told of a newer version. */
    told_at?: string;
    /** The versions this use had before, the latest last, and when the one it has now was taken. */
    versions?: Array<{ version: string | null; at: string }>;
    renewed_at?: string;
}

/** One use as the maker's side keeps it. `who` leaves this record only when the user or a payment allows it. */
export interface UseEntry {
    id: string; who: string; at: string; version: string | null; purpose: string; work: string | null;
    uses: ReuseUse[]; name_visible: boolean; paid?: true;
}

/** Every use of one material, on the maker's node (namespace system@<node>). */
export interface MaterialUses {
    material: string; title: string; licence: string | null;
    /** The licence is known only from this record, so a change can be told. */
    version: string | null;
    withdrawn_told?: string;
    total: number;
    entries: UseEntry[];
    /** Account GHII → when it last took the material. */
    holders: Record<string, string>;
}

/** What a person lets their agents do without asking each time. */
export interface ReuseRule {
    /** Uses the material must allow. */
    uses: ReuseUse[];
    /** The most money in a calendar month (UTC). Null: free material only. Amount in micro-units. */
    max: { amount: number; currency: string } | null;
    set_at: string;
    /** This month's purchases, counted before each one is made. */
    spent: { month: string; amount: number };
}

export interface ReuseRuleRecord {
    rule: ReuseRule | null;
    /** What an agent asked the person for, until the person answers. */
    asked?: { uses: ReuseUse[]; max: { amount: number; currency: string } | null; why: string; by: string; at: string };
    /** Charges that are being bought now: the month they are counted in, who is buying, and whether one of them has signed. */
    open?: Record<string, { month: string; amount: number; by: string[]; signed?: true }>;
}

export type ItemId =
    | { kind: 'pkg'; owner: string; name: string; version?: string; node: string | null }
    | { kind: 'offer'; offeringId: string; node: string | null }
    | { kind: 'folder'; owner: string; folder: string; file?: string; node: string | null }
    | { kind: 'catalogue'; catalogue: CatalogueName; id: string };

/** Read an item's id. `node` is null for this node. Null when it is no id of an item. */
export function parseItemId(raw: unknown, nodeId: string): ItemId | null {
    const s = typeof raw === 'string' ? raw.trim() : '';
    if (!s || s.length > 600) return null;
    const elsewhere = (node: string | undefined): string | null => (node && node !== nodeId ? node : null);
    const pkg = /^pkg:([a-z0-9][a-z0-9-]*)(?:@([a-z0-9][a-z0-9.-]*))?\/([a-z0-9][a-z0-9-]*)(?:@(sha256:[a-f0-9]{64}))?$/.exec(s);
    if (pkg) return { kind: 'pkg', owner: pkg[1]!, name: pkg[3]!, node: elsewhere(pkg[2]), ...(pkg[4] ? { version: pkg[4] } : {}) };
    const offer = /^offer:([A-Za-z0-9_-]{1,100})(?:@([a-z0-9][a-z0-9.-]*))?$/.exec(s);
    if (offer) return { kind: 'offer', offeringId: offer[1]!, node: elsewhere(offer[2]) };
    const folder = /^folder:([a-z0-9][a-z0-9-]*)(?:@([a-z0-9][a-z0-9.-]*))?\/([a-z0-9]{12})(?:\/([a-f0-9]{16}))?$/.exec(s);
    if (folder) return { kind: 'folder', owner: folder[1]!, folder: folder[3]!, node: elsewhere(folder[2]), ...(folder[4] ? { file: folder[4] } : {}) };
    const cat = /^(avoindata|europa):([A-Za-z0-9._~%-]{1,400})$/.exec(s);
    if (cat) return { kind: 'catalogue', catalogue: cat[1] as CatalogueName, id: cat[2]! };
    return null;
}

/** The id of an item as this node names it, for an item another node answered with its own id. */
export function itemIdOn(node: string, localId: string): string | null {
    const id = parseItemId(localId, node);
    if (!id || id.kind === 'catalogue' || id.node) return null;
    if (id.kind === 'folder') return `folder:${id.owner}@${node}/${id.folder}${id.file ? `/${id.file}` : ''}`;
    return id.kind === 'pkg' ? `pkg:${id.owner}@${node}/${id.name}${id.version ? `@${id.version}` : ''}` : `offer:${id.offeringId}@${node}`;
}

/** The id as the node that holds the item reads it. */
export function localItemId(id: Exclude<ItemId, { kind: 'catalogue' }>): string {
    if (id.kind === 'folder') return `folder:${id.owner}/${id.folder}${id.file ? `/${id.file}` : ''}`;
    return id.kind === 'pkg' ? `pkg:${id.owner}/${id.name}${id.version ? `@${id.version}` : ''}` : `offer:${id.offeringId}`;
}

/** The material a use is counted for: a file of a folder counts for the folder. */
export const countedAs = (materialId: string): string => materialId.replace(/^(folder:[^/]+\/[a-z0-9]{12})\/[a-f0-9]{16}$/, '$1');

export const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
