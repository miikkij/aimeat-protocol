/**
 * @file src/auth/node-keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Bootstraps the node's Ed25519 signing keypair: loads it from storage,
 *   falls back to a persisted `~/.aimeat/node-key.json` (optionally AES-256-GCM
 *   encrypted via AIMEAT_KEY_PASSPHRASE), or generates a fresh pair — then wires the
 *   keys into every token subsystem (JWT, upload/download/confirm/share/draft tokens).
 *
 * @structure
 *   - encryptNodeKey/decryptNodeKey: AES-256-GCM + PBKDF2 key-file protection (P3-8)
 *   - loadPersistedNodeKey/persistNodeKey: read/write the on-disk key file (0o600)
 *   - replaceKeyFile/createKeyFile: a key file is written whole, never in place
 *   - initializeNode(config, storage): resolve/generate keys and init all token signers
 *
 * @version-history
 *   v1.10.0 — 2026-12-24 — initSharedFileKeys: the address of a shared folder's file (services/folder-share/transfer.ts).
 *   v1.9.0 — 2026-12-24 — nodeKeyFiles: where the key file is, for the node backup.
 *   v1.8.0 — 2026-12-03 — initializeNode files the node's ML-DSA-65 key as the key its requests to
 *     peers are signed with, under its node id (auth/pq-request.ts).
 *   v1.7.0 — 2026-11-05 — nodeKeyDataKeys(): with a second data key the database copy is sealed with
 *     the current data key and opens under either (codebase analysis 2026-11-03, decision 4a of
 *     2026-11-05). One data key: unchanged.
 *   v1.6.1 — 2026-11-04 — The key file's AES-GCM goes through utils/aes-gcm.ts, the node's one
 *     implementation; the file's form is unchanged (codebase analysis 2026-11-03, item B9).
 *   v1.6.0 — 2026-11-01 — The node keys sign the outside party's access token too
 *     (services/parties/token.ts; plan doc-mvwxcas3dom3, D2.1).
 *   v1.5.1 — 2026-10-31 — Every read of a key file goes through readKeyFileText, which retries the
 *     codes Windows gives an open during another process's rename over the file (EPERM, EBUSY,
 *     EACCES, ENOENT) for about 250 ms. A node that read the file in that instant refused to start
 *     ("could not be read") although the file was whole; incident node-key-path EPERM, 2026-10-26.
 *   v1.5.0 — 2026-10-26 — A key file is written whole or not at all, and only the first of several
 *     processes of one node creates it. The claim stamp and the first write used writeFileSync in
 *     place, so a process that read the file during another's write saw a truncated or overlapped
 *     file and refused to start ("not valid JSON"), and two processes that both found no file each
 *     wrote their own key. The E2E sweep of 6e56f34c0 lost 1186 SQLite suites to it: four lanes start
 *     one node id at once and share the default key path. The stamp now writes a temporary file and
 *     renames it over the key file; the first write links a complete temporary file to the key path,
 *     which fails when the file exists, and a process that loses that race adopts the key it finds.
 *     A new file carries the node's claim from its first write, so it is not rewritten to add it.
 *     On Windows a reader can still see the file missing for an instant while a claim is renamed
 *     over it (measured in node-key-path.test.ts); that takes two processes stamping a file that has
 *     no claim yet, which only a key file from before this version can be.
 *   2026-10-25 — The key path and the passphrase are read from the config first (node.key_path,
 *     node.key_passphrase, shown on the admin Config tab), the environment after it.
 *   v1.4.0 — 2026-10-16 — The page frame token (services/page-frame-token.ts) is signed with the node keys too.
 *   v1.3.1 — 2026-10-16 — readKeyFileClaim's silent-catch exemption states its reason after `--`,
 *     which check:silent-catch now requires of every exemption (W25). Comment only.
 *   2026-10-16 — Caught errors are logged with errorFields(err), so the line carries the message and the stack instead of {} (QA audit E1-04).
 *   v1.3.0 — 2026-10-09 — The database copy of the private key is stored encrypted when the node has
 *     AIMEAT_KEY_PASSPHRASE or AIMEAT_ENCRYPTION_KEY (storage/node-key-at-rest.ts); it was plain text
 *     and read before the protected file (secrets audit 2026-10-09, S4a). A plain row is sealed at boot
 *     on positive evidence (it must read back as the same keypair). A sealed row that does not open is
 *     answered from the key file with the same public key, or the node refuses to start; it never
 *     generates a new identity over it.
 *   v1.2.0 — 2026-09-03 — THE KEY BELONGS TO THE NODE, NOT THE MACHINE. The path had no node in it
 *     and no way to configure it, so every node process on one host loaded the same keypair: two
 *     nodes started side by side published an IDENTICAL federation public key, and a signature from
 *     one verified as the other. That makes the unconditional attestation verification hardened in
 *     v1.6.0 of register-login decide nothing between them — and it is not an exotic setup, it is
 *     what someone does when they try federation before deploying it (measured 2026-09-02).
 *     Now `$HOME/.aimeat/nodes/<nodeId>/node-key.json`, overridable with AIMEAT_NODE_KEY_PATH
 *     (documented in .env.example with a safe default). The old shared file is still READ when this
 *     node has none, so no existing install loses its identity, and the first node to adopt it
 *     stamps its id inside — a second node reads that stamp, declines the file and generates its
 *     own. Refusing to START belongs to the RESOLVED path instead: two node ids pointed at one
 *     AIMEAT_NODE_KEY_PATH is a real shared identity, and it is refused naming both nodes. The
 *     first draft had the refusal on the legacy branch, where nothing is shared because the second
 *     node has a path of its own; that stopped an E2E suite from starting at all (2026-09-03), and
 *     would have stopped any machine with a personal install from ever running a second node.
 *   v1.1.0 — 2026-07-26 — loadPersistedNodeKey distinguishes "no key file" from "cannot read the key
 *     file". It used to answer null to both, and the caller's answer to null is to generate a NEW
 *     keypair — silently changing the node identity so issued JWTs and pinned peer keys stop
 *     verifying. An unreadable/corrupt/undecryptable file now refuses to start. A failed persist is
 *     logged at error, because the node is then one restart away from a new identity.
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, linkSync, renameSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pbkdf2Sync, randomBytes as cryptoRandomBytes } from 'node:crypto';
import { gcmOpen, gcmSeal } from '../utils/aes-gcm.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { generateKeyPair } from './keypair.js';
import { initNodeKeys, getNodeCryptoKeys } from './jwt.js';
import { deriveNodeMlDsaKey } from './node-pq-key.js';
import { setRequestSigningKey } from './pq-request.js';
import { initUploadTokenKeys } from '../services/upload/token.js';
import { initConfirmTokenKeys } from '../services/operator-record/confirm.js';
import { initDownloadTokenKeys } from '../services/stored-files/download-token.js';
import { initShareTokenKeys } from '../services/share/token.js';
import { initPartyTokenKeys } from '../services/parties/token.js';
import { initPageFrameTokenKeys } from '../services/page/frame-token.js';
import { initDesignBookPreviewTokenKeys } from '../services/design-book/preview-token.js';
import { initDraftTokenKeys } from '../services/app/draft-token.js';
import { initSharedFileKeys } from '../services/folder-share/transfer.js';
import { logger } from '../utils/logger.js';
import { errorFields } from '../utils/error-fields.js';
import {
  configureNodeKeySecrets, nodeKeySecretsAvailable, NodeKeyLockedError, type NodeKeySecrets,
} from '../storage/node-key-at-rest.js';

/**
 * The data keys the node key's database copy is sealed and opened with. On a node with one data key
 * that is AIMEAT_ENCRYPTION_KEY alone, as before. With AIMEAT_ENCRYPTION_KEY_1 set, the row is sealed
 * with the key AIMEAT_ENCRYPTION_KEY_CURRENT names and opens under either, the way every other stored
 * secret does (services/encryption.ts getEncryptionKey; codebase analysis 2026-11-03, decision 4a of
 * 2026-11-05). The TOTP key never seals this row, as before.
 */
