/**
 * @file test/unit/config-export-round-trip.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What `aimeat config export` writes starts a node with the settings it was written from,
 *   for every row of the schema and each of the three file formats, and what an earlier version wrote
 *   still does:
 *   - a node on its defaults, and a node with a value of its own on every row that takes one;
 *   - every list setting from the comma-separated text and from a JSON array, with the same result;
 *   - an entry with a comma, a list of objects and a JSON object;
 *   - `aimeat config import` takes the same files.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-export-round-trip.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 50, C1).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config.js';
import { ALL_CONFIG_MAP, CONFIG_FIELDS, readConfigField, type ConfigFieldDef } from '../../src/services/config/schema.js';
import { loadFileSource } from '../../src/services/config/loader.js';
import { ownerEndpointAllowed } from '../../src/services/file-store/internal/file-store-specs.js';
import { runConfigExport } from '../../src/cli/config-export.js';
import { classifyValues } from '../../src/cli/config-import.js';

const FORMATS = ['env', 'ini', 'json'] as const;
type Format = typeof FORMATS[number];
const before = { ...process.env };
let dir: string;

/** Start from these settings and no others. */
function startWith(env: Record<string, string>, configPath?: string): AimeatConfig {
  for (const k of Object.keys(process.env)) if (/^AIMEAT_|^DATABASE_URL$/.test(k)) delete process.env[k];
  Object.assign(process.env, env);
  return loadConfig(configPath ? { configPath } : {}).config;
}

async function exported(config: AimeatConfig, format: Format): Promise<string> {
  let text = '';
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(((s: string) => { text += s; return true; }) as never);
  try { await runConfigExport(config, format); } finally { write.mockRestore(); }
  const file = join(dir, `exported.${format}`);
  writeFileSync(file, text);
  return file;
}

/** A row's value as text, with no value and an empty one the same. */
const shown = (config: AimeatConfig, f: ConfigFieldDef): string => {
  const v = readConfigField(config, f);
  return v === undefined || v === null || v === '' ? '' : JSON.stringify(v);
};
const changed = (a: AimeatConfig, b: AimeatConfig): string[] =>
  CONFIG_FIELDS.filter(f => shown(a, f) !== shown(b, f)).map(f => `${f.dotPath}: ${shown(a, f).slice(0, 80)} -> ${shown(b, f).slice(0, 80)}`);

/** The lists whose entries are texts of any kind, objects, or an object, each with a value of its own. */
const SAMPLES: Record<string, string> = {
  'agent.system_principles': '["Be kind, and brief","Say why"]',
  'seo.same_as': '["https://alpha.example/a,b","https://alpha.example/c"]',
  'mcp.stdio_allowed_commands': '["alpha","beta --list a,b"]',
  'passkey.extra_origins': 'https://a.example,https://b.example',
  'agents.policy_always_ask': 'send,pay',
  'cookies.consent_categories': 'necessary,analytics',
  'ai.chat_agent_env_passthrough': 'ALPHA,BETA',
  'docsign.lotl_signer_sha256': `${'a'.repeat(64)},${'b'.repeat(64)}`,
  'setup.allowed_ips': '192.0.2.1,192.0.2.2',
  'auth.entra_allowed_tenants': '0f3b5f3e-1111-4111-8111-000000000001,0f3b5f3e-1111-4111-8111-000000000002',
  'node.sealed_config_keys': 'quota.memory_mb,rate_limits.global',
  'site.contacts': '[{"name":"Alice","role":"Sales, and more","email":"alice@example.test","phone":"","linkedin":""}]',
  'site.kv': '{"alpha":"one, two","beta":"#3"}',
  'seo.verification_extra': '{"other-engine":"abc"}',
  'cors.allowed_origins': 'https://a.example,https://b.example',
  'scopes.max_agent_scopes': 'memory:read,memory:write',
  'connections.google_services': 'youtube,google-mail',
  'usage_watch.known_sources': 'alpha,beta',
  'dataspace.trusted_issuers': 'alpha=did:web:issuer.example;beta=did:web:other.example',
};

/** A text for every row that takes one: what an operator could set. A row the start does not accept falls to its default. */
function everyRow(defaults: AimeatConfig): Record<string, string> {
  const env: Record<string, string> = {};
  for (const f of CONFIG_FIELDS) {
    // The words whose wrong value refuses the start, and the test-only forms, keep their defaults.
    if (['storage.provider', 'node.type', 'registration.mode'].includes(f.dotPath)) continue;
    const now = readConfigField(defaults, f);
    if (SAMPLES[f.dotPath] !== undefined) env[f.envVar] = SAMPLES[f.dotPath];
    else if (f.choices) env[f.envVar] = f.choices[f.choices.length - 1];
    else if (f.type === 'boolean') env[f.envVar] = String(!now);
    else if (f.type === 'number' || f.type === 'float') env[f.envVar] = String(Number(now ?? 0) + 1);
    else if (f.type === 'string') env[f.envVar] = String(now ?? '') || 'Alpha, "beta" #1; it\'s = two';
  }
  return env;
}

beforeAll(() => { dir = mkdtempSync(join(tmpdir(), 'aimeat-export-trip-')); });
beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { vi.restoreAllMocks(); });
afterAll(() => {
  for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
  Object.assign(process.env, before);
  rmSync(dir, { recursive: true, force: true });
});

