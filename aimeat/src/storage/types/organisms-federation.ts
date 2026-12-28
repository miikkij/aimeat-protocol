/**
 * @file src/storage/types/organisms-federation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Organism, federation/peering, notification, extension, scheduler, cortex, and knowledge record types. Extracted from src/storage/interface.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — OrganismMembershipRecord.addedDirectly (migration 0208; security review portion 85, D-1).
 *   2026-12-28 — CortexActivationArtifacts.partsWrittenAt (inside the stored JSON, no migration).
 *   2026-12-25 — CortexExtensionRecord.partsFollowVisibility and CortexActivationArtifacts.partsHolders
 *     (migration 0190; services/cortex/parts.ts).
 *   2026-12-25 — ExtensionRecord.nameSince and CortexExtensionRecord.nameSince (migration 0189).
 *   2026-12-25 — PendingApprovalRecord moved to types/approvals.ts (pure extraction at the 800-line
 *     limit); storage/interface.ts re-exports both modules.
 *   2026-12-24 — PushSubscriptionRecord.sessionId (migration 0185; security review, item 32.1).
 *   2026-12-24 — The tier `home` of a person's home computer.
 *   2026-12-22 — PushSubscriptionRecord.failureCount and registeredBy (migration 0171; security review
 *     portion 32, F-bdb03560f2, F-4b7742f766).
 *   2026-12-23 — PeeringRequestRecord.status takes `lapsed` (services/peer/origin.ts revokePeerApprovals).
 *   2026-12-23 — FederationPeerRecord.depeerGraceEnd and reachedPublicAt (migration 0180).
 *   2026-12-17 — An action's commercial block may hold `trial`: free calls of a money-priced action per caller, under a
 *     daily ceiling for all callers (federation phase A.6).
 *   2026-12-13 — OperatorReviewRecord.subjectGaii: the namespace of the package copy a review was made on
 *     (migration 0164; security review 2026-12-13, F-cb6e888508).
 *   2026-12-12 — ScheduledJobRecord.type and ExecutionLogEntry.type take `function` (AI functions phase 2).
 *   2026-11-29 — OrganismRecord.joinApps: the apps that may bring their signed-in person into the
 *     organism (migration 0139; services/organism/operations/app-join.ts).
 *   2026-11-21 — An extension action's `decision: 'person'` (services/extension/internal/person-decision.ts).
 *   2026-11-13 — A comment names services/cortex/activation.ts, where the cortex activation moved
 *     (structure programme 2026-11, unit 4).
 *   v1.17.0 — 2026-11-12 — OrganismRecord.accessRequests ('on' | 'off', unset reads 'on') and
 *     JoinRequestRecord.via (JoinRequestVia): the app or page a join request was asked from
 *     (migration 0129; services/organism-join-requests/requests.ts).
 *   v1.16.0 — 2026-11-01 — An extension action's `commercial` takes `deliversData`, the provider's
 *     statement that its EXCHANGE listing delivers data (plan doc-mvwxcas3dom3, D5.5).
 *   v1.15.0 — 2026-11-01 — ScheduledJobRecord and ExecutionLogEntry take the type 'dataproduct': one data
 *     product build per fire, input { name } (services/dataproduct/; plan doc-mvwxcas3dom3, D9.5).
 *   v1.14.1 — 2026-10-23 — PeeringRequestRecord.status takes `revoked` (services/peer-origin.ts
 *     revokePeerApprovals; secaudit2026oct22).
 *   v1.14.0 — 2026-10-20 — The Knowledge System types move to types/knowledge.ts (pure extraction at
 *     the 800-line limit). Their own history up to today stays in the lines below.
 *   v1.13.0 — 2026-10-20 — ExtensionRecord.unattendedReadAuthority: the owner's per-extension choice
 *     of whose reach an unattended file read is judged against, absent meaning the owner's own
 *     (Jouni, 2026-10-20, on secaudit 2026-10 extension-system-run:files-read-as-owner-ghii).
 *   v1.12.0 — 2026-10-17 — KnowledgeSharing.audience and the entry visibilities 'members' and
 *     'organism:<id>' (plan doc-mvcn6c7e4e5q, V3.6; services/knowledge-audience.ts).
 *   v1.11.0 — 2026-10-13 — KnowledgeSharing.toll_morsels; morsel_price is its optional deprecated name
 *     (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 *   v1.10.0 — 2026-10-11 — Comments only: an extension action's tollMorsels is pacing (burn share plus
 *     provider credit), commercial.payMorsels and KnowledgeSharing.morsel_price are deprecated morsel
 *     prices read as pacing (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa).
 *   v1.12.0 — 2026-12-03 — FederationPeerRecord and GenesisPeerRecord pqPublicKey and pqPinnedAt: the
 *     peer's pinned ML-DSA-65 key (migration 0141; wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 *   v1.9.0 — 2026-10-10 — FederationPeerRecord.deliveryProofAt and GenesisPeerRecord.deliveryProofAt:
 *     the first verified delivery proof pins the peer to sending one (migration 0100; secaudit 2026-10-10 I21).
 *   v1.8.0 — 2026-10-09 — ExtensionRecord.limits.fetchMaxBytes: the manifest's `limits.fetch_max_mb`,
 *     optional, inside the JSON `limits` column both providers already store.
 *   v1.7.0 — 2026-09-29 — ScheduledJobRecord and ExecutionLogEntry types take 'refinery': one batch
 *     of the owner's mail refinery on each fire.
 *   v1.6.0 — 2026-09-26 — CortexActivationArtifacts.actionProvider: the identity an activation
 *     published the cortex's actions under, so tearing them down deletes them there (secaudit 2026-09,
 *     R3 7c). Optional; a record stored without it keeps working.
 *   v1.5.0 — 2026-09-25 — FederationPeerRecord: the peer's own relay-claim setting, and when it last
 *     relayed with a verified claim and without one.
 *   v1.4.0 — 2026-09-03 — `allowRouting` on the peer record says which way it points: this node
 *     forwards TO the peer; it does not decide what the peer may send here.
 *   v1.3.0 — 2026-08-29 — OrganismRecord.type is a string: the owner's own word, with five presets the
 *     settings translate; it was a five-value union.
 *   v1.2.0 — 2026-08-01 — KnowledgeSynthesisLevel now aliases AiProvenanceLevel rather than
 *     re-spelling the four strings (TARGET-058: one definition of the vocabulary).
 *   v1.1.0 — 2026-07-25 — Extension action commercial gains `provenance` + `odps` (ODPS v4.0 adoption,
 *     TARGET-045 §4): the source of a projected EXCHANGE listing carries its own descriptor data.
 *   v1.0.0 — 2026-07-13 — Extracted from src/storage/interface.ts (max-file-lines)
 */
