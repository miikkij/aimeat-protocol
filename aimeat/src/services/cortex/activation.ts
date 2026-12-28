/**
 * @file src/services/cortex/activation.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Cortex extension activation/deactivation logic — materialises (and tears down)
 *   schemas, ontologies, prompts, actions, boards, seed-data and lib registrations. Extracted
 *   from src/routes/cortex.ts to satisfy max-file-lines.
 * @version-history
 *   2026-12-28 — A deactivation leaves the deactivator's own lock on a pattern where the installing account
 *     has the row the activation set (ownSchemaRows; security review portion 87, F-3). An activation records
 *     when it wrote each private part (partsWrittenAt), so parts.ts sees what its account wrote since (C-1, C-3).
 *   2026-12-27 — activationRefusal refuses with 403 RESERVED_KEY a seed-data key only the node writes, one in
 *     the skill registry and one in an organism space, the rule a package memory component is refused by
 *     (utils/reserved-keys.ts isReservedServerKey; reservedSeedRefusal; F-dd64cd2dc2). The ontology, prompt,
 *     action, seed post and seed-data writes are made while the account stands (account.write), as the locks
 *     and the board were, so an erasure during an activation leaves none of them (F-ef87233456). Security
 *     review portion 71.
 *   2026-12-26 — The ontologies, prompts and seed-data an activation writes answer to the memory limits of
 *     the principal they are stored under, for the whole set before the first write (activationMemoryCeilings,
 *     services/memory/ceilings.ts), and a refusal is 413 QUOTA_EXCEEDED; activateExtension takes the room for
 *     them (services/quota/room.ts) and throws a refusal with its status and code (ActivationRefusedError).
 *     A redeploy asks the same through activationRefusal (security review portion 71, Q3; U5 decision 17).
 *   2026-12-26 — The size of the schema locks is asked with their number (services/place/lock-room.ts;
 *     security review portion 72, F-8b85baf2ef).
 *   2026-12-26 — A deactivation leaves the lock on an organism's keys when neither its setter nor the
 *     deactivating account manages the place any more (security review portion 65, F-d321cad7d1).
 *   2026-12-26 — A seed row is written on the version that was read (parts.ts storeSeed). Every activation
 *     records under whom it stored the parts (partsHolders), an operator's of another account's cortex too.
 *   2026-12-25 — The schema locks are stored only while the activating account and the installer stand
 *     (security review portion 59).
 *   2026-12-25 — A board is stored only while the activating account stands (security review portion 58, C1).
 *   2026-12-25 — The limit is the account's own number where it held more before locks were per account
 *     (accountLockMax), so its cortex redeploys.
 *   2026-12-25 — The seed data, prompts, ontologies, actions and boards of a private cortex are its
 *     account's alone, for a cortex that carries `partsFollowVisibility` (services/cortex/parts.ts).
 *   2026-12-25 — A schema component locks the activating account's own records; an operator's activation
 *     locks node-wide, and so does its redeploy (`nodeWideLocks`). A deactivation removes the rows of
 *     either kind (Core 6.6; services/schema-lock/place.ts). An operator who activates another person's
 *     cortex locks that person's records, in that person's name, where the person may set the lock.
 *   2026-12-25 — The schema locks are stored first and together, inside the account's limit, and the limit
 *     is asked for all of them at once (services/schema-lock/limit.ts): one cortex could take an account
 *     past it. A redeploy names the operator's node-wide locks that stay so (`ActivationLocks.stays`):
 *     one by the operator's agent took them off every other account.
 *   2026-11-21 — A board removed on deactivation takes its posts' content risk marks with it.
 *   2026-11-13 — Moved unchanged from src/routes/cortex/activation.ts: it reads no request and every
 *     import is a service, so the cortex lifecycle service no longer imports a route file (structure
 *     programme 2026-11, unit 4).
 *   2026-10-25 — Board and action ids take the cortex name through idStemOf, so a cortex named
 *     `<owner>/<name>` makes `cortex-<owner>-<name>-<component>` and no id carries a slash; a bare
 *     name gives the id it always gave (owner namespaces wish, secaudit2026oct22).
 *   2026-10-24 — activationRefusal answers 409 BOARD_ID_TAKEN when a board-template's derived board id
 *     is a board of another account, activateExtension does not record such a board, and
 *     deactivation deletes only the boards a principal of the installing account or the deactivator
 *     holds (secaudit2026oct22, cortex-activation-adopts-foreign-board-id). activationRefusal takes
 *     the record's installedBy.
 *   2026-10-16 — activationRefusal asks the schema lock rule for every schema component
 *     (services/schema-lock/rule.ts) and refuses a lock another account holds on the same pattern;
 *     deactivation deletes only the rows of its recorded patterns that the installing account still
 *     holds, one (key, apply_to) at a time (QA audit S7-01).
 *   v1.6.1 — 2026-10-11 — A cortex action declares `pricing.tollMorsels: 0` (the field was
 *     `baseMorsels`; a morsel is pacing, not a price).
 *   v1.6.0 — 2026-09-26 — A record stored without `actionProvider` has each action deleted under
 *     every principal of the account that installed the cortex (its bare name, GHII, agents and
 *     ecosystem apps) and under the deactivator's own two. The prompts and ontologies an activation
 *     wrote are deleted under the deactivating principal and every principal of that account, so a
 *     teardown finds them whoever activated the cortex (secaudit 2026-09, R4 4a).
 *   v1.5.0 — 2026-09-26 — Activation records the identity it published the actions under
 *     (`actionProvider` in the artifacts), and deactivation deletes them under it, whoever
 *     deactivates: the person after their agent, an operator after the owner. A record stored without
 *     it keeps the v1.4.0 rule (secaudit 2026-09, R3 7c).
 *   v1.4.0 — 2026-09-26 — Activation and deactivation take a CortexActor: the acting principal
 *     (`gaii`) and its resolved identity (`identity`). An action is published under the resolved
 *     identity, as POST /v1/actions publishes one, so the work doors find it. Deactivation deletes
 *     each action under the resolved identity and under the acting principal (secaudit 2026-09, R3 7c).
 *   v1.3.0 — 2026-09-24 — The ceiling pre-pass is activationRefusal(), exported, so a cortex redeploy
 *     asks it before it swaps libs, stores the manifest and tears the old activation down
 *     (db8a5635a633). It takes the activation a redeploy replaces, whose boards go first.
 *   v1.2.0 — 2026-09-14 — The public-board ceiling is asked BEFORE the component walk, for all the
 *     new public boards at once. It was asked at the board-template case, in the middle of the walk,
 *     and a refusal there is a throw: every schema, prompt, action and ontology listed before that
 *     template was already written and nothing recorded it. Invariant 14, refuse before you write.
 *   v1.1.0 — 2026-09-08 — An activated ontology carries a `skos` rendering beside its `concepts`.
 *     The old shape was a concept scheme under names no SKOS tool recognises, so nothing outside
 *     this repo could read it and it could not be pointed at an outside vocabulary. `concepts` is
 *     unchanged, so nothing that reads it notices.
 *   v1.0.0 — 2026-07-13 — Extracted from src/routes/cortex.ts (max-file-lines)
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, CortexExtensionRecord, CortexActivationArtifacts, MemoryRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { accountsNow, type AccountsNow } from '../account/late-write.js';
import { idStemOf } from '../component-address/address.js';
import { publicBoardCeiling, type BoardWriteRefusal } from '../boards/write.js';
import { cortexOntologyToSkos } from './ontology-skos.js';
import { keptPartsHolders, partsArePrivate, partsPlace, seedUntouched, storeSeed, writtenKey, type PartsPlace } from './parts.js';
import { forgetBoardClosed } from '../boards/closed-by-account.js';
import { memoryCeilings, type CeilingResult, type PlannedWrite } from '../memory/ceilings.js';
import { memoryRoom, reserveRoom } from '../quota/room.js';
import { accountPrincipals } from '../owner-scope/owner-identity.js';
import { keepsPlaceLock, schemaLockRefusal } from '../schema-lock/rule.js';
import { isOwnersLock } from '../component-memory/package-component-collisions.js';
import { lockAccountFor } from '../schema-lock/account.js';
import { accountLockLimit, accountLockMax, SchemaLockLimitError, type LockRow } from '../schema-lock/limit.js';
import { libraryLockRefusal, lockPlace, storeLocks } from '../schema-lock/place.js';
import { lockRoom } from '../place/lock-room.js';
import { currentNodeId, localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { isReservedServerKey } from '../../utils/reserved-keys.js';
import { dropPersonRiskPrefix } from '../content-risk/risk-keys.js';

// ── Activation Logic ──

/**
 * Who an activation acts as, in the two forms it records.
 *
 * `gaii` is the acting principal as the token names it: a person's bare account name, an agent's
 * GAII. The schema locks, the prompt, ontology and seed-data memory and the boards are recorded
 * under it; what a private cortex makes is recorded under the installer's identity (parts.ts
 * partsPlace). A teardown removes the schema locks and boards by key, and the prompt and ontology
 * memory under it and under every principal of the installing account.
 *
 * `identity` is the resolved identity (utils/gaii.ts resolveIdentity): a person's GHII, an agent's
 * GAII. A published action is keyed on it, as POST /v1/actions keys one, because every work door
 * finds a provider's actions and work under that identity. The activation records it as the
 * artifacts' `actionProvider`, and a teardown deletes the actions there.
 */
