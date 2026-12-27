/**
 * @file src/cli/config-import.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description CLI command `aimeat config import` — loads config values from a file or Consul KV,
 *   classifies them as mutable/immutable/sealed/unknown, and writes only the valid mutable ones into
 *   the persistent database after operator confirmation.
 *
 * @structure
 *   - classifyValues: splits incoming dot-path values into mutable/immutable/sealed/unknown via the config schema
 *   - confirm: readline Y/n prompt
 *   - runConfigImport(config, options): orchestrates source load → classify → confirm → storage.setConfigValue
 *
 * @version-history
 *   2026-12-24 — A comment about the removed strictness check corrected (security review, item 50.5a).
 *   2026-12-23 — A list written with commas is taken for every list setting and stored as the Config page
 *     stores it (security review portion 50, C1).
 *   v1.3.0 — 2026-12-23 — A value above a stated limit is left out, as the Config page refuses it
 *     (acceptsWrite), and the imported and the skipped settings are named (security review portion 45, C4).
 *   v1.2.1 — 2026-11-04 — Writes through storeConfigValue (services/config/store-value.ts), the one writer of a
 *     setting row; the stored text is the same (codebase analysis 2026-11-03, item B4).
 *   v1.2.0 — 2026-10-09 — A secret row is written encrypted with the node key
 *     (services/config-at-rest.ts; secrets audit 2026-10-09, S4b).
 *   v1.1.0 — 2026-08-18 — A path the node's host sealed is reported and not written. The write
 *     would have been inert anyway (boot ignores a sealed row), and telling somebody you imported
 *     a value you are going to ignore is its own defect. https://aimeat-pages.apps.aimeat.io/#org=fbb51de5-56d5-4143-9871-b998a1187655&ws=ws-mq664uyfz21&doc=doc-mv44mc35csxm
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */

import { existsSync } from 'node:fs';
import * as readline from 'node:readline';
import { loadFileSource } from '../services/config/loader.js';
import { MUTABLE_CONFIG_MAP, isImmutable, parseConfigValue, serializeFieldValue } from '../services/config/schema.js';
import { acceptsWrite } from '../services/config/schema-validators.js';
import { isSealed } from '../services/config/sealing.js';
import { storeConfigValue } from '../services/config/store-value.js';
import { createConsulConfigService } from '../services/config/consul-config.js';
import { createStorage } from '../storage/storage-factory.js';
import type { AimeatConfig } from '../config.js';
import { logger } from '../utils/logger.js';

interface ImportStats {
  mutable: string[];
  immutable: string[];
  sealed: string[];
  unknown: string[];
}

export function classifyValues(values: Record<string, string>, config: AimeatConfig): ImportStats {
  const mutable: string[] = [];
  const immutable: string[] = [];
  const sealed: string[] = [];
  const unknown: string[] = [];

  for (const dotPath of Object.keys(values)) {
    // Sealed first: the path IS mutable in the schema, which is the whole point of the mechanism,
    // so a mutable-first classification would put it straight in the write list.
    if (isSealed(config, dotPath)) { sealed.push(dotPath); continue; }
    const field = MUTABLE_CONFIG_MAP[dotPath];
    if (field) {
      // Validate the value can be parsed
      try {
        const parsed = parseConfigValue(field, values[dotPath]);
        // The rule the Config page writes by: the row's check, the stated range where it is a limit, and
        // the row's own refusal of a write.
        if (acceptsWrite(field, parsed)) {
          mutable.push(dotPath);
        } else {
          unknown.push(dotPath); // Valid field but invalid value
        }
      } catch (err) {
        logger.warn('config-import: suppressed failure, continuing', { error: String(err) });
        unknown.push(dotPath);
      }
    } else if (isImmutable(dotPath)) {
      immutable.push(dotPath);
    } else {
      unknown.push(dotPath);
    }
  }

  return { mutable, immutable, sealed, unknown };
}