import type { Provenance, OdpsExtras } from '../../models/odps-schemas.js';
// MemoryLinkRecord below names the same relation vocabulary a knowledge link uses, and the two must
// not drift into two spellings. It stayed here and the vocabulary moved, so it reads it from there.
import type { KnowledgeLinkRelation } from './knowledge.js';

export interface PeeringRequestRecord {
  id: string;
  fromNodeUrl: string;
  fromNodeId?: string;
  toNodeId?: string;
  targetUrl?: string;
  publicKey?: string;
  message?: string;
  /** `revoked`: the approval of a peer an operator removed (services/peer/origin.ts revokePeerApprovals);
   *  a key exchange no longer admits on it. `lapsed`: the same when this node's own cleanup removed the peer. */
  status: 'pending' | 'approved' | 'rejected' | 'auto_approved' | 'revoked' | 'lapsed';
  /** The tier this request was APPROVED at. Absent → 'member', which is what every request meant
   *  before the ladder had a floor. Load-bearing: de-peering does not delete the request, and the
   *  key-exchange auto-add reads it, so without this a de-peered contact link comes back as a
   *  member on the next key exchange. */
  tier?: 'genesis' | 'member' | 'visiting' | 'home' | 'contact';
  createdAt: string;
  updatedAt: string;
}

// Phase 2.2 — Organisms (groups/communities)
export interface OrganismRecord {
  id: string;
  name: string;
  description: string;
  /** What kind of group this is, in the owner's own words (1 to 40 characters). Five presets are
   *  offered in the settings and translated on screen (community, team, club, cooperative,
   *  project); any other word is kept as written (2026-08-29, free-text types). */
  type: string;
  location?: {
    city?: string;
    area?: string;
    country?: string;
    geo?: [number, number];
  };
  interests: string[];
  /**
   * @deprecated since 2026-08-15, removed in v5.0 — read `owners` through
   * services/organism/ownership.ts:organismOwners() and test membership with isOrganismOwner().
   *
   * It carried two different facts in one column: WHO MADE THIS, which is history and cannot change,
   * and WHO HOLDS IT, which is a role and should never have been singular. A handover wrote both, so
   * transferring authority also rewrote the past — this node's own development organism spent a month
   * claiming it was created by an account that joined five weeks after it existed.
   *
   * It stays as a MIRROR of `owners[0]`, maintained only by services/organism/ownership.ts, so
   * federation payloads, exports and clients built against v4 keep reading a field that is still
   * true. Nothing should compare against it.
   */
  creatorGhii: string;
  /** Who made this organism. Immutable: a handover never rewrites it. */
  createdBy: string;
  /**
   * Who holds this organism, in the order they were added. Never empty — the last owner cannot be
   * removed, only replaced. Every owner has the same authority; `owners[0]` is merely the one
   * `creatorGhii` mirrors for older readers.
   */
  owners: string[];
  admins: string[];
  members: string[];
  agentGaiis: string[];
  boardId: string;
  joinPolicy: 'open' | 'approval_required' | 'invite_only';
  maxMembers: number;
  visibility: 'public' | 'listed' | 'private';
  /** Who may see the member ROSTER (the members[]/agentGaiis fields + the /members listing):
   *  'public' = anyone incl. anonymous (deliberate opt-in), 'authenticated' = any signed-in caller
   *  (the DEFAULT when unset — anonymous internet never sees rosters), 'members' = active members,
   *  'admins' = creator/admins only. Creator + admins stay visible regardless (accountability),
   *  and operators/admins always see the full roster. Presentation-layer privacy: content
   *  ATTRIBUTION (comments, versions, activity) is a separate concern and unaffected. */
  memberVisibility?: 'public' | 'authenticated' | 'members' | 'admins';
  /** Which of its members' agents this organism admits. 'all' (the default when unset): every
   *  member's agents act with their owner's rights. 'listed': only the agents on `agentGaiis` do, and
   *  any other agent is treated as a non-member (services/place/agent-access.ts). */
  agentAccess?: 'all' | 'listed';
  /** Whether a person refused by an app or a page opened to this organism's members may ask for
   *  access from the refusal page. 'on' (the default when unset): the request is filed as a join
   *  request the owners and admins decide. 'off': nothing can be asked, and the refusal page offers
   *  nothing (services/organism-join-requests/requests.ts). Separate from `joinPolicy`, which governs joining
   *  by the organism's own id. */
  accessRequests?: 'on' | 'off';
  /** The apps that may bring their signed-in person into this organism, each "owner/filename" as the
   *  node knows the app. The organism's half of a two-hand rule: the person's half is the app's grant
   *  holding organism:join, and only both together let an app join or remove its person (POST
   *  /v1/organisms/:id/join and /leave, services/organism/operations/app-join.ts). Unset or empty: no app may.
   *  The organism's joinPolicy still decides what a join does. Set by the owners and admins. */
  joinApps?: string[];
  moderationConfig: {
    flagsEnabled: boolean;
    autoHideThreshold: number;
    appealsEnabled: boolean;
  };
  memoryNamespace: string;
  semantic?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  /** Archive flag (organism archive feature). When true the organism is read-only and its content is
   *  excluded from AI-facing materials by default; its workspaces/records are cascade-archived. */
  archived?: boolean;
  /** ISO timestamp the organism was archived. */
  archivedAt?: string;
  /** Identity (GHII/GAII) that archived the organism. */
  archivedBy?: string;
}

