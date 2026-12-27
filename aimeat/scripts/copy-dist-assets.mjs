/**
 * @file scripts/copy-dist-assets.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The build's asset copy step: everything tsc does not emit but a published install
 *   needs — locales, public/, src/static/, .env.example, docs/ and the Postgres migrations.
 *
 *   IT USED TO BE A ONE-LINER inside package.json's "build", and that is why a GPL binary ended up
 *   inside the MIT-licensed npm package for every release up to 3.10.0. `cpSync('public',
 *   'dist/public')` copies whatever is on the build machine, and `pnpm vendor:libs` had just put
 *   ffmpeg-core there; `files: ["dist/"]` then published it. Nobody could see that chain because
 *   the copy had nowhere to say "except the assets we are deliberately not distributing".
 *
 *   So the copy now reads public/lib/vendored-assets.json and skips every asset marked
 *   `"distribute": false`. Those are the fetched assets whose licence means AIMEAT must not ship
 *   them: the operator's own `pnpm vendor:libs` (postinstall runs it) installs them into the
 *   served tree afterwards, so the node still works and the tarball stays clean.
 * @structure noDistributePaths() → the deny list from the manifest; copy() → cpSync with a filter
 * @usage  node scripts/copy-dist-assets.mjs   (run by `pnpm build`)
 * @version-history
 *   v1.4.0 — 2026-12-22 — Gives the package.json "bin" files their execute bit. tsc writes
 *     dist/bin/aimeat.js as 0644, so a checkout linked with `pnpm link --global` answered
 *     "Permission denied" after every build (npm install sets the bit itself; a link does not).
 *   v1.3.1 — 2026-10-11 — package-sale.md and datamap.md join the served contracts (contract-docs.ts).
 *   v1.3.0 — 2026-10-11 — Copies the three public record contracts from the repo-root docs/specs to
 *     dist/docs/specs, so GET /v1/specs/:name answers on a packaged node.
 *   v1.2.0 — 2026-09-28 — Copies the repo-root openapi.yaml to dist/openapi.yaml, so /v1/spec answers
 *     on a packaged node.
 *   v1.1.0 — 2026-09-28 — Copies the model catalogue's seed, src/data/ai-catalog (System 2 plan, V4).
 *   v1.0.0 — 2026-08-31 — Extracted from the inline build one-liner; skips non-distributable assets.
 */
import { chmodSync, cpSync, existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Paths under public/ that the build must not copy, as posix-ish suffixes to match against the
 * source path cpSync hands the filter. Read from the manifest so that adding an asset with a
 * licence problem is one JSON field rather than a code change nobody remembers to make.
 */
function noDistributePaths() {
  const manifest = join(ROOT, 'public', 'lib', 'vendored-assets.json');
  if (!existsSync(manifest)) return [];
  const parsed = JSON.parse(readFileSync(manifest, 'utf-8'));
  return (parsed.assets ?? [])
    .filter(a => a.distribute === false)
    .map(a => join(ROOT, 'public', ...a.path.split('/')));
}

const denied = noDistributePaths();
let skipped = 0;

/** cpSync filter: false prunes the file (and, for a directory, everything under it). */
function allow(src) {
  for (const path of denied) {
    if (src === path || src.startsWith(path + sep)) {
      skipped++;
      return false;
    }
  }
  return true;
}

function copy(from, to, opts = {}) {
  cpSync(join(ROOT, from), join(ROOT, to), opts);
}

copy('locales', 'dist/locales', { recursive: true });
copy('public', 'dist/public', { recursive: true, filter: allow });
copy('src/static', 'dist/static', { recursive: true });
copy('.env.example', 'dist/.env.example');
copy('docs', 'dist/docs', { recursive: true });

// The two catalogues that live at the REPO root, outside this package directory. npm packs
// relative to package.json, so `files` cannot name `../docs/...` and no entry there can ever ship
// them; copying them into dist/docs is the only route. Without this a packaged node answers
// /v1/msm/templates with an empty list and shows no bundled extensions in the admin view, both
// silently, as an empty list rather than an error — which is why nobody reported it for months.
// The routes that read them look at dist/docs in a package: src/routes/msm.ts,
// src/routes/admin/extensions.ts.
copy('../docs/msm-examples', 'dist/docs/msm-examples', { recursive: true });
copy('../docs/extensions', 'dist/docs/extensions', { recursive: true });
// The public record contracts GET /v1/specs/:name serves (src/services/node-docs/contract-docs.ts), one by
// one: the rest of docs/specs is design notes, not something a node publishes.
for (const name of ['signals-contract.md', 'visibility-contract.md', 'tracked-response-contract.md', 'package-sale.md', 'datamap.md']) {
  copy(`../docs/specs/${name}`, `dist/docs/specs/${name}`);
}
// The API contract, for the same reason: it sits at the repo root, and GET /v1/spec, GET /openapi.json
// and the /v1/docs index read it (src/services/node-docs/openapi-file.ts). Without it every packaged node
// answered /v1/spec with 404 while its Link header advertised that address.
copy('../openapi.yaml', 'dist/openapi.yaml');
copy(
  'src/storage/providers/postgres-kysely/migrations',
  'dist/src/storage/providers/postgres-kysely/migrations',
  { recursive: true },
);
// The model catalogue's seed (src/services/ai/catalog/store.ts reads it beside its compiled module):
// a fresh node, and one without network, prices and lists models from it.
copy('src/data/ai-catalog', 'dist/src/data/ai-catalog', { recursive: true });

// The command-line entry points: tsc emits every file without an execute bit, and a global link
// (`pnpm link --global`) points straight at dist/bin/aimeat.js, so `aimeat` failed with "Permission
// denied" after each build. An npm install sets the bit itself, a link does not. Read from "bin" so
// a second command needs no change here.
const pkgBin = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8')).bin ?? {};
for (const rel of typeof pkgBin === 'string' ? [pkgBin] : Object.values(pkgBin)) {
  const file = join(ROOT, rel);
  if (existsSync(file)) chmodSync(file, statSync(file).mode | 0o111);
}

if (skipped > 0) {
  console.log(`copy-dist-assets: skipped ${skipped} file(s) marked "distribute": false in vendored-assets.json.`);
  console.log('  They are installed on the operator\'s machine by `pnpm vendor:libs`, not shipped by us.');
}
