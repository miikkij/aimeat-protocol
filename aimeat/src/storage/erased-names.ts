/**
 * @file src/storage/erased-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What becomes of an erased account's name inside a value of somebody else's record: a list
 *   of marks, a label's suggestion and history, an approval's texts and arguments. The columns that hold
 *   one identity and nothing else are decided by the list in erased-account-records.ts; these need the
 *   value read, changed and written back, and both providers take the change from here.
 *
 *   A name is released for reuse after an erasure, so a name that stays is read as the next holder. The
 *   record stays, and the name in it becomes the erasure's pseudonym (erased-party.ts), one for the
 *   person and their agents. A mark goes, because a mark is nothing but its name. A question nobody has
 *   decided, asked by the erased account, goes too: nobody is left to use the answer.
 *
 *   `upTo` is for the pass after the erasure's commit, when a new account may hold the name already: only
 *   what was written up to that account's creation is the erased one's.
 *
 *   The values are other people's, so nothing here takes their shape for given: a part that is not built as
 *   the node builds it stays as it is, and no value stops an erasure.
 * @structure ErasedNames · erasedNames · ACCOUNT_NAME_FIELDS · mapJsonStrings · namePatterns · withoutPartyMarks ·
 *   LabelNames · labelWithoutParty · ApprovalNames · approvalWithoutParty
 * @usage const left = approvalWithoutParty(row, erasedNames(name, ghiis, pseudonym)); // 'delete' | row | null
 * @version-history
 *   v1.1.0 — 2026-12-26 — A value of any shape and depth is read without an error (mapJsonStrings), and a waiting
 *     approval of somebody else keeps the address of its record, so it can still be decided (security review
 *     portion 59, change-prover).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 59, F-29bd08f5de, F-1b581e15b8, C3).
 */
import { isPartyIdentity } from './erased-party.js';
import type { Reactions } from './board-changes.js';
import type { ContentLabelEvent, ContentLabelSuggestion } from './types/content-labels.js';

/** The object keys whose string value names an account by its bare name. */
export const ACCOUNT_NAME_FIELDS: ReadonlySet<string> = new Set([
  'author', 'authorName', 'createdBy', 'updatedBy', 'writtenBy', 'publishedBy', 'approvedBy', 'decidedBy',
  'reviewedBy', 'resolvedBy', 'grantedBy', 'by', 'actor', '_actor', 'owner', 'ownerName', 'from', 'requester', 'assignee',
]);