export interface OrganismMembershipRecord {
  id: string;
  organismId: string;
  ghii: string;
  role: 'creator' | 'admin' | 'member';
  /**
   * - `active`  : a full member
   * - `pending` : legacy/reserved (join requests are tracked separately as JoinRequestRecord)
   * - `invited` : creator/admin invited this owner; awaiting their accept/decline (invite_only flow)
   * - `banned`  : removed-and-blocked; cannot re-join or be re-invited until the ban is lifted
   */
  status: 'active' | 'pending' | 'invited' | 'banned';
  joinedAt: string;
  invitedBy?: string;
  /** True when `invitedBy` made this membership by a direct add, so the person was not asked. Absent on
   *  every other membership and on one from before migration 0208. */
  addedDirectly?: boolean;
  /** Workspace grants selected at invite time (status `invited` only). Applied via
   *  `applyInvitationWorkspaceGrants` when the invitee accepts, then cleared. */
  invitedWorkspaces?: InvitedWorkspaceGrant[];
}

/** A per-workspace role chosen at invite/direct-add time (same shape as the email-invite grants). */
export interface InvitedWorkspaceGrant {
  ws: string;
  role: 'viewer' | 'contributor';
}

/**
 * What a join request was made from, when it was not made by the organism's own id: an app, a welcome
 * page or a company front page opened to the organism's members, whose refusal page the person asked
 * from. `ref` addresses it (`<owner>/<filename>`, the welcome page's account name, the company id)
 * and `label` is its name when the request was made, which the approver reads.
 */
export interface JoinRequestVia {
  kind: 'app' | 'portfolio' | 'company';
  ref: string;
  label: string;
}

export interface JoinRequestRecord {
  id: string;
  organismId: string;
  ghii: string;
  message?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedBy?: string;
  createdAt: string;
  reviewedAt?: string;
  /** Present on an access request (services/organism-join-requests/requests.ts requestAccess). */
  via?: JoinRequestVia;
}

// Phase 3.1 — Push Subscriptions (PWA)
export interface PushSubscriptionRecord {
  ownerName: string;
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  /** When this device registered. Kept across a re-subscribe by the upsert. */
  createdAt: string;
  /**
   * When this device last ACCEPTED a notification, and null when it never has.
   *
   * Delivery only. Until 2026-09-15 subscribing wrote it too, so a fresh timestamp meant "registered
   * just now" or "received something just now" with no way to tell which, and a peer operator read
   * one as proof that Apple had taken a message it had in fact refused. `createdAt` is the
   * registration time and this is the delivery time; nothing writes both.
   */
  lastUsedAt: string | null;
  /**
   * The app whose OWN ORIGIN this device subscribed from ("owner/filename.html"), and null for the
   * node's own pages.
   *
   * A push subscription belongs to an origin, not to a site: a person who installs an app from its
   * own subdomain and allows notifications there has registered a second, separate endpoint, and a
   * notification sent to it arrives wearing that app's name and icon rather than this node's. That
   * is the whole reason the field exists, and on iOS it is the only way an app's notification wears
   * its own face, because Safari ignores the icon in the payload.
   *
   * Taken from the app-grant token server-side, never from the request: a caller naming its own app
   * could otherwise put its device in another app's stream.
   */
  appId?: string | null;
  /** Sends in a row the push service did not accept; from AIMEAT_PUSH_MAX_FAILURES on, a device that has failed long enough is removed. */
  failureCount?: number;
  /** When the first of those sends failed; null when the last one was accepted. */
  failingSince?: string | null;
  /**
   * The agent (GAII) or outside app (GEAI) that registered this device, null for one a person's own
   * session or a hosted app registered. Taken from the token. The device receives only while that
   * principal exists and may manage push.
   */
  registeredBy?: string | null;
  /**
   * When the credential that registered it was issued, beside `registeredBy`. The device ends with that
   * credential (services/agent/credential-cut.ts), and an agent made later under the same name does not
   * get it.
   */
  registeredCredentialIssuedAt?: string | null;
  /**
   * The person's own sign-in this device was registered with, null for one an app, an agent or an
   * outside app registered and for a row from before 2026-12-24. Taken from the token. Signing out of
   * that sign-in ends the device; its expiry does not (services/notifications/sign-out-devices.ts).
   */
  sessionId?: string | null;
}

