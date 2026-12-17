/**
 * @file test/unit/serve-marks-strip-corpus.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The documents the serve-mark strip's golden runs over (test/unit/serve-marks-strip-golden.test.ts):
 *   every HTML page the node ships, raw and as the serve pass marks it, and a seeded set of documents
 *   built from the exact openers and closers the strip reads, mixed with raw-text elements, comments
 *   and stray characters. Seeded, so the same corpus is built every time; the golden file holds a hash
 *   of each fixture and built document and of what the strip made of it, captured before the strip's
 *   scans changed to one pass (secaudit 2026-12, portion 25, F-29f90cd135). The shipped pages change
 *   with the code, so the test holds them to a round trip instead of a hash.
 * @structure stripCorpus() → Array<{ name, bytes }> · hashOf(buffer)
 * @usage for (const c of stripCorpus()) stripServedMarks(c.bytes)
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-29f90cd135).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { applyServeMarks, REVIEWED_MARK, type ServeMarksSpec } from '../../src/services/app/serve-marks.js';
import { BADGE_MARK } from '../../src/utils/app-badge.js';
import { AI_USE_MARK } from '../../src/utils/app-ai-use-badge.js';
import { APP_INFO_MARK } from '../../src/utils/app-info-badge.js';
import { FEEDBACK_MARK } from '../../src/utils/app-feedback-badge.js';
import { INTERNET_OPEN_MARK } from '../../src/utils/app-internet-open-badge.js';
import { RESERVE_MARK } from '../../src/utils/app-chrome-reserve.js';
import { APP_REF_MARK, DISCOVERY_MARK } from '../../src/utils/app-agent-discovery.js';
import { PROVENANCE_HTML_MARK } from '../../src/services/ai/provenance-marks.js';
import { FRAME_SUPPORT_MARK } from '../../src/utils/app-frame-assets.js';
import { BEHAVIOUR_MARK } from '../../src/services/visibility/behaviour-script.js';
import { APP_BODY_MARK } from '../../src/utils/app-page-body.js';
import { SERVE_MARK_CASES, FIXTURE_CONFIG, provFixture } from './serve-marks-fixtures.js';

/** The markers whose presence anywhere in a page changes what the serve pass writes. */
const MARKERS = [BADGE_MARK, AI_USE_MARK, APP_INFO_MARK, FEEDBACK_MARK, INTERNET_OPEN_MARK, RESERVE_MARK, APP_REF_MARK,
  DISCOVERY_MARK, PROVENANCE_HTML_MARK, APP_BODY_MARK, REVIEWED_MARK];

const FULL: ServeMarksSpec = {
  isDocument: true, badge: true, provenance: provFixture('labelled'),
  visibleLabel: { config: FIXTURE_CONFIG, locale: 'fi' },
  discovery: { owner: 'alice', filename: 'demo.html', appName: 'Demo', description: 'A demo', baseUrl: 'https://aimeat.io', toolNames: ['search'], webmcp: true },
  aiUse: { use: { tools: 2, skills: 1, guideUrl: 'https://aimeat.io/v1/use-with-ai/alice/demo.html' }, locale: 'fi' },
  info: {
    news: { app: 'alice/demo.html', version: 3, updatedAt: '2026-10-18T09:00:00.000Z', changes: [{ what: 'A <b> & "c"', version: 3, at: '2026-10-18T09:00:00.000Z' }] },
    tucked: false, moreUrl: 'https://aimeat.io/v1/appcat?q=demo.html', locale: 'fi',
  },
  feedback: { url: 'https://aimeat.io/v1/apps/alice/demo.html/feedback', locale: 'en' },
  internetOpen: { text: 'Open to everyone.', who: 'Example & Co' },
  appBody: { name: 'Demo & <x>', description: 'A "demo" </div> app', lang: 'fi' },
};
const REVIEWED: ServeMarksSpec = { ...FULL, reviewedBy: 'Carol "C" <Reviewer>', visibleLabel: undefined };