describe('an exported file starts the node with the settings it was written from', () => {
  it.each(FORMATS)('%s, a node on its defaults', async format => {
    const config = startWith({});
    expect(changed(config, startWith({}, await exported(config, format)))).toEqual([]);
  });

  it.each(FORMATS)('%s, a node with a value of its own on every row that takes one', async format => {
    const config = startWith(everyRow(startWith({})));
    for (const [path, text] of Object.entries(SAMPLES)) expect(shown(config, ALL_CONFIG_MAP[path]), `${path} ${text}`).not.toBe('[]');
    const file = await exported(config, format);
    expect(changed(config, startWith({}, file))).toEqual([]);
    const { unknown } = classifyValues(loadFileSource(file)!.values, config);
    expect(unknown).toEqual([]);
  });
});

describe('a text no line of an environment file holds as it is', () => {
  const free = (): ConfigFieldDef => CONFIG_FIELDS.find(f => f.dotPath === 'site.name' || f.dotPath === 'node.name')
    ?? CONFIG_FIELDS.find(f => f.type === 'string' && !f.choices && f.dotPath.startsWith('operator.'))!;

  it.each([
    ['a line break before the text of another setting', 'Alpha\nAIMEAT_SETUP_ALLOWED_IPS=192.0.2.9'],
    ['a line break and both quotes', 'It\'s "alpha"\n# not a comment\nbeta'],
    ['quotes around the whole', '"alpha"'],
    ['a number sign after a space', 'alpha #1'],
  ])('%s', async (_name, text) => {
    const config = startWith({ [free().envVar]: text });
    expect(readConfigField(config, free())).toBe(text);
    for (const format of FORMATS) expect(changed(config, startWith({}, await exported(config, format))), format).toEqual([]);
  });

  it('an apostrophe, a number sign and the characters backslash and n are the same text to Node itself', async () => {
    const text = "it's\\new#1";
    const config = startWith({ [free().envVar]: text });
    expect(parseEnv(readFileSync(await exported(config, 'env'), 'utf8'))[free().envVar]).toBe(text);
    expect(changed(config, startWith({}, await exported(config, 'env')))).toEqual([]);
  });

  it('a value with one quote sign and no partner is still the line it was', () => {
    const file = join(dir, 'quote.env');
    writeFileSync(file, `${free().envVar}="alpha\nAIMEAT_SETUP_ALLOWED_IPS="192.0.2.9"\n`);
    const c = startWith({}, file);
    expect([readConfigField(c, free()), c.setupAllowedIps]).toEqual(['"alpha', ['192.0.2.9']]);
  });
});

describe('a list setting', () => {
  it('is the same list from the comma-separated text and from the JSON array, on every row', () => {
    const plain = Object.fromEntries(CONFIG_FIELDS
      .filter(f => f.type === 'object' && SAMPLES[f.dotPath] && !/[[{]/.test(SAMPLES[f.dotPath]))
      .map(f => [f.envVar, SAMPLES[f.dotPath]]));
    const asJson = Object.fromEntries(Object.entries(plain).map(([k, v]) => [k, JSON.stringify(v.split(','))]));
    expect(changed(startWith(plain), startWith(asJson))).toEqual([]);
  });

  it('has a reader for both forms wherever its running value is a list of texts', () => {
    const config = startWith({});
    const lists = CONFIG_FIELDS.filter(f => Array.isArray(readConfigField(config, f)) && !f.jsonList);
    expect(lists.length).toBeGreaterThan(25);
    for (const f of lists) {
      const now = readConfigField(config, f) as string[];
      if (now.length === 0) continue;
      expect(shown(startWith({ [f.envVar]: JSON.stringify(now) }), f), f.dotPath).toBe(JSON.stringify(now));
      expect(shown(startWith({ [f.envVar]: now.join(', ') }), f), f.dotPath).toBe(JSON.stringify(now));
    }
  });

  it('that an earlier export wrote as a JSON array starts the node, the seal list included', () => {
    const file = join(dir, 'earlier.env');
    writeFileSync(file, 'AIMEAT_SEALED_CONFIG_KEYS=[]\nAIMEAT_SETUP_ALLOWED_IPS=[]\nAIMEAT_ENTRA_ALLOWED_TENANTS=[]\nAIMEAT_COOKIE_CONSENT_CATEGORIES=["necessary"]\nAIMEAT_AGENT_POLICY_ALWAYS_ASK=["send","pay"]\n');
    const c = startWith({}, file);
    expect([c.sealedConfigKeys, c.setupAllowedIps, c.entraAllowedTenants, c.cookieConsentCategories, c.agentPolicyAlwaysAsk])
      .toEqual([[], [], [], ['necessary'], ['send', 'pay']]);
  });

  it('trims each word of federation.default_scopes', () => {
    expect(startWith({ AIMEAT_FEDERATION_DEFAULT_SCOPES: 'memory:read, catalogue:read' }).federationDefaultScopes).toEqual(['memory:read', 'catalogue:read']);
  });

  it('of file store origins admits the same address from the page as from the environment', () => {
    const typed = 'HTTP://10.0.5.20:9000/';
    const fromEnv = startWith({ AIMEAT_FILE_STORE_OWNER_PRIVATE_ORIGINS: typed });
    const fromPage = { ...startWith({}), fileStoreOwnerPrivateOrigins: [typed] };
    for (const c of [fromEnv, fromPage]) {
      expect(ownerEndpointAllowed(c, 'http://10.0.5.20:9000')).toBe(true);
      expect(ownerEndpointAllowed(c, 'http://10.0.5.21:9000')).toBe(false);
    }
  });

  it('written with commas in a file is taken by the import too', () => {
    const file = join(dir, 'import.ini');
    writeFileSync(file, '[seo]\nsame_as=https://alpha.example/a,https://alpha.example/b\n');
    expect(classifyValues(loadFileSource(file)!.values, startWith({}))).toMatchObject({ mutable: ['seo.same_as'], unknown: [] });
  });
});