// Phase 3.2 — Notification Templates (editable, per-locale)
export interface NotificationTemplateRecord {
  id: string;              // "web_push_mailbox", "email_mailbox"
  locale: string;          // "en", "fi"
  fields: {
    title?: string;        // web push title (null for email)
    body: string;          // web push body or email body
    subject?: string;      // email subject (null for web push)
  };
  placeholders: string[];  // informational: ["{count}", "{type}", "{nodeId}", "{age}"]
  updatedAt: string;
  updatedBy: string;       // operator owner name
}

// Phase 3.4 — Genesis Peering (Cross-Federation)
export interface GenesisPeerRecord {
  id: string;
  genesisNodeId: string;
  genesisUrl: string;
  publicKey: string;
  status: 'pending' | 'active' | 'suspended';
  lastSyncAt: string;
  catalogueHash: string;
  createdAt: string;
  updatedAt: string;
  /** When this genesis peer first sent a catalogue ingest with a delivery proof this node verified;
   *  from then on one without the proof is refused (as FederationPeerRecord.deliveryProofAt). */
  deliveryProofAt?: string | null;
  /** The genesis peer's pinned ML-DSA-65 key and when it was pinned, as FederationPeerRecord.pqPublicKey.
   *  An update that changes `publicKey` drops both. */
  pqPublicKey?: string | null;
  pqPinnedAt?: string | null;
}

// Federation Peers — persisted active peer connections
export interface FederationPeerRecord {
  nodeId: string;
  url: string;
  publicKey: string;
  status: string;
  addedAt: string;
  lastSeen: string;
  shareCatalogue: boolean;
  replicateMemory: boolean;
  /** THE ONE FLAG THAT POINTS OUTWARD. Its neighbours all ask "may this peer do X here"; this one
   *  says this node may forward traffic TO this peer, as a destination or as a relay hop. It does
   *  not stop the peer from sending here, which that peer decides on its own side. */
  allowRouting: boolean;
  /** May this peer deliver direct messages, read receipts and attachment grants here?
   *  Legacy rows default TRUE: every peer that exists today keeps messaging exactly as it does. */
  allowMessaging: boolean;
  /** May this peer's operator announce to EVERY human on this node at once? Legacy rows TRUE. */
  allowBroadcast: boolean;
  /** May this peer move morsels onto this node's ledger? Legacy rows TRUE. */
  allowSettlement: boolean;
  peerMode: 'federation' | 'private';
  allowFederatedAuth: boolean;
  federationAuthScopes: string[];
  /** Trust tier. Absent (legacy rows) → 'member'. `contact` is the floor: messages only. */
  tier?: 'genesis' | 'member' | 'visiting' | 'home' | 'contact';
  /** Does this node's `support@operators` resolve to THIS peer? At most one active peer may carry
   *  it. Not a TierFlag, so promoting the link does not lose the routing. Legacy rows FALSE. */
  supportUpstream?: boolean;
  /** Availability label from heartbeat uptime (Phase B): 'temporary' | 'permanent' | 'unknown'. */
  availability?: 'temporary' | 'permanent' | 'unknown' | null;
  /** Optional expiry for time-limited visiting peers (Phase B). */
  expiresAt?: string | null;
  /** Lifetime successful heartbeats (Phase B uptime). */
  heartbeatOk?: number;
  /** Lifetime attempted heartbeats (Phase B uptime). */
  heartbeatTotal?: number;
  /** JSON ring of daily heartbeat buckets `{ days: [{ d, ok, total }] }` over the availability window. */
  availabilityWindow?: string | null;
  /** Computed availability % over the window (denormalized for cheap reads). */
  availabilityPct?: number | null;
  /** Peer's AIMEAT software version (from heartbeat). */
  softwareVersion?: string | null;
  /** Hash of the peer's node-card, for federation-book change detection. */
  nodeCardHash?: string | null;
  /** When this peer first presented a VALID signed relay claim. Set by the receiving gate, never
   *  by the peer: it is written from a claim this node verified against the key it pinned. Once
   *  set, an unclaimed relay from that peer is refused even while the node is still on the
   *  permissive setting, which is what stops an updated peer downgrading itself back out of the
   *  gate. Legacy rows and peers that have never relayed are null. */
  relayClaimAt?: string | null;
  /** This peer's own answer to `federation.relay_claim`, set by the operator; null follows the
   *  node's. `optional` keeps an unclaimed relay naming this peer admitted after the node's default
   *  turns `required` (3.20.0), and goes with the node-wide `optional` in 4.0.0. */
  relayClaim?: 'optional' | 'required' | null;
  /** When a relayed request from this peer last arrived with a claim this node verified. Written
   *  at most every ten minutes (services/federation/relay-claim-policy.ts). */
  lastClaimedRelayAt?: string | null;
  /** When a relayed request last arrived WITHOUT a claim, naming this peer. That name is typed by
   *  the sender, so this says a peer has not updated rather than proving it. At most every ten
   *  minutes, like the one above. */
  lastUnclaimedRelayAt?: string | null;
  /** When this peer first sent a replicate, catalogue sync or read receipt with a delivery proof
   *  this node verified (services/signed-node-request.ts deliveryRefusal). Once set, a delivery
   *  without the proof is refused from that peer whatever `federation.audience_required` says, so a
   *  captured message cannot be replayed with the proof stripped. A save never clears it: both
   *  providers keep the stored value when the record carries none (secaudit 2026-10-10 I21). */
  deliveryProofAt?: string | null;
  /** The peer's ML-DSA-65 public key (base64 of 1952 bytes), pinned from the first post-quantum
   *  request signature this node verified from it (auth/pq-request.ts). Once set, a request from the
   *  peer without a valid ML-DSA-65 signature is refused (decision of 2026-12-03, "Once a peer has
   *  published an ML-DSA key, an Ed25519-only message from it is refused"). A save that carries
   *  none keeps the stored key while `publicKey` is unchanged; a new Ed25519 key drops it, because
   *  the ML-DSA key is derived from the same seed and changes with it. */
  pqPublicKey?: string | null;
  /** When pqPublicKey was pinned. */
  pqPinnedAt?: string | null;
  /** When the grace of a peer the operator is removing ends (status `depeering`), else null. */
  depeerGraceEnd?: string | null;
  /** When this node first reached the peer at a public address; from then on a private address behind
   *  the same name is refused (utils/peer-fetch.ts). The operator's new `url` clears it. */
  reachedPublicAt?: string | null;
}

