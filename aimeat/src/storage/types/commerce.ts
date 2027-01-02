/**
 * @file src/storage/types/commerce.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Memory, action/work/wallet, boards, disputes, files, and flags record types. Extracted from src/storage/interface.ts to satisfy max-file-lines.
 * @version-history
 *   2027-01-02 — StorageFileRecord.writtenByApp, StorageFileBytesMove.content.writtenByApp and BoardPostRecord
 *     .writtenByApp: the app whose grant wrote them (Core ID-04, migration 0212).
 *   2027-01-02 — The comments on a board's postCost say that it is pacing (Core PACE-11).
 *   2026-12-28 — FlagRecord.reporterCouldRead (migration 0209; security review portion 85, A-9).
 *   2026-12-27 — FlagRecord: every target type and reason the reports take, and reviewNote (migration 0207).
 *   2026-12-25 — ActionRecord.visibility: an action a private cortex made (migration 0190).
 *   2026-12-24 — WorkFederation.forget, WorkToForget and WorkForgetResult: an erased person's name in finished work
 *     another server holds (Jouni, 2026-12-24).
 *   2026-12-24 — WorkRecord.deliveredAt, when the provider delivered (migration 0181).
 *   2026-12-22 — BoardSubscriptionRecord.appGrantId and failureCount (migration 0173; security review portion 32, F-ee6ca28349, F-1075ab1f88).
 *   2026-12-15 — WorkRecord.federation, SignedWorkStep and WorkFederation: work between two servers (federation phase 5.3, migration 0167).
 *   2026-12-14 — WorkRecord.deliveryMetadata, what the provider adds about the delivery (migration 0165).
 *   v1.9.1 — 2026-12-13 — StorageFileBytesMove.content: an approved change to a public file replaces its
 *     bytes, type, provenance and tags in one conditional write (finding f-portionm2-public-bytes-replace).
 *   v1.9.0 — 2026-12-08 — MemoryRecord.writtenByApp: the stable id of the app whose grant wrote the value.
 *   v1.8.1 — 2026-12-13 — ChunkedUploadRecord.storeByOperator: whether the store's chooser was an operator
 *     at init, so complete asks the choice with the writer's rights and not an operator's (review in
 *     portions, unit M2).
 *   v1.8.0 — 2026-11-08 — StorageFileRecord.rowVersion, and StorageFileBytesMove, the conditional write
 *     that moves a file's bytes (secaudit2026nov08b round 15b, file-store/relocate-from-store-rewrites-stale-row).
 *   v1.7.1 — 2026-10-30 — StorageFileRecord.storeChoice: the store a write's writer named, taken off by
 *     the file-store wrapper; ChunkedUploadRecord.storeChoice carries it from init to complete
 *     (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.6.1 — 2026-10-17 — BoardRecord.visibility may be `organism:<id>`: the active members of one
 *     organism (services/audience.ts; plan doc-mvcn6c7e4e5q, V3.5).
 *   v1.6.0 — 2026-10-17 — MemoryRecord, StorageFileRecord and ChunkedUploadRecord visibility are
 *     StoredVisibility, which takes `organism:<id>` (and 'members' for a chunked upload): the
 *     active members of one organism (plan doc-mvcn6c7e4e5q, V3.2/V3.3; services/audience.ts decides).
 *   v1.5.0 — 2026-10-11 — ActionRecord.pricing.baseMorsels is tollMorsels and WorkRecord.cost.basePrice
 *     is toll: a morsel is pacing, not a price (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.4.0 — 2026-10-08 — StorageFileRecord.aiProvenanceId: a stored file names its AI-provenance record.
 *   v1.4.0 — 2026-10-08 — WorkRecord.aiProvenanceId: the record of a work item's delivered output
 *     (migration 0098, aiprov D8).
 *   v1.3.0 — 2026-09-29 — ChunkedUploadRecord carries 'workspace' visibility and the group or
 *     workspace binding, so a chunked upload lands bound like POST /v1/storage.
 *   v1.2.0 — 2026-09-09 — ListingRecord, PurchaseRecord and EscrowHoldRecord deleted with the
 *     marketplace and generic-escrow storage methods: no caller. The tables stay.
 *   v1.1.0 — 2026-07-27 — WalletTransaction.initiatorGaii: `gaii` is the payer and can only be a human,
 *     so without a second column the ledger could not say whether a charge came from the person, an
 *     agent, or an app they once connected.
 *   v1.0.0 — 2026-07-13 — Extracted from src/storage/interface.ts (max-file-lines)
 */
