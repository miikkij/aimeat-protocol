/**
 * @file scripts/check-config-tab.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The admin Config tab against the config schema, the English locale and the code that
 *   reads the settings. Read-only. It exists because an audit on 2026-10-11 found all of the
 *   following at once, each of them invisible to every other gate:
 *     - twenty sections of settings under "Other" in the page's index, and ten names in the index
 *       list that matched no section (`quotas` for `quota`);
 *     - seventy settings with no name, so the page printed the raw key twice;
 *     - four sections with no name, two fixed values shown as the raw value;
 *     - forty-eight locale keys of the page naming no setting;
 *     - seven settings no code read;
 *     - six settings the node holds as a list while the schema typed them as text, so a save wrote
 *       the text into a field the code reads as an array;
 *     - thirteen whole-number settings that accepted a fraction, and one number with no range.
 *   check:config-coverage asks the opposite question (is every variable the node reads on the page).
 * @structure main() · groups vs the page's layout · names · dead locale keys · unread settings · list and number rows
 * @usage pnpm check:config-tab
 * @version-history
 *   2026-12-27 — The Consul files moved to services/config/ and are read as code: they use the
 *     consul.* settings, unlike the other files of that folder, which only carry the values.
 *   v1.2.1 — 2026-12-25 — security.owner_key_login and security.ws_query_token are listed as rows no code
 *     reads: 4.0.0 removed what they switched, and the rows stay so a stored value is recognised.
 *   v1.2.0— 2026-12-19 — The page's layout is public/views/admin/config-layout.js, loaded as a module
 *     in place of a pattern read of config-tab.js. New refusals: a group named under two headings, an
 *     entry of a part that names no setting, a setting of a group shown in parts that no part names,
 *     a START_HERE name that is no group, a heading or a part with no name, and a dead
 *     dashboard.cfgDomain_ or dashboard.cfgPart_ key.
 *   v1.1.0 — 2026-11-01 — The page's PAGE_GROUPS (a group that collects settings of several sections, the
 *     "Data out" group of WP9b): a path one names counts in that group for the DOMAINS check, the group
 *     needs its name, an entry that names no setting fails, and a section's name stays alive.
 *   v1.0.3 — 2026-12-23 — ai.legacy_settings_routes is gone with its setting (security review portion 31, D2).
 *   v1.0.2 — 2026-10-25 — security.allow_private_egress is read from the environment the loader normalises.
 *   v1.0.1 — 2026-10-12 — security.owner_key_login and ai.legacy_settings_routes are read through the
 *     version gate beside their config key (ownerKeyLoginAllowed, aiLegacySettingsRoutesAllowed).
 *   v1.0.0 — 2026-10-11 — Initial.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG_FIELDS } from '../src/services/config/schema.js';
import { numericRangeOf } from '../src/services/config/schema-validators.js';
import { RATE_LIMIT_KEYS } from '../src/services/config/rate-limit-sync.js';

const ROOT = process.cwd();
const fields = CONFIG_FIELDS;
const visible = fields.filter(f => f.adminDisplay !== 'hidden');
/** The path the page shows: a secret is `<path>_configured`. */
const shownPath = (f: (typeof fields)[number]): string => f.adminDisplay === 'configured' ? `${f.dotPath}_configured` : f.dotPath;
/** Rows the route adds itself (routes/admin/config.ts). */
const VIRTUAL_PATHS = ['push.vapid_configured'];
const paths = [...visible.map(shownPath), ...VIRTUAL_PATHS];
const under = (p: string): string => p.replace(/\./g, '_');

const problems: string[] = [];
const fail = (title: string, items: string[], fix: string): void => {
  if (items.length === 0) return;
  problems.push(`\n  ✖ ${title} (${items.length})\n${items.map(i => `      ${i}`).join('\n')}\n    → ${fix}`);
};

