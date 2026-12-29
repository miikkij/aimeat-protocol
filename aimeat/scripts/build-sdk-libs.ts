/**
 * @file build-sdk-libs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Build step for the served browser SDK libraries. Bundles each componentized,
 *   JSDoc-typed ESM source under src/static/sdk-libs/ (one entry per library, sharing _core/)
 *   with esbuild into a classic IIFE, and writes it to src/static/sdk-libs/dist/aimeat-<name>.js.
 *   These generated bundles are committed and served
 *   verbatim at /v1/libs/aimeat-<name>.js with a tiny per-node config prelude prepended at serve
 *   time — replacing the old "JavaScript authored inside a TypeScript template string" approach.
 * @structure
 *   - SDK_LIBS        → the per-library entry registry (name → source entry)
 *   - bundleLib()     → esbuild one entry → IIFE text (with generated-file banner)
 *   - buildSdkLibs()  → write every dist/aimeat-<name>.js
 *   - checkSdkLibs()  → --check: fail (non-zero) if any committed bundle is stale vs its sources
 * @usage  pnpm build:sdk   ·   pnpm check:sdk   (also run by `pnpm dev`)
 * @version-history
 *   2026-12-29 - aimeat-tour.js, the kit's guided tour alone (sdk-libs/tour/index.js).
 *   v1.20.0 - 2026-12-19 - The bundles ship without spacing and with shortened syntax (esbuild
 *     minifyWhitespace and minifySyntax; names are kept): the largest fell from 1452 kB to 999 kB, and
 *     from 316 kB to 268 kB as a browser receives it. The readable code is the source under
 *     src/static/sdk-libs/<name>/; a test that reads a bundle never asserts on spacing.
 *   v1.21.0 - 2026-12-20 - Register aimeat-picture (AIMEAT.picture: pick or take a picture, shrink it
 *     with its location data dropped, store it).
 *   v1.20.0 - 2026-12-20 - Register aimeat-datafile (AIMEAT.datafile: a person's data out as JSON or
 *     CSV, and a file back in, checked and shown before it is saved).
 *   v1.19.0 - 2026-12-15 - Register aimeat-embed (AIMEAT.embed: the host side of the host bridge msc-host/1).
 *   v1.18.0 - 2026-12-08 - Register aimeat-app-space (AIMEAT.appSpace: an app's own space).
 *   v1.17.1 - 2026-11-22 - Comment only: the removed src/static/app-catalog.html is no longer named.
 *   v1.17.0 - 2026-11-10 - Register aimeat-offline (an app opens and keeps working with no connection).
 *   v1.16.0 - 2026-11-01 - Register aimeat-parties (an app's users without an account; plan D4.2).
 *   v1.15.0 - 2026-10-05 - Register aimeat-validate (input checked against a JSON Schema).
 *   v1.14.0 — 2026-09-29 — Register aimeat-labels (content classification, TARGET-082 V5).
 *   v1.13.0 — 2026-09-29 — Register aimeat-refinery (an app's side of the mail refinery the node runs).
 *   v1.12.0 — 2026-09-28 — Register aimeat-webhook (an app sends to or reads an owner-allowlisted URL).
 *   v1.11.0 - 2026-09-18 - Register the calendar and print libraries.
 *   v1.10.0 — 2026-09-15 — Register aimeat-push (an installed app receives notifications on its own
 *     origin, under its own name and icon; needs the push:receive app grant).
 *   v1.9.0 — 2026-09-08 — Register aimeat-onto (what a record MEANS: types, and a SKOS vocabulary
 *     kept in one memory record).
 *   v1.8.0 — 2026-09-05 — Register aimeat-living (the living document: one JSON record, one
 *     dependency graph, formulas with units, a statechart and the chain view).
 *   v1.7.0 — 2026-09-02 — Register aimeat-assets (the asset manager: one manifest per app, files in
 *     storage, the atlas packer, sound export, texts; wish-aimeat-assets-and-game-programme).
 *   v1.6.0 — 2026-09-02 — Register aimeat-phaser (the Phaser 4 base: boot, packs, saves, controls,
 *     menus, levels, settings; wish-phaser4-design-book-page).
 *   v1.5.0 — 2026-08-29 — Register aimeat-rows (AIMEAT.rows: an app's door to an organism row space).
 *   v1.4.0 — 2026-08-27 — Register aimeat-atelier (the Atelier track's UI kit, TARGET-074).
 *   v1.3.0 — 2026-08-01 — `.css` files import as TEXT. aimeat-ai's disclose() needs the platform's
 *     own public/css/components/ai-label.css rather than a second copy of it, and a text import is
 *     what makes one stylesheet serve both the apex SPA and an app on its own origin. Without the
 *     loader esbuild would emit a separate CSS output file, which a served IIFE cannot use.
 *   v1.2.0 — 2026-07-28 — Register aimeat-game (the general-purpose gamification UI kit).
 *   v1.1.0 — 2026-07-28 — Register aimeat-exchange (the EXCHANGE marketplace browser client).
 *   v1.0.0 — 2026-07-19 — Initial: esbuild IIFE bundler + drift check for the SDK-libs migration (Phase 0, pilot: speech).
 */