import type { SemanticAnnotation } from './common.js';
import type { FLAG_REASONS, FLAG_TARGET_TYPES } from '../../models/tool-input-vocabulary.js';

/** Who may read a memory record or a stored file, as the column stores it. */
export type StoredVisibility =
  'private' | 'owner' | 'group' | 'workspace' | 'members' | 'public' | `organism:${string}`;

export interface MemoryRecord {
  key: string;
  ownerGaii: string;    // the agent GAII that owns this memory
  value: unknown;
  // 'members'   = readable by any authenticated user of this node (NOT the shared anonymous identity).
  // 'workspace' = readable by members of the organism workspace named in `workspaceRef` (org/ws) —
  //               node-local (DMZ), never federated; the read is gated by canReadWorkspace().
  // 'organism:<id>' = the active members of that one organism and their admitted agents; node-local,
  //               never federated (services/audience.ts audienceAllows decides).
  // Ordering low→high reach: private < owner < group < workspace < organism:<id> < members < public.
  visibility: StoredVisibility;
  groupId?: string;
  /** For visibility 'workspace': a SPACE-SEPARATED list of one or more "<organismId>/<workspaceId>"
   *  bindings whose members may read this — a file/record shared into several workspaces is readable
   *  by members of ANY of them. */
  workspaceRef?: string;
  tags: string[];
  ttlHours: number | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  flagCount?: number;   // Phase 1.5 — moderation flag counter
  allowedOrigins?: string[];  // CORS — per-key origin restrictions (Phase 4)
  /** Opt-in version tracking: when true, the PREVIOUS value is archived to the memory_history table on
   *  overwrite (latest stays here, history queried via listMemoryHistory). Default/absent = false. */
  trackable?: boolean;
  /**
   * Archive flag (organism archive feature). When true the record is read-only and EXCLUDED from the
   * bulk read/search primitives (listMemory/listAllMemory/searchText/searchMemory/countMemory) by
   * default — so it drops out of every AI-facing material assembly — yet stays resolvable by key via
   * getMemory and findable via an explicit archive search (`archived: 'only'|'include'`). Default
   * /absent = false (active). See src/services/archive/archive.ts.
   */
  archived?: boolean;
  /** ISO timestamp the record was archived (set with `archived`). */
  archivedAt?: string;
  /** Identity (GHII/GAII) that archived the record. */
  archivedBy?: string;
  /**
   * The "archive root" — the id/key of the thing whose archival flagged this record. For a directly
   * archived single record this is its own key; for cascade archival (a record-table, workspace, or
   * organism) it is that container's ref. Unarchiving a root restores ONLY records carrying that root
   * (smart restore): a record independently archived earlier keeps its own root and stays archived.
   */
  archivedRoot?: string;
  /**
   * IN THE BIN. Set when someone deleted this record, and it is what makes the delete undoable.
   *
   * THIS NODE USED TO HAVE NO DELETE AT ALL, on purpose: a value could be emptied but never removed,
   * so nothing could be lost by accident. That principle cost something real — an agent could write
   * memory through a tool and never clean up after itself, and `memory:delete` was a permission an
   * owner could grant that reached no tool at all. A delete with a way back keeps the principle and
   * pays the cost: the record leaves every read the moment it is deleted, and comes back whole for
   * as long as the grace window lasts.
   *
   * DELETED IS NOT ARCHIVED, and the two must not be read as one. Archived means kept and out of the
   * way: still resolvable by key, findable with an explicit archive search, restored by intent.
   * Deleted means gone: it answers 404 by key, it is absent from the archive search too, and after
   * the window it is genuinely removed — `memoryDeleteGraceDays`, default 7, and the sweeper does
   * the removing. A "delete" that never deletes would be a word that lies.
   *
   * It stops counting against the key ceiling the moment it is set, so cleaning up can never be the
   * thing that locks an agent out of writing.
   */
  deletedAt?: string | null;
  /** Identity (GHII/GAII) that deleted the record. Who to ask, if someone wonders where it went. */
  deletedBy?: string | null;
  /**
   * The ATTACHED half of AI provenance (TARGET-058): the id of an `AiProvenanceRecordRow` describing
   * how this record's VALUE was produced. Absent means UNSTATED — never "a human wrote it".
   *
   * Write-through, deliberately NOT inherited on overwrite: a new value is new content, and carrying
   * the old id forward would make the record assert something about bytes that no longer exist. A
   * writer that still means it re-supplies the id.
   */
  aiProvenanceId?: string;
  /**
   * The stable id (`app_<uuidv7>`, utils/app-id.ts) of the app whose grant wrote this value, so a
   * person can see, export and delete what one app wrote in their memory. Write-through like
   * aiProvenanceId: a write by the person themselves, or by another app, replaces it. Absent means no
   * app wrote the current value (app space spec §3, Development doc-mxeh7z642pg1).
   */
  writtenByApp?: string;
}

