/**
 * @file src/services/classification/defaults.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes of a classification policy (TARGET-082) and the node's defaults: the four
 *   labels and five detection rules Lifecycle Central proved in production (TARGET-081, extension
 *   2.4.2, rules corrected against 926 real records). They are a starting point, not a list the code
 *   knows: an operator adds, renames and retires labels and rules, and an owner or an organism adds
 *   their own (spec §4.1). Nothing in the node decides by a label's id; every behaviour comes from a
 *   label's fields.
 * @structure AiVisibility · LabelAudience · ClassificationLabel · RuleScope · ClassificationRule ·
 *   PolicyLimits · ClassificationPolicy · DEFAULT_LABELS · DEFAULT_LABEL_CAPS · DEFAULT_RULES ·
 *   DEFAULT_LIMITS · defaultPolicy() · labelById()
 * @usage import { defaultPolicy } from './defaults.js';
 * @version-history
 *   v1.9.0 — 2026-12-14 — A rule says which agent or app added it (addedBy), so that rule has its own
 *     rule time budget (secaudit 2026-12, F-eddbbc17b6).
 *   v1.8.0 — 2026-10-23 — A label's externalAi (plan doc-mvlftkh9zmc9, C3.4, decision 10.5). No default
 *     label refuses; the TL and NATO packs do (data/classification-packs.ts).
 *   v1.7.0 — 2026-10-18 — DEFAULT_LABEL_CAPS, the default labels' audience caps of decision 10.1 (plan
 *     doc-mvdipuyqraas, L5.1), which a new node takes and a running node takes on its operator's approval.
 *   v1.6.0 — 2026-10-18 — A label's maxAudience, the widest audience its content may be given (plan
 *     doc-mvdipuyqraas, L3.1). No default label carries one: the default caps are step L5.
 *   v1.5.0 — 2026-10-18 — RuleScope.kinds names the containers too (plan doc-mvdipuyqraas, L1.6).
 *   v1.4.0 — 2026-09-30 — Option B, decided by Jouni: no default label hides content from AI. Highly
 *     confidential is a warning to an AI (and audited); 'hidden' stays a label an owner, an organism
 *     or the operator may choose.
 *   v1.3.2 — 2026-09-30 — The e-mail rule starts a match only where a local part starts (17 s → under 1 ms on 200 kB).
 *   v1.3.1 — 2026-09-29 — The classifier's two daily caps may be null, for no cap.
 *   v1.3.0 — 2026-09-29 — V3: the Content Classifier's settings (ClassifierSettings).
 *   v1.2.0 — 2026-09-29 — V4: auditRetentionDays on the node's policy.
 *   v1.1.0 — 2026-09-29 — V2: a label's reader audience, a rule's scope and the classifier kind, and
 *     the per-level limits.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V1. Initial.
 */
import type { AudienceLevel } from './audience-levels.js';

/**
 * What an AI reader sees of content with this label (spec §5, decided 2026-09-29: three states).
 * 'hidden' is an owner's, an organism's or the operator's own choice and no default label uses it
 * (decided 2026-09-30): "tekoälyn täytyy nähdä kaikki ... jos siltä piilottaa jotain niin sen jälkeen
 * järjestelmä ei ole enää täysin tekoälyllä hallitavissa".
 */
export type AiVisibility = 'hidden' | 'warning' | 'allowed';

/**
 * Who may read content with this label at all (spec §4.1, decided 2026-09-29): an organism role, a
 * group, or named people. A reader in any one list may read. Empty or absent means everyone who has
 * access anyway. It only narrows access, for people and AI alike; V4 enforces it.
 */
export interface LabelAudience {
  roles?: string[];
  groups?: string[];
  people?: string[];
}

export interface ClassificationLabel {
  id: string;
  name: { fi: string; en: string; es: string };
  /** Higher is more sensitive. 0–999, one label per rank: the rank decides what "lower" means. */
  rank: number;
  color: string;
  description: string;
  status: 'active' | 'retired';
  aiVisibility: AiVisibility;
  /** Showing it to an AI, or using it in an AI call, leaves a trail (V4). */
  audit: boolean;
  mayLeaveOrganism: boolean;
  /** Moving content from this label to a lower one needs a written reason. */
  lowerNeedsJustification: boolean;
  audience?: LabelAudience | null;
  /**
   * The widest audience content with this label may be given (plan doc-mvdipuyqraas, L3): public,
   * link, signed-in, organism or private. Absent or null: no cap. A change that would make content
   * readable wider than this is refused (LABEL_CAPS_AUDIENCE), and a label that rises over content
   * already wider lowers it to the cap (services/classification/audience-settle.ts).
   */
  maxAudience?: AudienceLevel | null;
  /**
   * Whether content with this label may reach an AI model that runs somewhere else (plan
   * doc-mvlftkh9zmc9, decision 10.5). 'refused': only a model on this machine reads it (a provider
   * whose `leaves` is false), and an MCP client or another outside reader counts as somewhere else
   * unless its agent declared a local model. An AI still sees everything; it has to run here.
   * Absent: 'allowed', the behaviour before this field.
   */
  externalAi?: ExternalAi;
}