// ── 1. Sections and the page's layout (public/views/admin/config-layout.js) ──
// The page's own data and functions, loaded as the browser loads them: the file has no import.
interface Part { id: string; paths: string[] }
interface Layout {
  DOMAINS: Array<{ id: string; groups: string[] }>;
  START_HERE: string[];
  PAGE_GROUPS: Record<string, string[]>;
  GROUP_PARTS: Record<string, Part[]>;
  OTHER_PART: string;
  entryMatches: (entry: string, path: string) => boolean;
  groupOfPath: (path: string) => string;
  partsOf: (group: string, items: Array<{ path: string }>) => Array<{ id: string; own: boolean; items: Array<{ path: string }> }>;
}
const LAYOUT_FILE = 'public/views/admin/config-layout.js';
const layout = await import(pathToFileURL(join(ROOT, LAYOUT_FILE)).href) as Layout;
const listed = new Set(layout.DOMAINS.flatMap(d => d.groups));
const twice = layout.DOMAINS.flatMap(d => d.groups).filter((g, i, all) => all.indexOf(g) !== i);
fail('Groups DOMAINS names twice', twice, `name the group under one heading in DOMAINS (${LAYOUT_FILE})`);
// An entry of PAGE_GROUPS or of a part is a path the page shows, or a prefix that ends in `*`.
const entries = [
  ...Object.entries(layout.PAGE_GROUPS).flatMap(([g, list]) => list.map(e => ({ where: `PAGE_GROUPS.${g}`, e }))),
  ...Object.entries(layout.GROUP_PARTS).flatMap(([g, parts]) => parts.flatMap(part => part.paths.map(e => ({ where: `GROUP_PARTS.${g}.${part.id}`, e })))),
];
fail('Layout entries that name no setting', entries.filter(({ e }) => !paths.some(p => layout.entryMatches(e, p))).map(({ where, e }) => `${where}: ${e}`),
  `correct the path in ${LAYOUT_FILE}, or delete the entry`);
/** The groups the page shows: a page group, a group shown in parts, or a section none of them takes. */
const groups = new Set(paths.map(layout.groupOfPath));
/** The sections themselves: their names still name the settings elsewhere (the admin menu find). */
const sections = new Set(paths.map(p => p.split('.')[0]));
const named = new Set([...groups, ...sections]);
if (listed.size === 0) fail(`DOMAINS not found in ${LAYOUT_FILE}`, ['the list changed shape, so this gate is checking nothing'], 'fix the read in scripts/check-config-tab.ts');
fail('Sections of the schema the index puts under "Other"', [...groups].filter(g => !listed.has(g)), `name the section in DOMAINS (${LAYOUT_FILE})`);
fail('Names in DOMAINS that are no section of the schema', [...listed].filter(g => !groups.has(g)), 'delete the name from DOMAINS, or correct it to the first segment of the settings\' dot-path');
fail('START_HERE names that are no group of DOMAINS', layout.START_HERE.filter(g => !listed.has(g) || !groups.has(g)), `name a group of DOMAINS in START_HERE (${LAYOUT_FILE})`);
// A group shown in parts names every one of its settings in a part: a setting no part names is shown
// last under "Other settings", which is where a new setting of a divided section lands unnoticed.
const unplaced: string[] = [];
for (const g of Object.keys(layout.GROUP_PARTS)) {
  const own = paths.filter(p => layout.groupOfPath(p) === g).map(path => ({ path }));
  for (const part of layout.partsOf(g, own)) if (part.id === layout.OTHER_PART) unplaced.push(...part.items.map(it => `${g}: ${it.path}`));
}
fail('Settings of a group shown in parts that no part names', unplaced, `name the setting in one part of the group in GROUP_PARTS (${LAYOUT_FILE})`);
/** The parts that need a name of their own: every part that is neither its group nor a section. */
const partNames = new Set(Object.entries(layout.GROUP_PARTS).flatMap(([g, parts]) => parts.filter(part => part.id !== g && !sections.has(part.id)).map(part => `${g}_${part.id}`)));

// ── 2. Names a person reads (English is the source of truth for which keys exist) ──
const flat = (o: unknown, pre = '', out: Record<string, string> = {}): Record<string, string> => {
  for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) flat(v, `${pre}${k}.`, out); else out[pre + k] = String(v);
  }
  return out;
};
const locale = (tag: string): Record<string, string> => flat(JSON.parse(readFileSync(join(ROOT, 'locales', `${tag}.json`), 'utf8')));
const en = locale('en');
fail('Settings with no name: the page prints the raw key twice', paths.filter(p => !(`dashboard.cfg_${under(p)}` in en)),
  'add dashboard.cfg_<path with dots as underscores> to locales/en.json, then fi and es');