export function nodeKeyDataKeys(config: Pick<AimeatConfig, 'encryptionKey'> & Partial<Pick<AimeatConfig, 'encryptionKey1' | 'encryptionKeyCurrent'>>): Pick<NodeKeySecrets, 'dataKeyHex' | 'olderDataKeyHexes'> {
  const first = config.encryptionKey ?? process.env.AIMEAT_ENCRYPTION_KEY ?? null;
  const second = config.encryptionKey1 || null;
  if (!second || !/^[0-9a-fA-F]{64}$/.test(second)) return { dataKeyHex: first };
  const secondCurrent = config.encryptionKeyCurrent === 1 || !first;
  return secondCurrent
    ? { dataKeyHex: second, olderDataKeyHexes: first ? [first] : [] }
    : { dataKeyHex: first, olderDataKeyHexes: [second] };
}

// ── P3-8: Node Key Encryption Helpers ────────────────────────────────

interface EncryptedKeyFile {
  encrypted: true;
  salt: string;
  iv: string;
  authTag: string;
  data: string;
}

/**
 * WHERE THIS NODE'S KEY LIVES — per NODE, not per machine.
 *
 * It used to be `$HOME/.aimeat/node-key.json` with no node in the path and no way to configure it,
 * so every node process on one host loaded the SAME keypair. Two nodes started side by side
 * published an identical federation public key, which means a signature from one verifies as the
 * other: the unconditional attestation verification hardened over two rounds decides nothing
 * between them. That is not an exotic setup — it is what a person does when they try federation
 * before deploying it, and it is how this was found (2026-09-02, two local nodes, one key).
 *
 * `AIMEAT_NODE_KEY_PATH` wins when set and is then authoritative: an explicit path is an operator
 * decision and must not be second-guessed by a fallback. Otherwise the path carries the node id,
 * so two nodes on one machine cannot collide unless they claim the same identity — at which point
 * they are the same node and sharing a key is correct.
 */
