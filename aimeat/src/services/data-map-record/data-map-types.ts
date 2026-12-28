/**
 * @file src/services/data-map-record/data-map-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The data map: what an app is, what it is used for, where its data actually lives,
 *   and why there.
 *
 *   WHO IT IS FOR. An AI that opens an app it does not know. It reads the map and knows in seconds
 *   what the app is for and how its data is arranged, without reading the source. Without that, it
 *   puts a new feature's data wherever it can reach most easily — which is the defect this exists to
 *   prevent: a group CRM whose campaigns, deal stages and follow-up limits all landed in one
 *   person's own memory, invisible to their team.
 *
 *   THE AUDITOR IS THE SECOND AUDIENCE, NOT THE FIRST. Retention windows and personal-data marks are
 *   their columns. They may not crowd out what a builder needs, which is: what is this for, where
 *   does its data live, and why there.
 *
 *   TWO FIELDS CARRY THE VALUE AND NEITHER CAN BE DERIVED: the app's own paragraph (what it is, what
 *   it is used for) and the per-row `why`. They are written once, by whoever built the app. A guess
 *   in either is worse than a blank, because it sits where the answer belongs and reads like one.
 *
 *   Full definition, including every axis and its values: docs/specs/datamap.md, which every node
 *   serves at /v1/specs/datamap.md. A field or a value added here is added there in the same change.
 * @structure DataMap · DataMapRow · ElsewhereRow · InvitesStatement · DataMapStamp · publicDataMap()
 * @usage import type { DataMap } from './data-map-types.js';
 * @version-history
 *   v2.14.0 — 2026-12-28 — The optional `leavesTold`: the app said what leaves, so an empty list means nothing does.
 *   v2.13.0 — 2026-12-24 — The optional app-level `fromModel`: the map a publish made from the app's
 *     data model. Additive, so the spec stays /2.
 *   v2.12.0 — 2026-12-22 — The optional app-level `reads`: the data packages the app reads, so the
 *     package's owner sees whom a change of its shape reaches. Additive, so the spec stays /2.
 *   v2.11.1 — 2026-12-20 — The machinery words are a list the code can read (MACHINERY_WORDS), so the
 *     tool's parameter names them. The words are unchanged.
 *   v2.11.0 — 2026-12-08 — `space.rows`: the row spaces the app's users append to (app-space-rows.ts).
 *     Additive, so the spec stays /2.
 *   v2.10.0 — 2026-12-08 — The location `app-space` and the app-level `space` field: who reads each part
 *     of the app's own space (app-space-parts.ts). Additive, so the spec stays /2.
 *   v2.9.0 — 2026-11-22 — Each closed axis is a list the code can read (DATA_KINDS, DATA_USES and the
 *     rest, HELD_ROW_VOCABULARY, ELSEWHERE_STATUSES), and its type is read from the list, so the check
 *     can name a value outside it. The values are unchanged.
 *   v2.8.0 — 2026-11-01 — The machinery word `registers-parties` and the optional app-level `registers`
 *     statement: the app lets people without an account register to it (plan doc-mvwxcas3dom3, D4.4).
 *     Additive, so the spec stays /2.
 *   v2.7.0 — 2026-11-01 — A `held` row may carry `publishable`: the family may be read into a data
 *     package by a data product (plan doc-mvwxcas3dom3, D9.1). Additive, so the spec stays /2.
 *   v2.6.0 — 2026-10-28 — The optional app-level `aiAct`: the maker's answers to the EU AI Act
 *     questions, with a reason each, which the register draft takes as the maker's for the
 *     administrator to approve (wish: the maker answers for their own app).
 *   v2.5.0 — 2026-10-28 — A `held` row may carry `domains`, the regulated data domains of its
 *     personal data, read by the records of processing and the AI Act register draft. Additive, so
 *     the spec stays /2.
 *   v2.4.0 — 2026-10-18 — The machinery word `invites-people` and the optional app-level `invites`
 *     statement: the app invites people into organisms and an invitation can create an account
 *     (wish-datakarttaan-ja-agentin-kuvaukseen-tieto-kutsuista-ja-tilien). Additive, so the spec
 *     stays /2.
 *   v2.3.0 — 2026-10-11 — A `held` row may carry `agent` and `madeFor`: the tie between an app and
 *     the agent whose work it shows (decision "From an agent to an app", Jouni, 2026-10-11).
 *     Optional and additive, so the spec stays /2.
 *   v2.2.0 — 2026-09-29 — A `held` row may carry `classification`, the label id the app expects for
 *     that key family by default (TARGET-082 V5). Optional and additive, so the spec stays /2.
 *   v2.1.0 — 2026-08-26 — `organism-rows` joins the location vocabulary. A workspace's row store is
 *     a DIFFERENT answer from the workspace it sits in — appended rather than edited, no version
 *     history, charged to the organism instead of to whoever wrote the row — and a reader told only
 *     "an organism workspace" would expect all three the other way round.
 *   v2.0.0 — 2026-08-25 — Rewritten to the data map definition (now docs/specs/datamap.md). v1 described a key family and
 *     its compliance columns and never said what the app was FOR, so the map answered nobody's
 *     question. The app-level paragraph, `usedFor` on both levels, the machinery list and the
 *     loss-risk axis are new; the guessed `form` default is gone.
 *   v1.0.0 — 2026-08-24 — Initial creation for TARGET-073 step 2.
 */