/** The tokens a built document is made of: every opener and closer the strip reads, and what sits around them. */
const TOKENS = [
  `<style ${RESERVE_MARK}>`, '</style>', `<div ${BADGE_MARK}>`, '</div>', '</DIV>',
  `<a ${BADGE_MARK} href="https://aimeat.io/" target="_blank" rel="noopener noreferrer" aria-label="`, '</a>',
  `<div ${AI_USE_MARK}>`, `<div ${APP_INFO_MARK}>`, `<div ${FEEDBACK_MARK}>`, `<div ${INTERNET_OPEN_MARK}>`,
  `<script type="application/ld+json" ${PROVENANCE_HTML_MARK}>`, '</script>', '</script >', '</SCRIPT>',
  '<link rel="ai-provenance" href="/v1/provenance/p1">', '<link rel="ai-provenance" href="/v1/provenance/<p>">',
  '<meta name="ai-disclosure" content="ai-generated">', '<html lang="fi" ai-disclosure="ai-generated">', '<html>', '<HTML>',
  '<div id="aimeat-ai-label" role="group" aria-label="', '<script>(function(){var e=document.getElementById("aimeat-ai-label");',
  '<link rel="mcp-server" href="/.well-known/mcp.json"><link rel="alternate" type="text/markdown" href="?format=md" title="Agent-facing description">',
  `<noscript ${DISCOVERY_MARK}>`, '</noscript>',
  '<script src="/v1/libs/aimeat-webmcp.js?expose=app" data-owner="alice" data-app="demo.html" defer></script>',
  `<script type="application/json" ${APP_REF_MARK}>`, '<meta name="author" content="Bob">', `<meta ${REVIEWED_MARK} content="Bob">`,
  `<script ${FRAME_SUPPORT_MARK}>`, '<script data-aimeat-tags>', '<script data-aimeat-cookie-banner>',
  '<link rel="stylesheet" href="/x/cookieconsent.css"><script src="/x/cookieconsent.umd.js"></script>',
  `<script ${BEHAVIOUR_MARK}>`, `<div ${APP_BODY_MARK}>`, `<div ${APP_BODY_MARK} lang="fi">`, `<div ${APP_BODY_MARK} lang="x">`,
  '<script>', '<style>', '<!--', '-->', '<textarea>', '</textarea>', '<title>', '</title>', '<iframe>', '</iframe>',
  '<head>', '</head>', '<body>', '</body>', '<p>x</p>', 'x', ' ', '>', '<', '"', '\n', 'café',
];

/**
 * A small seeded generator, so the corpus never changes. 32-bit multiplication (Math.imul): a plain
 * product of two 31-bit numbers passes 2^53 and loses its low bits, and the sequence then repeats.
 */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s >>> 8; };
}

/** Every `.html` file under `dir`, sorted, with its path relative to the package root. */
function htmlFiles(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(join(root, dir)).sort()) {
    if (name === 'node_modules') continue;
    const path = join(root, dir, name);
    if (statSync(path).isDirectory()) out.push(...htmlFiles(root, relative(root, path)));
    else if (name.endsWith('.html')) out.push(relative(root, path).replace(/\\/g, '/'));
  }
  return out;
}

export interface CorpusDoc { name: string; bytes: Buffer }

/** The whole corpus, in a fixed order. */
export function stripCorpus(): CorpusDoc[] {
  const root = join(import.meta.dirname, '..', '..');
  const docs: CorpusDoc[] = [];
  const pages = [...htmlFiles(root, 'public'), ...htmlFiles(root, 'src/static')];
  for (const page of pages) {
    const text = readFileSync(join(root, page), 'latin1');
    docs.push({ name: `shipped:${page}`, bytes: Buffer.from(text, 'latin1') });
    // A page that already names a marker is served differently by the serve pass as it changes, so
    // only the raw page is in the corpus; every other page is also served with every mark.
    if (MARKERS.some(m => text.includes(m))) continue;
    const utf8 = readFileSync(join(root, page), 'utf-8');
    docs.push({ name: `served:${page}`, bytes: applyServeMarks(utf8, FULL) });
    docs.push({ name: `served-reviewed:${page}`, bytes: applyServeMarks(utf8, REVIEWED) });
  }
  for (const c of SERVE_MARK_CASES) {
    docs.push({ name: `fixture:${c.name}`, bytes: applyServeMarks(c.html, FULL) });
    docs.push({ name: `fixture-twice:${c.name}`, bytes: Buffer.concat([applyServeMarks(c.html, FULL), applyServeMarks(c.html, REVIEWED)]) });
  }
  const next = seeded(20261217);
  for (let k = 0; k < 4000; k++) {
    const count = 2 + (next() % 40);
    let s = '';
    // Three in four tokens from the first 36 (the openers, closers and companions), so most built
    // documents hold whole marks and not only raw-text elements and stray characters.
    for (let j = 0; j < count; j++) s += TOKENS[next() % 4 === 0 ? next() % TOKENS.length : next() % 36];
    docs.push({ name: `built:${k}`, bytes: Buffer.from(s, 'latin1') });
  }
  return docs;
}

/** A short, stable fingerprint of a buffer. */
export function hashOf(b: Buffer): string {
  return createHash('sha256').update(b).digest('hex').slice(0, 16);
}