function getNodeKeyPath(config?: AimeatConfig): string {
  // config.nodeKeyPath is the same variable, loaded (node.key_path on the admin Config tab); the
  // environment is read too for a caller that has no config yet.
  const explicit = config?.nodeKeyPath || process.env.AIMEAT_NODE_KEY_PATH?.trim();
  if (explicit) return explicit;
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '.';
  if (!config?.nodeId) return join(home, '.aimeat', 'node-key.json');
  // Node ids are `[a-z0-9-]`-shaped, but a path is not the place to trust that. Separators become
  // underscores so the id stays ONE segment — and a segment of nothing but dots is replaced
  // outright, because `..` survives the character filter and `join(..., '..', ...)` walks back out
  // of the directory, landing on the legacy shared file this change exists to stop sharing.
  const oneSegment = config.nodeId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const safeId = /^\.+$/.test(oneSegment) ? `node_${Buffer.from(config.nodeId).toString('hex')}` : oneSegment;
  return join(home, '.aimeat', 'nodes', safeId, 'node-key.json');
}

/** The single shared file every install used before 2026-09-03. Read, and claimed; never moved. */
function getLegacyNodeKeyPath(): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? '.';
  return join(home, '.aimeat', 'node-key.json');
}

/**
 * The files this node's key can be in: its own path, and the old shared file when this node claimed it.
 * For the node backup (services/node-backup/internal/settings.ts), which copies the file and puts it back.
 */