export interface CortexActor {
  gaii: string;
  identity: string;
  /** The activating account and the installer, read when the request started; absent: read at the activation. */
  accounts?: AccountsNow;
}

/** Whose records an activation's schema locks govern. */
export interface ActivationLocks {
  /**
   * They govern every account, and the account's limit does not hold them: what an operator sets. A
   * redeploy asks the stricter ceilings (isOperator false) and still puts an operator's locks back.
   */
  nodeWide: boolean;
  /** Locks that stay node-wide whoever redeploys (services/schema-lock/place.ts operatorNodeWideLocks). */
  stays?: ReadonlySet<string>;
}

type SchemaComponent = Extract<CortexExtensionRecord['components'][number], { type: 'schema' }>;

/** The lock each schema component sets. */
export function schemaLocksOf(ext: Pick<CortexExtensionRecord, 'components'>): LockRow[] {
  return ext.components.filter((c): c is SchemaComponent => c.type === 'schema').map(c => ({ keyPattern: c.key_pattern, applyTo: c.apply_to }));
}

/** What the questions before an activation read of the cortex. The artifacts say which seeds its account changed. */
type ActivationAsked = Pick<CortexExtensionRecord, 'name' | 'components' | 'installedBy' | 'visibility' | 'partsFollowVisibility'>
  & Partial<Pick<CortexExtensionRecord, 'activationArtifacts'>>;