import type { MemoryRecord } from '../../storage/types/commerce.js';
import type { AppSpaceParts } from './app-space-parts.js';
import type { AppRowSpaceDecl } from './app-space-rows.js';

/** The current document version. A map carries its own spec so a newer node can read an older map. */
export const DATA_MAP_SPEC = 'aimeat.datamap/2' as const;

/* ── The axes. Every list is open at the point of use: an unknown value is kept verbatim rather
      than coerced, because coercing is how a map starts lying. ──────────────────────────────── */

/** What shape of program this is. `unstated` is a real answer and NEVER a default we invent. */
export type DataMapForm =
  | 'one-person' | 'private' | 'shared-with-named' | 'group'
  | 'organism-workspace' | 'public-service' | 'static' | 'mixed' | 'unstated';

export const DATA_MAP_FORMS: readonly DataMapForm[] = [
  'one-person', 'private', 'shared-with-named', 'group',
  'organism-workspace', 'public-service', 'static', 'mixed', 'unstated',
] as const;

/** Where a row's data actually lives. */
export const DATA_LOCATIONS = [
  'nowhere', 'browser-only', 'owner-memory-private', 'owner-memory-public',
  'someone-elses-memory', 'organism-workspace', 'organism-rows', 'organism-shared',
  'organism-meta', 'extension-namespace', 'cortex', 'file-storage', 'app-published-record',
  'another-node', 'external-service',
  // The app's own space (services/app-space/): keys and files every user of the app shares, owned by
  // the app's owner; who reads each part is the map's app-level `space` field.
  'app-space',
] as const;
export type DataLocation = typeof DATA_LOCATIONS[number];

/** What kind of thing the data is. */
export const DATA_KINDS = [
  'settings', 'user-written', 'ai-generated', 'register', 'event-log', 'index',
  'computed-or-cache', 'fetched-copy', 'foreign-identifier', 'snapshot', 'metrics',
  'preferences', 'draft', 'outgoing-message', 'file', 'link-between-things',
  'permissions', 'secret',
] as const;
export type DataKind = typeof DATA_KINDS[number];

/** What it is there FOR. The axis that keeps getting dropped, which is why it is required. */
export const DATA_USES = [
  'app-cannot-run-without', 'user-returns-to-read', 'shown-as-a-list', 'search-and-filter',
  'calculation-and-reporting', 'app-resumes-where-it-left', 'to-share-with-others',
  'to-send-out', 'evidence-of-what-happened', 'speed-only', 'context-for-an-ai',
  'backwards-compatibility',
] as const;
export type DataUse = typeof DATA_USES[number];

export const OWNERSHIPS = [
  'person', 'organism', 'extension', 'ecosystem-app', 'someone-else', 'external-controller', 'nobody',
] as const;
export type Ownership = typeof OWNERSHIPS[number];

export const READERS = [
  'owner-only', 'owner-and-their-agents', 'named-people', 'organism-members', 'anyone',
  'the-app-itself', 'a-recipient-elsewhere',
] as const;
export type Readers = typeof READERS[number];

