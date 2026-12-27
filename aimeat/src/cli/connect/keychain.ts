/**
 * @file keychain.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Token storage abstraction. Uses a file-based fallback since keytar
 *   requires native compilation and may not be available in all environments.
 *   Tokens live at `~/.aimeat/tokens/{agent}@{owner}.token` with mode 0600.
 * @structure One file per agent. `listAllTokens()` scans the directory and parses
 *   filenames so the multi-agent serve loop can load every credential at once.
 * @version-history
 *   2026-12-26 -- storeToken records a hash of the token as this machine's own credential
 *     (command-trust.ts recordOwnCredential), so the node's word releases a held command only for a
 *     credential this machine wrote (security review U7, decision item 1; F-305a37f2d7, F-bc236e4794).
 *   2026-12-26 -- isPathSegmentName / pathSegmentName: tokenPath and keyPath build a path only from
 *     an agent and an owner name that are one plain path segment, and parseTokenFilename returns null
 *     for any other, so a name from a node's answer or a received folder places no file outside its
 *     own place (security review portion 74, F-60fc9865b1; leads 159, 165, 166).
 *   2026-11-13 -- getConfigDir comes from home-dir.ts, not config.ts, which imports this file
 *                 (structure programme 2026-11, unit 4).
 *   v1.4.0 -- 2026-10-25 -- storeAgentKey / getAgentKey: the agent's private key from its last approval,
 *     `{agent}@{owner}.key` at 0600, for the proof that a reconnect is the agent coming back; deleteToken
 *     removes it too (secaudit2026oct22, unbound-reapproval-of-existing-agent).
 *   v1.3.0 -- 2026-10-09 -- storeToken leaves the file at 0600 and the home and tokens/ at 0700 on
 *     every write, not only when it creates them, and the home holds a .gitignore of `*` (secrets
 *     audit 2026-10-09, S4).
 *   v1.0.0 -- initial file-based store
 *   v1.1.0 -- 2026-05-29 -- Add listAllTokens() for multi-agent serve
 *   v1.2.0 -- 2026-07-19 -- Decode filenames on the FIRST '@', not the last: agent names are '@'-free
 *     (lowercase alphanumeric + hyphens), so the first '@' is the true agent|owner boundary. The last-'@'
 *     split mis-parsed `{agent}@{owner}.token` whenever the owner slug contained an '@' (an email),
 *     registering the agent under a wrong name and 403-ing its self-scoped calls.
 */
