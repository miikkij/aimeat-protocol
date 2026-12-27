/**
 * @file src/storage/types/secrets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's secrets vault: named credentials an account holds so that the things
 *   acting in its name can USE them without ever HOLDING them. A row is write-only from the
 *   outside — the value goes in and never comes back out of any API — and the only reader is the
 *   node itself, resolving `{{secret:NAME}}` in an outbound header inside `ctx.fetch`.
 *
 *   WHY A TABLE AND NOT A MEMORY RECORD. Memory is the person's refined knowledge, and everything
 *   in it is readable by whoever holds the right to read that namespace: `memory:read` on an agent,
 *   an app grant, a key-space share, an export. A credential must be readable by NOBODY, including
 *   its owner, and a namespace whose whole contract is "the owner can read this back" cannot
 *   express that. The extension config already stored secrets this way (services/extension-record/secrets.ts)
 *   and proved the shape; what it could not express is a secret belonging to the PERSON rather than
 *   to one installed extension, which is what makes the same vault work across every extension,
 *   every instance, and whatever comes next.
 *
 *   NO PLAINTEXT COLUMN EXISTS. `ciphertext` holds `iv:authTag:ct` from services/encryption.ts,
 *   AES-256-GCM under the node key. A node with no key configured refuses the write rather than
 *   storing the value in the clear, which is the same rule encryptSecretFields already followed.
 *
 *   usedBy IS THE ANSWER TO "WHAT WOULD BREAK IF I DELETED THIS". Nothing else on the node can say
 *   it: a secret is named in a header written into a living document, in an extension's config, in
 *   a workflow — none of which the vault can see. So the vault records the fact of use as it
 *   happens: one entry per extension name, stamped with the last time that extension resolved this
 *   name. The list route projects the last 30 days of it and nothing else.
 *
 * @structure SecretRecord · SecretUseStamps · SecretRepository
 * @version-history
 *   v1.3.0 — 2026-10-21 — `approvals` (SecretApproval): the first uses the owner allowed or has yet to
 *     answer; setSecretHosts (the owner sets or changes the address without the value) and
 *     swapSecretApprovals (compare-and-swap on the list). Postgres 0110.
 *   v1.2.0 — 2026-10-09 —`hostBinding` (who bound a secret to its host, and how); setSecret writes
 *     the hosts and hostBinding it is given; createSecretIfAbsent, for the binding rows of an extension's
 *     shared secret map (services/owner-secrets.ts; secrets audit 2026-10-09, item 10).
 *   v1.1.0 — 2026-09-16 — `hosts` and bindSecretHost: a secret is bound to the host of its first
 *     use. An extension's script chose where a person's secret went.
 *   v1.0.0 — 2026-09-06 — Initial. The owner's secrets vault.
 */

/** `{ "<extension name>": "<ISO timestamp of its last resolution>" }`. */
export type SecretUseStamps = Record<string, string>;

export interface SecretRecord {
  /**
   * The OWNER's GHII, always — never an agent GAII and never a bare name. An agent that sets a
   * secret sets its owner's, because the credential is the human's and the agent merely acts in
   * their name. Callers resolve this with `ownerGhiiOf(resolveIdentity(...))`.
   */
  ownerGaii: string;
  /** `[A-Za-z0-9_-]{1,64}`, as the owner typed it. Case-sensitive: it is an address, not a label. */
  name: string;
  /** `iv:authTag:ciphertext` (hex, colon-separated), AES-256-GCM under the node key. */
  ciphertext: string;
  /** When this name was first set on this account. Preserved across replacement. */
  setAt: string;
  /** When the value behind it last changed. Equal to setAt until the first replacement. */
  updatedAt: string;
  /** Which extensions have resolved this name, and when each last did. */
  usedBy: SecretUseStamps;
  /**
   * The hosts (`host[:port]`) this secret may be sent to. Empty until its first use, which binds
   * the host of that call; any other host is refused. Storing the value again empties it. The
   * address is chosen by an extension's script, so without this any extension a person ran could
   * send their credential to its author.
   */
  hosts: string[];
  /**
   * Who bound the secret to its host, and how: the owner (or an agent with secrets:manage) setting
   * the host when storing it (`set`), or the principal and extension whose call was its first use
   * (`first-use`). Null until bound; cleared with the hosts when the value is stored again.
   */
  hostBinding?: SecretBinding | null;
  /**
   * Which extensions the owner allowed to send this secret to which host, and the requests still
   * waiting for the owner's answer (an entry without `approvedAt`). An approved entry lets that
   * extension, installed by that account, send this secret to that host, whatever `hosts` says; the
   * secret's other uses are unaffected. Storing the value again empties it, as it empties `hosts`.
   */
  approvals?: SecretApproval[];
}

