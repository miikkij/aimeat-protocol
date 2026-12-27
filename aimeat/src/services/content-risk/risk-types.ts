/**
 * @file src/services/content-risk/risk-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of the content risk marks (wish
 *   wish-sis-ll-n-riskimerkinn-t-merkit-n-metadatalla-alkuper-ist-ei-, plan
 *   docs/internal/content-risk-plan.md). The `risk` stage reads an item's words and writes marks BESIDE
 *   the item: the item itself is never changed, never deleted and never rewritten. A mark says where
 *   in the words a possible risk is (a text that tries to instruct an AI, hidden text, a false role,
 *   a link that asks for data, a request for another person's data, a long encoded block, a secret
 *   written in clear text), and the
 *   marks are bound to the content hash they were read from, so a changed item reads as unmarked
 *   until it is read again.
 *
 *   PUBLIC CONTRACT. `ContentRisk` is what a reader receives beside the content (openapi.yaml
 *   components.schemas.ContentRisk, and every MCP read result that carries `content_risk`). An outside
 *   service relies on it: a marked item (`marked: true`, `use: 'prepare-only'`) may only produce a
 *   preparation for a person, never an act of its own. A field is added to it, never renamed or
 *   removed. A mark a person ACCEPTED (docs/internal/content-risk-accept-plan.md) stays listed with
 *   `accepted: true` and no longer makes the item prepare-only: training or exercise material that is
 *   meant to instruct an AI is used normally once its owner said so.
 *
 *   SETTINGS. `RiskSettings` is one layer's choice (the node's default, an organism, a workspace, a
 *   person); risk-settings.ts lays them over each other: the content's home decides its rules, an
 *   upper layer's floor (the operator's limits, a locked organism or workspace) holds, and a lower
 *   layer may tighten it (docs/internal/situated-ai/08, section 5).
 * @structure RiskKind · RISK_KINDS · RiskBehaviour · BEHAVIOURS · READ_BEHAVIOURS · behaviourRank ·
 *   RiskDetect · RiskPoint · RiskMark · RiskHold · RiskMarks · ContentRisk · RiskSettings · RiskLayer ·
 *   ResolvedRisk
 * @usage import type { RiskMarks, ContentRisk } from './risk-types.js';
 * @version-history
 *   2026-12-23 — RiskHold.forHash (security review portion 41).
 *   2026-12-23 — RiskMarks.binned (security review portion 41).
 *   v1.3.0 — 2026-12-23 — RiskMarks.more and scan, RiskAccepted.hash, ContentRisk.unchecked (security
 *     review portion 41).
 *   v1.2.0 — 2026-12-15 — The seventh kind, `secret` (wish-alusta-salasanat-sis-lt-riskiin-arkistolaskuri-ja-organismin).
 *   v1.1.0 — 2026-11-21 — RiskMark.fp and accepted, RiskAccepted, RiskMarks.accepted, ContentRisk.ref and
 *     accepted (wish-riskimerkinn-t-oma-sis-lt-ei-merkitse-ja-ihminen-voi-hyv-ksy).
 *   v1.0.0 — 2026-11-21 — Initial.
 */

/**
 * The seven kinds of mark, each switched on or off on its own. `secret` is a password, a key or a
 * token written in clear text (risk-secrets.ts); its mark never repeats the secret's value.
 */
export type RiskKind = 'ai-instruction' | 'hidden-text' | 'false-role' | 'exfil-link' | 'other-person-data' | 'encoded-block' | 'secret';
export const RISK_KINDS: readonly RiskKind[] = ['ai-instruction', 'hidden-text', 'false-role', 'exfil-link', 'other-person-data', 'encoded-block', 'secret'];

/**
 * What a point does: nothing, a mark beside the content, a mark and one warning line for the reading
 * AI (and the mark shown to the owner), or a hold: outside content that is marked waits for the owner
 * or the workspace admin before other people's AIs get it. Nothing is changed or deleted by any of them.
 */
export type RiskBehaviour = 'off' | 'mark' | 'mark+warn' | 'hold';
export const BEHAVIOURS: readonly RiskBehaviour[] = ['off', 'mark', 'mark+warn', 'hold'];
/** A read has no hold: the hold is decided when the content arrives. */
export const READ_BEHAVIOURS: readonly RiskBehaviour[] = ['off', 'mark', 'mark+warn'];
/** Stricter is higher. */
export const behaviourRank = (b: RiskBehaviour): number => BEHAVIOURS.indexOf(b);

/** Rules alone (no model, no cost), or rules and a model (spends the AI allowance of whoever chose it). */
export type RiskDetect = 'rules' | 'rules+ai';

/** Where an item was marked. `request` is a person or their AI asking with aimeat_content_inspect. */
export type RiskPoint = 'intake' | 'shared-write' | 'read' | 'request';

/** One possible risk in an item's words. Offsets are UTF-16 code units in the text that was read. */
export interface RiskMark {
  kind: RiskKind;
  /** The rule that matched (`ai-instruction.ignore-previous`), or `model` for a model's mark. */
  rule: string;
  by: 'rules' | 'model';
  start: number;
  end: number;
  /** At most 160 characters around the match, with invisible characters written as \u{...}. */
  excerpt: string;
  /** A model's reason, in one sentence. */
  why?: string;
  /**
   * The mark's fingerprint: a hash of its kind, rule and matched words (risk-rules.ts markFp). An
   * acceptance names fingerprints, so an accepted phrase stays accepted after an edit and a new one is
   * marked again. It keeps no words.
   */
  fp?: string;
  /** In a read answer: a person accepted this exact phrase in this item (RiskMarks.accepted). */
  accepted?: boolean;
}