/**
 * What activating `ext` would refuse, asked without writing anything: the public-board ceiling,
 * for all of its NEW public boards at once (asking per board would count the same free slot
 * several times over). activateExtension asks it before its component walk; a cortex redeploy asks
 * it before it swaps a byte (routes/cortex.ts upsertCortex).
 *
 * `replacing` is an activation torn down before this one runs, as a redeploy tears down the old one:
 * its boards and schema locks are deleted first, so they are neither "already there" nor held against
 * the ceiling.
 */
export async function activationRefusal(
  ext: ActivationAsked,
  config: AimeatConfig,
  storage: Storage,
  gaii: string,
  isOperator = false,
  replacing?: Pick<CortexExtensionRecord, 'components' | 'activationArtifacts'>,
  locks: ActivationLocks = { nodeWide: isOperator },
): Promise<BoardWriteRefusal | null> {
  // The schema locks first: who may lock each pattern, and the locks of another account it would
  // replace, shadow or sit under (services/schema-lock/rule.ts, the rule PUT /v1/memory/:key/schema
  // asks). The activation set locks with no check, so a cortex replaced another account's lock and
  // its deactivation deleted it (QA audit S7-01).
  const schemaRefusal = await activationSchemaRefusal(ext, config, storage, gaii, isOperator, replacing, locks);
  if (schemaRefusal) return schemaRefusal;

  const boardRefusal = await foreignBoardRefusal(ext, storage, gaii);
  if (boardRefusal) return boardRefusal;

  const reserved = reservedSeedRefusal(ext);
  if (reserved) return reserved;

  // The memory the activation writes, asked of the principal it is stored under.
  const memory = await activationMemoryCeilings(ext, config, storage, memoryHolder(ext, gaii, config.nodeId));
  if (!memory.ok) return memoryRefusal(memory.refusal);

  // Every board of a private cortex opens private, so none counts against the ceiling (parts.ts).
  if (partsArePrivate(ext)) return null;

  const leaving = new Set(replacing?.activationArtifacts.boardIds ?? []);
  let wanted = 0;
  for (const comp of ext.components) {
    if (comp.type !== 'board-template' || comp.visibility !== 'public') continue;
    const boardId = `cortex-${idStemOf(ext.name)}-${comp.name}`;
    if (!leaving.has(boardId) && await storage.getBoard(boardId)) continue;   // already there, and staying
    wanted++;
  }
  if (wanted === 0) return null;
  return publicBoardCeiling({ storage, config }, { gaii, roles: isOperator ? ['operator'] : [] }, 'public', wanted, leaving);
}

type Component = CortexExtensionRecord['components'][number];

/**
 * 403 RESERVED_KEY when a seed-data entry writes a key the node reads and acts on (utils/reserved-keys.ts
 * isReservedServerKey, the rule a package's memory component is refused by). The ontology and prompt keys
 * are the cortex's own (`__cortex__/<name>/…`), so only seed-data can name one. The activation wrote seed
 * rows straight to storage, so a cortex, and an agent holding cortex:write but not memory:write, wrote a
 * key that no memory route accepts from it (security review portion 71, F-dd64cd2dc2).
 */
function reservedSeedRefusal(ext: Pick<CortexExtensionRecord, 'components'>): BoardWriteRefusal | null {
  // The rule a package's memory component is refused by (component-memory/package-memory-component.ts):
  // a key the node trusts, the person's skill registry, whose records the person's AI reads as the node's
  // own guide, and an organism's namespace, which needs membership.
  const why = (key: string): string | null => isReservedServerKey(key)
    ? 'which this node reads to decide what it does'
    : key.startsWith('skills.') ? 'which is in your skill registry, read by your AI as a guide of this node'
      : key.startsWith('organism.') ? 'which is in an organism\'s space, written only through its membership' : null;
  for (const comp of ext.components) {
    if (comp.type !== 'seed-data') continue;
    const entry = comp.entries.find(e => why(e.key) !== null);
    if (!entry) continue;
    return {
      ok: false, status: 403, code: 'RESERVED_KEY',
      message: `This cortex's seed-data writes the key "${entry.key}", ${why(entry.key)}, so a cortex cannot write it. `
        + 'Nothing was written. Remove that entry, or give it a key of your own.',
    };
  }
  return null;
}

/** The memory record an ontology component is stored as. */
function ontologyValue(ext: Pick<CortexExtensionRecord, 'name'>, comp: Extract<Component, { type: 'ontology' }>) {
  // Both readings, side by side. `concepts` is byte-for-byte what it has always been, so a cortex
  // published months ago and anything reading that field are untouched; `skos` is the same content
  // under the names a SKOS reader knows, which is what lets an app point a cortex's vocabulary at an
  // outside one.
  return {
    name: comp.name,
    description: comp.description,
    concepts: comp.concepts,
    skos: cortexOntologyToSkos(comp, `${ext.name}/${comp.name}`),
  };
}

/** The memory record a prompt component is stored as. */
function promptValue(comp: Extract<Component, { type: 'prompt' }>) {
  return { name: comp.name, content: comp.content, variables: comp.variables };
}

/**
 * The principal an activation by `gaii` stores its memory parts under (parts.ts partsPlace). The resolved
 * identity is read from `gaii` as routes/cortex/caller.ts resolves it: an agent's GAII as it is, a
 * person's bare account name as their GHII.
 */
function memoryHolder(ext: Parameters<typeof partsPlace>[0], gaii: string, nodeId: string): string {
  return partsPlace(ext, { gaii, identity: gaii.includes('@') ? gaii : `${gaii}@${nodeId}` }, nodeId).owner;
}