// Phase B.1 — Replication Queue (federation data sync)
export interface ReplicationQueueEntry {
  id: string;
  type: 'catalogue_sync' | 'memory_replicate' | 'trust_advisory';
  targetPeers: string[];    // peer IDs to send to
  payload: unknown;          // serialized sync payload
  createdAt: string;         // ISO timestamp
  attempts: number;
  lastAttemptAt: string | null;
  status: 'pending' | 'sent' | 'failed';
}

// Phase 3.4 — Organism Reputation
export interface OrganismReputationRecord {
  organismId: string;
  score: number;
  breakdown: {
    memberScore: number;
    activityScore: number;
    trustScore: number;
    ageScore: number;
    flagScore: number;
  };
  calculatedAt: string;
}

// Realtime P2P rooms
export interface RealtimeRoomRecord {
  id: string;
  appType: string;
  name: string;
  createdBy: string;
  maxPeers: number;
  isPublic: boolean;
  tags: string[];
  peerCount: number;
  createdAt: string;
  lastActivityAt: string;
}

// ── Node Extensions (Sandboxed) ────────────────────────────────────

export interface ExtensionRecord {
  name: string;                        // Unique name: "marketplace-behaviors"
  version: string;
  description: string;
  author: string;
  status: 'inactive' | 'active';
  requiredApis: string[];              // ['wallet', 'memory', 'consent', 'trust']
  actions: Array<{
    id: string;
    method: string;
    path: string;
    inputSchema: Record<string, unknown>;
    outputSchema: Record<string, unknown>;
    scriptContent: string;
    /**
     * The PACING amount in morsels per non-owner call, never a price (ruling
     * decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa, 2026-10-11). The caller's owner
     * is debited it; the burn rate's share burns and the rest goes to the provider's owner
     * (metered-settlement.ts chargePacing). Independent of `commercial`; sits on top of any money
     * price. Absent = the node default (config.pacingTollDefault); 0 = no pacing. (Design: notes
     * doc-r6tyr3o, M1.)
     */
    tollMorsels?: number;
    /**
     * The action also answers a caller without an account (Comicland v3 A-7): a visitor's run reads
     * the extension's memory and may fetch, and its writes are refused. Never with a price or a
     * pacing toll, which a visitor cannot pay; the manifest validator refuses both together.
     */
    public?: boolean;
    /**
     * `person`: the action is the person's own decision (a moderation act, a sale accept, a bid
     * commit). An agent's or an ecosystem app's call waits for the person's one-press approval, a run
     * with nobody present is refused, and an app tool manifest may not bind it
     * (services/extension/internal/person-decision.ts). Absent: every caller runs it as before.
     */
    decision?: 'person';
    /**
     * Priced raw call. Present => a non-owner caller pays the owner money per call (owner is always
     * free). Absent => free for every signed-in caller; `public` admits a visitor too.
     */
    commercial?: {
      /**
       * DEPRECATED: the 3.x morsel price. It is pacing: read as an addition to `tollMorsels` until
       * MORSEL_PRICE_FIELDS_REMOVED_IN (config/pacing.ts). Never a payment; 0 = money-only.
       */
      payMorsels: number;
      payMoney?: { amount: number; currency: string };       // 6-decimal micro-units, PSP-settled to owner
      /**
       * Optional EXCHANGE pricing PLANS the provider offers beyond the base per-call price (TARGET-045
       * Phase B). A consumer accepts one by `plan_id`; amounts are in the action's unit (payMoney
       * micros; a 3.x plan stored against payMorsels counts morsels, which are pacing, not a price).
       * Absent => only the base per-call plan is available.
       *   - bundle:       { id, model:'bundle', blockSize, blockPrice }               — N calls for a price
       *   - subscription: { id, model:'subscription', periodSeconds, periodPrice,     — flat fee per period,
       *                     callsPerWindow, windowSeconds }                             rate-limited N/window
       */
      plans?: Array<
        | { id: string; model: 'bundle'; blockSize: number; blockPrice: number }
        | { id: string; model: 'subscription'; periodSeconds: number; periodPrice: number; callsPerWindow: number; windowSeconds: number }
      >;
      /**
       * Additional money prices, one per currency (TARGET-050) — the action sells in EUR *and* USD.
       * `payMoney` stays the primary (all existing readers unchanged); this is the full set the
       * EXCHANGE projection lists from.
       */
      pricesMoney?: Array<{ amount: number; currency: string }>;
      /**
       * List this action publicly on EXCHANGE (TARGET-050). The extension record is the SOURCE OF TRUTH
       * for its marketplace listing: flag on + a price → projected onto the market, price/labels track
       * this action; flag off → the projected listing is delisted. CONTRACTS are never affected.
       */
      exchange?: boolean;
      /** The provider's statement that the listing delivers data (plan D5.5); absent, the node proposes it. */
      deliversData?: boolean;
      /** Usage licence surfaced on the projected offering (required to list — the legibility gate). */
      usageTerms?: { derivatives?: boolean; resale?: boolean; attribution?: boolean; publish?: boolean; commercial?: boolean; ai_training?: boolean; note?: string };
      /** Provenance attestation carried onto the projected offering + its ODPS v4.0 document. */
      provenance?: Provenance;
      /** ODPS fields the node cannot derive (value proposition, SLA/quality commitments, data holder…). */
      odps?: OdpsExtras;
      /**
       * A free trial of a money-priced call (federation phase A.6): each calling identity runs `calls`
       * calls without paying, and all callers together at most `perDay` a UTC day. Counted in services/extension-access/trial.ts.
       */
      trial?: { calls: number; perDay: number };
    };
  }>;
  config: Record<string, unknown>;
  limits: {
    memoryMb: number;
    timeoutMs: number;
    maxApiCalls: number;
    /** The manifest's `limits.fetch_max_mb` in bytes, clamped to EXTENSION_FETCH_MAX_BYTES_CEILING. Absent: the 4 MB default. */
    fetchMaxBytes?: number;
  };
  federation: {
    advertise: boolean;
    capabilities: string[];
  };
  instances?: {
    supported: boolean;
    configSchema?: Record<string, unknown>;  // JSON Schema for per-instance config
  };
  installedBy: string;
  /**
   * The PRINCIPAL that last wrote this extension's code, as `req.auth!.sub` gives it: a bare
   * account name or the account's GHII for the account holder in person, and `agent#owner@node`
   * for an agent or an ecosystem app. `installedBy` beside it is the bare ACCOUNT name, which
   * cannot tell the two apart, so this is what names the AGENT to the owner on the extension's
   * page, and what `unattendedReadAuthority: 'installer'` narrows an unattended read to
   * (services/extension/system-run.ts). Absent on a record written before 2026-10-20.
   */
  installedByPrincipal?: string;
  /**
   * Whose reach an unattended run's FILE READS are judged against: a schedule, an @activate job or
   * a workflow step, where nobody is present to be asked.
   *
   *   'owner' or absent — the account holder's own reach, which is what every extension on every
   *     node has always had. ABSENT IS THE DEFAULT AND IT MEANS 'owner', so no deploy and no
   *     migration changes what a working extension may read. An extension an agent installed reads
   *     the owner's private files, because the owner's agent acts for the owner and `ext:write` is
   *     the owner's own grant of that reach (Jouni, 2026-10-20).
   *   'installer' — the reach of `installedByPrincipal` instead, with that principal's scopes as
   *     they stand at the run, so an agent reads unattended exactly what it reads attended. The
   *     owner chooses this per extension when they want the narrower behaviour.
   *
   * Only the account holder in person sets it (routes/extensions/unattended-reader.ts). An agent
   * that could widen its own extension would make the setting theatre.
   */
  unattendedReadAuthority?: 'owner' | 'installer';
  installedAt: string;
  activatedAt?: string;
  /**
   * When this record took its name, written once by the install that created it and never by an update.
   * Absent on a record stored before 2026-12-25, on one the node ships and on a bare name its holder took
   * back. services/component-address/address.ts compares it with the moment an app was created, so a plain name
   * in code older than the owner's own `<owner>/<name>` goes on meaning what it meant.
   */
  nameSince?: string;
}