/** Whether a label's content may go to a model that runs somewhere else. */
export type ExternalAi = 'allowed' | 'refused';

/**
 * Where a rule applies. Absent fields mean all content (memory, files, rows). A container (organism,
 * workspace, board, app) is matched on its name and description only by a rule whose `kinds` names
 * it (plan doc-mvdipuyqraas, L1.6): a container's label is the floor for everything in it, so a
 * content rule that found an e-mail address in an organism's description would raise the whole
 * organism.
 */
export interface RuleScope {
  kinds?: Array<'memory' | 'file' | 'row' | 'organism' | 'workspace' | 'board' | 'app'>;
  organismId?: string;
  ws?: string;
  keyPrefix?: string;
}

export interface ClassificationRule {
  id: string;
  name: string;
  /** keyword: comma-separated words. regex: a pattern. classifier: a description the Content
   *  Classifier judges (V3); until then the rule is kept and never matches. */
  kind: 'keyword' | 'regex' | 'classifier';
  pattern: string;
  flags: string;
  /** Content the rule matches gets at least this label. A rule never lowers a label. */
  minLabel: string;
  enabled: boolean;
  appliesTo?: RuleScope | null;
  /**
   * Set by the node, never by the caller (rule-authors.ts): the agent or app that added the rule or
   * last changed its pattern. Absent for the node's rules and for a rule a person set or approved
   * signed in themselves. Such a rule spends a rule time budget of its own.
   */
  addedBy?: string;
}

/**
 * The Content Classifier (spec §7, V3): which kind of model judges content, and how much it may do.
 * jev asks the decision model to pick a label; llm asks the owner's text model for one. The node
 * sets the daily caps; an owner or an organism picks the type and a provider of their own.
 */
export interface ClassifierSettings {
  type: 'jev' | 'llm';
  /** A decision provider id (jev) or an AI provider id (llm); absent: the default one. */
  provider?: string | null;
  /**
   * Calls per owner (or organism) per day, and per node per day. Past them, content waits in a queue.
   * null is no cap: the calls are still counted, and nothing waits for that cap.
   */
  dailyPerOwner: number | null;
  dailyNode: number | null;
  /** Which content kinds the classifier judges when they are written. Rules always run. */
  onWrite: Array<'memory' | 'file' | 'row'>;
}

export const DEFAULT_CLASSIFIER: Readonly<ClassifierSettings> = { type: 'jev', provider: null, dailyPerOwner: 200, dailyNode: 2000, onWrite: [] };

/** How many labels and rules one level may hold. A node setting, never a code constant (§4.1). */
export interface PolicyLimits {
  labels: number;
  rules: number;
}

export interface ClassificationPolicy {
  labels: ClassificationLabel[];
  rules: ClassificationRule[];
  limits: PolicyLimits;
  /** What unlabelled content reads as. Existing content is never rewritten to carry it. */
  defaultLabel: string;
  /** off: an AI may not label. suggest: an AI's label waits for a person. auto: an AI's raise at or
   *  above `aiThreshold` confidence applies; anything else waits. */
  aiMode: 'off' | 'suggest' | 'auto';
  aiThreshold: number;
  /** How many days the audit log keeps its rows; null keeps them. Set by the operator (decided
   *  2026-09-29: optional, default 365). Only the node level carries it. */
  auditRetentionDays: number | null;
  classifier: ClassifierSettings;
}