/**
 * The memory limits of `holder` for every record an activation of `ext` writes there, all at once
 * (services/memory/ceilings.ts, the ceilings every memory write answers to): the value size, the key
 * limit and the byte quota. A later entry of one key replaces an earlier one, as the component walk
 * does. A private seed row the person changed since is not written (parts.ts storeSeed), so it is not
 * counted. Measures only.
 *
 * The activation wrote straight to storage, so a cortex grew the principal's memory past every limit,
 * and with each redeploy again (security review portion 71, Q3).
 */
async function activationMemoryCeilings(
  ext: ActivationAsked,
  config: AimeatConfig, storage: Storage, holder: string,
): Promise<CeilingResult> {
  const byKey = new Map<string, unknown>();
  const seeds = new Set<string>();
  for (const comp of ext.components) {
    if (comp.type === 'ontology') byKey.set(`__cortex__/${ext.name}/ontology/${comp.name}`, ontologyValue(ext, comp));
    else if (comp.type === 'prompt') byKey.set(`__cortex__/${ext.name}/prompts/${comp.name}`, promptValue(comp));
    else if (comp.type === 'seed-data') for (const entry of comp.entries) { byKey.set(entry.key, entry.value); seeds.add(entry.key); }
  }
  const known = new Map<string, MemoryRecord | null>();
  const planned: PlannedWrite[] = [];
  const isPrivate = partsArePrivate(ext);
  for (const [key, value] of byKey) {
    const row = await storage.getMemory(holder, key);
    known.set(key, row);
    if (isPrivate && seeds.has(key) && row && !seedUntouched(row, ext.name, ext)) continue;
    planned.push({ key, value });
  }
  if (planned.length === 0) return { ok: true, measured: { usedBytes: 0, addedBytes: 0 } };
  return memoryCeilings({ storage, config }, holder, planned, known);
}

/** The refusal of an activation whose memory does not fit, with the ceiling's own status and code. */
function memoryRefusal(refusal: { status: number; code: string; message: string }): BoardWriteRefusal {
  return {
    ok: false, status: refusal.status, code: refusal.code,
    message: `This cortex's ontologies, prompts and seed-data do not fit the memory limits: ${refusal.message.replace(/\.$/, '')}. `
      + 'Nothing was written. Make them smaller, or free memory first.',
  };
}

/**
 * An activation refused before its first write, with the refusal's status and code. A caller that does
 * not catch it answers with the refusal: the global error handler (middleware/fallback-handlers.ts) and
 * the MCP tools read `status` and `answerCode`.
 */
export class ActivationRefusedError extends Error {
  readonly status: number;
  readonly code: string;
  readonly answerCode: string;
  constructor(readonly refusal: { status: number; code: string; message: string }) {
    super(refusal.message);
    this.name = 'ActivationRefusedError';
    this.status = refusal.status;
    this.code = this.answerCode = refusal.code;
  }
}

/**
 * The principals whose board an activation of a cortex installed by `installedBy` may take as its
 * own and its teardown may delete: every principal of the installing account
 * (services/owner-scope/owner-identity.ts) and the acting principal (an operator acting for the owner).
 */
async function boardHolders(storage: Storage, installedBy: string, gaii: string): Promise<Set<string>> {
  return new Set([gaii, ...await accountPrincipals(storage, installedBy)]);
}

/**
 * 409 BOARD_ID_TAKEN when a board-template's board id is already a board of another account.
 *
 * The id is derived, `cortex-<cortex>-<component>`, so two cortexes can derive the same one
 * (`a-b` + `c` and `a` + `b-c`). Activation took an existing board of that id as its own and recorded
 * it, and the deactivation of the second cortex then deleted the first account's board and its posts
 * (secaudit2026oct22, cortex-activation-adopts-foreign-board-id). A board the installing account
 * holds is still taken as its own, which is what a re-activation and a redeploy do.
 */
async function foreignBoardRefusal(
  ext: Pick<CortexExtensionRecord, 'name' | 'components' | 'installedBy'>,
  storage: Storage,
  gaii: string,
): Promise<BoardWriteRefusal | null> {
  let holders: Set<string> | undefined;
  for (const comp of ext.components) {
    if (comp.type !== 'board-template') continue;
    const boardId = `cortex-${idStemOf(ext.name)}-${comp.name}`;
    const board = await storage.getBoard(boardId);
    if (!board) continue;
    holders ??= await boardHolders(storage, ext.installedBy, gaii);
    if (holders.has(board.ownerGaii)) continue;
    return {
      ok: false, status: 409, code: 'BOARD_ID_TAKEN',
      message: `This cortex would make the board "${boardId}", and a board with that id belongs to another account. `
        + `Rename the board-template component "${comp.name}" or the cortex.`,
    };
  }
  return null;
}

/**
 * The schema components' refusal, or null. `gaii` is the acting principal as the activation records
 * it: a person's bare account name or an agent's GAII. The same pattern under the same apply_to may
 * be replaced only when its holder is a principal of the activating account (isOwnersLock, the rule
 * the package path applies), or by the operator.
 */
