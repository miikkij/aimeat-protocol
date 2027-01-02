#!/usr/bin/env node
/**
 * @file index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Main AIMEAT CLI entry point, including node management commands and agent connector dispatch.
 * @structure Parses top-level CLI flags, routes subcommands, starts the server, and delegates connector commands.
 * @usage Executed through the published `aimeat` binary.
 * @version-history 2027-01-02 — `totp-reset --account <name>`: take two-step sign-in off an account on the server itself (cli/totp-reset.ts).
 * @version-history 2026-12-30 — The server (server.ts, index-start.ts) is imported by the commands that run one, not at the top, so `aimeat connect serve` does not hold it in memory (test/unit/connect-loads-no-server.test.ts).
 * @version-history 2026-12-26 — A value the node's mode gave is marked as such in the settings' provenance (consumer accounts phase 4).
 * @version-history 2026-12-23 — The start hands on the config files it could not read, for the Security page (security review portion 50, F-a16d8ed388).
 * @version-history 2026-12-22 — `aimeat join [url] [--tier contact|visiting|member]` joins through the same service as the Federation page (services/federation/join.ts); --tier skips the question.
 * @version-history 2026-12-16 — The .env search records what it found (config/env-file-at-start.ts), which the setup route reads before it saves the server settings.
 * @version-history 2026-11-21 — `start` names an AIMEAT_* variable that does nothing: a flag name such as AIMEAT_DB used as a variable, or a name nothing in the repository reads (config/unknown-env.ts).
 * @version-history 2026-10-31 — `handover-link`: a one-time sign-in link for the person the node was set up for, as one JSON line (cli/handover-link.ts).
 * @version-history 2026-10-25 — --db-url, --db-path and --admin-password name storage.database_url, storage.sqlite_path and setup.admin_password, the rows' paths on the Config tab.
 * @version-history 2026-10-16 — Caught errors are logged with errorFields(err), so the line carries the message and the stack instead of {} (QA audit E1-04).
 * @version-history v1.9.4 — 2026-05-28 — Allow agent connector flags and drain async auth handles before exit.
 * @version-history v1.9.5 — 2026-05-28 — Drain async handles before exiting one-shot connector commands on Windows.
 * @version-history v1.9.6 — 2026-05-28 — Print extracted skill bundle guidance after refresh.
 * @version-history v1.9.7 — 2026-05-28 — Add connector-specific help and prevent `aimeat connect help` from starting auth.
 * @version-history v1.9.8 — 2026-05-28 — Add connector CLI tools/schema/call fallback commands.
 * @version-history v1.9.9 — 2026-05-28 — Allow connector fallback flags through top-level parsing.
 * @version-history v1.9.10 — 2026-05-28 — Narrow permissive parseArgs values before applying node CLI string flags.
 * @version-history v1.25.1 — 2026-06-18 — Self-heal scaffolded assets on start after a package upgrade; read update version from package.json.
 * @version-history v1.26.0 — 2026-07-10 — Emit securityPostureWarnings() at startup so a public-profile node flags risky settings.
 * @version-history v1.27.0 — 2026-07-13 — Extract help text, `connect` dispatch, and `start`/`serve` runtime into index-help/index-connect/index-start (max-file-lines).
 * @version-history v1.28.0 — 2026-09-28 — `aimeat init --install-set <file> [--install-set-secrets <file>]`: the install set the node applies at start-up.
 * @version-history v1.31.0 — 2026-10-16 — A setting the node does not accept no longer stops a command: the node runs its default, logs one line, and `start` passes the settings to the server for the Security page; only REFUSE_ON_INVALID (config-start-check.ts) still stops one (Jouni, decision 2026-10-16).
 * @version-history v1.30.0 — 2026-10-16 — A setting the node does not accept stops every command but validate, init and config with a plain message (QA audit D8-02, P6-03, D6-02).
 * @version-history v1.31.0 — 2026-12-24 — `aimeat backup` and `aimeat restore` hold the whole server (cli/node-backup.ts), and a restore asked for on the page runs at start before the database opens.
 * @version-history v1.30.0 — 2026-10-16 — `aimeat backup` and `aimeat restore` send an operator's personal access token (--token or AIMEAT_OP_TOKEN, cli/backup-restore.ts), read the answer and exit 1 on a refusal without writing a file; `--url` reaches a running node; the `Bearer operator:<password>` form, which no auth path read, is gone (QA audit P6-07, F19b-01). `aimeat join` exits 1 when it did not join (QA audit F5-06).
 * @version-history v1.29.0 — 2026-10-09 — `aimeat config export --format consul --include-secrets`: the Consul export leaves the secret rows out without the flag (secrets audit 2026-10-09, S3).
 */
