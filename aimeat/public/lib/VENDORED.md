# Vendored third-party assets (self-hosted, not CDN)

These assets are vendored into `aimeat/public/lib/` and served at `/lib/...`
(via `express.static`, 7-day cache — see `aimeat/src/server-bootstrap/static-files.ts`).
Published apps load them from our own node instead of an external CDN.
App-facing libraries here are registered as **library packs** in
`aimeat/src/data/library-packs/vendored.ts` (served at `GET /v1/library-packs`
with per-lib AI docs + changelogs) — keep this table and the registry in sync.

**Adding a library here is distribution, so it needs a licence entry.** Serving a file to a browser
carries the same obligation a tarball does, and most of these are minified builds with no copyright
line left in them, so the file alone satisfies nothing. [`licenses.json`](licenses.json) is the
machine-readable inventory — licence, copyright holder, source, and for copyleft a complete-source
offer — and `LICENSES/` holds each licence text. `pnpm check:licenses` refuses a served file that no
entry claims, which is the gate that stops a library arriving without its notice, and
`pnpm gen:notices` regenerates `THIRD-PARTY-NOTICES.md` from it. This table stays the version and
compatibility contract; the licence half lives in the JSON so tools can read it.

**A library an operator adds to a running node is not in this folder.** It is installed as a cortex
pack whose manifest says `spec.shelf: node` (`aimeat/src/services/cortex-record/library.ts`), served from
`/v1/cortex/<name>/libs/`, with the licence, the copyright holder and the source the operator gave.
It is listed in `GET /v1/library-packs` with `added: true`, never as part of what the node ships,
and it is outside `licenses.json`, `THIRD-PARTY-NOTICES.md` and the vulnerability scan: the operator
answers for it. The same version rule holds there: the name carries the major version, and every
version is kept at `<name>@<version>`.

