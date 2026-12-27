/**
 * @file src/services/node-backup/internal/settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The part of a node that is not in its database: the settings of its environment and its
 *   key file. A backup carries both, because a database alone does not come back as the same node: its
 *   records name the node id, and its secrets open only with the node's encryption keys.
 *
 *   WHAT A RESTORE DOES WITH THEM.
 *     - The node id and the keys are made the backup's. Without them the restored data does not open.
 *     - A setting this server does not have is filled in from the backup, so a new machine gets the
 *       mail, the sign-in and the payment settings of the old one.
 *     - A setting this server has, with another value, stays as it is, and the result names it.
 *     - A setting of the machine (the database, the port, a folder, a program the node may start, a
 *       proxy, options for Node) is never moved. The backup holds the names of those that were set, so
 *       the operator knows what to look at. A backup made before a name was on the list holds it as an
 *       ordinary setting: the restore leaves it out and names it the same way.
 *   They are written into the .env file the start reads. A variable that comes from the process's
 *   environment, the command line or a configuration file wins over .env, so when one of the first kind
 *   is set there to another value the restore says so before it changes anything.
 * @structure BackupSettings · KEY_SETTINGS · isMachineSetting · parseEnvFile · captureSettings ·
 *   SettingsPlan · planSettings · applySettings · captureKeyFile · applyKeyFile
 * @usage
 *   const plan = planSettings(backup.settings, config, process.env, envFile);
 *   if (plan.locked.length) refuse(); else undo = applySettings(plan, envFile, createdAt);
 * @version-history
 *   v1.2.0 — 2026-12-26 — MACHINE_RE also holds the programs the node may start, a command, the
 *     server's public addresses, a proxy (AIMEAT_TRUST_PROXY too) and Node's options, in any letter case. SettingsPlan.machine:
 *     those an older backup holds as ordinary settings, which a restore leaves out and names.
 *   v1.1.0 — 2026-12-26 — A default the node's mode gave is no setting of this server: a backup does not hold it, and a
 *     restore fills in the backup's value over it (config/node-mode.ts withoutModeDefaults).
 *   v1.0.1 — 2026-12-26 — DATA_KEYS: the keys of KEY_SETTINGS that seal stored secrets.
 *   v1.0.0 — 2026-12-24 — Initial: the node backup that holds everything and restores.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AimeatConfig } from '../../../config.js';
import { withoutModeDefaults } from '../../../config/node-mode.js';
import { nodeKeyFiles } from '../../../auth/node-keys.js';
import { CONFIG_FIELDS } from '../../config/schema.js';
import { isSealed } from '../../config/sealing.js';
import { ENV_NAME_RE } from '../../../utils/env-file.js';
import { writePrivateFile } from '../../../utils/private-file.js';

type Env = Record<string, string | undefined>;

export interface BackupSettings {
  variables: Record<string, string>;
  /** Settings of the machine that were set: their names, never their values. */
  machine: string[];
  /** Settings the party who runs this server for its operator set and locked: their names, never their values. */
  provider: string[];
}

type SettingsOwner = Pick<AimeatConfig, 'nodeId' | 'sealedConfigKeys'>;

/**
 * On a server somebody else runs for the operator (some settings are locked), a setting that is theirs:
 * a locked one, one only the environment sets, or one the operator has no view of. The node id and the
 * data keys go with the data, which is the operator's.
 */
const isProviders = (config: SettingsOwner, name: string): boolean => {
  if ((config.sealedConfigKeys ?? []).length === 0 || name === NODE_ID || (KEY_SETTINGS as readonly string[]).includes(name)) return false;
  const field = CONFIG_FIELDS.find(f => f.envVar === name);
  return !field || field.immutable || isSealed(config, field.dotPath);
};

const NODE_ID = 'AIMEAT_NODE_ID';
/** The keys stored secrets are sealed with (services/encryption.ts). */
export const DATA_KEYS = ['AIMEAT_ENCRYPTION_KEY', 'AIMEAT_ENCRYPTION_KEY_1', 'AIMEAT_TOTP_ENCRYPTION_KEY'] as const;
/** The restored data opens only with these. */
export const KEY_SETTINGS = [...DATA_KEYS, 'AIMEAT_ENCRYPTION_KEY_CURRENT', 'AIMEAT_KEY_PASSPHRASE'] as const;