fail('Sections with no name', [...named].filter(g => !(`dashboard.cfgGroup_${g}` in en)), 'add dashboard.cfgGroup_<section> to locales/en.json, then fi and es');
fail('Headings of the index with no name', layout.DOMAINS.map(d => d.id).filter(id => !(`dashboard.cfgDomain_${id}` in en)), 'add dashboard.cfgDomain_<heading> to locales/en.json, then fi and es');
fail('Parts of a group with no name', [...partNames].filter(n => !(`dashboard.cfgPart_${n}` in en)), 'add dashboard.cfgPart_<group>_<part> to locales/en.json, then fi and es');
const rawChoices: string[] = [];
for (const f of fields) if (f.choices && !f.immutable && f.adminDisplay !== 'hidden') for (const c of f.choices) if (!(`dashboard.cfgOpt_${under(f.dotPath)}_${c}` in en)) rawChoices.push(`${f.dotPath} = ${c}`);
fail('Fixed values the page shows as the raw value', rawChoices, 'add dashboard.cfgOpt_<path>_<value> to locales/en.json, then fi and es');

// ── 3. Locale keys of the page that name nothing ──
const validNames = new Set(paths.map(under));
const choicePrefixes = fields.filter(f => f.choices).map(f => `dashboard.cfgOpt_${under(f.dotPath)}_`);
for (const tag of ['en', 'fi', 'es']) {
  const keys = Object.keys(tag === 'en' ? en : locale(tag));
  const dead = keys.filter(k =>
    (/^dashboard\.cfg_/.test(k) && !validNames.has(k.slice('dashboard.cfg_'.length)))
    || (/^dashboard\.cfgDesc_/.test(k) && !validNames.has(k.slice('dashboard.cfgDesc_'.length)))
    || (/^dashboard\.cfgGroup_/.test(k) && !named.has(k.slice('dashboard.cfgGroup_'.length)))
    || (/^dashboard\.cfgHelp_/.test(k) && !named.has(k.slice('dashboard.cfgHelp_'.length)))
    || (/^dashboard\.cfgDomain_/.test(k) && k !== 'dashboard.cfgDomain_other' && !layout.DOMAINS.some(d => `dashboard.cfgDomain_${d.id}` === k))
    || (/^dashboard\.cfgPart_/.test(k) && !partNames.has(k.slice('dashboard.cfgPart_'.length)))
    || (/^dashboard\.cfgOpt_/.test(k) && !choicePrefixes.some(p => k.startsWith(p))));
  fail(`Config-tab keys in locales/${tag}.json that name no setting or section`, dead, 'delete the key: the setting it named is gone or was renamed');
}

// ── 4. Settings no code reads ──
/** Config plumbing: reading a key here is not using the setting. */
const PLUMBING = /^src[\\/](config[^\\/]*\.ts|config[\\/][^\\/]*\.ts|services[\\/]config[\\/](?:internal[\\/])?(?!consul-)[^\\/]*\.ts|utils[\\/]env-config[\\/]|cli[\\/]init-wizard[\\/]|generated[\\/])|[\\/]__tests__[\\/]/;
/**
 * Rows whose config key is not read by name, with the reason each is still a live setting.
 * An entry here is an answer, not a backlog: delete it when the code starts reading the key.
 */