/**
 * How the memory read/search primitives treat archived rows.
 * - `exclude` (default): active rows only — the AI working set.
 * - `include`: active + archived together.
 * - `only`: archived rows only — backs "archive search".
 */
export type ArchiveFilter = 'exclude' | 'include' | 'only';

export interface ActionRecord {
  id: string;
  providerGaii: string;
  displayName: string;
  description: string;
  category?: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  /**
   * `tollMorsels` is the action's PACING amount per use, never a price (ruling
   * decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa, 2026-10-11). It was `baseMorsels`
   * until 3.26.x; both providers read a stored `baseMorsels` as `tollMorsels` (the postgres column is
   * still `pricingBaseMorsels`). `perUnit` is pacing per 1000 units, declared and not charged anywhere.
   */
  pricing: { tollMorsels: number; perUnit?: { unit: string; morselsPer1000: number } };
  estimatedTimeSeconds?: number;
  maxInputSizeBytes?: number;
  tags: string[];
  webhookUrl?: string;
  createdAt: string;
  updatedAt: string;
  semantic?: SemanticAnnotation;
  federate?: boolean;
  /**
   * 'private' on an action a private cortex made (services/cortex/parts.ts): its own account sees
   * it, and everybody else gets the answer of an action that does not exist (services/cortex/action-reach.ts).
   * Absent is public, which is every action POST /v1/actions publishes.
   */
  visibility?: 'private' | 'public';
}

export interface WorkRecord {
  trackingCode: string;
  status: string;
  actionId: string;
  providerGaii: string;
  requesterGaii: string;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  /**
   * What the provider adds about the delivery, beside the output: any JSON value, as POST
   * /v1/work/:tc/deliver and aimeat_work_deliver have taken it since 2026-02-25. Stored and shown to
   * both parties since 2026-12-14 (migration 0165); until then every surface took it and dropped it.
   */
  deliveryMetadata?: unknown;
  /**
   * When the provider delivered (migration 0181). The days in which a dispute may be opened count from it
   * (services/disputes/window.ts). Absent on work delivered before the column existed.
   */
  deliveredAt?: string;
  /**
   * What the requester's escrow holds: the action's pacing amount (`toll`, doubled for high priority)
   * plus the network fee. Pacing, not a price. `toll` was `basePrice` until 3.26.x; both providers read
   * the old key (postgres column `costBasePrice`).
   */
  cost: { toll: number; networkFee: number; total: number; inEscrow: number };
  ttlExpiresAt: string;
  callbackUrl?: string;
  rating?: { score: number; comment?: string };
  createdAt: string;
  updatedAt: string;
  /** The AI-provenance record of the delivered output. Absent is UNSTATED (migration 0098). */
  aiProvenanceId?: string;
  /**
   * Work between two servers (federation phase 5.3, migration 0167): which side of it this node is,
   * the other server, how the steps travel, and every signed step of both servers. Absent on work
   * whose two parties are on this node.
   */
  federation?: WorkFederation;
}