import { parseArgs } from 'node:util';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recordEnvFileAtStart } from './config/env-file-at-start.js';
import { loadConfig } from './config.js';
import { ConfigStartError } from './config/start-check.js';
import { logger } from './utils/logger.js';
import { HELP_TEXT, CONNECT_HELP_TEXT } from './index-help.js';
import { runConnectCli } from './index-connect.js';
import { envWarnings } from './config/unknown-env.js';

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', {
    reason: reason instanceof Error ? reason.message : String(reason),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

const { values, positionals } = parseArgs({
  allowPositionals: true,
  // Connector subcommands parse their own flags so tool input flags can evolve without touching the node CLI parser.
  strict: false,
  options: {
    port: { type: 'string', short: 'p' },
    db: { type: 'string' },
    'db-url': { type: 'string' },
    'db-path': { type: 'string' },
    'node-id': { type: 'string' },
    'admin-password': { type: 'string' },
    config: { type: 'string', short: 'c' },
    consul: { type: 'string' },
    'consul-prefix': { type: 'string' },
    'consul-token': { type: 'string' },
    format: { type: 'string' },
    file: { type: 'string' },
    from: { type: 'string' },
    url: { type: 'string' },
    owner: { type: 'string' },
    agent: { type: 'string' },
    to: { type: 'string' },
    body: { type: 'string' },
    'install-set': { type: 'string' },
    'install-set-secrets': { type: 'string' },
    'include-secrets': { type: 'boolean' },
    account: { type: 'string' },
    lang: { type: 'string' },
    tier: { type: 'string' },
    token: { type: 'string' },
    password: { type: 'string' },
    code: { type: 'string' },
    'with-erased-accounts': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean', short: 'v' },
  },
});

function stringFlag(value: string | boolean | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}


if (values.help) {
  console.log(positionals[0] === 'connect' ? CONNECT_HELP_TEXT : HELP_TEXT);
  process.exit(0);
}

// Package root: from dist/src/index.js -> go up 2 levels to aimeat/
const __pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

if (values.version) {
  try {
    const pkg = JSON.parse(readFileSync(join(__pkgRoot, 'package.json'), 'utf-8'));
    console.log(`aimeat v${pkg.version}`);
  } catch {
    console.log('aimeat (version unknown)');
  }
  process.exit(0);
}

// Load .env into process.env if not already loaded by bin/aimeat.ts.
// Search: CWD first, then package root (aimeat/ directory).
const envPath = existsSync('.env') ? '.env'
  : existsSync(join(__pkgRoot, '.env')) ? join(__pkgRoot, '.env')
    : null;
// The setup route reads it: a node that read a .env keeps the settings it has there, and a node
// that read none gets the file the setup wizard writes where this search finds it next time.
recordEnvFileAtStart({ loaded: envPath ? resolve(envPath) : null, writeTo: join(__pkgRoot, '.env') });