export const DEFAULT_LABELS: readonly ClassificationLabel[] = [
  {
    id: 'julkinen', name: { fi: 'Julkinen', en: 'Public', es: 'Público' }, rank: 0, color: '#3f9d6b', status: 'active',
    description: 'May be shown to anyone. No personal data, no customer data, no secrets.',
    aiVisibility: 'allowed', audit: false, mayLeaveOrganism: true, lowerNeedsJustification: false,
  },
  {
    id: 'sisainen', name: { fi: 'Sisäinen', en: 'Internal', es: 'Interno' }, rank: 10, color: '#4a7bd0', status: 'active',
    description: "The members' working information. Does not leave the organism without a decision.",
    aiVisibility: 'allowed', audit: false, mayLeaveOrganism: false, lowerNeedsJustification: false,
  },
  {
    id: 'luottamuksellinen', name: { fi: 'Luottamuksellinen', en: 'Confidential', es: 'Confidencial' }, rank: 20, color: '#d08a2e', status: 'active',
    description: 'Data about a customer, a partner or a person, contracts or prices. Lowering needs a reason.',
    aiVisibility: 'warning', audit: true, mayLeaveOrganism: false, lowerNeedsJustification: true,
  },
  {
    id: 'erittain-luottamuksellinen', name: { fi: 'Erittäin luottamuksellinen', en: 'Highly confidential', es: 'Altamente confidencial' }, rank: 30, color: '#c8453b', status: 'active',
    description: 'Credentials, keys, identity codes and anything whose leak causes harm. An AI sees it with a warning, and every use is audited.',
    // Decided by Jouni 2026-09-30, option B: 'hidden' stays a choice of the owner, no default label
    // uses it, and an AI sees everything by default. No default label hides
    // content from AI; an owner, an organism or the operator may still set 'hidden' on a label.
    aiVisibility: 'warning', audit: true, mayLeaveOrganism: false, lowerNeedsJustification: true,
  },
];

/**
 * The audience cap of each default label (decision 10.1, plan doc-mvdipuyqraas, L5.1): Public none,
 * Internal everyone signed in, Confidential and Highly confidential an organisation's members. Kept
 * beside the labels rather than on them, because WHETHER a node takes them is decided per node: a
 * new node does from its first start, a node that ran before only when its operator approves each one
 * (default-caps.ts, default-caps-state.ts). defaultPolicy() is the code's starting point and carries
 * none, so a node without that decision behaves as it did.
 */
export const DEFAULT_LABEL_CAPS: Readonly<Record<string, AudienceLevel | null>> = {
  julkinen: null,
  sisainen: 'signed-in',
  luottamuksellinen: 'organism',
  'erittain-luottamuksellinen': 'organism',
};

export const DEFAULT_RULES: readonly ClassificationRule[] = [
  {
    id: 'henkilotunnus', name: 'Finnish personal identity code', kind: 'regex',
    pattern: '\\b\\d{6}[-+ABCDEFYXWVU]\\d{3}[0-9A-Y]\\b', flags: '', minLabel: 'erittain-luottamuksellinen', enabled: true,
  },
  {
    id: 'salaisuus', name: 'API key, token or private key', kind: 'regex',
    pattern: '(?:\\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,})|-----BEGIN [A-Z ]*PRIVATE KEY-----)',
    flags: '', minLabel: 'erittain-luottamuksellinen', enabled: true,
  },
  {
    id: 'salasana', name: 'Password in text', kind: 'regex',
    pattern: '(salasana|password|passwd|pwd)\\s*[:=]\\s*\\S{4,}', flags: 'i', minLabel: 'erittain-luottamuksellinen', enabled: true,
  },
  {
    id: 'iban', name: 'Bank account number (IBAN)', kind: 'regex',
    pattern: '\\b(?:FI\\d{16}|FI\\d{2}(?: \\d{4}){3} \\d{2}|[A-Z]{2}\\d{2}(?: [A-Z0-9]{4}){3,7}(?: [A-Z0-9]{1,3})?)\\b',
    flags: '', minLabel: 'luottamuksellinen', enabled: true,
  },
  {
    id: 'sahkoposti', name: 'E-mail address', kind: 'regex',
    // A match starts only where a local part starts: without the lookbehind every position of a long
    // run of letters was a new start, 175 ms on 20 000 characters and 17 s on 200 000 (measured).
    pattern: '(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z][A-Za-z0-9-]*(?:\\.[A-Za-z0-9-]+)*\\.(?!(?:js|mjs|cjs|css|json|ts|html?|min|map|png|svg)\\b)[A-Za-z]{2,}\\b',
    flags: '', minLabel: 'luottamuksellinen', enabled: true,
  },
];

/** Spec §4.1: 100 labels and 500 rules per level unless the operator sets other numbers. */
export const DEFAULT_LIMITS: Readonly<PolicyLimits> = { labels: 100, rules: 500 };

/** A fresh copy of the node's default policy, safe for the caller to change. */
export function defaultPolicy(): ClassificationPolicy {
  return {
    labels: DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name } })),
    rules: DEFAULT_RULES.map(r => ({ ...r })),
    limits: { ...DEFAULT_LIMITS },
    defaultLabel: 'sisainen',
    aiMode: 'suggest',
    aiThreshold: 0.85,
    auditRetentionDays: 365,
    classifier: { ...DEFAULT_CLASSIFIER, onWrite: [] },
  };
}

/** The label with this id, active or retired, or undefined. */
export function labelById(policy: ClassificationPolicy, id: string | null | undefined): ClassificationLabel | undefined {
  return id ? policy.labels.find(l => l.id === id) : undefined;
}