export const WRITERS = [
  'person-in-the-ui', 'the-app-for-the-person', 'an-agent', 'a-schedule-unattended',
  'an-extension-server-side', 'install-seed', 'a-foreign-system',
] as const;
export type Writers = typeof WRITERS[number];

export const RECORD_SHAPES = [
  'one-record', 'one-per-thing', 'collection-under-one-key', 'rolled-up-per-period',
  'index-plus-bodies', 'files', 'no-record',
] as const;
export type RecordShape = typeof RECORD_SHAPES[number];

export const RETENTIONS = [
  'until-deleted', 'ttl', 'rolling-window', 'version-capped', 'append-only', 'session-only',
] as const;
export type Retention = typeof RETENTIONS[number];

/** What losing it would cost. Decides whether a placement is acceptable at all. */
export const LOSS_RISKS = [
  'only-copy', 'recoverable-from-source', 'recomputable', 'user-can-rewrite', 'may-vanish',
] as const;
export type LossRisk = typeof LOSS_RISKS[number];

/**
 * The closed vocabulary of a `held` row, field by field. A value outside it is kept as written
 * (see above) and named by checkMap's DATAMAP_ROW_BAD_VALUE, because a page shows it raw and a
 * reader in another language gets a machine word.
 */
export const HELD_ROW_VOCABULARY = {
  kind: DATA_KINDS, usedFor: DATA_USES, where: DATA_LOCATIONS, owner: OWNERSHIPS, readers: READERS,
  writers: WRITERS, shape: RECORD_SHAPES, keptFor: RETENTIONS, lossRisk: LOSS_RISKS,
} as const;

/** The states an `elsewhere` row may be in. */
export const ELSEWHERE_STATUSES = [
  'work-in-progress', 'copy-of-anothers-record', 'already-left', 'account-in-a-foreign-system',
] as const;

/**
 * Machinery the app leans on. Free-form beyond these; an unknown name is kept as written.
 * `invites-people`: the app invites people into organisms, and an invitation can create a new
 * account (the scope organism:invite). Allowed, and stated here so whoever installs the app knows.
 */
export const MACHINERY_WORDS = [
  'iam-and-roles', 'workflows', 'extensions', 'cortex', 'ai-generation', 'scheduling',
  'connections-and-publish', 'payments', 'federation', 'invites-people', 'registers-parties',
] as const;
export type Machinery = typeof MACHINERY_WORDS[number];

/**
 * Who the app registers (plan doc-mvwxcas3dom3, D4.4): people with no account here who sign up to the
 * app with an e-mail address and become outside parties of its owner (services/app-parties/). The
 * owner is the controller of their addresses and of what they keep in the app, so the records of
 * processing list it. Stating it is the map's answer to the finding DATAMAP_REGISTERS_UNSTATED.
 */
export interface RegistersStatement {
  /** Who registers, in the app's own words: "buyers and sellers of the market". */
  who: string;
  /** What the app keeps of each: "e-mail address, display name, listings, messages". */
  keeps: string[];
}

/** What an app does when it lets people in. Open like every other list: an unknown act is kept. */
export type InviteAct =
  | 'sends-email-invitations' | 'mints-access-codes' | 'creates-accounts'
  | 'grants-workspace-access' | 'manages-members';

/**
 * The app-level statement that the app invites people, with what it does and into which organisms.
 *
 * OPTIONAL. The machinery word `invites-people` alone is a statement too; this one says more. An app
 * that declares organism:invite and states neither is a finding (data-map-check.ts), never a refusal:
 * inviting people and creating accounts is a legitimate part of an app's job (Jouni, 2026-10-18).
 */
export interface InvitesStatement {
  does: (InviteAct | string)[];
  /** Into which organisms, in the app's own words: "the team organism the person picks". */
  into: string;
}

/**
 * The app maker's answers to the node's EU AI Act questions, for an app that uses AI: question id →
 * the answer (`true`/`false` for a yes/no question, the option value for a choice), and question id
 * → one or two sentences saying why. The maker knows the app; the node's administrator approves the
 * answers when they save the register, where they are marked as the maker's (compliance-draft.ts).
 * The ids and the questions are the node's question set: aimeat_datamap_get lists them under
 * `ai_act` for an app that uses AI. Public like the rest of the map.
 */