/**
 * A person's acceptance of an item's marks: the fingerprints they accepted, who and when. Kept across
 * edits of the item; `unaccept` removes it.
 */
export interface RiskAccepted {
  fps: string[];
  /** The principal that accepted: the person, or their agent holding memory:write-reserved. */
  by: string;
  at: string;
  /**
   * The hash of the words that were accepted. A text whose marks did not all fit, or whose end was not
   * read, reads as accepted only while its words are these: its phrases cannot all be named.
   */
  hash?: string;
}

/** A hold: the item waits for the owner or the workspace admin before other people's AIs get it. */
export interface RiskHold {
  status: 'held' | 'released';
  since: string;
  /** Who may release it: 'owner' (the content's owner) or 'workspace' (the workspace's creator or an organism admin). */
  decidedBy?: string;
  decidedAt?: string;
  /**
   * On a release: the hash of the words that were released, when the entry is about other words since. A
   * read or a request marked those, and nobody decided them (risk-entry.ts releaseCovers).
   */
  forHash?: string;
}

/** The marks kept about one item, beside its other facts. */
export interface RiskMarks {
  v: 1;
  /** The hash of the words the marks were read from, "sha256:<hex>". Another hash: the marks are stale. */
  contentHash: string;
  detect: RiskDetect;
  point: RiskPoint;
  at: string;
  marks: RiskMark[];
  /** The kinds that were looked for. */
  kinds: RiskKind[];
  /** Set when only the first part of a long text was read. */
  truncatedAt?: number;
  /** Set when the text has a phrase that got no mark, because the most marks of a kind were found. */
  more?: true;
  /**
   * Which reading of a value made the entry: 2 reads every string of it (risk-text.ts). An entry with no
   * number was made from fewer words, so its hash can differ while the item is the same (risk-held.ts).
   */
  scan?: 2;
  /** The model that added marks, when detect was rules+ai and it answered. */
  model?: string;
  /** Why the model's part did not run, when it was asked for and did not. */
  modelSkipped?: string;
  hold?: RiskHold;
  /** The marks a person accepted: their phrases do not warn and do not make the item prepare-only. */
  accepted?: RiskAccepted;
  /** Who wrote the content, when it was marked at a shared write. */
  writtenBy?: string;
  /** When the content itself expires (a board post): the entry goes at the record's next write after it. */
  expiresAt?: string;
  /**
   * The item's record went into the deleted-memory bin (risk-bin.ts). The entry is about those words only:
   * it counts again when they come back, and never for other words written at the same key.
   */
  binned?: true;
  /** In the store only: whose record it is, when its id there names the key alone (risk-holder.ts). */
  holder?: string;
}

/**
 * What a reader receives beside the content: the public contract (openapi.yaml ContentRisk).
 * `use` is 'prepare-only' whenever the item is marked: such an item may only produce a preparation
 * for a person, never an act of its own.
 */
export interface ContentRisk {
  v: 1;
  marked: boolean;
  use: 'prepare-only' | 'normal';
  kinds: RiskKind[];
  marks: RiskMark[];
  content_hash: string;
  detect: RiskDetect;
  /** When the marks were read; for a read with no stored marks, now. */
  checked_at: string;
  /** Where the marks were made: at intake, at a shared write, on this read, or on request. */
  point: RiskPoint;
  /** One line for the reading AI, present when the reader's setting is mark+warn and the item is marked. */
  warning?: string;
  /** Present when the item is held: its content is not in this answer. */
  held?: { since: string; release_with: string };
  /**
   * The item's reference for aimeat_content_risk (accept, unaccept, release), when its marks are kept
   * and the reader may decide them or ask the one who does.
   */
  ref?: string;
  /** Present when a person accepted marks of this item: who, when, and how many of its marks. */
  accepted?: { by: string; at: string; marks: number };
  /**
   * Present when the check of this item is not complete: `waiting` (its check has not run yet, in a
   * place whose rule is to hold marked content), `part` (a part of a long text was not read, or it has
   * more marks than are listed), `words` (the words of this file were not read). An item with a part
   * not read is prepare-only until a person accepts these exact words.
   */
  unchecked?: { reason: 'waiting' | 'part' | 'words'; note: string };
}

/** One layer's choice. Every field is optional: a missing field follows the layer above. */
export interface RiskSettings {
  enabled?: boolean;
  detect?: RiskDetect;
  on_intake?: RiskBehaviour;
  on_shared_write?: RiskBehaviour;
  on_read?: RiskBehaviour;
  kinds?: Partial<Record<RiskKind, boolean>>;
  /**
   * An organism or a workspace: its values are a floor for the layers under it (a workspace, a
   * person's own AIs), which may then only tighten them.
   */
  locked?: boolean;
}

/** A stored layer: its choice, who made it and when, and who pays for rules+ai at this layer. */
export interface RiskLayer extends RiskSettings {
  by?: string;
  at?: string;
  /** Who last set `detect` at this layer: the one who pays when it is rules+ai. */
  detectBy?: string;
}

/** What is in force for one item at one point, and where each part comes from. */
export interface ResolvedRisk {
  enabled: boolean;
  detect: RiskDetect;
  on_intake: RiskBehaviour;
  on_shared_write: RiskBehaviour;
  on_read: RiskBehaviour;
  kinds: RiskKind[];
  /** Whose AI allowance pays for the model's part: the person who chose rules+ai at the layer it came from. */
  aiPayer: string | null;
  /** Per field, the layer the value came from. */
  from: Record<'enabled' | 'detect' | 'on_intake' | 'on_shared_write' | 'on_read' | 'kinds', 'node' | 'floor' | 'organism' | 'workspace' | 'person'>;
}