| File | Package | Version | Pack id | Source | License |
|------|---------|---------|---------|--------|---------|
| `tailwindcss@4.js` | `@tailwindcss/browser` (jsDelivr's minified default file, `dist/index.global.min.js`) | 4.3.5 | `styling` | `https://cdn.jsdelivr.net/npm/@tailwindcss/browser@4.3.5` | MIT |
| `daisyui@5.css` | `daisyui` | 5.8.3 | `styling` | `https://cdn.jsdelivr.net/npm/daisyui@5.8.3/daisyui.css` | MIT |
| `aimeat-theme.css` | AIMEAT-local (the theme SYSTEM: 5 palettes × light+dark on the `data-theme` × `data-palette` axes, self-hosted faces, elevation/motion/type tokens; verified by `pnpm check:theme`) | 2.0.0 | `styling` | this repo | MIT |
| `aimeat-daisyui-bridge.css` | AIMEAT-local (theme bridge; `@import`s the theme) | — | `styling` | this repo | MIT |
| `chartjs@4.js` | `chart.js` (UMD) | 4.6.3 | `chartjs` | `https://cdn.jsdelivr.net/npm/chart.js@4.6.3/dist/chart.umd.min.js` | MIT |
| `d3@7.min.js` | `d3` (UMD — `window.d3`; the full v7 bundle: selection, scales, shapes, hierarchy, force, geo) | 7.9.2 | `d3` | `https://cdn.jsdelivr.net/npm/d3@7.9.2/dist/d3.min.js` | ISC |
| `mermaid/mermaid.min.js` | `mermaid` (UMD; SUPERSEDED by `mermaid@12/mermaid.min.js`; kept forever for the apps that name this path) | 11.17.2 | `mermaid` (until 2026-10-25) | `https://cdn.jsdelivr.net/npm/mermaid@11.17.2/dist/mermaid.min.js` (see mermaid/README.md) | MIT |
| `mermaid@12/mermaid.min.js` | `mermaid` (UMD — `window.mermaid`; ELK bundled and the default layout, ES2024, Safari 17.4+; lazy-loaded by `aimeat-markdown` and the portal's Mermaid component) | 12.4.1 | `mermaid` | `https://cdn.jsdelivr.net/npm/mermaid@12.4.1/dist/mermaid.min.js` (see mermaid@12/README.md) | MIT |
| `katex@0/katex.min.js` + `katex.min.css` + `fonts/*.woff2` | `katex` (`window.katex`; maths typesetting, lazy-loaded by `aimeat-living` when a formula is printed). The stylesheet is the published one with the woff and ttf entries removed from each `@font-face` src — the pre-2015 fallbacks in the same list, 876 kB nobody requests — so only the twenty woff2 faces are carried. Until 0.19.1 the removal left a trailing comma in every src (`format("woff2"),}`), which is not valid CSS. The CSS must be linked beside the script; without it every formula renders as unspaced glyphs. | 0.19.1 | `katex` | `npm katex@0.19.1` (`dist/`) | MIT |
| `three.min.js` | `three` (r128 UMD; SUPERSEDED by `three-world@1.min.js`, which is r185 with the same `window.THREE` — three ships no UMD build any more, so there is no newer file to put here) | r128 | `three` (deprecated) | `https://cdn.jsdelivr.net/npm/three@0.128.0/build/three.min.js` | MIT |
| `three-world@1.min.js` | `three` + addons OrbitControls, Sky, RGBELoader (esbuild IIFE — `window.THREE`, addons on `THREE.Addons`; never load together with `three.min.js`) | 0.185.1 (r185), bundle v1 | `three-world` | built by `aimeat/scripts/vendor-three-world.mjs` from `registry.npmjs.org/three/-/three-0.185.1.tgz` | MIT |
| `three-world-loaders@1.min.js` | three.js example addons GLTFLoader, RoomEnvironment, BufferGeometryUtils, SkeletonUtils (esbuild IIFE that binds to the already-loaded `window.THREE` and attaches to `THREE.Addons`; loaded lazily by the Atelier kit's scene3d kind `model` AFTER three-world@1) | 0.185.1 (r185), bundle v1 | — (kit-internal) | built by `aimeat/scripts/vendor-three-loaders.mjs` from `cdn.jsdelivr.net/npm/three@0.185.1/examples/jsm/` | MIT |
| `aimeat-atlas@1.json` | Natural Earth 110m country shapes pre-projected to SVG paths (geometry DATA for the Atelier kit's `atlas` component — not a script; loaded lazily by the kit itself) | world-atlas 2.0.2 | — (kit-internal) | built by `aimeat/scripts/vendor-atlas-data.mjs` from `cdn.jsdelivr.net/npm/world-atlas@2.0.2/countries-110m.json` | data: public domain (Natural Earth); packaging: ISC |
| `leaflet@1/` | Leaflet (leaflet.js + leaflet.css + images/) — the real interactive map; tiles come from OpenStreetMap at runtime with the licence-required attribution | 1.9.4 | `leaflet` | `https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/` | BSD-2-Clause |
| `proj4@2/proj4.js` | `proj4` (UMD — `window.proj4`; coordinate reprojection, e.g. WGS84 to ETRS-TM35FIN, EPSG:3067) | 2.23.0 | `proj4leaflet` | `https://registry.npmjs.org/proj4/-/proj4-2.23.0.tgz` (`dist/proj4.js`) | MIT |
| `proj4leaflet@1/proj4leaflet.js` | `proj4leaflet` (`L.Proj.CRS`; a Leaflet map in a projected CRS such as EPSG:3067. Needs `window.L` and `window.proj4` loaded first) | 1.0.2 | `proj4leaflet` | `https://registry.npmjs.org/proj4leaflet/-/proj4leaflet-1.0.2.tgz` (`src/proj4leaflet.js`) | BSD-2-Clause |
| `motion@13.min.js` | `motion` (UMD — `window.Motion`; SUPERSEDED by `motion@15.min.js`; kept forever for the apps that name it) | 13.5.1 | `motion` (until 2026-12-11) | `https://cdn.jsdelivr.net/npm/motion@13.5.1/dist/motion.js` | MIT |
| `motion@15.min.js` | `motion` (UMD — `window.Motion`; the vanilla core under Framer Motion: `animate`, `scroll`, `inView`, `stagger`, `spring`, `press`, `hover`, and since 14 `drag`, `pinch`, `animateLayout`; lazy-loaded by the Atelier motion parts) | 15.0.3 | `motion` | `https://registry.npmjs.org/motion/-/motion-15.0.3.tgz` (`dist/motion.js`) | MIT |
| `anime@4.min.js` | `animejs` (UMD — `window.anime`; SUPERSEDED by `anime@5.min.js`; kept forever for the apps that name it) | 4.5.0 | `anime` (until 2026-12-11) | `https://cdn.jsdelivr.net/npm/animejs@4.5.0/dist/bundles/anime.umd.min.js` | MIT |
| `anime@5.min.js` | `animejs` (UMD — `window.anime`, a NAMESPACE since v4: `anime.animate`, `anime.createTimeline`, `anime.stagger`, `anime.utils`; lazy-loaded by the Atelier anime parts) | 5.1.0 | `anime` | `https://registry.npmjs.org/animejs/-/animejs-5.1.0.tgz` (`dist/bundles/anime.umd.min.js`) | MIT |
| `lenis@1.min.js` + `lenis@1.css` | `lenis` (IIFE — `globalThis.Lenis`; smooth scroll. The CSS is REQUIRED, not optional styling) | 1.3.32 | `lenis` | `https://registry.npmjs.org/lenis/-/lenis-1.3.32.tgz` (`dist/`) | MIT |
| `p5@1.min.js` | `p5` (SUPERSEDED by `p5@2.min.js`; kept forever for the sketches that name it) | 1.11.13 | `p5` (deprecated) | `https://cdn.jsdelivr.net/npm/p5@1/lib/p5.min.js` | LGPL-2.1 (owner-approved 2026-07-16) |
| `p5@2.min.js` | `p5` (2.4.0 is held back: on every page load it fetches its message translations from `./<language>.json` on the app origin and then from `cdn.jsdelivr.net`, both 404, which sends each visitor's address and language to a CDN) | 2.3.4 | `p5v2` | `https://cdn.jsdelivr.net/npm/p5@2.3.4/lib/p5.min.js` | LGPL-2.1 (owner-approved 2026-08-31) |
| `pixi@8.min.js` | `pixi.js` | 8.24.0 | `pixi` | `https://registry.npmjs.org/pixi.js/-/pixi.js-8.24.0.tgz` (`dist/pixi.min.js`) | MIT |
| `pixi-unsafe-eval@8.min.js` | `pixi.js` (unsafe-eval companion — REQUIRED after pixi under the app CSP) | 8.24.0 | `pixi` | `https://registry.npmjs.org/pixi.js/-/pixi.js-8.24.0.tgz` (`dist/packages/unsafe-eval.min.js`) | MIT |
| `phaser@3.min.js` | `phaser` (SUPERSEDED by `phaser@4.min.js`; kept forever for the games that name it) | 3.90.0 | `phaser` (deprecated) | `https://cdn.jsdelivr.net/npm/phaser@3/dist/phaser.min.js` | MIT |
| `phaser@4.min.js` | `phaser` (4.3.0 is out, but it changes how existing games behave: Matter bounces, camera follow speed, how Graphics draw. It waits for 4.3.1 and then ships as a NEW file beside this one, per rule 3 below) | 4.2.1 | `phaser4` | `https://cdn.jsdelivr.net/npm/phaser@4.2.1/dist/phaser.min.js` | MIT |
| `drawflow@0.min.js` + `.min.css` | `drawflow` (engine INSIDE the aimeat-flow cortex — apps use AIMEAT.flow, never Drawflow directly) | 0.0.60 | `aimeat-flow` | `https://cdn.jsdelivr.net/npm/drawflow@0.0.60/dist/` | MIT |
| `fonts.css` + `fonts/*.woff2` | Baloo 2 + Bangers display fonts (the `fonts` pack, via `fonts.css`) AND every face a theme may choose (declared by `aimeat-fonts.css`, lazy-loaded per family): the house faces Fjalla One, Archivo, Archivo Black, DM Sans, Inter, Space Grotesk, Fraunces, JetBrains Mono, VT323, Bungee, and since 2026-10-02 Instrument Serif, Instrument Sans, Schibsted Grotesk, Bricolage Grotesque, Syne, Unbounded, Gloock, Geist Mono, Martian Mono, Mona Sans and Hubot Sans, since 2026-10-03 Press Start 2P and Selawik, since 2026-10-09 IBM Plex Sans and IBM Plex Mono, since 2026-10-17 Newsreader and the Fraunces italic, since 2026-10-22 Michroma and the IBM Plex Mono 600, and since 2026-11-04 Pixelify Sans, Nunito and Baloo 2 for the Tiilitaivas theme, and Source Serif 4, Source Sans 3 and Hanken Grotesk for the vuosikertomus and konserni looks. All latin + latin-ext (ä/ö); versions and copyright holders in `fonts/LICENSE.md` | see `fonts/LICENSE.md` | `fonts` / `styling` | Google Fonts (subsets) and GitHub releases (Mona Sans, Hubot Sans, Selawik); see `fonts/LICENSE.md` | OFL-1.1 |
| `realtime.js` | AIMEAT-local (WS/WebRTC/Yjs client + `SharedClock` synced timeline) | 1 | `realtime` | this repo | MIT |
| `toastui/toastui-editor-all.min.js` + `.min.css` | TOAST UI Editor (SPA-internal; the 3.2.3 release notes say the project is no longer maintained). The `-all` build bundles DOMPurify 2.3.3, which the editors do NOT use: they pass `customHTMLSanitizer` from `/js/editor-html-sanitizer.js` (secaudit2026oct31w2 round 10), which since 2026-11-01 is the vendored DOMPurify below with a strict allow list (round 10b; the comparison with the round-10 hand-written sanitizer is `test/unit/editor-sanitizer-compare.test.ts`). 3.2.3 hardens the WYSIWYG rendering against injected elements. sha256 js `cc3638803b77b371cea29114691965748c8012305c3d43d21a7cf8245eb3aac4`, css `9147d71078d5e6669f758e5a5b12497d77abe2f2a2d31452b4a1aaeee87b8fd6` | 3.2.3 | — | `https://uicdn.toast.com/editor/3.2.3/` | MIT |
| `dompurify@3.5.2/purify.min.js` | `dompurify` (UMD — `window.DOMPurify`; SPA-internal, imported by `/js/editor-html-sanitizer.js`, the HTML sanitizer of the Toast UI editors, which makes an instance of its own for its hooks. The served `aimeat-markdown` library loads this same file for `renderRich()`). sha256 `4393b00a2550753ce7ea2b54034f88d9a0759242af9d28c4315823ee52aaf4f9` | 3.5.2 | — | `https://registry.npmjs.org/dompurify/-/dompurify-3.5.2.tgz` (`dist/purify.min.js`, tarball integrity checked against the registry's `dist.integrity`) | Apache-2.0 OR MPL-2.0 (used under Apache-2.0) |
| `markdown-it@14.3.3/markdown-it.min.js` | `markdown-it` (UMD — `window.markdownit`; loaded by `aimeat-markdown`'s `renderRich()`, never by an app directly. The bundle includes entities, linkify-it, mdurl, punycode.js and uc.micro. Until 2026-12-19 the library loaded it from jsDelivr; this file is those bytes, checked against the sha384 that address carried). sha256 `494ba53db1aac9f676317dda7062bd9545b5f0bbe3f12b0ab1ab4f813825cfb0` | 14.3.3 | — | `https://cdn.jsdelivr.net/npm/markdown-it@14.3.3/dist/markdown-it.min.js` | MIT (entities inside it: BSD-2-Clause) |
| `markdown-it-task-lists@2.1.1/markdown-it-task-lists.min.js` | `markdown-it-task-lists` (UMD — `window.markdownitTaskLists`; `renderRich()` of `aimeat-markdown`). sha256 `4f3b23f41bb3787957da2602fbccc4df0d017928c1fce62583159e096b832a81` | 2.1.1 | — | `https://cdn.jsdelivr.net/npm/markdown-it-task-lists@2.1.1/dist/markdown-it-task-lists.min.js` | ISC |
| `markdown-it-footnote@4.1.0/markdown-it-footnote.min.js` | `markdown-it-footnote` (UMD — `window.markdownitFootnote`; `renderRich()` of `aimeat-markdown`). sha256 `d8b24d97a40828d22fe71ffe5eab0b27013cbb10cf447ba79e89c7ba581c97b6` | 4.1.0 | — | `https://registry.npmjs.org/markdown-it-footnote/-/markdown-it-footnote-4.1.0.tgz` (`dist/markdown-it-footnote.min.js`) | MIT |
| `highlightjs@11.13.0/highlight.min.js` | `@highlightjs/cdn-assets` (`window.hljs`, the common languages; code highlighting in `renderRich()` of `aimeat-markdown`). sha256 `06304a5de1d3fa5b5d4029e6036b083d061e9f023f27e1ee9cc03a504fa92aba` | 11.13.0 | — | `https://registry.npmjs.org/@highlightjs/cdn-assets/-/cdn-assets-11.13.0.tgz` (`highlight.min.js`) | BSD-3-Clause |
| `codemirror-md@1.min.js` | CodeMirror 6 for markdown: `codemirror`, `@codemirror/lang-markdown`, `@codemirror/theme-one-dark` and the 22 packages they need (esbuild IIFE — `window.CodeMirrorMd = { basicSetup, EditorView, markdown, oneDark }`; loaded by `aimeat-editor` when the first editor mounts, never by an app directly. Until 2026-12-19 the library imported the three modules from esm.sh). sha256 `43285df4e45059ec9df25a855a3e20abd92d02508651ca23e916e112bf939374` | codemirror 6.0.2, lang-markdown 6.5.3, theme-one-dark 6.1.3, bundle v1 | — | built by `aimeat/scripts/vendor-codemirror.mjs` from 25 registry tarballs, each checked against its pinned integrity | MIT |
| `swagger-ui-dist@5.36.0/swagger-ui-bundle.js` + `swagger-ui.css` | `swagger-ui-dist` (UMD — `window.SwaggerUIBundle`; the API reference page `/v1/docs`, SPA-internal. Until 2026-11-01 that page loaded `swagger-ui-dist@5` from unpkg.com with no integrity; secaudit2026oct31w2 round 10b). The bundle carries DOMPurify 3.4.17. sha256 js `b164c5a22535e40dae08c00271674a67e437ec195098c55fcedf8ffac7ac3c88`, css `7eb9f5a125e4bc9b3f0b71869b66d1a3d7c501f972f53d44ef91c2ae6c5bda5e` | 5.36.0 | — | `https://registry.npmjs.org/swagger-ui-dist/-/swagger-ui-dist-5.36.0.tgz` (tarball integrity checked against the registry's `dist.integrity`) | Apache-2.0 |
| `pdfjs@6/pdf.min.mjs` + `pdf.worker.min.mjs` | `pdfjs-dist` (ESM + worker) | 6.5.438 | `pdfjs` | `https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/` | Apache-2.0 |
| `hls@1/hls.min.js` | `hls.js` (UMD — `window.Hls`; HLS playback in a `<video>` element where the browser has none of its own; Safari plays HLS natively) | 1.7.5 | `hls` | `https://registry.npmjs.org/hls.js/-/hls.js-1.7.5.tgz` (`dist/hls.min.js`) | Apache-2.0 |
| `ffmpeg-core@0.12.6/ffmpeg-core.js` + `.umd.js` + `ffmpeg-core.wasm` | `@ffmpeg/core` (SUPERSEDED by `ffmpeg-core@0.12.10/`; kept forever for the apps that name this path) | 0.12.6 | `ffmpeg-core` | `https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm/` (UMD loader from `dist/umd/`) | GPL-2.0-or-later (the compiled ffmpeg: `--enable-gpl --enable-libx264 --enable-libx265`; the npm `license: MIT` covers only the packaging) |
| `ffmpeg-core@0.12.10/ffmpeg-core.js` + `.umd.js` + `ffmpeg-core.wasm` | `@ffmpeg/core` (ffmpeg 5.1.4, single-threaded) | 0.12.10 | `ffmpeg-core` | `https://unpkg.com/@ffmpeg/core@0.12.10/dist/esm/` (UMD loader from `dist/umd/`) | GPL-2.0-or-later, same build flags as 0.12.6 |
| `duckdb-wasm@1.32.0/duckdb-browser.js` + `duckdb-browser-eh.worker.js` + `duckdb-eh.wasm` + `extensions/v1.4.3/wasm_eh/parquet.duckdb_extension.wasm` | `@duckdb/duckdb-wasm` (eh = single-threaded) + `apache-arrow` bundled in | 1.32.0 (arrow 17.0.0) | `duckdb-wasm` | built by `aimeat/scripts/vendor-duckdb-wasm.mjs`; the two .wasm files fetched by `pnpm vendor:libs` | MIT (arrow: Apache-2.0) |
| `yaml.mjs` | `yaml` (ESM, one self-contained file; the first line is a `@ts-nocheck` comment AIMEAT adds). Until 2026-10-25 this was an esm.sh bundle of 2.8.2 while the inventory said 2.9.0. | 2.9.1 | `yaml` | `https://cdn.jsdelivr.net/npm/yaml@2.9.1/+esm` | ISC |
| `preact.mjs`, `preact-hooks.mjs`, `htm.mjs`, `minidenticons.min.js` | preact / htm / minidenticons (ESM). The exact version is in each file's own banner — read it there before guessing, which is how these three sat at "10" and "3" in the inventory and were skipped by every scanner. | preact 10.29.8 · htm 3.1.1 · minidenticons 4.2.1 | — (SPA-internal, importmap) | `cdn.jsdelivr.net/npm/preact@10.29.8/dist/` (preact AND hooks from the same dist — mixing build variants breaks the app) · jsdelivr | MIT (htm: Apache-2.0) |
| `es-module-shims@2.js` | `es-module-shims` (the CSP build; import map polyfill, SPA-internal. `spa.html` and `echat.html` load it only when the browser has no import maps, which is Safari before 16.4; there it resolves `preact` and the importmap's `?v=` entries). sha256 `fe620c5662f8bd9f46e4aa29ceae0a2eb52a031573c10598bf70f2e50a7b3d7c` | 2.8.4 | — | `https://registry.npmjs.org/es-module-shims/-/es-module-shims-2.8.4.tgz` (`dist/es-module-shims.js`, tarball integrity checked against the registry's `dist.integrity`) | MIT |
| `live-updates.js` | AIMEAT-local (SSE ESM wrapper) | (SPA-internal) | — | this repo | MIT |
| `samples/` | audio samples for aimeat-audio | — | — | CC | CC |

## Assets that are fetched, not committed

Anything listed in [`vendored-assets.json`](vendored-assets.json) is **not in git**, for one of two
reasons. **Size:** a repository carries every version of every binary it has ever held, and one
32 MB blob per ffmpeg bump is a permanent tax on every clone. **Licence:** an asset marked
`"distribute": false` is one AIMEAT must not ship at all, and the build skips it when copying
`public/` into `dist/` (see `scripts/copy-dist-assets.mjs`) so it cannot reach a package.

```bash
pnpm vendor:libs       # download what is missing, verify the pinned sha256 (idempotent)
pnpm check:vendored    # "are they in place?" — non-zero exit and the missing paths if not
```

`postinstall`, `pnpm dev` and `pnpm build` all run the fetch, so a normal install or deploy has the
files without anyone remembering. The server also names any missing asset at boot, because a 404 on
a library path otherwise looks like an application bug for a day. Offline machine:
`AIMEAT_SKIP_VENDOR=1` opts out, and the affected `/lib/` paths then 404.

Fetched assets are **hash-pinned**, not just URL-pinned: if the registry ever serves different bytes
the script refuses them rather than shipping something nobody reviewed. Add a new one by appending
to `vendored-assets.json` (path, url, sha256, bytes) and to the table above.

This is also how a GPL binary sits next to an MIT codebase without a licence question: all three
ffmpeg files are **installed separately** by the fetch step and are in neither the repository nor
any AIMEAT distribution. AIMEAT stays MIT; the node serves an unmodified upstream build whose
source is at [ffmpegwasm/ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) (build scripts) and
[ffmpeg.org](https://ffmpeg.org) (ffmpeg 5.1.4). Owner-approved 2026-07-31, same route as the
LGPL p5 pack.

**That sentence was false until 2026-08-31, and the shape of the mistake is worth keeping.** Only
the 32 MB `.wasm` was excluded. The two emscripten loaders beside it — `ffmpeg-core.js` and
`ffmpeg-core.umd.js`, 112 kB each — were committed, because they were judged by size rather than by
licence, and a compiler's output of a GPL work is that work. Worse, the `.wasm` reached the npm
package anyway: `pnpm build` runs the fetch and then copies `public/` into `dist/`, and
`files: ["dist/"]` published all 32 MB of it. Every `aimeat` release up to 3.10.0 shipped a GPL
ffmpeg build inside an MIT package while this file said it did not. Three things now hold the
sentence up, and no single one of them would have: the assets are marked `"distribute": false`, the
build's copy step skips them, and `pnpm check:licenses` fails when a GPL asset is either unmarked or
tracked by git.

Directories that pin a **full** version (`ffmpeg-core@0.12.6/`) are served `immutable` for a year —
that path can never change, since even a patch bump ships as a new directory. Major-only pins
(`pdfjs@6/`, `chartjs@4.js`) keep revalidating, because minor updates land in them in place.

## Version policy — the major-pinned filename IS the compatibility contract

Published apps reference these files forever, so:

1. **Minor/patch updates land in place** (same filename, semver-compatible only).
   Bump the version in this table AND append a `changelog` entry to the pack in
   `library-packs/vendored.ts` — the summary is written *for an AI*: what changed
   and what it means for existing apps.
2. **A major version ships as a NEW file** (`chartjs@5.js` next to `chartjs@4.js`).
   The old file is never removed or changed — apps that keep their include lines
   keep working. The pack registry then either adds a new pack or bumps the pack's
   `include`/`majorPin` so NEW apps get the new file (with a changelog entry).
3. **Never rewrite a vendored file with breaking content under the same name.**
   (`three.min.js` predates this convention and stays as-is — a future three upgrade
   ships under a new, version-suffixed name.)

The same append-only rule applies to the node-bundled cortex wrappers
(`aimeat/public/cortex-bundled/`): a wrapper's API within a cortex name only ever
*adds*; a breaking wrapper change ships under a new cortex name (`-v2`).

## Usage in a published app (replaces the CDN incantation)

```html
<link href="/lib/daisyui@5.css" rel="stylesheet" type="text/css" />
<link href="/lib/aimeat-theme.css" rel="stylesheet" type="text/css" />
<link href="/lib/aimeat-daisyui-bridge.css" rel="stylesheet" type="text/css" />
<script src="/lib/tailwindcss@4.js"></script>
<!-- charts: <script src="/lib/chartjs@4.js"></script> before aimeat-charts -->
```

> Note: `@tailwindcss/browser` is an in-browser JIT compiler (Tailwind's "not for
> production" build). Self-hosting removes the external-CDN dependency; it does not
> change that compilation happens in the browser. This is the pragmatic fit for
> AI-authored single-file apps whose utility classes can't be precompiled.

## Adding a new vendored library (pack checklist)

1. License check (Rule 5): MIT/Apache-2.0/ISC/BSD OK; GPL/AGPL need explicit approval.
2. Download the pinned dist file to `aimeat/public/lib/<name>@<major>.<ext>` and add a row here.
3. Add a `LibraryPack` entry in `aimeat/src/data/library-packs/vendored.ts`
   (`status: 'preview'`, include line(s), a real 10–40 line `aiDoc`, one changelog entry).
4. Add a demo template in `aimeat/src/data/app-templates/` and set `demoTemplateId`.
5. Run the drift suite: `--test=library-packs` (include URLs must 200, versions must match).
6. Flip to `status: 'stable'` only with a recorded AEB acceleration result (B beats A).

## Updating

Re-download the same pinned source URL, bump the version in this table + the pack's
`version`, and append the pack changelog entry. Keep the major-pinned filename stable.