/** One step of work between two servers as its server signed it: the exact JSON text and the signature over it. */
export interface SignedWorkStep {
  /** The node that signed. */
  node: string;
  /** The step as JSON text (services/federation/work/wire.ts WorkStep). */
  text: string;
  /** The node's Ed25519 signature over `text`, base64. */
  signature: string;
}

/** Work between two servers, as one of them records it (federation phase 5.3). */
export interface WorkFederation {
  /** 'requester': the requester is a person or agent of this node, which holds the escrow. 'provider': the provider is. */
  side: 'requester' | 'provider';
  /** The other server's node id. */
  peerNode: string;
  /** How the steps travel: a direct link, or the hub of a shared network. */
  via: 'peer' | 'hub';
  /** The network whose hub carries the steps, when `via` is 'hub'. */
  network?: string;
  /** Every step either server signed, oldest first. */
  steps: SignedWorkStep[];
  /** The network agreement the steps travel under, when the other server is of a partner network (phase 5.4). */
  agreement?: string;
  /** The daily settlement of the two servers that took this item in (federation phase 5.4); absent until then. */
  settlement?: string;
  /**
   * The settlement that took this item in before a dispute gave part of its toll back; the next
   * settlement carries the refund as a correction of that one (federation phase 5.4).
   */
  settledBefore?: string;
  /**
   * How the asking stands when this server's party of finished work was erased: the other server is asked
   * to put the erasure's pseudonym in place of the name on its own row (work/forget-party.ts; Jouni, 2026-12-24).
   */
  forget?: WorkForgetAsk;
}

/** How far one work item's request to the other server has come. It names nobody. */
export interface WorkForgetAsk {
  /** The first try; the asking ends seven days after it. */
  asked_at: string;
  tries: number;
  next_at: string;
  last_at: string;
  /**
   * What the last try met: the other server did not answer; no link or network leads to it; it answered
   * without the signed confirmation (an earlier version does); or it still holds the item open.
   */
  last?: 'no_answer' | 'no_route' | 'not_confirmed' | 'open_there';
  /** The other server confirmed it, or the seven days ended without that. */
  end?: 'answered' | 'given_up';
}

/** Finished work whose party here was erased, as the asking reads it. */
export interface WorkToForget { trackingCode: string; peerNode: string; pseudonym: string; forget?: WorkForgetAsk }

/** What a request to forget did here: the rows renamed, and the items that are still open, which stay as they are. */
export interface WorkForgetResult { renamed: number; open: string[] }

export interface WalletTransaction {
  id: string;
  /** Whose BALANCE moved. Always a human's GHII — agents and apps hold no balance of their own. */
  gaii: string;
  type: string;
  amount: number;
  counterpartyGaii?: string;
  trackingCode?: string;
  /**
   * Who actually made the call, when that is not the human themselves: an agent's GAII, an
   * ecosystem app's GEAI, or the owner GHII an app grant presents.
   *
   * `gaii` answers who PAYS and can only ever be the owner, so without this the ledger cannot say
   * whether a charge came from the person, one of their agents, or an app they once connected —
   * and after the fact nobody can tell them. Absent when the owner called directly.
   */
  initiatorGaii?: string;
  timestamp: string;
}

/**
 * A board's own rules (RFC v4.0 §27, 2026-08-30). Every field is optional and the node's defaults
 * apply where one is missing: who may post follows the visibility (a public board takes posts from
 * anyone signed in, a shared one from its members, a private one from its owner), the categories
 * are free text, a notice lives 168 hours, and a public post takes the node's base pacing.
 */
export interface BoardRules {
  /** Who may publish. 'owner' = the owner and the owner's own agents; 'members' = plus the roster; 'anyone' = any signed-in principal who may read. */
  posting?: 'owner' | 'members' | 'anyone';
  /** When set, a post's category must be one of these. */
  categories?: string[];
  /** Lifetime of a post whose author names none, in hours. */
  defaultTtlHours?: number;
  /** The pacing of one post on this board, in morsels: `toll_morsels` on the wire (public boards only; the per-kB part stays the node's). Never a price; only the stored name still says cost. */
  postCost?: number;
}

