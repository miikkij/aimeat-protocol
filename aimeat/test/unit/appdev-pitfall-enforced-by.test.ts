/**
 * @file test/unit/appdev-pitfall-enforced-by.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A curated appdev pitfall that a publish check enforces says which check
 *   (`enforcedBy`), every finding a publish check produces names a curated pitfall and the address
 *   that opens it, and the research overview lists an enforced entry apart from the pitfalls a
 *   builder reads before building.
 *
 *   WHY. 21 curated entries described a trap the publish answer already names when it happens. In
 *   the research list they read as one more thing to remember, beside the entries no check can
 *   catch, and the publish finding did not say that it was the same entry. Now the entry names its
 *   check, the overview lists it under `enforced`, and the finding carries the entry's id and url.
 * @version-history
 *   2026-12-30 — The entries send an app that keeps records to Atelier 2 and name the words a schedule edit
 *     takes. The recheck test sets the node's version itself, so a round that stamps every entry keeps it;
 *     its assertions are unchanged, and a second test holds the unmarked half.
 *   2026-12-29 — No floor of twenty visible curated entries (decision-the-appdev-pitfall-research-list-has-no-
 *     floor-of-twenty-cura): the overview test holds every curated entry reachable instead, and an entry of
 *     STAY_VISIBLE may leave the list when a check or a skill names it. ENFORCED names namespace-rule.
 *   2026-12-29 — ENFORCED names the seven entries of the pitfall registry round (four page-code warnings,
 *     the cortex already-active answer, the action call path 404 and the manifest identity refusal); the
 *     check modules are also looked up in services/extension, services/cortex and routes/extensions.
 *   2026-12-27 — ENFORCED names data-model-missing.
 *   2026-12-27 — The check modules are also looked up in services/internet-opening (intake-forms).
 *   2026-12-20 — The cdn-libs-blocked fixture loads a package the node does not serve.
 *   v1.2.1 — 2026-12-10 — The recheck test measures each entry against getSoftwareVersion() instead of
 *     naming 4.3.1 as fresh, which the 4.6.0 bump made false; naming the reader also puts this file
 *     in release:bump's VERSION_READERS. The count is held to every curated entry, not to the capped
 *     page, which at 4.6.0 no longer shows them all.
 *   v1.2.0 — 2026-12-03 — ENFORCED names app-name-is-its-address (services/app/new-app-name.ts).
 *   v1.0.0 — 2026-11-21 — Initial (pitfall round B3).
 *   v1.1.0 — 2026-11-26 — ENFORCED names all 28 enforced entries (six were missing), with
 *     key-in-page-source and html-built-from-values, and a fixture for each new one.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AimeatConfig } from '../../src/config.js';
import type { ContentReader } from '../../src/services/classification/reader.js';
import { getAppdevPitfalls } from '../../src/data/appdev-pitfalls.js';
import { lintAppArtifact } from '../../src/services/app/artifact-lint.js';
import { gridTrackFindings, lintAppHtmlForMobile } from '../../src/utils/app-mobile-lint.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { buildAppdevOverview } from '../../src/services/appdev/overview.js';
import { getSoftwareVersion } from '../../src/utils/version.js';

/** The node version the overview measures the stamps against; empty is the version of this checkout. */
const nodeVersion = vi.hoisted(() => ({ value: '' }));
vi.mock('../../src/utils/version.js', async (original) => {
  const real = await original<typeof import('../../src/utils/version.js')>();
  return { ...real, getSoftwareVersion: () => nodeVersion.value || real.getSoftwareVersion() };
});
afterEach(() => { nodeVersion.value = ''; });

/** The newest [major, minor] a curated entry was checked against. */
const newestStamp = (entries: ReadonlyArray<{ verifiedVersion?: string }>): [number, number] => entries
  .map(e => (e.verifiedVersion ?? '0.0.0').split('.').map(Number) as [number, number])
  .reduce((a, b) => (b[0] > a[0] || (b[0] === a[0] && b[1] > a[1]) ? [b[0], b[1]] : a), [0, 0]);