/**
 * Where this machine keeps things, what it listens on, which programs it starts and how it reaches the
 * network. Any letter case, because Windows reads a variable's name that way. One line: a test of the
 * desktop app reads the first AIMEAT_ group and the endings from it and compares them with its own list.
 */
const MACHINE_RE = /^(DATABASE_URL|AIMEAT_(DATABASE_URL|DB|DB_PATH|DB_URL|STORAGE|SQLITE_PATH|PORT|BIND_HOST|NODE_PROCESSES|HOME|GOOSE_PATH_ROOT|MCP_STDIO_ALLOWED_COMMANDS|MCP_STDIO_ENABLED|TRUST_PROXY)|AIMEAT_[A-Z0-9_]*_(DIR|PATH|BIN|FILE|CMD)|AIMEAT_APP_DOMAINS_IPV4|AIMEAT_APP_DOMAINS_IPV6|NODE_(OPTIONS|EXTRA_CA_CERTS)|(HTTP|HTTPS|ALL|NO)_PROXY|SSL_CERT_(FILE|DIR)|LD_PRELOAD)$/i;
/** What belongs to a session, a test or this process, and to no node. */
const NOT_A_SETTING_RE = /^AIMEAT_(SESSION|PROJECT|WISH|TOKEN|OP_TOKEN|BACKUP_PASSWORD|RELAUNCHED_FROM|SETUP_CODE_CARRY|DESKTOP_[A-Z_]+|E2E_[A-Z0-9_]+|VITEST_[A-Z_]+|UNIT_[A-Z_]+|COVERAGE_[A-Z_]+|CI_[A-Z_]+|BENCH_[A-Z_]+|CHECK_[A-Z_]+|TEST_[A-Z_]+)$/;

export const isMachineSetting = (name: string): boolean => MACHINE_RE.test(name);

/** The variables of a .env text, read the way the start reads them (src/index.ts). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const eq = trimmed.indexOf('=');
    if (!trimmed || trimmed.startsWith('#') || eq < 0) continue;
    const name = trimmed.slice(0, eq).replace(/^export\s+/, '').trim();
    let value = trimmed.slice(eq + 1).trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      const close = value.indexOf(quote, 1);
      value = close > 0 ? value.slice(1, close) : value.slice(1);
    } else {
      const hash = value.indexOf('#');
      if (hash >= 0) value = value.slice(0, hash).trim();
    }
    if (ENV_NAME_RE.test(name)) out[name] = value;
  }
  return out;
}

const readEnv = (path: string | null): Record<string, string> => (path && existsSync(path) ? parseEnvFile(readFileSync(path, 'utf8')) : {});

/** The settings this node runs with: everything its .env names, and every AIMEAT setting beside it. */
export function captureSettings(config: SettingsOwner, running: Env, envFile: string | null): BackupSettings {
  const env = withoutModeDefaults(running);
  const names = new Set([...Object.keys(readEnv(envFile)), ...Object.keys(env).filter(n => n.startsWith('AIMEAT_'))]);
  const variables: Record<string, string> = {};
  const machine: string[] = [];
  const provider: string[] = [];
  for (const name of [...names].sort()) {
    const value = env[name];
    if (value === undefined || value === '' || NOT_A_SETTING_RE.test(name)) continue;
    if (isMachineSetting(name)) machine.push(name);
    else if (isProviders(config, name)) provider.push(name);
    else variables[name] = value;
  }
  // A node that runs on the shipped default id has it in no variable, and its records name it.
  variables[NODE_ID] = config.nodeId;
  return { variables, machine, provider };
}

export interface SettingsPlan {
  /** What goes into .env. */
  write: Record<string, string>;
  /** Settings this server has with another value; they stay. */
  kept: string[];
  /** Node id and keys that differ and are set outside .env, so writing them there changes nothing. */
  locked: string[];
  /** Settings whose value cannot be one line of a .env file. */
  unwritable: string[];
  /** Settings of the old machine that the backup holds as ordinary ones and this server has not: left out. */
  machine: string[];
}

const envLineFor = (name: string, value: string): string | null => {
  if (!ENV_NAME_RE.test(name) || /[\r\n\0]/.test(value)) return null;
  // Both readers of the file take a quoted value up to the next quote of the same kind.
  const quote = !value.includes('"') ? '"' : !value.includes("'") ? "'" : null;
  return quote ? `${name}=${quote}${value}${quote}` : null;
};