const READ_ANOTHER_WAY: Record<string, string> = {
  'file_store.prefix': 'read through nodeFilePrefix() in config/file-store.ts, which services/file-store/internal/file-store-specs.ts calls: an empty folder means aimeat/<node id>/files/',
  'node.mode': 'config/node-mode.ts applies it: applyNodeMode() reads AIMEAT_NODE_MODE at start and gives other settings their default, and nodeModeConflicts() names what contradicts it. No other code asks the mode',
  'decide.jeff_key': 'the provider reads AIMEAT_DECIDE_JEFF_KEY from the environment by name (services/decide/providers.ts); the row shows whether it is set',
  'decide.laya_key': 'the provider reads AIMEAT_DECIDE_LAYA_KEY from the environment by name; the row shows whether it is set',
  'decide.von_key': 'the provider reads AIMEAT_DECIDE_VON_KEY from the environment by name; the row shows whether it is set',
  'security.owner_key_login': 'no code reads it: 4.0.0 removed the sign-in it switched (config/security.ts). The row stays so a node that has the value stored or in its environment still starts and saves its configuration',
  'security.ws_query_token': 'no code reads it: 4.0.0 removed ?token= on a WebSocket upgrade (config/security.ts). The row stays for the same reason as security.owner_key_login',
  'federation.audience_required': 'no code reads it: 4.0.0 removed the messages without an audience proof that it let in (config/federation.ts). The row stays for the same reason as security.owner_key_login',
  'docsign.max_mb': 'read through docsignMaxBytes() in config/docsign.ts, which routes/docsign.ts and services/docsign/eudi.ts call: the megabytes held within 1 to 100',
  'security.allow_private_egress': 'utils/blocked-ip.ts and services/decide/providers.ts read AIMEAT_ALLOW_PRIVATE_EGRESS at call time from the environment, which config.ts sets from the security profile at start; the row is immutable, so the two hold the same value',
};
const sources: string[] = [];
const walk = (dir: string, skip: (rel: string) => boolean): void => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = relative(ROOT, full);
    if (statSync(full).isDirectory()) { if (!skip(rel)) walk(full, skip); continue; }
    if (/\.(ts|js|mjs)$/.test(name) && !skip(rel)) sources.push(readFileSync(full, 'utf8'));
  }
};
walk(join(ROOT, 'src'), rel => PLUMBING.test(rel));
// A site link is served whole to the pages, which read it by name (public/js/site.js).
walk(join(ROOT, 'public'), rel => /^public[\\/](lib|cortex-bundled)$/.test(rel));
const code = sources.join('\n');
// A rate-limit setting is read through its limiter tier: config-rate-limit-sync.ts copies each of
// these keys into config.rateLimits, which the request limiters read.
const tierKeys = new Set(RATE_LIMIT_KEYS.map(k => String(k.key)));
const unread = fields.filter(f => {
  if (f.dotPath in READ_ANOTHER_WAY || tierKeys.has(String(f.key))) return false;
  const leaf = String(f.key).split('.').pop() as string;
  return !new RegExp(`\\b${leaf}\\b`).test(code);
}).map(f => `${f.dotPath} (${String(f.key)}, ${f.envVar})`);
fail('Settings no code reads', unread, 'remove the row with its config key, variable and locale keys, or make the code read it; a setting read some other way gets an entry in READ_ANOTHER_WAY with the reason');
fail('READ_ANOTHER_WAY entries for a row that is gone', Object.keys(READ_ANOTHER_WAY).filter(p => !fields.some(f => f.dotPath === p)), 'delete the entry');

// ── 5. Lists and numbers ──
fail('`list` rows that are not type object', fields.filter(f => f.list && f.type !== 'object').map(f => f.dotPath), 'a list row is type \'object\' with validate: isStringList');
// The config loader builds a list with .split(','); a row for such a key must be a list row, or a
// save writes text into a field the code reads as an array.
const loader = readdirSync(join(ROOT, 'src')).filter(n => /^config.*\.ts$/.test(n)).map(n => readFileSync(join(ROOT, 'src', n), 'utf8')).join('\n');
const listKeys = new Set([...loader.matchAll(/^\s*(\w+):\s*\(?[^\n]*\)\s*\.split\(','\)/gm)].map(m => m[1]));
fail('Mutable rows typed as text whose config key the loader builds as a list', fields.filter(f => !f.immutable && !f.list && f.type === 'string' && listKeys.has(String(f.key))).map(f => f.dotPath),
  'mark the row `list: true`, type \'object\', validate: isStringList');
const fractions: string[] = [];
const noRange: string[] = [];
for (const f of fields) {
  if (f.adminDisplay === 'hidden' || (f.type !== 'number' && f.type !== 'float')) continue;
  const r = numericRangeOf(f);
  if (!r) { noRange.push(`${f.dotPath}${f.range ? ` "${f.range}"` : ''}`); continue; }
  // A whole-number setting whose range is in whole numbers takes no fraction.
  if (f.type === 'number' && Number.isInteger(r.min) && Number.isInteger(r.max) && f.validate(r.min + 0.5)) fractions.push(`${f.dotPath} accepts ${r.min + 0.5}`);
  if (!f.validate(r.min)) fractions.push(`${f.dotPath} refuses its own minimum ${r.min}`);
}
fail('Number settings with no "min-max" range', noRange, 'give the row a range: the page shows it and the schema says whether it is a limit');
fail('Whole-number settings whose check accepts a fraction, or refuses the range\'s own minimum', fractions, 'add Number.isInteger(v) to the row\'s validate, or correct the range');

if (problems.length > 0) {
  console.error(`[check:config-tab] ${problems.length} kind(s) of problem on the admin Config tab:${problems.join('\n')}\n`);
  process.exit(1);
}
console.log(`[check:config-tab] ✓ ${paths.length} settings in ${groups.size} sections: every section is in the index, every setting and section has a name, no dead locale key, no unread setting, lists and numbers consistent`);