export function nodeKeyFiles(config: AimeatConfig): { own: string; legacy: string | null } {
  const legacy = getLegacyNodeKeyPath();
  return { own: getNodeKeyPath(config), legacy: existsSync(legacy) && readKeyFileClaim(legacy) === config.nodeId ? legacy : null };
}

/** The error codes Windows gives an open while another process renames over the same file. */
const RENAME_RACE_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOENT']);

/**
 * Read a key file as text. On Windows an open during another process's rename over the file
 * answers EPERM (the old file is pending deletion) or ENOENT for an instant, although the file is
 * whole before and after. Those codes are retried for up to about 250 ms; anything else, or a code
 * that lasts past that, is thrown as before, so a file that really is unreadable still refuses.
 */
function readKeyFileText(keyPath: string): string {
  const waitCell = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      return readFileSync(keyPath, 'utf-8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (attempt >= 25 || !RENAME_RACE_CODES.has(code)) throw err;
      Atomics.wait(waitCell, 0, 0, 10);
    }
  }
}

/**
 * Which node id already owns a key file, if any.
 *
 * The claim lives INSIDE the file rather than beside it, so it travels with the thing it is about
 * and a stray marker cannot outlive the key or vice versa. It also sits OUTSIDE the encrypted blob,
 * because "who owns this key" has to be answerable without the passphrase. An unreadable or
 * unparseable file answers `null` here on purpose: `loadPersistedNodeKey` is the one that refuses
 * to start over a broken file, and it says so far better than a duplicate check would.
 */
function readKeyFileClaim(keyPath: string): string | null {
  try {
    const data = JSON.parse(readKeyFileText(keyPath)) as { nodeId?: unknown };
    return typeof data.nodeId === 'string' && data.nodeId ? data.nodeId : null;
  } catch {
    // An unreadable key file is not this function's to report: loadPersistedNodeKey refuses to
    // start over it, and says why far better than a duplicate check here could.
    // eslint-disable-next-line aimeat/no-silent-catch -- loadPersistedNodeKey refuses to start over an unreadable key file and says why
    return null;
  }
}