async function activationSchemaRefusal(
  ext: Pick<CortexExtensionRecord, 'components'>,
  config: AimeatConfig,
  storage: Storage,
  gaii: string,
  isOperator: boolean,
  replacing: Pick<CortexExtensionRecord, 'components' | 'activationArtifacts'> | undefined,
  locks: ActivationLocks,
): Promise<BoardWriteRefusal | null> {
  const schemas = ext.components.filter((c): c is SchemaComponent => c.type === 'schema');
  if (schemas.length === 0) return null;
  const owner = localAccountName(gaii);
  const ownerGhii = `${owner}@${config.nodeId}`;
  const isAgent = gaii.includes('#');
  const caller = {
    principal: isAgent ? gaii : ownerGhii, owner, roles: isAgent ? ['agent'] : ['owner'], isOperator,
  };
  for (const comp of schemas) {
    const ruled = await schemaLockRefusal({ storage, config }, caller, comp.key_pattern, comp.apply_to, async () => isOperator, true);
    if (ruled) return { ok: false, status: ruled.status, code: ruled.code, message: ruled.message };
    const held = await storage.getSchema(comp.key_pattern, comp.apply_to);
    if (held && !isOperator && !isOwnersLock(held.lockedBy, owner, ownerGhii)) {
      return {
        ok: false, status: 403, code: 'SCHEMA_LOCKED_BY_OTHER',
        message: `This cortex would replace a structure lock that ${held.lockedBy} holds. Ask them to unlock it, or change the cortex to lock keys of your own.`,
      };
    }
  }
  if (locks.nodeWide) return null;
  // The limits of the account and of an organism, for all of the locks together, less the ones the redeploy removes.
  const recorded = new Set(replacing?.activationArtifacts.schemaKeys ?? []);
  const full = await libraryLockRefusal(storage, config, owner,
    schemas.map(c => ({ keyPattern: c.key_pattern, applyTo: c.apply_to, schemaJson: c.schema })),
    { leaves: replacing ? schemaLocksOf(replacing).filter(r => recorded.has(r.keyPattern)) : [], stays: locks.stays });
  return full ? { ok: false, status: full.status, code: full.code, message: full.message } : null;
}

/**
 * In whose name an activation sets a schema component's lock: the activating principal's, or the
 * installer's when an operator activates another person's cortex. In the operator's name the lock would
 * hold every account to one person's cortex, and that person could not activate it again. A lock the
 * installer may not set stays the operator's: a pattern over every key, or a key another account's
 * node-wide lock governs.
 */
async function activationLockHolder(
  ext: Pick<CortexExtensionRecord, 'installedBy'>,
  config: AimeatConfig,
  storage: Storage,
  gaii: string,
  nodeWide: boolean,
  at: { key_pattern: string; apply_to: 'exact' | 'prefix' },
): Promise<{ lockedBy: string; owner: string; isOperator: boolean }> {
  const acting = { lockedBy: gaii, owner: localAccountName(gaii), isOperator: nodeWide };
  const installer = localAccountName(ext.installedBy);
  if (installer === acting.owner || !lockAccountFor(at.key_pattern, installer, false)) return acting;
  const account = await storage.getOwner(installer);
  if (!account || isOperatorAccount(account)) return acting;
  const ghii = `${installer}@${config.nodeId}`;
  const held = await storage.getSchema(at.key_pattern, at.apply_to);
  if (held && !isOwnersLock(held.lockedBy, installer, ghii)) return acting;
  const refused = await schemaLockRefusal({ storage, config }, { principal: ghii, owner: installer, roles: ['owner'], isOperator: false },
    at.key_pattern, at.apply_to, async () => false, true);
  // The installer's own limit is not asked: it is the operator's to pass, as every other one is.
  return refused ? acting : { lockedBy: installer, owner: installer, isOperator: false };
}

/**
 * The pattern recorded in `schemaKeys`, and the rows of it this deactivation may remove: those that a
 * principal of the installing account holds, and those `gaii`, the deactivator, holds. The deactivator's go
 * only when the installing account has no row of its own on the pattern. When it has one, that is the lock
 * the activation set (activationLockHolder), and the deactivator's is a lock of their own.
 */
async function ownSchemaRows(
  ext: CortexExtensionRecord,
  storage: Storage,
  key: string,
  gaii: string,
  installers: ReadonlySet<string>,
): Promise<Array<{ applyTo: 'exact' | 'prefix'; account?: string }>> {
  const installer = localAccountName(ext.installedBy);
  const accounts = new Set([localAccountName(gaii), installer]);
  // The apply_to the cortex declared for this pattern, when its components still say; both rows
  // otherwise (a record from before the components were kept beside the artifacts).
  const declared = new Set(ext.components
    .filter((c): c is Extract<typeof c, { type: 'schema' }> => c.type === 'schema' && c.key_pattern === key)
    .map(c => c.apply_to));
  const rows: Array<{ applyTo: 'exact' | 'prefix'; account?: string }> = [];
  for (const applyTo of ['exact', 'prefix'] as const) {
    if (declared.size > 0 && !declared.has(applyTo)) continue;
    const own = await storage.getSchema(key, applyTo, installer);
    const installersOnly = !!own && installers.has(own.lockedBy);
    for (const account of [undefined, ...accounts]) {
      const row = await storage.getSchema(key, applyTo, account);
      if (!row || !(installers.has(row.lockedBy) || (!installersOnly && row.lockedBy === gaii))) continue;
      rows.push(account ? { applyTo, account } : { applyTo });
    }
  }
  return rows;
}

/**
 * Store the schema components' locks, all or none: SchemaLockLimitError when another request took the
 * account's last places after activationRefusal counted them.
 */