// ── Scheduled Jobs ────────────────────────────────────────────────

/**
 * A single budget/run guard attached to a schedule. Extensible: new guard
 * `type`s only need a registry entry in services/schedule/constraints.ts plus a
 * UI toggle — no schema change (constraints are stored as a JSON array).
 * `enabled` defaults to false so guards are strictly opt-in.
 */
export interface ScheduleConstraint {
  type: string;                          // e.g. 'max_runs' | 'daily_limit'
  enabled: boolean;                      // opt-in; off by default
  params: Record<string, unknown>;       // e.g. { limit: 7 }
  state?: Record<string, unknown>;       // accumulator state (e.g. spent today)
}

export interface ScheduledJobRecord {
  id: string;
  name: string;
  /**
   * 'core'/'extension' are the original server-run kinds. 'ai' runs a
   * server-side OpenRouter completion (zero agent involvement); 'agent_task'
   * materialises an AgentTaskRecord into the target agent's queue on each fire.
   * 'eco-capability' invokes a connected ecosystem app's (GEAI) capability over
   * the connect-tunnel on each fire — its `input` is
   * `{ app: string; capability_id: string; input?: Record<string,unknown> }`.
   * 'connections-publish' posts to one of the owner's OWN connected accounts —
   * its `input` is `{ connection_id, caption?, storage_key?, params?, ref? }`.
   * A one-shot ("post this on Tuesday at 09:00") is this kind plus a
   * max_runs:1 constraint, which the scheduler already auto-disables after the
   * fire; there is deliberately no second queue table beside this one.
   * 'dataproduct' builds one data product — its `input` is `{ name }`, the definition being the
   * owner's memory record `dataproducts.<name>`.
   * 'refinery' runs one batch of a mail refinery definition — its `input` is `{ prefix }`, the
   * definition being the owner's memory record `<prefix>.config`.
   */
  type: 'extension' | 'core' | 'ai' | 'agent_task' | 'workflow' | 'eco-capability' | 'connections-publish' | 'refinery' | 'dataproduct' | 'function';
  extensionName?: string;
  instanceId?: string;
  actionId?: string;
  coreHandler?: string;
  cron: string;
  enabled: boolean;
  /**
   * Kind-specific config (round-tripped as JSON):
   *  - extension: scheduler input passed to the action (existing behaviour)
   *  - ai:        { inputKeys: string[]; inputNamespaces?: string[]; prompt: string;
   *                 systemPrompt?: string; model?: string; outputKey?: string;
   *                 outputVisibility?: 'private'|'owner'|'public' }
   *  - agent_task:{ taskTemplate: { title; description; scope?; rules?; verification?; resources? } }
   */
  input?: Record<string, unknown>;
  lastRunAt?: string;
  lastRunResult?: 'success' | 'error' | 'skipped';
  lastRunError?: string;
  lastRunDurationMs?: number;
  nextRunAt?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  // ── Agent-scheduler additions (all optional / additive) ──
  ownerScope?: string;       // GHII owner — scopes the profile scheduler + authz
  agentName?: string;        // target/associated agent (agent_task; optional otherwise)
  agentGaii?: string;        // resolved GAII of the target agent
  createdByAgent?: boolean;  // true = created via MCP by an agent
  /** The app grant id when an app made it: the schedule fires as that app while the grant is live
   *  (services/schedule/actor.ts; secaudit 2026-10, AI-2). Set only by the schedule writer. */
  createdByApp?: string;
  displayName?: string;      // human label ("Morning news translation")
  description?: string;      // human description
  purpose?: string;          // why this runs (shown in the master scheduler)
  timezone?: string;         // IANA tz, e.g. "Europe/Helsinki" (DST-correct via croner)
  constraints?: ScheduleConstraint[];  // budget/run guards (opt-in)
  runCount?: number;         // lifetime successful fires (constraint state)
}