export interface AiActStatement {
  answers: Record<string, boolean | string>;
  notes?: Record<string, string>;
}

/* ── The two tables ──────────────────────────────────────────────────────────────────────────── */

/** One key family. Eleven things, and `why` is the one the whole feature exists for. */
export interface DataMapRow {
  /** The key family or record type. A FAMILY, never one key: `news.<date>.*`, not 300 rows. */
  what: string;
  /** In the app's own words, one short line: "people and leads", "meeting transcripts". */
  holds: string;
  kind: DataKind;
  usedFor: DataUse;
  where: DataLocation;
  /** Where exactly, when the location alone is not an address: an organism + workspace, a bucket. */
  whereExactly?: string;
  owner: Ownership;
  readers: Readers;
  writers: Writers[];
  shape: RecordShape;
  keptFor: Retention;
  lossRisk: LossRisk;
  /** Personal data. Tri-state on purpose: silence is not a considered "no". */
  personalData: 'yes' | 'no' | 'unstated';
  /** One sentence: why HERE and not somewhere else. Empty means nobody has said. Never invented. */
  why: string;
  /**
   * What the records in this family ARE, as a semantic type: `schema:Person`, `aimeat:Task`, or a
   * full IRI. `GET /v1/ns` lists the ones this node names for itself.
   *
   * OPTIONAL, AND HONESTLY SO. `kind` and `holds` say what the data is in this app's words, which
   * is what a builder reads; this is the same answer in a word every other system already knows,
   * which is what makes the family findable with `?type=` and readable by an agent that has never
   * opened this app. A family that is genuinely nothing standard leaves it out rather than reaching
   * for the nearest wrong type.
   */
  isA?: string;
  /**
   * The classification the app expects for this key family by default: a label id such as
   * `luottamuksellinen` (the levels and their ids: services/classification/levels.ts).
   *
   * OPTIONAL, AND A STATEMENT RATHER THAN A SETTING. It says what level the builder meant this data
   * to carry, so an owner or a reviewer can compare it with the level the content actually has. It
   * never labels a record and never refuses a map; an id that cannot be a label is a finding.
   */
  classification?: string;
  /**
   * The agent whose work this row reads: the local name of one of the app owner's own agents, such
   * as `morning-news`.
   *
   * OPTIONAL, AND THE WHOLE TIE BETWEEN AN APP AND AN AGENT. A row that names an agent says "this
   * app shows what that agent produces", and that one statement is what the agent's page lists as
   * its apps and what the app's page lists as its agents (services/agent/ties.ts). It lives here
   * because the map is already the app's own statement of where its data is: the tie goes when the
   * app goes, and no second list has to be kept true. It grants nothing: what the app may read is
   * decided by its permissions, as before.
   */
  agent?: string;
  /**
   * With `agent`: true when the app was built for that agent's work, false or absent when it only
   * uses it among other things. A reader sees "made for this agent" or "uses its work".
   */
  madeFor?: boolean;
  /**
   * The regulated data domains this family's personal data falls in, by the ids of
   * data/compliance-domains.ts: `employment`, `health`, `children`, and the rest.
   *
   * OPTIONAL, AND ASKED FOR ON EVERY PERSONAL ROW. `[]` is a considered "none of these"; absent is
   * silence, which the check names. The domain is what the records of processing, the
   * classification floor and the AI Act register read: written here once, it reaches all three.
   */
  domains?: string[];
  /**
   * True when the app's builder says this family may be published as a data package: a data product
   * may read it as material (services/dataproduct/, an `app` source). Absent or false: not offered.
   *
   * OPTIONAL, AND A STATEMENT RATHER THAN A PERMISSION. It says which of the app's data is meant to go
   * out; who may read the package is still the product's audience, and a row that also marks its data
   * personal keeps every column out of a public package until the owner confirms.
   */
  publishable?: boolean;
}

/** The second table: what is unresolved, or is not ours. */
export interface ElsewhereRow {
  what: string;
  status: typeof ELSEWHERE_STATUSES[number];
  /** Where the real one is. */
  where: string;
  /** Who decides about it. */
  controlledBy: string;
  /** What deleting our side actually does. */
  deletion: string;
}