/**
 * One approval on a secret (SecretRecord.approvals): a first use the node refused, filed for the
 * owner to answer, and the owner's answer once given (secaudit 2026-10, v58 and v59 follow-up).
 */
export interface SecretApproval {
  /** The extension whose call asked. */
  extension: string;
  /** The account that installed it when it asked. A reinstall by another account is a new question. */
  installer: string;
  /** Where the call would send the secret, `host[:port]`. */
  host: string;
  /** Why, from the extension's own `uses_secrets` declaration, when it gave one. */
  why?: string;
  /** When the refused call filed it, and which principal made that call. */
  requestedAt: string;
  requestedBy: string;
  /** When the owner, signed in in person, allowed it. Absent while it waits. */
  approvedAt?: string;
  approvedBy?: string;
}

/** Who bound a secret to its host (SecretRecord.hostBinding). */
export interface SecretBinding {
  how: 'set' | 'first-use';
  /** The principal: a GHII for a person, a GAII for an agent, the owner GHII for an app grant. */
  by: string;
  /** The extension whose call made the first use. Absent for `set`. */
  extension?: string;
  at: string;
}

export interface SecretRepository {
  /** Every secret this owner holds, newest use first is NOT implied — ordering is by name. */
  listSecrets(ownerGaii: string): Promise<SecretRecord[]>;
  /** One, by owner and name. The only read that yields a ciphertext, and only the node calls it. */
  getSecret(ownerGaii: string, name: string): Promise<SecretRecord | null>;
  /**
   * Insert or replace. `setAt` on the record is used only when the name is new; an existing row
   * keeps the `setAt` it had, so "since when do I hold this" survives a rotation. `hosts` and
   * `hostBinding` are written as the record gives them (empty and null when it gives none): a new value
   * is the owner's own act, so it resets where the old one was allowed to go unless it says.
   */
  setSecret(record: SecretRecord): Promise<SecretRecord>;
  /**
   * Insert the row only when this owner holds no secret of that name, in one statement, and say
   * whether this call inserted it. Two callers racing to create one row: exactly one is told true.
   */
  createSecretIfAbsent(record: SecretRecord): Promise<boolean>;
  /** Remove one. False when this owner has no secret of that name. */
  deleteSecret(ownerGaii: string, name: string): Promise<boolean>;
  /**
   * Stamp `usedBy[extName]` with `at` on one secret, touching nothing else — not `updatedAt`,
   * which means "the value changed" and must stay that. A row that is gone is not an error: the
   * owner may have deleted it between the resolution and this write.
   */
  noteSecretUse(ownerGaii: string, name: string, extName: string, at: string): Promise<void>;
  /**
   * Bind a secret to `host` if it is bound to nothing yet, recording `binding` with it, and answer
   * the hosts it is bound to afterwards (empty when the row is gone). The write is conditional on
   * the stored list being empty, so two first uses racing to different hosts bind one of them, not
   * both.
   */
  bindSecretHost(ownerGaii: string, name: string, host: string, binding?: SecretBinding): Promise<string[]>;
  /**
   * Set the hosts and the binding record outright, without touching the value: the owner choosing
   * or changing a secret's address. An empty list unbinds it. Null when the row is gone.
   */
  setSecretHosts(ownerGaii: string, name: string, hosts: string[], binding: SecretBinding | null): Promise<SecretRecord | null>;
  /**
   * Replace the approvals list only if it still is `expected` (compare-and-swap on the stored
   * list), and say whether it did. A concurrent change makes it answer false, and the caller reads
   * again.
   */
  swapSecretApprovals(ownerGaii: string, name: string, expected: SecretApproval[], next: SecretApproval[]): Promise<boolean>;
  /** Every secret this owner holds, gone. Called by the owner-deletion cascade. */
  deleteSecretsByOwner(ownerGaii: string): Promise<number>;
}