/** The curated entries a publish check enforces, and the check: `<module>:<function>`. */
const ENFORCED: Record<string, string> = {
  'invented-lib-urls': 'artifact-lint:probeNodeAssets',
  'inline-js-does-not-parse': 'artifact-lint:checkInlineScripts',
  'atelier-kit-not-loaded': 'artifact-lint:lintAppArtifact',
  'atelier-register': 'artifact-lint:checkRegister',
  'cdn-libs-blocked': 'artifact-lint:collectAssetRefs',
  'app-meta-declarations': 'artifact-lint:checkMetas',
  'app-declared-unused': 'artifact-lint:checkDeclaredButUnused',
  'track-mixing': 'artifact-lint:checkTrackMixing',
  'hardcoded-theme-colors': 'artifact-lint:checkTheme',
  'undeclared-scope-words': 'scope-needs:undeclaredScopeFindings',
  'intake-form-undeclared': 'intake-forms:intakeDeclarationOf',
  'below-level': 'build-level:levelFindings',
  'hand-rolled': 'hand-rolled:handRolledFindings',
  'data-model-missing': 'data-model-owed:dataModelFindings',
  'genre-not-forked': 'genre-fork:genreForkFindings',
  'one-language': 'language-default:oneLanguageFindings',
  'track-drift': 'track-drift:trackDriftFindings',
  'provenance-without-model': 'ai-model-hints:provenanceModelFindings',
  'bundled-agent-block': 'bundled-crews:decideBundledCrews',
  'bundled-agent-permissions': 'bundled-crews:crewPermissionFindings',
  'grid-track-blowout': 'app-mobile-lint:gridTrackFindings',
  'display-version-carried': 'version-label:versionLabelFindings',
  'html-comment-closes-early': 'page-code-lint:commentCloseFindings',
  'offline-parts-other-origin': 'page-code-lint:offlineOriginFindings',
  'leaflet-l-shadowed': 'page-code-lint:leafletFindings',
  'keyframe-hides-under-less-motion': 'page-code-lint:keyframeHideFindings',
  'body-first-child-is-node-block': 'page-code-lint:bodyPositionFindings',
  'key-in-page-source': 'generated-code-lint:secretFindings',
  'app-name-is-its-address': 'new-app-name:newAppNameRefusal',
  'html-built-from-values': 'generated-code-lint:htmlSinkFindings',
  'webgl-renderer-throws-without-gpu': 'page-code-lint:webglRendererFindings',
  'own-fixed-overlay-under-the-node-marks': 'page-code-lint:chromeReserveFindings',
  'own-payment-check': 'page-code-lint:paymentLinkFindings',
  'session-fetch-parsed': 'page-code-lint:sessionFetchFindings',
  'cortex-register-reactivate': 'already-active:alreadyActiveAnswer',
  'callext-path': 'action-call-path:actionCallPathRefusal',
  'ext-manifest-strict': 'manifest:buildExtensionRecordFromManifest',
  // decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura: the read-only publish warning names it.
  'namespace-rule': 'artifact-lint:checkAgentDataReads',
};

/**
 * Entries that stayed in the research list because no check covered what they said. Since
 * decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura (2026-12-29) one may leave it
 * when a check names it (enforcedBy) or a skill says it (status outdated with retiredBy).
 */
const STAY_VISIBLE = ['handle-both-auth-paths', 'namespace-rule', 'auth-pill-overflow', 'login-is-silent-only'];
/** Whether a curated entry is in the research list: active, and named by no check. */
const inResearchList = (p: { status?: string; enforcedBy?: string } | undefined): boolean =>
  (p?.status ?? 'active') === 'active' && !p?.enforcedBy;

const ROOT = join(import.meta.dirname, '..', '..');
const moduleFile = (m: string): string | undefined =>
  ['services/app', 'services/app/internal', 'services/internet-opening', 'utils',
    'services/extension', 'services/cortex', 'routes/extensions'].map(dir => join(ROOT, 'src', dir, `${m}.ts`)).find(existsSync);

const lintConfig = { baseUrl: 'https://aimeat.io', port: 40050, appAssetProbe: false } as unknown as AimeatConfig;

const APP = (body: string, head = '') => `<!DOCTYPE html><html lang="en"><head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="aimeat-app" content="probe.html">
  <meta name="aimeat-scopes" content="memory:read memory:write">
  <meta name="aimeat-locales" content="en fi">
  <link rel="stylesheet" href="https://aimeat.io/lib/aimeat-theme.css">
  ${head}
  </head><body>
  <script src="https://aimeat.io/v1/libs/aimeat-auth.js"></script>
  ${body}</body></html>`;