async function storeActivationLocks(
  ext: CortexExtensionRecord, config: AimeatConfig, storage: Storage, gaii: string, locks: ActivationLocks, now: string, account: AccountsNow,
): Promise<void> {
  const rows: Parameters<typeof storeLocks>[1][number][] = [];
  for (const comp of ext.components) {
    if (comp.type !== 'schema') continue;
    const holder = await activationLockHolder(ext, config, storage, gaii, locks.nodeWide, comp);
    const place = await lockPlace(storage, config.nodeId, {
      keyPattern: comp.key_pattern, applyTo: comp.apply_to, owner: holder.owner, isOperator: holder.isOperator, stays: locks.stays,
    });
    rows.push({ place, record: {
      keyPattern: comp.key_pattern, applyTo: comp.apply_to, schemaJson: comp.schema, schemaMode: 'strict',
      lockedBy: holder.lockedBy, setAt: now, updatedAt: now,
    } });
  }
  if (rows.length === 0) return;
  const max = await accountLockMax(storage, config.nodeId, localAccountName(gaii));
  const stored = locks.nodeWide ? await storeLocks(storage, rows, null, account)
    : await storeLocks(storage, rows, max, account, lockRoom(config, 'library'));
  if (!stored) throw new SchemaLockLimitError(accountLockLimit(max));
}

export async function activateExtension(
  ext: CortexExtensionRecord,
  config: AimeatConfig,
  storage: Storage,
  actor: CortexActor,
  // Whether the person activating counts as an operator, for the one component type that has a
  // ceiling. Defaults to false, which is the stricter answer: a caller that cannot say is bounded.
  isOperator = false,
  locks: ActivationLocks = { nodeWide: isOperator },
): Promise<CortexActivationArtifacts> {
  const { gaii } = actor;
  // The node activates its own cortexes under a name that is no account.
  const account = actor.accounts ?? await accountsNow(storage, null, [gaii, ext.installedBy]);
  const artifacts: CortexActivationArtifacts = {
    schemaKeys: [],
    promptKeys: [],
    actionIds: [],
    boardIds: [],
    seedDataKeys: [...ext.activationArtifacts.seedDataKeys],  // carry over from previous
    ontologyKeys: [],
    libFiles: [...ext.activationArtifacts.libFiles],  // carry over from previous
  };
  // Under whom, and for whom, the memory records, actions and boards are made (parts.ts).
  const place = partsPlace(ext, actor, config.nodeId);
  Object.assign(artifacts, keptPartsHolders(ext, place.owner));

  const now = new Date().toISOString();

  // REFUSE BEFORE THE FIRST WRITE, because there is nothing behind this loop that can undo one.
  // The public-board ceiling used to be asked at the board-template case, in the middle of the
  // walk, and a refusal there is a `throw` — so every schema lock, prompt, action and ontology
  // record the manifest listed BEFORE that template was already written, activateCortex never
  // reached the line that records them in activationArtifacts, and nothing was left that could take
  // them back. The upsert path was worse: libraries and manifest already swapped, the previous
  // activation's side effects already torn down. Found by the AI triage of 2026-09-13, twice; the
  // upsert now asks activationRefusal() itself before its first write (routes/cortex.ts).
  //
  // Asked once, for ALL the new public boards together (activationRefusal says why).
  const ceiling = await activationRefusal(ext, config, storage, gaii, isOperator, undefined, locks);
  if (ceiling) throw new ActivationRefusedError(ceiling);
  // The room for the memory records, taken before the first write and held until the last one, so two
  // activations of one holder at the same moment do not each take the last room (services/quota/room.ts).
  const memory = await activationMemoryCeilings(ext, config, storage, place.owner);
  if (!memory.ok) throw new ActivationRefusedError(memoryRefusal(memory.refusal));
  const room = await reserveRoom({ storage, config }, memoryRoom({ storage, config }, place.owner, memory.measured.addedBytes));
  if (!room.ok) throw new ActivationRefusedError(memoryRefusal({ status: 413, code: 'QUOTA_EXCEEDED', message: room.reason }));
  try {
    await storeActivationLocks(ext, config, storage, gaii, locks, now, account);
    await writeComponents(ext, config, storage, actor, isOperator, { account, artifacts, place, now });
  } finally {
    await room.release();
  }

  // Whoever tears this activation down (the person after their agent, an agent after its person, an
  // operator after the owner) deletes the actions where they were published, so that is recorded.
  if (artifacts.actionIds.length > 0) artifacts.actionProvider = place.provider;

  return artifacts;
}