/** A temporary file beside the key file, unique to this process and this write. */
function writeTempKeyFile(keyPath: string, content: string): string {
  const tmp = `${keyPath}.${process.pid}.${cryptoRandomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  return tmp;
}

/**
 * Replace a key file whole. A rename over the file is atomic, so a process reading it at the same
 * moment reads the old file or the new one, never a truncated one. writeFileSync in place truncates
 * first and writes after, and a reader in between refused to start over "not valid JSON".
 */
function replaceKeyFile(keyPath: string, content: string): void {
  const tmp = writeTempKeyFile(keyPath, content);
  try {
    renameSync(tmp, keyPath);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

/**
 * Create a key file only when there is none, and whole. `false` means another process created it
 * first, and its key is the identity. A hard link of a complete temporary file fails with EEXIST
 * when the path exists, and the file appears complete when it does not; a file system without hard
 * links gets an exclusive create, which keeps the first writer but can show a reader a partial file.
 */
function createKeyFile(keyPath: string, content: string): boolean {
  const tmp = writeTempKeyFile(keyPath, content);
  try {
    linkSync(tmp, keyPath);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    try {
      writeFileSync(keyPath, content, { mode: 0o600, flag: 'wx' });
      return true;
    } catch (createErr) {
      if ((createErr as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw createErr;
    }
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Record which node owns a key file, leaving the keypair itself untouched. */
function stampKeyFileClaim(keyPath: string, nodeId: string): void {
  try {
    const data = JSON.parse(readKeyFileText(keyPath)) as Record<string, unknown>;
    if (data.nodeId === nodeId) return;
    replaceKeyFile(keyPath, JSON.stringify({ ...data, nodeId }, null, 2) + '\n');
  } catch (err) {
    // Not fatal: the node has its key and runs. It means a SECOND node could later adopt the same
    // file and share this identity, so it is loud.
    logger.error('Could not record which node owns this key file. Another node on this machine '
      + 'could adopt the same identity without being refused. Give each node its own '
      + 'AIMEAT_NODE_KEY_PATH.', { path: keyPath, nodeId, error: (err as Error).message });
  }
}

function encryptNodeKey(
  kp: { publicKey: string; privateKey: string },
  passphrase: string,
): EncryptedKeyFile {
  const salt = cryptoRandomBytes(32);
  const derivedKey = pbkdf2Sync(passphrase, salt, 100_000, 32, 'sha512');

  const plaintext = JSON.stringify({ publicKey: kp.publicKey, privateKey: kp.privateKey });
  const { iv, tag, ct } = gcmSeal(derivedKey, plaintext);

  return {
    encrypted: true,
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    authTag: tag.toString('hex'),
    data: ct.toString('hex'),
  };
}

function decryptNodeKey(
  file: EncryptedKeyFile,
  passphrase: string,
): { publicKey: string; privateKey: string } {
  const salt = Buffer.from(file.salt, 'hex');
  const derivedKey = pbkdf2Sync(passphrase, salt, 100_000, 32, 'sha512');

  const decrypted = gcmOpen(derivedKey, {
    iv: Buffer.from(file.iv, 'hex'), tag: Buffer.from(file.authTag, 'hex'), ct: Buffer.from(file.data, 'hex'),
  });
  const data = JSON.parse(decrypted.toString('utf-8'));

  if (!data.publicKey || !data.privateKey) {
    throw new Error('Decrypted key file does not contain valid key data');
  }

  return { publicKey: data.publicKey, privateKey: data.privateKey };
}

/**
 * Read the persisted key file. `null` means ONE thing: there is no key file, so the caller may
 * generate a fresh identity.
 *
 * Everything else is fatal on purpose. This function used to end in `catch { return null; }`, so a
 * key file that existed but could not be read (permissions, truncation, a half-written file, invalid
 * JSON) was indistinguishable from "no key yet" — and the caller's response to null is to GENERATE A
 * NEW KEYPAIR. That silently changes the node's identity: every JWT it issued stops verifying and
 * every federation peer that pinned the old public key rejects it. Refusing to start is recoverable;
 * a new identity is not.
 */
function loadPersistedNodeKey(keyPath: string): { publicKey: string; privateKey: string } | null {
  if (!existsSync(keyPath)) return null;

  let raw: string;
  try {
    raw = readKeyFileText(keyPath);
  } catch (err) {
    logger.error('Node key file exists but could not be read. Refusing to start with a NEW identity — '
      + 'fix the file permissions, or move the file aside if you intend to regenerate the node key.',
      { path: keyPath, error: (err as Error).message });
    process.exit(1);
  }

  let data: { encrypted?: boolean; publicKey?: string; privateKey?: string };
  try {
    data = JSON.parse(raw);
  } catch (err) {
    logger.error('Node key file exists but is not valid JSON. Refusing to start with a NEW identity — '
      + 'restore the file from backup, or move it aside if you intend to regenerate the node key.',
      { path: keyPath, error: (err as Error).message });
    process.exit(1);
  }

  // P3-8: Handle encrypted key file
  if (data.encrypted) {
    const passphrase = process.env.AIMEAT_KEY_PASSPHRASE;
    if (!passphrase) {
      logger.error('Node key file is encrypted but AIMEAT_KEY_PASSPHRASE is not set. Cannot decrypt.');
      process.exit(1);
    }
    try {
      return decryptNodeKey(data as EncryptedKeyFile, passphrase);
    } catch (err) {
      logger.error('Node key file could not be decrypted (wrong AIMEAT_KEY_PASSPHRASE, or the file is '
        + 'corrupt). Refusing to start with a NEW identity.', { path: keyPath, error: (err as Error).message });
      process.exit(1);
    }
  }

  if (data.publicKey && data.privateKey) {
    return { publicKey: data.publicKey, privateKey: data.privateKey };
  }
  logger.error('Node key file is present but holds no keypair. Refusing to start with a NEW identity — '
    + 'move the file aside if you intend to regenerate the node key.', { path: keyPath });
  process.exit(1);
}

/**
 * Write a NEW key file, with the claim of the node that owns it, so the file is never rewritten
 * to add the claim later. `exists` means another process of this node created the file after this
 * one found none, and the caller adopts the key in it instead of its own: two processes that each
 * kept their own key would be one node with two identities.
 */
function persistNodeKey(kp: { publicKey: string; privateKey: string }, keyPath: string, nodeId: string): 'written' | 'exists' | 'failed' {
  try {
    const dir = dirname(keyPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

    const passphrase = process.env.AIMEAT_KEY_PASSPHRASE;
    if (passphrase) {
      // P3-8: Encrypt the key file using AES-256-GCM with passphrase-derived key. The claim sits
      // outside the encrypted blob, as stampKeyFileClaim puts it.
      const encrypted = encryptNodeKey(kp, passphrase);
      if (!createKeyFile(keyPath, JSON.stringify({ ...encrypted, nodeId }, null, 2) + '\n')) return 'exists';
      logger.info('Node key encrypted and saved', { path: keyPath });
    } else {
      // Backward compatible: write plaintext
      if (!createKeyFile(keyPath, JSON.stringify({ publicKey: kp.publicKey, privateKey: kp.privateKey, nodeId }, null, 2) + '\n')) return 'exists';
      if (process.platform === 'win32') {
        logger.warn('Node key saved without encryption. Windows does not enforce 0o600 permissions. Set AIMEAT_KEY_PASSPHRASE.');
      }
    }
    return 'written';
  } catch (err) {
    // Not fatal (a read-only home directory is a legitimate deployment), but it MUST be loud: the
    // node is now running on an in-memory key and will come back with a different identity after a
    // restart, which looks like a federation/JWT bug hours later.
    logger.error('Could not persist the node key. This node is running on an IN-MEMORY key and will '
      + 'have a DIFFERENT identity after restart — previously issued tokens and pinned peer keys will '
      + 'stop verifying. Fix the path permissions or set the key explicitly in config.',
      { path: keyPath, error: (err as Error).message });
    return 'failed';
  }
}

/**
 * The database copy, opened. When it is sealed and this process cannot open it (the secret it was
 * sealed with is not set, or changed), the key FILE with the same public key is the identity: it is
 * used, and the database copy is written again with the secrets this process has. Without such a
 * file the node refuses to start and names the secret. It never answers null for a row that exists,
 * because the caller's answer to null is a new identity (secrets audit 2026-10-09, S4a).
 */
async function readStoredNodeKey(config: AimeatConfig, storage: Storage): Promise<{ publicKey: string; privateKey: string; sealed?: boolean } | null> {
  try {
    return await storage.getNodeKey();
  } catch (err) {
    if (!(err instanceof NodeKeyLockedError)) throw err;
    const candidates = [getNodeKeyPath(config), getLegacyNodeKeyPath()]
      .filter((p, i, all) => all.indexOf(p) === i && existsSync(p))
      .filter(p => { const claim = readKeyFileClaim(p); return !claim || claim === config.nodeId; });
    for (const path of candidates) {
      const fromFile = loadPersistedNodeKey(path);
      if (!fromFile || fromFile.publicKey !== err.publicKey) continue;
      logger.error(`${err.message} The key file holds the same identity, so this node uses it and writes the database copy again with the secrets it has now.`,
        { path, nodeId: config.nodeId });
      await storage.setNodeKey(fromFile.publicKey, fromFile.privateKey);
      return fromFile;
    }
    logger.error(`${err.message} Refusing to start: no key file on this machine holds the same identity, and starting with a NEW `
      + 'identity would break every issued token and every peer that pinned this node. Set the variable back to the value it had.',
      { nodeId: config.nodeId, publicKey: err.publicKey, keyFilesRead: candidates });
    process.exit(1);
  }
}

/**
 * A database copy stored in plain text is sealed when this process has a secret for it, on positive
 * evidence: the row is the keypair this boot just read, and the sealed row must read back as the same
 * keypair. If it does not, the plain row is written back and the boot carries on with the key it
 * holds. Never throws.
 */
async function sealStoredNodeKeyIfPlain(storage: Storage, nodeKey: { publicKey: string; privateKey: string; sealed?: boolean }, secrets: NodeKeySecrets): Promise<void> {
  if (nodeKey.sealed !== false || !nodeKeySecretsAvailable(secrets)) return;
  try {
    await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
    const back = await storage.getNodeKey();
    if (back?.publicKey === nodeKey.publicKey && back.privateKey === nodeKey.privateKey && back.sealed === true) {
      logger.info('The node key in the database is now stored encrypted; the identity is unchanged.');
      return;
    }
    throw new Error('the encrypted row did not read back as the same keypair');
  } catch (err) {
    logger.error('Could not store the node key encrypted; the plain copy is written back and the identity is unchanged.', { error: String(err) });
    configureNodeKeySecrets({});
    try {
      await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
    } catch (restoreErr) {
      logger.error('Writing the plain node key back failed too. The key file still holds this identity.', { error: String(restoreErr) });
    } finally {
      configureNodeKeySecrets(secrets);
    }
  }
}

/**
 * Initialize node keys: load from storage, fall back to persisted file, or generate new.
 */
export async function initializeNode(config: AimeatConfig, storage: Storage): Promise<void> {
  try {
    // The secrets the database copy is sealed with: the passphrase the key file uses, and the data
    // key. Set before the first read, so the providers open the row with them.
    const secrets: NodeKeySecrets = {
      passphrase: config.keyPassphrase || process.env.AIMEAT_KEY_PASSPHRASE || null,
      ...nodeKeyDataKeys(config),
    };
    configureNodeKeySecrets(secrets);
    let nodeKey = await readStoredNodeKey(config, storage);
    if (nodeKey) await sealStoredNodeKeyIfPlain(storage, nodeKey, secrets);
    if (!nodeKey) {
      const keyPath = getNodeKeyPath(config);
      const legacyPath = getLegacyNodeKeyPath();

      // THE NODE'S OWN FILE FIRST — and this is where "two nodes, one file" is actually possible.
      // The default path carries the node id, so it cannot collide; an explicit
      // AIMEAT_NODE_KEY_PATH can, and pointing two node ids at one file is the exact failure this
      // whole change exists to stop. Refuse, and name both nodes: an operator who set that variable
      // needs to know WHICH other node already owns the file, not merely that something is wrong.
      const ownerOfKeyFile = existsSync(keyPath) ? readKeyFileClaim(keyPath) : null;
      if (ownerOfKeyFile && ownerOfKeyFile !== config.nodeId) {
        logger.error('This key file already belongs to another node, so this one will not start. Two '
          + 'nodes sharing one key share one federation identity: a signature from either verifies as '
          + 'the other, and the attestation check decides nothing between them. Point '
          + 'AIMEAT_NODE_KEY_PATH at a file of this node\'s own, or unset it to use the per-node '
          + 'default.', { path: keyPath, ownedBy: ownerOfKeyFile, thisNode: config.nodeId });
        process.exit(1);
      }

      nodeKey = loadPersistedNodeKey(keyPath);
      if (nodeKey) {
        await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
        stampKeyFileClaim(keyPath, config.nodeId);
        logger.info('Node key loaded', { path: keyPath, nodeId: config.nodeId });
      } else if (keyPath !== legacyPath && existsSync(legacyPath)) {
        // THE OLD SHARED FILE, ADOPTED RATHER THAN ABANDONED. Every install before 2026-09-03 kept
        // its key here, and a node that silently regenerates its identity is a node whose peers all
        // stop trusting it — so this is read, in place, and never moved.
        //
        // BUT ONLY ONE NODE MAY HAVE IT. The first node to adopt it stamps its own id inside. A
        // DIFFERENT node arriving here DECLINES the file and falls through to generating its own —
        // it does not refuse to start, because nothing is being shared: this node has a per-node
        // path of its own and was on its way there anyway. Refusing here was wrong and cost a test
        // suite its run on 2026-09-03; the machine that already had a personal install could then
        // never start a second node. The refusal belongs on the RESOLVED path above, where two
        // nodes genuinely land on one file.
        const claimed = readKeyFileClaim(legacyPath);
        if (claimed && claimed !== config.nodeId) {
          logger.info('The pre-2026-09-03 shared key file belongs to another node on this machine, so '
            + 'this node is generating its own identity rather than borrowing one. Nothing is shared, '
            + 'and nothing of that node\'s is touched.',
            { path: legacyPath, ownedBy: claimed, thisNode: config.nodeId });
        } else {
          nodeKey = loadPersistedNodeKey(legacyPath);
          if (nodeKey) {
            await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
            stampKeyFileClaim(legacyPath, config.nodeId);
            logger.info('Node key loaded from the pre-2026-09-03 shared path, and this node has claimed '
              + 'it. A second node on this machine will generate its own rather than share this one.',
              { path: legacyPath, nodeId: config.nodeId });
          }
        }
      }

      if (!nodeKey) {
        logger.info('Generating node keypair...');
        const kp = await generateKeyPair();
        // Persisted before the database copy: when another process of this node created the file
        // since the read above (the E2E lanes start one node id at once), its key is the identity.
        // The file is written with this node's claim in it, not stamped on the next boot: the claim
        // is what a SECOND node reads to know this file is taken.
        nodeKey = persistNodeKey(kp, keyPath, config.nodeId) === 'exists' ? (loadPersistedNodeKey(keyPath) ?? kp) : kp;
        if (nodeKey !== kp) logger.info('Another process of this node created the key file first; this one uses that key.', { path: keyPath, nodeId: config.nodeId });
        await storage.setNodeKey(nodeKey.publicKey, nodeKey.privateKey);
        logger.info('Node keypair generated and saved', { path: keyPath, nodeId: config.nodeId });
      }
    }
    await initNodeKeys(nodeKey.publicKey, nodeKey.privateKey);
    // This node's requests to its peers are signed with its own ML-DSA-65 key from now on, filed under
    // its node id, so a process that serves two nodes signs each node's requests with that node's key.
    setRequestSigningKey(deriveNodeMlDsaKey(nodeKey.privateKey), config.nodeId);
    const { privateKey, publicKey } = getNodeCryptoKeys();
    initUploadTokenKeys(privateKey, publicKey);
    initDownloadTokenKeys(privateKey, publicKey);
    initConfirmTokenKeys(privateKey, publicKey);
    initShareTokenKeys(privateKey, publicKey);
    initPartyTokenKeys(privateKey, publicKey);
    initPageFrameTokenKeys(privateKey, publicKey);
    initDesignBookPreviewTokenKeys(privateKey, publicKey);
    initDraftTokenKeys(privateKey, publicKey);
    initSharedFileKeys(privateKey, publicKey);
    logger.info('Node keys initialized for JWT signing');
  } catch (err) {
    logger.error('Failed to initialize node keys', errorFields(err));
  }
}

/**
 * Path resolution, exposed for the unit test that pins "two nodes on one machine, two identities".
 * Deliberately not part of the module's API: nothing else should be deciding where a node's key
 * lives, and a second caller would be a second answer to that question.
 */
export const __testables = { getNodeKeyPath, getLegacyNodeKeyPath, readKeyFileClaim, readKeyFileText, stampKeyFileClaim, persistNodeKey };