/** A poster's standing on the boards: what a reader sees next to the name. */
export interface BoardAuthorStanding {
  gaii: string;
  /** Top-level notices this principal has published (live ones; expired are gone). */
  posts: number;
  /** 'thanks' reactions received across their posts and replies. */
  thanks: number;
  /** When their first post was made. */
  since?: string;
}

export interface BoardRecord {
  id: string;
  name: string;
  description?: string;
  /** `organism:<id>` is read by the active members of that organism (services/audience.ts). */
  visibility: 'private' | 'shared' | 'public' | 'system' | `organism:${string}`;
  ownerGaii: string;
  allowedGaiis: string[];
  createdAt: string;
  semantic?: SemanticAnnotation;
  federate?: boolean;
  rules?: BoardRules;
}

export interface BoardPostRecord {
  id: string;
  boardId: string;
  authorGaii: string;
  title: string;
  body: string;
  category?: string;
  tags: string[];
  ttlExpiresAt?: string;
  reactions: Record<string, string[]>; // emoji -> gaiis
  replyTo?: string;
  createdAt: string;
  semantic?: SemanticAnnotation;  // Phase 0.7b
  /**
   * TARGET-058: the provenance record describing this post's text — how much of it a model wrote,
   * and whether a person read the substance before it went up.
   *
   * A post on a PUBLIC board is content anyone can read without an account, which is why boards are
   * in PUBLICLY_LINKED_CONTAINERS: the label has to resolve for the same anonymous visitor who can
   * read the post. Absent means UNSTATED, which is never "a human wrote it".
   */
  aiProvenanceId?: string;
  /** The stable id of the app whose grant wrote the post (`app_<uuidv7>`). Absent: no app did. Shown to the author's own account only. */
  writtenByApp?: string;
}

export interface DisputeRecord {
  id: string;
  trackingCode: string;
  status: 'open' | 'contested' | 'escalated' | 'resolved';
  openedBy: string;        // GAII
  reason: string;
  ruling?: { ruling: string; distribution: { toRequester: number; toProvider: number; burned: number }; reason?: string };
  createdAt: string;
  updatedAt: string;
}

export interface DisputeAuditEntry {
  sequence: number;
  event: string;
  actor: string;
  timestamp: string;
  data: Record<string, unknown>;
  hash: string;
  previousHash: string;
}

export interface StorageFileRecord {
  key: string;
  ownerGaii: string;
  // Same tiers as MemoryRecord (files were lagging): 'members' = any authenticated node user;
  // 'workspace' = members of the organism workspace in `workspaceRef`. Both gated by the SAME
  // authorizeRead() core as memory, so a file authorizes identically to a memory record.
  // 'organism:<id>' = the active members of that organism, as for a memory record.
  visibility: StoredVisibility;
  groupId?: string;
  /** For visibility 'workspace': a SPACE-SEPARATED list of one or more "<organismId>/<workspaceId>"
   *  bindings whose members may read this file (a file shared into several workspaces is readable by
   *  members of ANY of them). */
  workspaceRef?: string;
  mimeType: string;
  size: number;
  data: Buffer;
  /** Do the WHOLE bytes decode as UTF-8? Settled once by the provider on write (see
   *  utils/app-content-type.ts), so a byte-range or HEAD response can name the charset without
   *  loading the file to find out. `undefined` means a file stored before the verdict existed, and
   *  those paths read the bytes as they always did. Only recorded for types where it changes the
   *  served Content-Type; a PNG carries no verdict because a charset on a PNG means nothing. */
  utf8Verified?: boolean;
  tags?: string[];
  createdAt: string;
  federate?: boolean;
  /** The AI-provenance record about these bytes (TARGET-058). A public file makes its record
   *  publicly resolvable, as a public memory row does. A new write under the same key carries its
   *  own id or none: new bytes are a new statement. */
  aiProvenanceId?: string;
  /** The stable id of the app whose grant wrote these bytes (`app_<uuidv7>`), as MemoryRecord.writtenByApp.
   *  A new write under the same key carries its own mark or none. */
  writtenByApp?: string;
  /** Where the bytes are when they are not in the row: `<storeId>|<objectKey>` (storage/blob/blob-types.ts).
   *  Absent for a file whose bytes the database holds. Set by the file-store wrapper, never by a route. */
  blobRef?: string;
  /** On a write only: the store its writer named (`own:<name>`, `node:<name>`), already checked by
   *  services/stored-files/write.ts. The file-store wrapper takes it off before the row is written. */
  storeChoice?: string;
  /** On a read only: the row's version, a random token every write of the row replaces. Absent for a
   *  row nothing has written since the column was added. A caller's value is never stored. */
  rowVersion?: string;
}