if (envPath) {
  for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    // Handle quoted values: extract content between first pair of quotes
    if (val.startsWith('"')) {
      const closeIdx = val.indexOf('"', 1);
      val = closeIdx > 0 ? val.slice(1, closeIdx) : val.slice(1);
    } else if (val.startsWith("'")) {
      const closeIdx = val.indexOf("'", 1);
      val = closeIdx > 0 ? val.slice(1, closeIdx) : val.slice(1);
    } else {
      // Unquoted: strip inline comments
      const hashIdx = val.indexOf('#');
      if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
    }
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

// Build CLI overrides from flags (dot-path keyed for unified config)
const cliOverrides: Record<string, string> = {};
const portFlag = stringFlag(values.port);
const dbFlag = stringFlag(values.db);
const dbUrlFlag = stringFlag(values['db-url']);
const dbPathFlag = stringFlag(values['db-path']);
const nodeIdFlag = stringFlag(values['node-id']);
const adminPasswordFlag = stringFlag(values['admin-password']);
const consulFlag = stringFlag(values.consul);
const consulPrefixFlag = stringFlag(values['consul-prefix']);
const consulTokenFlag = stringFlag(values['consul-token']);

if (portFlag) cliOverrides['node.port'] = portFlag;
if (dbFlag) cliOverrides['storage.type'] = dbFlag;
if (dbUrlFlag) cliOverrides['storage.database_url'] = dbUrlFlag;
if (dbPathFlag) cliOverrides['storage.sqlite_path'] = dbPathFlag;
if (nodeIdFlag) cliOverrides['node.id'] = nodeIdFlag;
if (adminPasswordFlag) cliOverrides['setup.admin_password'] = adminPasswordFlag;
if (consulFlag) {
  cliOverrides['consul.enabled'] = 'true';
  cliOverrides['consul.url'] = consulFlag;
}
if (consulPrefixFlag) cliOverrides['consul.prefix'] = consulPrefixFlag;
if (consulTokenFlag) cliOverrides['consul.token'] = consulTokenFlag;

const subcommand = positionals[0];
// `validate`, `init` and `config` exist to show or repair a broken environment, so they load it
// without the start check; every other command runs the default of a setting the node does not accept
// and says so, and only the few settings in REFUSE_ON_INVALID stop it (config/start-check.ts).
const load = () => {
  try {
    return loadConfig({
      configPath: stringFlag(values.config),
      cliOverrides: Object.keys(cliOverrides).length > 0 ? cliOverrides : undefined,
      checkSettings: !['validate', 'check', 'init', 'config'].includes(subcommand ?? ''),
    });
  } catch (err) {
    if (err instanceof ConfigStartError) {
      console.error(`\n[AIMEAT] ${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
};
/**
 * The settings. At a start, a restore asked for on the Maintenance page is done first, before anything
 * opens the database; it may write settings, so they are read again.
 */
const loadAfterRestore = async () => {
  const before = load();
  if (subcommand !== 'start' && subcommand !== 'serve') return before;
  const { runPendingRestore } = await import('./services/node-backup/restore.js');
  const done = await runPendingRestore(before.config, { envFile: envPath ? resolve(envPath) : null, writeEnvTo: resolve('.env') });
  return done ? load() : before;
};
const { config, envKeys, fileKeys, cliKeys, fileName, unreadFiles, settingFallbacks } = await loadAfterRestore();

// Handle subcommands
if (subcommand === 'config') {
  const configAction = positionals[1]; // export | import | undefined (show)

  if (configAction === 'export') {
    const format = (values.format as string) || 'env';
    if (!['env', 'ini', 'json', 'consul'].includes(format)) {
      console.error(`Unknown export format: ${format}. Use: env, ini, json, consul`);
      process.exit(1);
    }
    const { runConfigExport } = await import('./cli/config-export.js');
    await runConfigExport(config, format as 'env' | 'ini' | 'json' | 'consul', { includeSecrets: values['include-secrets'] === true });
    process.exit(0);
  }

  if (configAction === 'import') {
    const { runConfigImport } = await import('./cli/config-import.js');
    await runConfigImport(config, {
      file: values.file as string | undefined,
      from: values.from as string | undefined,
    });
    process.exit(0);
  }

  // Default: show config
  const { formatConfig } = await import('./utils/env-config.js');
  const { ConfigProvenance } = await import('./services/config/provenance.js');
  const { ALL_CONFIG_MAP, ENV_TO_DOT_PATH } = await import('./services/config/schema.js');
  const { nodeModeVariables } = await import('./config/node-mode.js');
  const prov = new ConfigProvenance();
  prov.initDefaults(Object.keys(ALL_CONFIG_MAP));
  prov.markMode(nodeModeVariables().map(v => ENV_TO_DOT_PATH[v]));
  if (envKeys.length > 0) prov.markEnv(envKeys);
  if (fileKeys.length > 0) prov.markFile(fileKeys);
  if (cliKeys.length > 0) prov.markEnv(cliKeys); // CLI overrides show as 'env' in display
  console.log(formatConfig(config, prov));
  process.exit(0);
} else if (subcommand === 'handover-link') {
  // One JSON line on stdout; the fleet's control service reads it (cli/handover-link.ts).
  const { runHandoverLink } = await import('./cli/handover-link.js');
  process.exit(await runHandoverLink(config, { account: stringFlag(values.account), lang: stringFlag(values.lang) }));
} else if (subcommand === 'totp-reset') {
  const { runTotpReset } = await import('./cli/totp-reset.js');
  process.exit(await runTotpReset(config, { account: stringFlag(values.account) }));
} else if (subcommand === 'init') {
  const { runInitWizard } = await import('./cli/init-wizard.js');
  await runInitWizard(config, {
    installSet: stringFlag(values['install-set']),
    installSetSecrets: stringFlag(values['install-set-secrets']),
  });
  process.exit(0);
} else if (subcommand === 'update') {
  const { scaffoldFiles: doScaffold, findPackageRoot } = await import('./cli/scaffold.js');
  const pkgRoot = findPackageRoot(dirname(fileURLToPath(import.meta.url)));
  if (!pkgRoot) {
    console.error('Could not locate package assets. Is aimeat installed correctly?');
    process.exit(1);
  }
  // The version lives in the package's package.json (next to dist/), not inside the
  // assets root that findPackageRoot returns (which is dist/ for an npm install).
  let pkgVersion = '0.0.0';
  for (const p of [join(__pkgRoot, 'package.json'), join(pkgRoot, 'package.json')]) {
    if (existsSync(p)) { pkgVersion = JSON.parse(readFileSync(p, 'utf-8')).version as string; break; }
  }
  const result = doScaffold(pkgRoot, process.cwd(), pkgVersion);
  console.log(`Assets updated: ${result.copied} new, ${result.updated} updated, ${result.skippedModified} skipped (user-modified)`);
  for (const file of result.modifiedFiles) {
    console.log(`  Skipped (modified): ${file}`);
  }
  if (result.skippedUnchanged > 0) {
    console.log(`  ${result.skippedUnchanged} files unchanged`);
  }
  process.exit(0);
} else if (subcommand === 'validate' || subcommand === 'check') {
  const { validateEnv, formatValidationResults } = await import('./utils/env-validator.js');
  const results = validateEnv();
  console.log(formatValidationResults(results));
  const hasErrors = results.some(r => r.level === 'error');
  process.exit(hasErrors ? 1 : 0);
} else if (subcommand === 'screenshot-worker') {
  // Operator tool: backfill missing app screenshots by rendering each app headless via the
  // machine's own Edge/Chrome (no browser download). One-shot, or --watch N to run as a daemon.
  const { runScreenshotWorker } = await import('./cli/screenshot-worker.js');
  await runScreenshotWorker();
  process.exit(0);
} else if (subcommand === 'join') {
  const { runFederationJoin } = await import('./cli/federation-join.js');
  // runFederationJoin returns false on every path that did not join (QA audit F5-06).
  const joined = await runFederationJoin(config, positionals[1] ?? config.genesisUrl ?? undefined, undefined, { tier: stringFlag(values.tier) });
  process.exit(joined ? 0 : 1);
} else if (subcommand === 'maintenance') {
  const action = positionals[1]; // on | off | undefined (show status)
  const { createStorage } = await import('./storage/storage-factory.js');
  const storage = await createStorage({
    provider: config.storageProvider,
    sqlitePath: config.sqlitePath,
    dbUrl: config.dbUrl ?? undefined,
  });

  if (action === 'on') {
    const message = positionals.slice(2).join(' ') || 'Maintenance';
    await storage.setMaintenanceMode({
      enabled: true,
      message,
      enabledAt: new Date().toISOString(),
      enabledBy: 'cli',
    });
    console.log(`Maintenance mode ON: "${message}"`);
  } else if (action === 'off') {
    await storage.setMaintenanceMode({
      enabled: false,
      message: '',
      enabledAt: null,
      enabledBy: null,
    });
    console.log('Maintenance mode OFF');
  } else {
    const state = await storage.getMaintenanceMode();
    if (state?.enabled) {
      console.log('Maintenance mode: ON');
      console.log(`  Message:    ${state.message || '(none)'}`);
      console.log(`  Enabled at: ${state.enabledAt ?? 'unknown'}`);
      console.log(`  Enabled by: ${state.enabledBy ?? 'unknown'}`);
    } else {
      console.log('Maintenance mode: OFF');
    }
  }
  process.exit(0);
} else if (subcommand === 'backup' || subcommand === 'restore') {
  // The whole server in one file (cli/node-backup.ts). On the server itself the command reads and
  // writes the configured database; --url does it on a running server with an operator's token. A JSON
  // file from an earlier version is restored through POST /v1/admin/restore, as it was.
  const { backupHere, restoreHere, backupFrom, restoreTo, isWholeBackup, BACKUP_PASSWORD_ENV } = await import('./cli/node-backup.js');
  const { runRestore, operatorTokenFrom } = await import('./cli/backup-restore.js');
  const token = operatorTokenFrom(stringFlag(values.token));
  const password = stringFlag(values.password) ?? (process.env[BACKUP_PASSWORD_ENV] || undefined);
  const urlFlag = stringFlag(values.url)?.replace(/\/+$/, '');
  const file = positionals[1];
  const envFile = envPath ? resolve(envPath) : null;
  if (subcommand === 'backup') {
    process.exit(urlFlag ? await backupFrom({ baseUrl: urlFlag, token, file, password }) : await backupHere(config, { file, password, envFile }));
  }
  const withErasedAccounts = values['with-erased-accounts'] === true;
  if (!file) {
    console.error('Usage: aimeat restore <file> [--password <password>] [--with-erased-accounts | --url <server> --token <operator token> [--code <code>]]');
    process.exit(1);
  }
  if (urlFlag && withErasedAccounts) {
    console.error('Restore not done: --with-erased-accounts works only on the server itself, without --url.');
    process.exit(1);
  }
  if (!existsSync(file) || await isWholeBackup(file)) {
    process.exit(urlFlag
      ? await restoreTo({ baseUrl: urlFlag, token, file, password, code: stringFlag(values.code) })
      : await restoreHere(config, { file, password, envFile, writeEnvTo: resolve('.env'), withErasedAccounts }));
  }
  // Refused before a node is started when there is no token: the run would only end in a 401.
  if (urlFlag || !token) process.exit(await runRestore({ baseUrl: urlFlag ?? 'http://localhost', token, inFile: file }));
  const { createServer } = await import('./server.js');
  const { app } = await createServer(config);
  const server = app.listen(0, () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    runRestore({ baseUrl: `http://localhost:${port}`, token, inFile: file })
      .catch((err) => { console.error(`restore failed: ${String(err)}`); return 1; })
      .then((code) => { server.close(); process.exit(code); });
  });
} else if (subcommand === 'connect') {
  await runConnectCli(positionals);
} else if (subcommand === 'skill') {
  // `aimeat skill install <ref>` — fetch a registry skill and materialize it as a local
  // Anthropic agent skill (~/.claude/skills by default; --project / --dir override).
  const skillAction = positionals[1];
  const skillFlags: Record<string, string> = {};
  const skillRawArgs = process.argv.slice(2);
  for (let i = 0; i < skillRawArgs.length; i++) {
    if (skillRawArgs[i].startsWith('--')) {
      if (skillRawArgs[i + 1] && !skillRawArgs[i + 1].startsWith('--')) {
        skillFlags[skillRawArgs[i].slice(2)] = skillRawArgs[++i];
      } else {
        skillFlags[skillRawArgs[i].slice(2)] = 'true';
      }
    }
  }
  if (skillAction === 'install') {
    const { runSkillInstall } = await import('./cli/skill-install.js');
    await runSkillInstall(positionals[2], skillFlags);
  } else {
    console.log('Usage: aimeat skill install <ref> [--dir <path>] [--project] [--agent <name>] [--node <url> [--token <jwt>]]');
    console.log('  Installs a skills-registry skill as a local Claude agent skill (default: ~/.claude/skills).');
    if (skillAction && skillAction !== 'help') process.exitCode = 1;
  }
  process.exit(process.exitCode ?? 0);
} else if (subcommand === 'seed') {
  const baseUrl = `http://localhost:${config.port}`;
  const adminPw = config.adminPassword ?? '';
  console.log('\n=== AIMEAT Example Package Seeder ===\n');
  console.log(`  Server: ${baseUrl}`);
  try {
    const probe = await fetch(`${baseUrl}/v1/health`);
    if (!probe.ok) throw new Error(`HTTP ${probe.status}`);
  } catch {
    console.error(`\n  Server not reachable at ${baseUrl}`);
    console.error('  Start the server first: aimeat start\n');
    process.exit(1);
  }
  if (!adminPw) {
    console.error('\n  AIMEAT_ADMIN_PASSWORD not found in .env or environment.\n');
    process.exit(1);
  }
  console.log('  Seeding example packages via admin API...\n');
  const seedResp = await fetch(`${baseUrl}/v1/admin/seed-examples`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-password': adminPw },
  });
  const seedData = await seedResp.json() as { ok: boolean; data?: { created?: string[]; updated?: string[]; unchanged?: string[] }; error?: { message?: string } };
  if (!seedData.ok) {
    console.error(`  Failed: ${seedData.error?.message ?? JSON.stringify(seedData)}`);
    process.exit(1);
  }
  for (const name of seedData.data?.created ?? []) console.log(`  + ${name} (published)`);
  for (const name of seedData.data?.updated ?? []) console.log(`  ↑ ${name} (new version)`);
  for (const name of seedData.data?.unchanged ?? []) console.log(`  = ${name} (unchanged)`);
  console.log('\n  Done!\n');
  process.exit(0);
} else if (subcommand === 'start' || subcommand === 'serve') {
  // An AIMEAT_* variable that does nothing is named before the node starts (config/unknown-env.ts).
  for (const warning of envWarnings(process.env, config)) logger.warn(warning, { event: 'env.unread' });
  const { runStart } = await import('./index-start.js');
  await runStart(config, { envKeys, fileKeys, cliKeys, fileName, unreadFiles, settingFallbacks }, __pkgRoot);
} else if (subcommand) {
  console.error(`Unknown command: ${subcommand}\n`);
  console.log(HELP_TEXT);
  process.exit(1);
} else {
  // No subcommand — show help
  console.log(HELP_TEXT);
  process.exit(0);
}