/** What a restore of `from` writes, on the server of `config` that runs with `env` and reads `envFile`. */
export function planSettings(from: BackupSettings, config: SettingsOwner, running: Env, envFile: string | null): SettingsPlan {
  const env = withoutModeDefaults(running);
  const inFile = readEnv(envFile);
  const plan: SettingsPlan = { write: {}, kept: [], locked: [], unwritable: [], machine: [] };
  const must = new Set<string>([NODE_ID]);
  for (const k of KEY_SETTINGS) if (from.variables[k]) must.add(k);
  // A key added here after the backup opens nothing of it and does no harm. Which of two keys seals new
  // values is this server's choice as long as it holds the second key of the backup.
  const second = from.variables.AIMEAT_ENCRYPTION_KEY_1;
  if (!second || second === env.AIMEAT_ENCRYPTION_KEY_1) must.delete('AIMEAT_ENCRYPTION_KEY_CURRENT');
  for (const [name, value] of Object.entries(from.variables)) {
    if (NOT_A_SETTING_RE.test(name)) continue;
    const now = env[name];
    const has = now !== undefined && now !== '';
    if (isMachineSetting(name)) { if (now !== value) (has ? plan.kept : plan.machine).push(name); continue; }
    if (isProviders(config, name)) continue;
    if (now === value || (name === NODE_ID && config.nodeId === value)) continue;
    if (has && !must.has(name)) { plan.kept.push(name); continue; }
    if (has && inFile[name] !== now) { plan.locked.push(name); continue; }
    if (envLineFor(name, value) === null) { (must.has(name) ? plan.locked : plan.unwritable).push(name); continue; }
    plan.write[name] = value;
  }
  return plan;
}

/** Write the plan into `envFile` and into this process. Answers how to take it back. */
export function applySettings(plan: SettingsPlan, envFile: string, env: Env, note: string): () => void {
  const names = Object.keys(plan.write);
  if (names.length === 0) return () => { /* nothing was written */ };
  const before = existsSync(envFile) ? readFileSync(envFile, 'utf8') : null;
  const eol = before?.includes('\r\n') ? '\r\n' : '\n';
  const left = new Set(names);
  const lines = before === null ? [] : before.split(/\r?\n/).map(line => {
    const m = /^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=/.exec(line);
    if (!m || !(m[1] in plan.write)) return line;
    left.delete(m[1]);
    return envLineFor(m[1], plan.write[m[1]]) ?? line;
  });
  if (left.size > 0) {
    if (lines.length && lines[lines.length - 1] !== '') lines.push('');
    lines.push(`# ${note}`, ...[...left].map(n => envLineFor(n, plan.write[n]) ?? ''), '');
  }
  mkdirSync(dirname(envFile), { recursive: true });
  if (before !== null) writePrivateFile(`${envFile}.before-restore`, before);
  writePrivateFile(envFile, lines.join(eol));
  const was = Object.fromEntries(names.map(n => [n, env[n]]));
  for (const n of names) env[n] = plan.write[n];
  return () => {
    if (before === null) rmSync(envFile, { force: true }); else writePrivateFile(envFile, before);
    for (const n of names) { if (was[n] === undefined) delete env[n]; else env[n] = was[n]; }
  };
}

// ── The key file ─────────────────────────────────────────────────────

/** The text of the node's key file, or null when the key is only in the database. */
export function captureKeyFile(config: AimeatConfig): string | null {
  const { own, legacy } = nodeKeyFiles(config);
  const path = existsSync(own) ? own : legacy;
  return path ? readFileSync(path, 'utf8') : null;
}

/** Put the backup's key file where this node reads it, the present one kept beside it. Answers how to take it back. */
export function applyKeyFile(content: string | null, config: Pick<AimeatConfig, 'nodeKeyPath'>, nodeId: string): () => void {
  const { own } = nodeKeyFiles({ ...config, nodeId } as AimeatConfig);
  const before = existsSync(own) ? readFileSync(own, 'utf8') : null;
  if (content === null || content === before) return () => { /* the file is the right one */ };
  mkdirSync(dirname(own), { recursive: true });
  if (before !== null) copyFileSync(own, `${own}.before-restore`);
  // Whole or not at all: a process that reads the file never meets half of it.
  writePrivateFile(`${own}.new`, content);
  renameSync(`${own}.new`, own);
  return () => { if (before === null) rmSync(own, { force: true }); else writePrivateFile(own, before); };
}