// ── Execution Log (Scheduler Run History) ────────────────────────────

export interface ExecutionLogEntry {
  id: string;
  jobId: string;
  jobName: string;
  /** Mirrors ScheduledJobRecord['type'] — a run log that cannot name a kind cannot explain it. */
  type: 'extension' | 'core' | 'ai' | 'agent_task' | 'workflow' | 'eco-capability' | 'connections-publish' | 'refinery' | 'dataproduct' | 'function';
  extensionName?: string;
  actionId?: string;
  trigger: 'cron' | 'manual' | 'activate';
  result: 'success' | 'error' | 'skipped';
  errorMessage?: string;
  durationMs: number;
  memoryReads: string[];   // memory keys read during execution
  memoryWrites: string[];  // memory keys written during execution
  taskId?: string;         // agent_task fires: the spawned AgentTaskRecord id
  createdAt: string;
}

// ── Extension Instances ──────────────────────────────────────────────

export interface ExtensionInstanceRecord {
  id: string;
  extensionName: string;
  config: Record<string, unknown>;
  status: 'active' | 'paused';
  /** Per-locale translation overrides: { "en": { "mkt.cat.foo": "Foo" }, "fi": { ... } } */
  translations?: Record<string, Record<string, string>>;
  createdBy: string;
  createdByAgent?: string;
  createdAt: string;
  updatedAt: string;
}

// ── Cortex Extensions (Manifest-based) ────────────────────────────