describe('a curated pitfall a publish check enforces names the check', () => {
  const byId = new Map(getAppdevPitfalls().map(p => [p.id, p]));

  it('carries enforcedBy on every entry a check enforces', () => {
    for (const [id, rule] of Object.entries(ENFORCED)) {
      expect(byId.get(id), id).toBeDefined();
      expect(byId.get(id)?.enforcedBy, id).toBe(rule);
    }
  });

  it('sends an app that keeps records to Atelier 2, as the publish answer does', () => {
    for (const id of ['track-drift', 'app-declared-unused']) {
      expect(byId.get(id)?.fix, id).toContain('build-app-atelier-2');
      expect(byId.get(id)?.fix, id).toContain('shell-records');
    }
    expect(byId.get('atelier-kit-not-loaded')?.fix).toContain('/v1/libs/aimeat-atelier-2.js');
  });

  it('says a schedule edit takes the default memory:write, as the route does', () => {
    const route = readFileSync(join(ROOT, 'src/routes/schedules.ts'), 'utf8');
    expect(route).toMatch(/router\.patch\('\/v1\/schedules\/:id', requireAuth\(\), requireRestScope\('workflow:write', \{ orScope: 'memory:write' \}\)/);
    expect(byId.get('undeclared-scope-words')?.fix).toContain('a schedule edit takes memory:write or workflow:write');
  });

  it('names a check that exists and emits that entry\'s id', () => {
    for (const p of getAppdevPitfalls().filter(e => e.enforcedBy)) {
      const [m, fn] = String(p.enforcedBy).split(':');
      const file = moduleFile(m);
      expect(file, `${p.id}: no module ${m}`).toBeDefined();
      const src = readFileSync(file!, 'utf8');
      expect(new RegExp(`function ${fn}\\b`).test(src), `${p.id}: ${m} declares no function ${fn}`).toBe(true);
      expect(src.includes(`'${p.id}'`), `${p.id}: ${m} never names the id`).toBe(true);
    }
  });

  it('leaves the entries no check covers active and without enforcedBy', () => {
    // decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura (2026-12-29): an entry of
    // STAY_VISIBLE stays active without enforcedBy, or leaves because a check or a skill names it.
    const every = new Map(getAppdevPitfalls({ includeOutdated: true }).map(p => [p.id, p]));
    for (const id of STAY_VISIBLE) {
      const p = every.get(id);
      expect(p, id).toBeDefined();
      if (inResearchList(p)) continue;
      if (p?.status === 'outdated') expect(p.retiredBy, `${id}: outdated with no retiredBy`).toBeTruthy();
      else expect(ENFORCED[id], `${id}: enforcedBy ${p?.enforcedBy} is not in ENFORCED`).toBe(p?.enforcedBy);
    }
  });
});

describe('a publish finding carries the curated pitfall it enforces', () => {
  const FIXTURES: Record<string, string> = {
    'inline-js-does-not-parse': APP('<script>const a = = 1;</script>'),
    'atelier-kit-not-loaded': APP('<script>AIMEAT.atelier.app({});</script>'),
    // A package the node does not serve: one it serves is named by the hand-rolled hint instead.
    'cdn-libs-blocked': APP('<script src="https://cdn.jsdelivr.net/npm/lodash@4.17.21/lodash.min.js"></script>'),
    // Put together at run time, so the source holds no whole key (push protection reads it).
    'key-in-page-source': APP(`<script>const KEY = "${'sk-proj-' + '4fQ9xT2LmZ7bW1cV8nR3kJ6h'}";</script>`),
    'html-built-from-values': APP('<script>AIMEAT.data.get("notes").then(n => { document.getElementById("o").innerHTML = `<p>${n.text}</p>`; });</script>'),
    // Its own page: the platform theme the other fixtures load is what silences this check.
    'hardcoded-theme-colors': `<!DOCTYPE html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="aimeat-app" content="x.html"><meta name="aimeat-scopes" content="memory:read"><meta name="aimeat-locales" content="en">
      <style>:root{--bg:#ffffff;--fg:#111111;--card:#f5f5f5;--line:#e0e0e0;--accent:#2266cc}
        @media (prefers-color-scheme: dark){:root{--bg:#111111;--fg:#eeeeee}} body{background:#ffffff}</style>
      </head><body><script>AIMEAT.data.set('k', 1);</script></body></html>`,
  };

  for (const [id, html] of Object.entries(FIXTURES)) {
    it(`names ${id} with the address that opens it`, async () => {
      const r = await lintAppArtifact(html, lintConfig);
      const all = [...r.blocking, ...r.warnings];
      const hit = all.find(f => f.pitfall === id);
      expect(hit, `${id}: ${JSON.stringify(all)}`).toBeDefined();
      expect(hit?.url).toBe(`/v1/appdev/pitfalls/${id}`);
      expect(getAppdevPitfalls().find(p => p.id === id)?.enforcedBy).toBe(ENFORCED[id]);
    });
  }

  it('every finding of those fixtures resolves to a curated entry', async () => {
    const ids = new Set(getAppdevPitfalls().map(p => p.id));
    for (const html of Object.values(FIXTURES)) {
      const r = await lintAppArtifact(html, lintConfig);
      for (const f of [...r.blocking, ...r.warnings]) {
        expect(ids.has(f.pitfall), `${f.pitfall} is not a curated id`).toBe(true);
        expect(f.url).toBe(`/v1/appdev/pitfalls/${f.pitfall}`);
      }
    }
  });
});

describe('the grid-track mobile hint is also a finding with its pitfall', () => {
  const GRID = '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>.g{display:grid;grid-template-columns:250px 1fr}</style></head><body></body></html>';

  it('names grid-track-blowout, as a warning, with its address', () => {
    expect(gridTrackFindings(GRID)).toEqual([{
      pitfall: 'grid-track-blowout', severity: 'warn',
      message: lintAppHtmlForMobile(GRID).find(h => h.includes('grid-track-blowout')),
      url: '/v1/appdev/pitfalls/grid-track-blowout',
    }]);
  });

  it('says nothing about a grid that keeps its tracks with minmax(0,…)', () => {
    expect(gridTrackFindings(GRID.replace('250px 1fr', '250px minmax(0,1fr)'))).toEqual([]);
  });

  it('says nothing about empty or non-string input, and leaves the string hints as they were', () => {
    expect(gridTrackFindings('')).toEqual([]);
    // @ts-expect-error — defensive against non-string callers
    expect(gridTrackFindings(null)).toEqual([]);
    expect(lintAppHtmlForMobile(GRID).some(h => /grid-track-blowout/.test(h))).toBe(true);
  });
});

describe('the research overview lists an enforced entry apart', () => {
  const NODE = 'test-node';
  const ALICE = `alice@${NODE}`;
  const config = { nodeId: NODE, baseUrl: 'http://localhost:40050' } as unknown as AimeatConfig;
  const reader = {
    kind: 'ai', identity: ALICE, principal: ALICE, auth: { sub: 'alice', owner: 'alice', roles: ['owner'] } as never,
    warnings: [], show: async <T>(items: T[]) => items, useForAi: async () => {},
  } as unknown as ContentReader;

  it('leaves it out of the items and names it, its title and its check under enforced', async () => {
    const storage = new SqliteStorage(':memory:');
    const out = await buildAppdevOverview(storage as never, config, reader, { sections: ['pitfalls_curated'] });
    const cur = out.pitfalls_curated as { items: Array<{ id: string }>; total: number; enforced_at_publish: number; enforced: Array<{ id: string; title: string; enforced_by: string }> };
    const shown = new Set(cur.items.map(i => i.id));
    for (const id of Object.keys(ENFORCED)) expect(shown.has(id), id).toBe(false);
    // decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura (2026-12-29): an entry of
    // STAY_VISIBLE is shown while it is in the research list, and may leave it when a check or a skill names it.
    const every = getAppdevPitfalls({ includeOutdated: true });
    const one = new Map(every.map(p => [p.id, p]));
    for (const id of STAY_VISIBLE) expect(shown.has(id), id).toBe(inResearchList(one.get(id)));
    expect(cur.enforced_at_publish).toBe(cur.enforced.length);
    expect(cur.enforced.length).toBeGreaterThanOrEqual(Object.keys(ENFORCED).length);
    const row = cur.enforced.find(e => e.id === 'inline-js-does-not-parse');
    expect(row?.enforced_by).toBe('artifact-lint:checkInlineScripts');
    expect(typeof row?.title).toBe('string');
    // decision-the-appdev-pitfall-research-list-has-no-floor-of-twenty-cura (2026-12-29): no floor on the
    // visible count. Every curated entry stays reachable: counted in items, named under enforced, or, when
    // outdated, carrying what retired it (it opens by its id, GET /v1/appdev/pitfalls/{id}).
    const named = new Set(cur.enforced.map(e => e.id));
    expect(cur.total).toBe(every.filter(inResearchList).length);
    for (const p of every) {
      if (p.status === 'outdated') expect(p.retiredBy, `${p.id}: outdated with no retiredBy`).toBeTruthy();
      else if (p.enforcedBy) expect(named.has(p.id), `${p.id}: not under enforced`).toBe(true);
    }
  });

  it('marks no entry on a node of the version the entries were checked against', async () => {
    const newest = newestStamp(getAppdevPitfalls());
    nodeVersion.value = `${newest[0]}.${newest[1]}.0`;
    const out = await buildAppdevOverview(new SqliteStorage(':memory:') as never, config, reader, { sections: ['pitfalls_curated'] });
    const cur = out.pitfalls_curated as { items: Array<{ id: string; verifiedVersion: string | null; needs_recheck?: true }> };
    const same = cur.items.filter(i => i.verifiedVersion?.startsWith(`${newest[0]}.${newest[1]}.`));
    expect(same.length).toBeGreaterThan(0);
    for (const i of same) expect(i.needs_recheck, i.id).toBeUndefined();
  });

  it('marks a curated entry verified more than two minor versions back, and counts them', async () => {
    // A node three minor versions past the newest stamp: a round that checks every entry leaves no old
    // stamp in the registry itself, and the marking is still held here.
    const newest = newestStamp(getAppdevPitfalls());
    nodeVersion.value = `${newest[0]}.${newest[1] + 3}.0`;
    const storage = new SqliteStorage(':memory:');
    const out = await buildAppdevOverview(storage as never, config, reader, { sections: ['pitfalls_curated'] });
    const cur = out.pitfalls_curated as { items: Array<{ id: string; verifiedVersion: string | null; needs_recheck?: true }>; needs_recheck?: number };
    // Measured against the version the node runs, never a fixed one: at 4.6.0 the entries verified at
    // 4.3.1, which this test once named as fresh, trail by three minor versions and are rightly marked.
    const [nodeMajor, nodeMinor] = getSoftwareVersion().split('.').map(Number);
    const trails = (v: string): boolean => {
      const [major, minor] = v.split('.').map(Number);
      return major !== nodeMajor ? major < nodeMajor : nodeMinor - minor > 2;
    };
    const stamped = cur.items.filter(i => i.verifiedVersion);
    const old = stamped.filter(i => trails(i.verifiedVersion!));
    const fresh = stamped.filter(i => !trails(i.verifiedVersion!));
    expect(old.length).toBeGreaterThan(0);
    for (const i of old) expect(i.needs_recheck, `${i.id} ${i.verifiedVersion}`).toBe(true);
    for (const i of fresh) expect(i.needs_recheck, `${i.id} ${i.verifiedVersion}`).toBeUndefined();
    // The count covers every curated entry the builder reads, also those past the listed page.
    const allStale = getAppdevPitfalls().filter(p => !p.enforcedBy && p.verifiedVersion && trails(p.verifiedVersion));
    expect(cur.needs_recheck).toBe(allStale.length);
  });

  it('narrowed to an area, lists only that area\'s enforced entries', async () => {
    const storage = new SqliteStorage(':memory:');
    const out = await buildAppdevOverview(storage as never, config, reader, { sections: ['pitfalls_curated'], areas: ['ai'] });
    const cur = out.pitfalls_curated as { enforced: Array<{ id: string }> };
    const byId = new Map(getAppdevPitfalls().map(p => [p.id, p]));
    expect(cur.enforced.length).toBeGreaterThan(0);
    for (const e of cur.enforced) expect(byId.get(e.id)?.appliesTo, e.id).toContain('ai');
  });
});