import { readFileSync, existsSync, unlinkSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../../utils/logger.js';
import { writePrivateFile, ensurePrivateDir } from '../../utils/private-file.js';
import { getConfigDir, prepareConnectorHome } from './home-dir.js';
import { recordOwnCredential } from './command-trust.js';

function tokensDir(): string {
  const dir = join(getConfigDir(), 'tokens');
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Whether a name may name a file or a directory under the connector home: one plain path segment,
 * with no `/`, `\`, NUL or `..`. The agent and owner names come from a node's answer (an enrolment,
 * `aimeat connect anchor`, a device approval) and from file names in a folder that may have come
 * from somewhere else, so every path builder of tokens, keys and per-agent settings asks this, and a
 * name that fails builds no path: nothing is read, written or removed outside its own place
 * (security review portion 74, F-60fc9865b1). An owner handle with a dot or an `@` (an email) is one
 * segment and passes.
 */
export function isPathSegmentName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && !/[\\/\0]/.test(name) && !name.includes('..');
}

/** `name` when it is one plain path segment (isPathSegmentName); a refusal that names it otherwise. */
export function pathSegmentName(name: string, what: 'agent' | 'owner'): string {
  if (isPathSegmentName(name)) return name;
  throw new Error(`"${String(name).replace(/[\r\n]/g, ' ').slice(0, 80)}" is not an ${what} name this connector keeps files under: `
    + 'a name is one plain path segment, with no "/", "\\" or "..". Nothing was stored, read or removed.');
}

function tokenPath(agent: string, owner: string): string {
  return join(tokensDir(), `${pathSegmentName(agent, 'agent')}@${pathSegmentName(owner, 'owner')}.token`);
}

/**
 * Write a token at 0600 in a 0700 folder, whether or not either existed: `writeFileSync`'s mode
 * applies only on create, so a file or a folder made earlier with the default mode stayed readable
 * to other accounts. The home gets a .gitignore holding `*` first, so the project's git never sees
 * the token (secrets audit 2026-10-09, S4; home-dir.ts). On Windows the mode is not enforced.
 */
export async function storeToken(agent: string, owner: string, token: string): Promise<void> {
  prepareConnectorHome(getConfigDir());
  ensurePrivateDir(tokensDir());
  writePrivateFile(tokenPath(agent, owner), token);
  // This machine wrote it: the node's word may release a held command for this agent
  // (command-trust.ts, security review U7 decision item 1). The hash is of the text as it is read back.
  recordOwnCredential('token', token.trim());
}

export async function getToken(agent: string, owner: string): Promise<string | null> {
  const p = tokenPath(agent, owner);
  if (!existsSync(p)) return null;
  return readFileSync(p, 'utf-8').trim();
}

function keyPath(agent: string, owner: string): string {
  return join(tokensDir(), `${pathSegmentName(agent, 'agent')}@${pathSegmentName(owner, 'owner')}.key`);
}

/**
 * The agent's private key from its last approval, kept beside its token at 0600, so a reconnect can
 * prove it is the agent coming back (services/sign-in/device-return-proof.ts). Not a `.token`, so
 * listAllTokens never reads it as a credential.
 */
export async function storeAgentKey(agent: string, owner: string, privateKey: string): Promise<void> {
  prepareConnectorHome(getConfigDir());
  ensurePrivateDir(tokensDir());
  writePrivateFile(keyPath(agent, owner), privateKey);
}

export async function getAgentKey(agent: string, owner: string): Promise<string | null> {
  const p = keyPath(agent, owner);
  if (!existsSync(p)) return null;
  return readFileSync(p, 'utf-8').trim() || null;
}

export async function deleteToken(agent: string, owner: string): Promise<boolean> {
  // The agent's key goes with its token: a forgotten agent proves nothing on this machine any more.
  if (existsSync(keyPath(agent, owner))) unlinkSync(keyPath(agent, owner));
  const p = tokenPath(agent, owner);
  if (!existsSync(p)) return false;
  unlinkSync(p);
  return true;
}

export interface StoredCredential {
  agent: string;
  owner: string;
  token: string;
}

/**
 * Parse a `{agent}@{owner}.token` filename into its agent + owner. Split on the FIRST '@' — agent names
 * are '@'-free (lowercase alphanumeric + hyphens), so it is the authoritative boundary and an owner slug
 * that itself contains '@' (an email) parses correctly. Returns null for a non-`.token` or shapeless name,
 * and for a part that is not one plain path segment (`..@alice.token`), which no path is built from.
 */
export function parseTokenFilename(name: string): { agent: string; owner: string } | null {
  if (!name.endsWith('.token')) return null;
  const stem = name.slice(0, -'.token'.length);
  const at = stem.indexOf('@');
  if (at <= 0 || at === stem.length - 1) return null;
  const agent = stem.slice(0, at);
  const owner = stem.slice(at + 1);
  return isPathSegmentName(agent) && isPathSegmentName(owner) ? { agent, owner } : null;
}

/**
 * Scan the tokens directory and return every stored credential. File naming
 * is `{agent}@{owner}.token`; unparseable filenames are skipped silently.
 */
export async function listAllTokens(): Promise<StoredCredential[]> {
  const dir = tokensDir();
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch (err) {
    logger.warn('keychain: suppressed failure, continuing', { error: String(err) });
    return [];
  }
  const out: StoredCredential[] = [];
  for (const name of entries) {
    const parsed = parseTokenFilename(name);
    if (!parsed) continue;
    try {
      const token = readFileSync(join(dir, name), 'utf-8').trim();
      if (!token) continue;
      out.push({ agent: parsed.agent, owner: parsed.owner, token });
    } catch (err) { logger.warn('listAllTokens: unreadable file, skip', { error: String(err) }); }
  }
  return out;
}