import * as esbuild from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(__dirname, '..', 'src', 'static', 'sdk-libs');
const OUT_DIR = join(SRC_DIR, 'dist');

/** One served library = a public name (aimeat-<name>.js) + its ESM entry under sdk-libs/. */
interface SdkLib {
  /** The served basename, minus the `aimeat-` prefix and `.js` suffix (e.g. `speech`). */
  name: string;
  /** The entry source, relative to src/static/sdk-libs/ (e.g. `speech/index.js`). */
  entry: string;
}

/**
 * The migrated libraries. Phase 0 ships the pilot only; later phases append their entries here
 * (and the drift guard makes sure every committed bundle stays in sync with its sources).
 */
export const SDK_LIBS: SdkLib[] = [
  { name: 'voice', entry: 'voice/index.js' },
  { name: 'calendar', entry: 'calendar/index.js' },
  { name: 'print', entry: 'print/index.js' },
  { name: 'speech', entry: 'speech/index.js' },
  { name: 'data', entry: 'data/index.js' },
  { name: 'rows', entry: 'rows/index.js' },
  { name: 'app-space', entry: 'app-space/index.js' },
  { name: 'wallet', entry: 'wallet/index.js' },
  { name: 'ai', entry: 'ai/index.js' },
  { name: 'decide', entry: 'decide/index.js' },
  { name: 'refinery', entry: 'refinery/index.js' },
  { name: 'labels', entry: 'labels/index.js' },
  { name: 'validate', entry: 'validate/index.js' },
  { name: 'datafile', entry: 'datafile/index.js' },
  { name: 'picture', entry: 'picture/index.js' },
  { name: 'capabilities', entry: 'capabilities/index.js' },
  { name: 'agents', entry: 'agents/index.js' },
  { name: 'agentface', entry: 'agentface/index.js' },
  { name: 'intake', entry: 'intake/index.js' },
  { name: 'organism', entry: 'organism/index.js' },
  { name: 'workflows', entry: 'workflows/index.js' },
  { name: 'portfolio-standalone', entry: 'portfolio-standalone/index.js' },
  { name: 'header', entry: 'header/index.js' },
  { name: 'editor', entry: 'editor/index.js' },
  { name: 'live', entry: 'live/index.js' },
  { name: 'storage', entry: 'storage/index.js' },
  { name: 'social', entry: 'social/index.js' },
  { name: 'work', entry: 'work/index.js' },
  { name: 'commerce', entry: 'commerce/index.js' },
  { name: 'exchange', entry: 'exchange/index.js' },
  { name: 'game', entry: 'game/index.js' },
  { name: 'phaser', entry: 'phaser/index.js' },
  { name: 'assets', entry: 'assets/index.js' },
  { name: 'webmcp', entry: 'webmcp/index.js' },
  { name: 'markdown', entry: 'markdown/index.js' },
  { name: 'iam', entry: 'iam/index.js' },
  { name: 'audio', entry: 'audio/index.js' },
  { name: 'tunnel', entry: 'tunnel/index.js' },
  { name: 'connect', entry: 'connect/index.js' },
  { name: 'datapackage', entry: 'datapackage/index.js' },
  { name: 'parties', entry: 'parties/index.js' },
  { name: 'events', entry: 'events/index.js' },
  { name: 'auth', entry: 'auth/index.js' },
  { name: 'atelier', entry: 'atelier/index.js' },
  { name: 'atelier-2', entry: 'atelier-2/index.js' },
  // The kit's guided tour alone, from the same source (atelier/tour.js), for a page without the kit.
  { name: 'tour', entry: 'tour/index.js' },
  { name: 'living', entry: 'living/index.js' },
  { name: 'onto', entry: 'onto/index.js' },
  { name: 'push', entry: 'push/index.js' },
  { name: 'webhook', entry: 'webhook/index.js' },
  { name: 'prompt', entry: 'prompt/index.js' },
  { name: 'offline', entry: 'offline/index.js' },
  { name: 'embed', entry: 'embed/index.js' },
];

