/**
 * @file src/storage/repositories/node.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage-backend-agnostic interface for node-level state: node keypair, maintenance
 *   mode, push subscriptions, trusted issuers, verification nonces, realtime rooms, site change log,
 *   extensions, and cortex extensions/lib files. Implemented per backend.
 *
 * @structure
 *   - NodeRepository: node key + maintenance getters/setters
 *   - push CRUD, trusted-issuer create/list, verification-nonce CRUD; realtime room + site-change-log ops
 *   - extension and cortex-extension/lib-file CRUD
 *
 * @version-history
 *   2026-12-22 — markPushSubscriptionFailed and releasePushEndpoint; deletePushSubscriptionsForApp takes
 *     an owner (security review portion 32, F-bdb03560f2, F-37dd88f612, F-4b7742f766).
 *   2026-12-21 — listExtensions and listCortexExtensions take `nameEndsWith`, so finding the account
 *     that keeps a short name reads the matching rows and not every record of the kind (security
 *     review portion 29, F-d5728f246f).
 *   2026-12-16 — listExtensions takes `installedBy`, so an agent's activity reads its own extensions
 *     and not every extension on the node (security review portion 20, F-c3e102841a).
 *   v1.8.0 — 2026-12-14 — updateExtensionIf: a conditional extension write on the version, actions and
 *     config a check was made on (F-a25c412b6e).
 *   v1.7.0 — 2026-11-19 — deletePushSubscriptionsForApp: an app delete removes the devices that
 *     subscribed from its origin in one statement instead of reading every subscription.
 *   v1.6.0 — 2026-11-19 — pseudonymiseSiteChangeLog: an erased account's lines name the erasure's
 *     pseudonym (storage/erased-logs.ts).
 *   v1.5.0 — 2026-10-09 — getNodeKey reports `sealed` and throws when a sealed row does not open
 *     (secrets audit 2026-10-09, S4a).
 *   v1.4.0 — 2026-10-09 — deleteVerificationNonce answers whether this call removed the row, so a
 *     single-use nonce has one consumer under concurrent requests.
 *   v1.3.0 — 2026-09-09 — Generic escrow holds (create/get/list/release/refund), getTrustedIssuer,
 *     getTrustedIssuerByUrl, deleteTrustedIssuer and listRealtimeRooms deleted: no caller.
 *   v1.2.0 — 2026-08-17 — `lean` option on listExtensions (no scriptContent) and
 *     listCortexExtensions (no manifest / seed-data entries) for metadata-only readers.
 *   v1.1.0 — 2026-08-11 — Push subscriptions are per DEVICE (audit H-8): listPushSubscriptionsByOwner
 *     added, deletePushSubscription takes an optional endpoint.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type {
  MaintenanceState,
  PushSubscriptionRecord,
  TrustedIssuerRecord,
  VerificationNonceRecord,
  RealtimeRoomRecord,
  SiteChangeLogEntry,
  ExtensionRecord,
  CortexExtensionRecord,
} from '../interface.js';

export interface NodeRepository {
  /** Stores the private key sealed when the node has a secret for it (storage/node-key-at-rest.ts). */
  setNodeKey(publicKey: string, privateKey: string): Promise<void>;
  /**
   * The keypair with the private key opened. `sealed` says whether the row is stored encrypted. Throws
   * NodeKeyLockedError when the row is sealed and this process cannot open it; never answers null for
   * a row that exists, because the answer to null is a new identity.
   */
  getNodeKey(): Promise<{ publicKey: string; privateKey: string; sealed?: boolean } | null>;
  getMaintenanceMode(): Promise<MaintenanceState>;
  setMaintenanceMode(state: MaintenanceState): Promise<MaintenanceState>;
  /**
   * Register one DEVICE. The identity of a push subscription is (ownerName, endpoint), so a second
   * browser arrives BESIDE the first instead of replacing it; the same endpoint twice refreshes its
   * keys and lastUsedAt. Keyed on ownerName alone until 2026-08-11, which meant whoever subscribed
   * last owned the person's whole notification stream (audit H-8).
   */
  createPushSubscription(record: PushSubscriptionRecord): Promise<PushSubscriptionRecord>;
  /**
   * This device ACCEPTED a notification, at `at`.
   *
   * Its own door rather than a field on the upsert above, because registering and receiving are
   * different events and writing both through one call is what made `lastUsedAt` mean either
   * (migration 0074). A row that is gone by the time this runs is not an error: the send that
   * succeeded is what matters, and the endpoint may have been pruned in between.
   */
  markPushSubscriptionDelivered(ownerName: string, endpoint: string, at: string): Promise<void>;
  /**
   * One more send in a row that this device's push service did not accept. Answers the count it makes
   * and when the first of them failed (0 and null when the row is gone). A delivery and a new
   * registration start both over.
   */
  markPushSubscriptionFailed(ownerName: string, endpoint: string, at: string): Promise<{ failures: number; since: string | null }>;
  /**
   * One browser registration belongs to one account at a time: remove the rows other accounts hold for
   * this endpoint with this public key. The key is part of the test because only the browser that made
   * the registration has both. Answers how many rows it removed.
   */
  releasePushEndpoint(endpoint: string, p256dh: string, keepOwner: string): Promise<number>;
  /** ONE of the owner's devices, the most recently used. Use listPushSubscriptionsByOwner to reach them all. */
  getPushSubscription(ownerName: string): Promise<PushSubscriptionRecord | null>;
  /** Every device this owner has registered, oldest first. This is what a notification fans out to. */
  listPushSubscriptionsByOwner(ownerName: string): Promise<PushSubscriptionRecord[]>;
  /** With `endpoint`, unregister that one device; without it, every device of the owner. */
  deletePushSubscription(ownerName: string, endpoint?: string): Promise<boolean>;
  /**
   * Unregister every device, of any owner, that subscribed from the app `appId` ("owner/filename"),
   * or with `ownerName` only that person's devices of the app.
   * The owner part compares without case, the filename with case, as equalAppId
   * (services/app-record/record-keys.ts) does. Answers how many rows it removed.
   */
  deletePushSubscriptionsForApp(appId: string, ownerName?: string): Promise<number>;
  listPushSubscriptions(): Promise<PushSubscriptionRecord[]>;
  createTrustedIssuer(record: TrustedIssuerRecord): Promise<TrustedIssuerRecord>;
  listTrustedIssuers(opts?: { type?: string }): Promise<TrustedIssuerRecord[]>;
  createVerificationNonce(record: VerificationNonceRecord): Promise<VerificationNonceRecord>;
  getVerificationNonce(state: string): Promise<VerificationNonceRecord | null>;
  /** True when this call removed the row: the one caller that gets true has consumed the nonce. */
  deleteVerificationNonce(state: string): Promise<boolean>;
  cleanExpiredNonces(): Promise<number>;
  createRealtimeRoom(room: RealtimeRoomRecord): Promise<RealtimeRoomRecord>;
  getRealtimeRoom(id: string): Promise<RealtimeRoomRecord | null>;
  updateRealtimeRoom(id: string, updates: Partial<RealtimeRoomRecord>): Promise<RealtimeRoomRecord | null>;
  deleteRealtimeRoom(id: string): Promise<boolean>;
  addSiteChangeLog(entry: SiteChangeLogEntry): Promise<SiteChangeLogEntry>;
  listSiteChangeLog(limit: number, cursor?: string): Promise<SiteChangeLogEntry[]>;
  /**
   * An account erasure: every line whose `changedBy` is one of `identities` names `pseudonym`
   * instead, and so do the summary forms that name the account `name` (storage/erased-logs.ts).
   * Returns the lines changed.
   */
  pseudonymiseSiteChangeLog(name: string, identities: string[], pseudonym: string): Promise<number>;
  createExtension(record: ExtensionRecord): Promise<ExtensionRecord>;
  getExtension(name: string): Promise<ExtensionRecord | null>;
  /**
   * `lean: true` returns every action with `scriptContent: ''` — for callers that read schemas and
   * metadata but never execute (the capability aggregator loaded every extension's full source on
   * each cron run; measured as part of a +203 MB/run native churn on production, 2026-08-17).
   * Postgres strips it IN SQL so the bytes never leave the database.
   * `installedBy` keeps the extensions that principal installed (an agent's activity reads its own).
   * `nameEndsWith` keeps the names that end with that literal text, with regard to case, filtered in
   * SQL (`/<short>` finds the accounts that keep a short name under their own,
   * services/component-address/address.ts; storage/key-prefix.ts likeShape and globShape).
   */
  listExtensions(opts?: { status?: string; lean?: boolean; installedBy?: string; nameEndsWith?: string }): Promise<ExtensionRecord[]>;
  updateExtension(name: string, updates: Partial<ExtensionRecord>): Promise<ExtensionRecord | null>;
  /**
   * updateExtension, written only while the row's version, actions and config are still the
   * `expected` ones (the record a check was made on, as getExtension read it). The written record, or
   * null when there is no such row or it moved: a write that would land on other code or another config
   * than the one checked lands nowhere (operator-approved appliers, F-a25c412b6e).
   */
  updateExtensionIf(name: string, expected: Pick<ExtensionRecord, 'version' | 'actions' | 'config'>, updates: Partial<ExtensionRecord>): Promise<ExtensionRecord | null>;
  deleteExtension(name: string): Promise<boolean>;
  createCortexExtension(record: CortexExtensionRecord): Promise<CortexExtensionRecord>;
  getCortexExtension(name: string): Promise<CortexExtensionRecord | null>;
  /**
   * `lean: true` returns `manifest: ''` and every seed-data component with `entries: []` — the two
   * payloads a metadata reader (the capability aggregator) never touches. Lib exports, api_surface
   * and prompt content are kept. Postgres strips both IN SQL. `nameEndsWith` as for listExtensions.
   */
  listCortexExtensions(opts?: { status?: string; namespace?: string; visibility?: string; installedBy?: string; lean?: boolean; nameEndsWith?: string }): Promise<CortexExtensionRecord[]>;
  updateCortexExtension(name: string, updates: Partial<CortexExtensionRecord>): Promise<CortexExtensionRecord | null>;
  deleteCortexExtension(name: string): Promise<boolean>;
  setCortexLibFile(extName: string, libName: string, content: string): Promise<void>;
  getCortexLibFile(extName: string, libName: string): Promise<string | null>;
  deleteCortexLibFile(extName: string, libName: string): Promise<boolean>;
}