/** The component walk of activateExtension, after the locks are stored; it fills `at.artifacts`. */
async function writeComponents(
  ext: CortexExtensionRecord, config: AimeatConfig, storage: Storage, actor: CortexActor, isOperator: boolean,
  at: { account: AccountsNow; artifacts: CortexActivationArtifacts; place: PartsPlace; now: string },
): Promise<void> {
  const { gaii } = actor;
  const { account, artifacts, place, now } = at;
  // A private part: when it was written, so a later write of its account is seen (parts.ts).
  const noteWritten = (key: string): void => {
    if (place.level === 'owner') (artifacts.partsWrittenAt ??= {})[writtenKey(place.owner, key)] = now;
  };
  // EVERY WRITE WHILE THE ACCOUNT STANDS. The locks and the board were written under account.write and
  // nothing else was, so an erasure that committed during the walk left the ontology, prompt, action,
  // seed posts and seed-data behind, and the next holder of the name held them: the actions and the
  // `__cortex__/` keys compare by name (security review portion 71, F-ef87233456).
  for (const comp of ext.components) {
    switch (comp.type) {
      // 1. schema: stored above, before the first other write
      case 'schema': {
        artifacts.schemaKeys.push(comp.key_pattern);
        logger.info(`Cortex activated schema: ${comp.key_pattern}`, { extension: ext.name });
        break;
      }

      // 2. ontology → store as memory under __cortex__/{ext.name}/ontology/{comp.name}
      case 'ontology': {
        const ontKey = `__cortex__/${ext.name}/ontology/${comp.name}`;
        const existingOnt = await storage.getMemory(place.owner, ontKey);
        await account.write(() => storage.setMemory({
          key: ontKey,
          ownerGaii: place.owner,
          // The value activationMemoryCeilings measured.
          value: ontologyValue(ext, comp),
          visibility: place.level,
          tags: ['cortex', 'ontology', ext.name],
          ttlHours: null,
          version: existingOnt ? existingOnt.version + 1 : 1,
          createdAt: existingOnt ? existingOnt.createdAt : now,
          updatedAt: now,
        }));
        artifacts.ontologyKeys.push(ontKey);
        noteWritten(ontKey);
        logger.info(`Cortex activated ontology: ${ontKey}`, { extension: ext.name });
        break;
      }

      // 3. prompt → store as memory under __cortex__/{ext.name}/prompts/{comp.name}
      case 'prompt': {
        const promptKey = `__cortex__/${ext.name}/prompts/${comp.name}`;
        const existingPrompt = await storage.getMemory(place.owner, promptKey);
        await account.write(() => storage.setMemory({
          key: promptKey,
          ownerGaii: place.owner,
          value: promptValue(comp),
          visibility: place.level,
          tags: ['cortex', 'prompt', ext.name],
          ttlHours: null,
          version: existingPrompt ? existingPrompt.version + 1 : 1,
          createdAt: existingPrompt ? existingPrompt.createdAt : now,
          updatedAt: now,
        }));
        artifacts.promptKeys.push(promptKey);
        noteWritten(promptKey);
        logger.info(`Cortex activated prompt: ${promptKey}`, { extension: ext.name });
        break;
      }

      // 4. action, under the resolved identity (CortexActor says why)
      case 'action': {
        const actionId = `cortex-${idStemOf(ext.name)}-${comp.name}`;
        try {
          await account.write(() => storage.createAction({
            id: actionId,
            providerGaii: place.provider,
            ...(place.level === 'owner' ? { visibility: 'private' as const } : {}),
            displayName: comp.name,
            description: comp.description,
            inputSchema: comp.input_schema,
            outputSchema: {},
            // No pacing amount: a cortex action is unpaced (ActionRecord.pricing.tollMorsels).
            pricing: { tollMorsels: 0 },
            tags: ['cortex', ext.name],
            createdAt: now,
            updatedAt: now,
          }));
          artifacts.actionIds.push(actionId);
          logger.info(`Cortex activated action: ${actionId}`, { extension: ext.name });
        } catch (e: unknown) {
          // Action might already exist (idempotent re-activation)
          if ((e as Error).message === 'ACTION_EXISTS') {
            artifacts.actionIds.push(actionId);
            logger.info(`Cortex action already exists, skipping: ${actionId}`, { extension: ext.name });
          } else {
            throw e;
          }
        }
        break;
      }

      // 5. board-template
      case 'board-template': {
        const boardId = `cortex-${idStemOf(ext.name)}-${comp.name}`;
        const existingBoard = await storage.getBoard(boardId);
        const level = place.level === 'owner' ? 'private' as const : comp.visibility;
        if (!existingBoard) {
          // THE CEILING ON PUBLIC BOARDS APPLIES HERE TOO. A board-template defaults to `public`
          // and this wrote straight to storage, so activating cortexes was an unbounded way to fill
          // the catalogue that createBoard() bounds at ten per account. Refusing the activation is
          // the honest answer: the cortex asked for a public board and cannot have one, and a board
          // quietly downgraded to private would be a cortex that does not work as it says.
          // Asked again here on purpose, and it is the pre-pass above that makes the ordinary case
          // refuse before anything is written. This one closes the window where a second activation
          // for the same account takes the last slot between that check and this write.
          const ceiling = await publicBoardCeiling({ storage, config }, { gaii, roles: isOperator ? ['operator'] : [] }, level);
          if (ceiling) throw new Error(ceiling.message);
          await account.write(() => storage.createBoard({
            id: boardId,
            name: comp.title,
            description: comp.description,
            visibility: level,
            ownerGaii: place.owner,
            allowedGaiis: [],
            createdAt: now,
          }));

          // Create seed posts if specified
          if (comp.seed_posts) {
            for (const seedPost of comp.seed_posts) {
              const postId = `post-${randomBytes(8).toString('hex')}`;
              await account.write(() => storage.createPost({
                id: postId,
                boardId,
                authorGaii: place.owner,
                title: seedPost.title,
                body: seedPost.body,
                tags: ['cortex', 'seed'],
                reactions: {},
                createdAt: now,
              }));
            }
          }

          logger.info(`Cortex activated board: ${boardId}`, { extension: ext.name });
        } else if (!(await boardHolders(storage, ext.installedBy, gaii)).has(existingBoard.ownerGaii)) {
          // Another account's board of the same id, made after the pre-pass above asked: it is not
          // this activation's, so it is not recorded and no teardown of this cortex reaches it.
          logger.warn(`Cortex board id belongs to another account, not taken: ${boardId}`, { extension: ext.name });
          break;
        } else {
          logger.info(`Cortex board already exists, skipping: ${boardId}`, { extension: ext.name });
        }
        artifacts.boardIds.push(boardId);
        break;
      }

      // 6. seed-data
      case 'seed-data': {
        // With the artifacts of this activation: a key that is in the manifest twice is written twice.
        const live = { components: ext.components, activationArtifacts: artifacts };
        for (const entry of comp.entries) {
          // storeSeed reads and writes on the version it read, storage calls only, so the hold may run it again.
          if (!(await account.write(() => storeSeed(storage, ext.name, entry, place, now, live)))) {
            logger.info(`Cortex seed key kept as the account has it: ${entry.key}`, { extension: ext.name });
            continue;
          }
          noteWritten(entry.key);
          if (!artifacts.seedDataKeys.includes(entry.key)) {
            artifacts.seedDataKeys.push(entry.key);
          }
        }
        logger.info(`Cortex activated seed-data: ${comp.entries.length} entries`, { extension: ext.name });
        break;
      }

      // 7. lib — just record in artifacts
      case 'lib': {
        if (!artifacts.libFiles.includes(comp.filename)) {
          artifacts.libFiles.push(comp.filename);
        }
        logger.info(`Cortex lib registered: ${comp.filename}`, { extension: ext.name });
        break;
      }
    }
  }
}