/** What the app sends out of the house, if anything. */
export interface LeavesRow {
  what: string;
  to: string;
  /** Whether it can be recalled. Sent mail cannot. */
  recallable: boolean;
}

/**
 * A data package the app reads: one row per package and table. It is how the package's owner sees
 * which apps a change of its columns would reach (services/dataproduct/data-links.ts). A row without
 * `fields` counts as reading every column.
 */
export interface ReadsRow {
  /** The package name, which is also the data product's name. */
  package: string;
  /** The account that publishes it; left out for the app owner's own. */
  owner?: string;
  /** The table in the package, when it has several. */
  resource?: string;
  /** The columns the app depends on, by their names in the package. */
  fields?: string[];
  /** What the app uses the data for. */
  what?: string;
}

export interface DataMap {
  spec: typeof DATA_MAP_SPEC;

  /* ── The app level. The first two are the ones that keep getting dropped. ── */

  /** What this app IS, in human words. One paragraph. Not derivable — written once. */
  what: string;
  /** What it is USED FOR, and what someone achieves with it. Not derivable — written once. */
  usedFor: string;
  form: DataMapForm;
  /** Where the data is, as prose: the actual arrangement, not an assumed one. */
  arrangement: string;
  machinery: (Machinery | string)[];
  leaves: LeavesRow[];
  /** Beside `fromModel`: the model itself said what leaves, so an empty list is the maker's answer and not a gap. */
  leavesTold?: true;
  /** Optional: the data packages the app reads. See ReadsRow. */
  reads?: ReadsRow[];
  /** Optional: the app invites people into organisms, and how. See InvitesStatement. */
  invites?: InvitesStatement;
  /** Optional: the app lets people without an account register to it. See RegistersStatement. */
  registers?: RegistersStatement;
  /** Optional: the maker's answers to the EU AI Act questions, for an app that uses AI. */
  aiAct?: AiActStatement;
  /**
   * Optional: who reads each part of the app's own space on its live side (data-map-record/app-space-parts.ts).
   * A part no entry names is for the app's builders. Public like the rest of the map: it is the promise
   * the app makes about what it shows to whom.
   */
  space?: AppSpaceParts & {
    /** The row spaces the app's users append to (data-map-record/app-space-rows.ts), defaults filled in. */
    rows?: AppRowSpaceDecl[];
  };

  /* ── The rows ── */

  held: DataMapRow[];
  elsewhere: ElsewhereRow[];

  /** Who wrote this map. 'declared' = a person or the app's builder. 'none' = there is no map. */
  source: 'declared' | 'none';
  /**
   * True while the map is the one a publish made from the app's data model (data-map-from-model.ts),
   * which the next publish makes again. Gone once somebody writes the map themselves.
   */
  fromModel?: boolean;
  at: string;
  /** Owner-only. Never stored on the public record; stripped on the way in. */
  gap?: DataMapGap;
}

export interface DataMapGap {
  code: string;
  message: string;
  at: string;
}

/** The summary carried on the app manifest, so a list can render without reading the document. */
export interface DataMapStamp {
  spec: typeof DATA_MAP_SPEC;
  form: DataMapForm;
  /** One line for a list: where this app's data is. Built from the rows, never invented. */
  summary: string;
  heldRows: number;
  rowsWithoutWhy: number;
  /** True when the app carries no map at all. A missing map says so; it is never guessed. */
  missing: boolean;
  docKey: string;
  at: string;
  gap?: DataMapGap;
}

/** The memory key holding one app's map, beside the app rather than inside it. */
export const appDataMapKey = (appId: string): string => `apps.${appId}.datamap`;

/**
 * The public form. The rows are the promise the app makes to whoever installs it; the finding is the
 * owner's own unfinished business, so it is stripped rather than hidden by a reader.
 */
export function publicDataMap(map: DataMap): DataMap {
  const { gap, ...rest } = map;
  void gap;
  return rest as DataMap;
}

/** True when a stored record is a map of this spec. */
export function isDataMapRecord(rec: MemoryRecord | null | undefined): boolean {
  const v = rec?.value as { spec?: unknown } | undefined;
  return !!v && typeof v === 'object' && v.spec === DATA_MAP_SPEC;
}