/** The erased account, and what its name becomes in a record that stays. */
export interface ErasedNames {
  name: string;
  ghiis: string[];
  pseudonym: string;
  /** Whether a stored value is the person or an agent of theirs. Anything but a text is neither. */
  is(identity: unknown): boolean;
  /** Whether something written at `at` is the erased account's: false only after a new holder's creation. */
  within(at: string | Date | null | undefined): boolean;
  /** A text with every full identity of the party replaced. A bare name in running text stays: it may be a word. */
  text(s: string): string;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function erasedNames(name: string, ghiis: string[], pseudonym: string, upTo: string | null = null): ErasedNames {
  // `<agent>#name@node` or `name@node`, not as a part of a longer name, address or node id.
  const full = ghiis.length
    ? new RegExp(`(?<![a-z0-9._+-])(?:[^\\s#@"'<>(),]{1,96}#)?(?:${ghiis.map(escapeRegExp).join('|')})(?![a-z0-9-]|\\.[a-z0-9])`, 'giu')
    : null;
  const limit = upTo === null ? null : new Date(upTo).getTime();
  return {
    name, ghiis, pseudonym,
    is: id => typeof id === 'string' && isPartyIdentity(id, name, ghiis),
    within: at => limit === null || (!!at && new Date(at).getTime() <= limit),
    text: s => (full ? s.replace(full, pseudonym) : s),
  };
}

/**
 * A JSON value with `text` applied to every string in it; the value itself when no string changed. `inside`
 * gives the state of a part from the state of what holds it and the part's key (null in a list). With a list
 * of its own in place of recursion: a request may store a value nested deeper than the call stack.
 */
export function mapJsonStrings<S>(
  value: unknown, root: S, inside: (state: S, key: string | null) => S, text: (s: string, state: S) => string,
): unknown {
  if (typeof value === 'string') return text(value, root);
  if (!value || typeof value !== 'object') return value;
  type Node = Record<string, unknown>;
  const copyOf = (v: object): Node => (Array.isArray(v) ? [...v] as unknown as Node : { ...v });
  const out = copyOf(value);
  const open: Array<{ node: Node; state: S }> = [{ node: out, state: root }];
  let changed = false;
  for (let at = open.pop(); at; at = open.pop()) {
    const { node, state } = at;
    const list = Array.isArray(node);
    for (const key of Object.keys(node)) {
      const v = node[key];
      if (typeof v === 'string') {
        const next = text(v, inside(state, list ? null : key));
        if (next !== v) { node[key] = next; changed = true; }
      } else if (v && typeof v === 'object') {
        const copy = copyOf(v);
        node[key] = copy;
        open.push({ node: copy, state: inside(state, list ? null : key) });
      }
    }
  }
  return changed ? out : value;
}

/**
 * LIKE patterns, escaped with a backslash, that a JSON value naming the party matches as text: a whole
 * string that is the bare name, and any text with the GHII. They choose the rows to read; the functions
 * below decide on the parsed value. `text` above ignores case, so a row it is applied to is chosen without
 * regard to case too (LIKE in SQLite, ILIKE in PostgreSQL).
 */
export function namePatterns(name: string, ghiis: string[]): string[] {
  const esc = (s: string): string => s.replace(/[\\%_]/g, m => `\\${m}`);
  return [`%"${esc(name)}"%`, ...[...new Set(ghiis)].map(g => `%${esc(g)}%`)];
}

/** The marks without the party's, or null when it gave none. A mark nobody holds any more goes. */
export function withoutPartyMarks(record: Reactions, who: ErasedNames): Reactions | null {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return null;
  const entries = Object.entries(record);
  // Another person's post may hold a mark that is no list, or something in the list that is no text.
  if (!entries.some(([, by]) => Array.isArray(by) && by.some(who.is))) return null;
  return Object.fromEntries(entries.map(([mark, by]) => [mark, Array.isArray(by) ? by.filter(g => !who.is(g)) : by] as const)
    .filter(([, by]) => !Array.isArray(by) || by.length));
}

/** The parts of a stored classification label that name who set or proposed it. */
export interface LabelNames {
  setBy: string;
  suggestion: ContentLabelSuggestion | null;
  history: ContentLabelEvent[];
  updatedAt: string;
}

/** The label with the party's name replaced, or null when nothing in it names the party. */
export function labelWithoutParty(row: LabelNames, who: ErasedNames): Omit<LabelNames, 'updatedAt'> | null {
  const named = (by: string, at: string): boolean => who.is(by) && who.within(at);
  const setBy = named(row.setBy, row.updatedAt) ? who.pseudonym : row.setBy;
  const suggestion = row.suggestion && named(row.suggestion.by, row.suggestion.at) ? { ...row.suggestion, by: who.pseudonym } : row.suggestion;
  const events: Array<ContentLabelEvent | null> = Array.isArray(row.history) ? row.history : [];
  const next = events.map(e => (e && named(e.by, e.at) ? { ...e, by: who.pseudonym } : e));
  const renamed = next.some((e, i) => e !== events[i]);
  // A history that is no list, or that names nobody, is written back as it was.
  const history = renamed ? next as ContentLabelEvent[] : row.history;
  const changed = setBy !== row.setBy || suggestion !== row.suggestion || renamed;
  return changed ? { setBy, suggestion, history } : null;
}

/** The parts of a stored approval that name a person. */
export interface ApprovalNames {
  actor: string;
  status: string;
  decidedBy: string | null;
  prompt: string | null;
  resolutionNote: string | null;
  arguments: Record<string, unknown> | null;
}

/** Fields of an approval's arguments by name; '[]' is every entry of a list, true a field that holds an address. */
type AddressFields = true | { readonly [field: string]: AddressFields };
/**
 * The arguments the node finds a record by when the approval is decided or shown: the workspace of every
 * approval; the record of a publish (routes/organisms/gates.ts, workspace/operations/publish-approval.ts); what a held
 * act is about (place/agent-policy.ts HeldTarget, read by organism/operations/approval-context.ts); and the document
 * space and the documents of a suggested change of sections (workspace/operations/suggestions.ts). Every other argument
 * is a text, a name or a digest. The holder in a publish's `draft` is none of them: a draft the erased
 * account held is no longer under its name.
 */
const APPROVAL_ADDRESSES: AddressFields = {
  ws: true, namespace: true, instance: true, space: true,
  target: { key: true, namespace: true, ids: { '[]': true }, keys: { '[]': true } },
  ops: { '[]': { doc: true } },
};
const addressIn = (fields: AddressFields | null, key: string): AddressFields | null =>
  (fields && fields !== true && Object.hasOwn(fields, key) ? fields[key]! : null);

/**
 * An approval's arguments with the party's identities replaced in every string, and the bare name in a field
 * for a name. While the approval waits (`open`), an address stays: a record of somebody else may have the
 * identity in its key, the key keeps it, and with another address the approval would lead to no record.
 */
function argumentsWithoutParty(value: unknown, who: ErasedNames, open: boolean): unknown {
  interface At { nameField: boolean; address: AddressFields | null }
  return mapJsonStrings<At>(value, { nameField: false, address: open ? APPROVAL_ADDRESSES : null },
    (at, key) => ({ nameField: key === null ? at.nameField : ACCOUNT_NAME_FIELDS.has(key), address: addressIn(at.address, key ?? '[]') }),
    (s, at) => (at.address === true ? s : at.nameField && s === who.name ? who.pseudonym : who.text(s)));
}

/**
 * What an approval becomes: 'delete' for a question of the party that waits, the row with the name
 * replaced, or null when nothing in it names the party. The status, the time and the action stay, so a
 * decision that was made still stands, and a question of somebody else keeps its address and can be decided.
 * The actor is part of what an approval is matched by (services/place/held-approval.ts), so an approved
 * ask passes for nobody after this.
 */
export function approvalWithoutParty(
  row: ApprovalNames & { createdAt: string | Date; updatedAt: string | Date; decidedAt: string | Date | null }, who: ErasedNames,
): 'delete' | ApprovalNames | null {
  const asked = who.is(row.actor) && who.within(row.createdAt);
  if (asked && row.status === 'pending') return 'delete';
  const texts = who.within(row.updatedAt);
  // The node writes a suggestion's question as "<account> suggests …" (services/workspace/operations/suggestions.ts).
  const opened = (s: string): string => (asked && s.startsWith(`${who.name} suggests `) ? who.pseudonym + s.slice(who.name.length) : s);
  const next: ApprovalNames = {
    actor: asked ? who.pseudonym : row.actor,
    status: row.status,
    decidedBy: who.is(row.decidedBy) && who.within(row.decidedAt) ? who.pseudonym : row.decidedBy,
    prompt: texts && row.prompt ? who.text(opened(row.prompt)) : row.prompt,
    resolutionNote: texts && row.resolutionNote ? who.text(row.resolutionNote) : row.resolutionNote,
    arguments: texts ? argumentsWithoutParty(row.arguments, who, row.status === 'pending') as ApprovalNames['arguments'] : row.arguments,
  };
  const same = next.actor === row.actor && next.decidedBy === row.decidedBy && next.prompt === row.prompt
    && next.resolutionNote === row.resolutionNote && next.arguments === row.arguments;
  return same ? null : next;
}