async function confirm(message: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => {
    rl.question(`${message} [Y/n] `, answer => {
      rl.close();
      resolve(!answer || answer.toLowerCase() === 'y' || answer.toLowerCase() === 'yes');
    });
  });
}

export async function runConfigImport(
  config: AimeatConfig,
  options: { file?: string; from?: string },
): Promise<void> {
  // Verify persistent storage
  if (config.storageProvider === 'memory') {
    console.error(`Error: Config import requires a persistent database (PostgreSQL or SQLite). Current storage: ${config.storageProvider}`);
    console.error('Tip: Start with --db sqlite or --db postgres-kysely to enable config persistence.');
    process.exit(1);
  }

  let values: Record<string, string>;

  if (options.from === 'consul') {
    // Import from Consul KV
    const consulService = createConsulConfigService(config);
    if (!consulService) {
      console.error('Error: Consul is not enabled. Set AIMEAT_CONSUL_ENABLED=true and AIMEAT_CONSUL_URL.');
      process.exit(1);
    }
    console.log('Loading config from Consul KV...');
    values = await consulService.loadAll();
  } else if (options.file) {
    // Import from file
    if (!existsSync(options.file)) {
      console.error(`Error: File not found: ${options.file}`);
      process.exit(1);
    }
    console.log(`Loading config from ${options.file}...`);
    const fileSource = loadFileSource(options.file);
    if (!fileSource) {
      console.error(`Error: Could not parse config file: ${options.file}`);
      process.exit(1);
    }
    values = fileSource.values;
  } else {
    console.error('Error: Specify --file <path> or --from consul');
    process.exit(1);
  }

  if (Object.keys(values).length === 0) {
    console.log('No config values found. Nothing to import.');
    return;
  }

  // Classify values
  const stats = classifyValues(values, config);

  console.log(`\nFound ${Object.keys(values).length} config values:`);
  console.log(`  ${stats.mutable.length} mutable → will import to database`);
  console.log(`  ${stats.immutable.length} immutable → will skip (${stats.immutable.slice(0, 3).join(', ')}${stats.immutable.length > 3 ? ', ...' : ''})`);
  if (stats.sealed.length > 0) {
    console.log(`  ${stats.sealed.length} set by whoever runs this node → will skip (${stats.sealed.join(', ')})`);
  }
  console.log(`  ${stats.unknown.length} unknown/invalid → will skip${stats.unknown.length > 0 ? ` (${stats.unknown.join(', ')})` : ''}`);

  if (stats.mutable.length === 0) {
    console.log('\nNo mutable values to import.');
    return;
  }

  // Confirm
  const proceed = await confirm(`\nImport ${stats.mutable.length} mutable values to database?`);
  if (!proceed) {
    console.log('Cancelled.');
    return;
  }

  // Connect to storage and write
  const storage = await createStorage({
    provider: config.storageProvider,
    sqlitePath: config.sqlitePath,
    dbUrl: config.dbUrl ?? undefined,
  });

  const stored: string[] = [];
  for (const dotPath of stats.mutable) {
    try {
      // A secret row is stored encrypted, as the Config page stores it (services/config/at-rest.ts), through
      // the one writer of a setting row. The person at the server's shell runs this, so the operator
      // permission the Config API asks is not asked here.
      const field = MUTABLE_CONFIG_MAP[dotPath];
      // A list from the file may be comma-separated; the row keeps the form the Config page stores.
      const text = field.type === 'object' ? serializeFieldValue(field, parseConfigValue(field, values[dotPath])) : values[dotPath];
      await storeConfigValue(storage, config, dotPath, text);
      stored.push(dotPath);
    } catch (err) {
      console.warn(`  Warning: Failed to import ${dotPath}: ${(err as Error).message}`);
    }
  }

  console.log(`\nImported ${stored.length} values to database (${stats.immutable.length + stats.sealed.length + stats.unknown.length} skipped)`);
  // Nobody is signed in at the server's shell, so there is no operator whose trail the import could join.
  // The names are the record: the settings, never their values.
  if (stored.length > 0) console.log(`  ${stored.join(', ')}`);
}