// ── Deactivation Logic ──

export async function deactivateExtension(
  ext: CortexExtensionRecord,
  storage: Storage,
  actor: CortexActor,
): Promise<void> {
  const { gaii } = actor;
  const { activationArtifacts: artifacts } = ext;

  // Every principal of the account that installed the cortex (services/owner-scope/owner-identity.ts): its
  // bare name, its GHII, its agents' GAIIs and its ecosystem apps' GEAIs. Any of them can have
  // activated it, so what the activation wrote under the activating principal is looked for under
  // each. Read once, and only when the teardown needs it.
  let installer: Promise<string[]> | undefined;
  const installerPrincipals = (): Promise<string[]> => (installer ??= accountPrincipals(storage, ext.installedBy));

  // Remove the schema locks this activation recorded, one row at a time, and only a row that a
  // principal of the installing account (or the deactivator) still holds. deleteSchema(key) removed
  // every row of the pattern, so a deactivation took another account's lock with it (QA audit S7-01).
  if (artifacts.schemaKeys.length > 0) {
    const installers = new Set(await installerPrincipals());
    const accounts = new Set([localAccountName(gaii), localAccountName(ext.installedBy)]);
    for (const key of artifacts.schemaKeys) {
      // A lock on an organism's keys is the organism's when its setter manages the place no more: it
      // stays, and the place's managers remove it (services/schema-lock/write.ts).
      let standing = false;
      for (const a of accounts) standing ||= await keepsPlaceLock(storage, key, a);
      if (!standing) {
        logger.info(`Cortex deactivation left schema: ${key}`, { extension: ext.name });
        continue;
      }
      for (const { applyTo, account } of await ownSchemaRows(ext, storage, key, gaii, installers)) {
        await storage.deleteSchema(key, applyTo, account);
        logger.info(`Cortex deactivated schema: ${key}`, { extension: ext.name, apply_to: applyTo, account: account ?? null });
      }
    }
  }

  // Remove prompts and ontologies (stored as memory, under the principal that activated the cortex),
  // under the deactivating principal and under every principal of the installing account. The keys
  // are this cortex's own (`__cortex__/<name>/…`), so nothing else is stored under them.
  if (artifacts.promptKeys.length + artifacts.ontologyKeys.length > 0) {
    const owners = [...new Set([gaii, ...(artifacts.partsHolders ?? []), ...await installerPrincipals()])];
    for (const key of artifacts.promptKeys) {
      for (const owner of owners) await storage.deleteMemory(owner, key);
      logger.info(`Cortex deactivated prompt: ${key}`, { extension: ext.name });
    }
    for (const key of artifacts.ontologyKeys) {
      for (const owner of owners) await storage.deleteMemory(owner, key);
      logger.info(`Cortex deactivated ontology: ${key}`, { extension: ext.name });
    }
  }

  // Remove actions, under the identity the activation recorded publishing them under
  // (`actionProvider`), whoever deactivates. A record stored without it does not say which principal
  // published them, so each id is deleted under every principal of the installing account and under
  // the deactivator's own two (an operator's included). The pair (provider, id) is unique, so no
  // action of another cortex or another person is reached.
  const providers = artifacts.actionProvider ? [artifacts.actionProvider]
    : artifacts.actionIds.length > 0 ? [...new Set([actor.identity, gaii, ...await installerPrincipals()])] : [];
  for (const actionId of artifacts.actionIds) {
    for (const provider of providers) await storage.deleteAction(actionId, provider);
    logger.info(`Cortex deactivated action: ${actionId}`, { extension: ext.name });
  }

  // Remove the boards this activation recorded, and only a board a principal of the installing
  // account (or the deactivator) holds. An activation recorded another account's board of the same
  // derived id as its own, and this loop deleted it with its posts (secaudit2026oct22).
  if (artifacts.boardIds.length > 0) {
    const holders = new Set([gaii, ...(artifacts.partsHolders ?? []), ...await installerPrincipals()]);
    for (const boardId of artifacts.boardIds) {
      const board = await storage.getBoard(boardId);
      if (!board) continue;
      if (!holders.has(board.ownerGaii)) {
        logger.warn(`Cortex deactivation left a board another account holds: ${boardId}`, { extension: ext.name, owner: board.ownerGaii });
        continue;
      }
      await storage.deleteBoard(boardId);
      const nodeId = currentNodeId();
      if (nodeId) await forgetBoardClosed(storage, nodeId, board);
      // Its posts' content risk marks go with it (content-risk/risk-keys.ts).
      await dropPersonRiskPrefix(storage, ownerGhiiOf(board.ownerGaii), `board:${boardId}:`);
      logger.info(`Cortex deactivated board: ${boardId}`, { extension: ext.name });
    }
  }

  // Do NOT remove seed-data (preserve user data during deactivation)
  // Do NOT remove lib files (they stay until uninstall)
}