export interface CortexSchemaComponent {
  type: 'schema';
  name: string;
  key_pattern: string;
  apply_to: 'prefix' | 'exact';
  schema: Record<string, unknown>;
}

export interface CortexPromptComponent {
  type: 'prompt';
  name: string;
  content: string;
  variables?: string[];
}

export interface CortexActionComponent {
  type: 'action';
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface CortexBoardTemplateComponent {
  type: 'board-template';
  name: string;
  title: string;
  description: string;
  visibility: 'public' | 'private' | 'shared';
  seed_posts?: Array<{ title: string; body: string }>;
}

export interface CortexOntologyComponent {
  type: 'ontology';
  name: string;
  description: string;
  concepts: Record<string, {
    label: Record<string, string>;
    properties?: string[];
    broader?: string;
    related_to?: string;
    values?: string[];
  }>;
}

export interface CortexSeedDataComponent {
  type: 'seed-data';
  entries: Array<{ key: string; value: unknown }>;
}

export interface CortexLibComponent {
  type: 'lib';
  name: string;
  filename: string;
  exports: string[];
  api_surface: string;
  /**
   * True for a file the library needs beside its entry script (a stylesheet, a worker, a
   * WebAssembly module): it declares no exports and is no capability (services/cortex-record/library.ts).
   */
  asset?: boolean;
}

export type CortexComponent =
  | CortexSchemaComponent
  | CortexPromptComponent
  | CortexActionComponent
  | CortexBoardTemplateComponent
  | CortexOntologyComponent
  | CortexSeedDataComponent
  | CortexLibComponent;

export interface CortexActivationArtifacts {
  schemaKeys: string[];
  promptKeys: string[];
  actionIds: string[];
  /**
   * The identity the actions in `actionIds` were published under: the activating caller's resolved
   * identity (a person's GHII, an agent's GAII). Deactivation, uninstall and a redeploy delete the
   * actions under it, whoever does them. Absent on a record stored before 2026-09-26 and on one with
   * no actions; services/cortex/activation.ts says what a teardown does then.
   */
  actionProvider?: string;
  /**
   * Every identity the memory parts (prompts, ontologies, seed data) and boards were stored under, other
   * than the installer's bare account name: the account's full identity for a private cortex, one of its
   * agents, or an operator who activated it (services/cortex/parts.ts). Carried through a deactivation
   * with `seedDataKeys`, since the seed data stays.
   */
  partsHolders?: string[];
  /**
   * When the cortex itself last wrote or closed a private memory part, as `<holder> <key>` to the row's
   * `updatedAt` then. A row with another time was written since by its account (services/cortex/parts.ts).
   * An empty time: the account had closed the part before the cortex went private. Absent for a part no
   * activation or change of visibility has written since 2026-12-28.
   */
  partsWrittenAt?: Record<string, string>;
  boardIds: string[];
  seedDataKeys: string[];
  ontologyKeys: string[];
  libFiles: string[];
}

export interface CortexExtensionRecord {
  name: string;
  namespace: string;
  shortName: string;
  apiVersion: string;
  version: string;
  description: string;
  author: string;
  license?: string;
  tags: string[];
  labels: Record<string, string>;
  aimeatCompat?: string;
  status: 'inactive' | 'active';
  visibility: 'private' | 'public';
  /**
   * What an activation makes takes the cortex's own visibility (services/cortex/parts.ts). True on a
   * cortex installed while cortex.private_parts is on and on one whose account set the visibility while
   * it is. Absent on every other, whose parts are public.
   */
  partsFollowVisibility?: boolean;
  installedAt: string;
  activatedAt?: string;
  installedBy: string;
  manifest: string;  // raw YAML string
  components: CortexComponent[];
  activationArtifacts: CortexActivationArtifacts;
  /** When this record took its name, by the rule of ExtensionRecord.nameSince. */
  nameSince?: string;
}

// The Knowledge System types moved to types/knowledge.ts on 2026-10-20 (pure extraction at the
// 800-line limit). storage/interface.ts re-exports both modules, so nothing that reads them changed.

export interface MemoryLinkRecord {
  source: string;             // Source memory key
  target: string;             // Target memory key
  relation: KnowledgeLinkRelation;
  description: string;
  linked_at: string;          // ISO 8601
  linked_by: string;          // GHII of who created the link
}

export type OperatorReviewReason =
  | 'routine_review' | 'legal_compliance' | 'community_report'
  | 'content_quality' | 'storage_issue' | 'custom';

export type OperatorReviewAction = 'approve' | 'flag' | 'delist' | 'restrict' | 'note';

export interface OperatorReviewRecord {
  id: string;                 // UUID
  packageId: string;          // The packages/{uuid}/manifest key
  /**
   * The namespace of the manifest copy the review was made on, so the review stays with that package
   * (services/knowledge-record/review-reach.ts). Null on a review stored before 2026-12-13 whose package was
   * gone at the upgrade; such a review is the operator's alone.
   */
  subjectGaii?: string | null;
  operatorGaii: string;       // Operator who reviewed
  reason: OperatorReviewReason;
  customText?: string;        // For 'custom' reason
  action: OperatorReviewAction;
  timestamp: string;          // ISO 8601
}