/** The conditional write that moves a file's bytes (FileRepository.moveStorageFileBytes): where the
 *  bytes go, and the row the move read, which must still be the row's state for the write to land. */
export interface StorageFileBytesMove {
  /** The row as the move read it. `rowVersion` absent compares as a row with no version yet. */
  expect: { rowVersion?: string; blobRef?: string };
  /** The new object reference; absent puts the bytes in the row. */
  blobRef?: string;
  /** The bytes the row holds: the file's bytes when `blobRef` is absent, else empty. */
  data: Buffer;
  size: number;
  utf8Verified?: boolean;
  /** New content rather than the same bytes moved: the same conditional write also replaces what the
   *  bytes are (their type, the provenance statement about them, which an absent id clears, the tags and
   *  the creation time), as a re-upload under the key would. Absent: those columns stay as they are. */
  content?: { mimeType: string; aiProvenanceId?: string; writtenByApp?: string; tags: string[]; createdAt: string };
}

export interface ChunkedUploadRecord {
  uploadId: string;
  ownerGaii: string;
  key: string;
  mimeType: string;
  visibility: StoredVisibility;
  /** The group a 'group' file is for, and the "<organismId>/<workspaceId>" refs a 'workspace' file is for. */
  groupId?: string;
  workspaceRef?: string;
  /** The store the bytes are kept in, named at init and checked there with the writer's rights. */
  storeChoice?: string;
  /** Whether the writer who named the store was an operator at init; complete asks the choice again with it. */
  storeByOperator?: boolean;
  chunkSize: number;
  totalChunks?: number;
  receivedChunks: Map<number, Buffer>;
  createdAt: string;
  expiresAt: string;   // 6 hours after creation
}

export interface BoardSubscriptionRecord {
  id: string;
  boardId: string;
  gaii: string;
  callbackUrl?: string;
  filters?: { categories?: string[]; tags?: string[] };
  createdAt: string;
  /** The app grant that made it; absent when the person or an agent did. The subscription ends with the grant. */
  appGrantId?: string;
  /** Calls in a row the callback address did not take; at the limit the node stops calling it. */
  failureCount?: number;
}

export interface FlagRecord {
  id: string;
  targetType: typeof FLAG_TARGET_TYPES[number];
  targetId: string;
  flaggedBy: string;
  reason: typeof FLAG_REASONS[number];
  description?: string;
  status: 'active' | 'dismissed' | 'actioned';
  reviewedBy?: string;
  reviewedAt?: string;
  /** Why the moderator decided so, in their words. The content's owner reads it. */
  reviewNote?: string;
  /** In which role it was decided: for the node (an operator or a moderator), or as an admin of the content's organism. */
  reviewedAs?: 'node' | 'organism';
  /** Whose content it was when the flag was made. Only the review reads it: a reporter is never told. */
  contentOwner?: string;
  /**
   * Could the reporter read the target when they reported it? Absent: nobody asked, as on an older flag. Only
   * the review reads it (services/content-review/decide.ts): a reporter is never told.
   */
  reporterCouldRead?: boolean;
  createdAt: string;
}

export interface FlagSummary {
  targetType: string;
  targetId: string;
  totalFlags: number;
  byReason: Record<string, number>;
  latestFlag: string;
  hidden?: boolean;  // Phase 2.4 — auto-hide when flag count >= threshold
}


// Phase 2.4 — Appeals (Advanced Moderation)
export interface AppealRecord {
  id: string;
  flagId: string;
  appealedBy: string;       // Content owner's GAII/GHII
  reason: string;
  status: 'pending' | 'upheld' | 'overturned';
  reviewedBy?: string;
  reviewNote?: string;
  createdAt: string;
  reviewedAt?: string;
}