function banner(name: string): string {
  return (
    `// GENERATED FILE — do not edit directly. Source: src/static/sdk-libs/${name}/ (+ _core/).\n` +
    `// Rebuild: pnpm build:sdk  ·  Served at /v1/libs/aimeat-${name}.js (with a per-node config prelude).\n`
  );
}

/** Bundle one library entry to a self-contained classic IIFE (deterministic — no timestamps). */
async function bundleLib(lib: SdkLib): Promise<string> {
  const result = await esbuild.build({
    entryPoints: [join(SRC_DIR, lib.entry)],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    platform: 'browser',
    charset: 'utf8',
    legalComments: 'none',
    // Every app downloads these, so they ship without spacing and with shortened syntax. The names
    // stay (no minifyIdentifiers): a console error in somebody's app then names the library function
    // it came from, which is what the person's AI reads to repair the app, and the tests that read a
    // bundle keep finding the names they assert. Shortening the names too would take the largest
    // bundle from 999 kB to 845 kB, and from 268 kB to 248 kB as a browser receives it. Deterministic
    // like the rest of the build: the same sources give the same bytes, which --check relies on.
    minifyWhitespace: true,
    minifySyntax: true,
    // A stylesheet a served library needs is inlined as a string, not emitted as a second output
    // file — an IIFE at /v1/libs/aimeat-<name>.js has nowhere to put a sibling .css.
    loader: { '.css': 'text' },
    write: false,
    logLevel: 'silent',
  });
  if (!result.outputFiles?.length) throw new Error(`esbuild produced no output for ${lib.name}`);
  return banner(lib.name) + result.outputFiles[0].text;
}

/** Build every library to its committed dist bundle (pure disk write). */
export async function buildSdkLibs(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const lib of SDK_LIBS) {
    writeFileSync(join(OUT_DIR, `aimeat-${lib.name}.js`), await bundleLib(lib), 'utf-8');
  }
}

/** --check: fail (non-zero) if any committed dist bundle is stale vs its sources, without writing. */
async function checkSdkLibs(): Promise<void> {
  let stale = false;
  for (const lib of SDK_LIBS) {
    const fresh = await bundleLib(lib);
    const outFile = join(OUT_DIR, `aimeat-${lib.name}.js`);
    let onDisk: string;
    try { onDisk = readFileSync(outFile, 'utf-8'); } catch { onDisk = ''; }
    if (fresh !== onDisk) {
      console.error(`✗ src/static/sdk-libs/dist/aimeat-${lib.name}.js is STALE vs src/static/sdk-libs/${lib.name}/ sources.`);
      stale = true;
    }
  }
  if (stale) {
    console.error('  Run `pnpm build:sdk` and commit the regenerated bundle(s).');
    process.exit(1);
  }
  console.log(`✓ ${SDK_LIBS.length} SDK lib bundle(s) in sync with their sources`);
}

// Run when invoked directly (tsx scripts/build-sdk-libs.ts [--check]).
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('build-sdk-libs.ts')) {
  const check = process.argv.includes('--check');
  (check ? checkSdkLibs() : buildSdkLibs().then(() => console.log(`✓ ${SDK_LIBS.length} SDK lib(s) built → src/static/sdk-libs/dist/`)))
    .catch((err) => { console.error('✗ SDK libs build failed:', err.message); process.exit(1); });
}
