/**
 * @file src/utils/stylesheet-bundle.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One stylesheet in place of many. The SPA shell (public/spa.html) links every view and
 *   component sheet on its own, 271 links, so a first visit made 273 stylesheet requests before the
 *   page could draw (measured on aimeat.io, 2026-12-02). bundleStylesheets() replaces each run of
 *   consecutive first-party links (only whitespace and HTML comments between them) with ONE link to
 *   the run's files joined in the same order, so every rule keeps its place in the cascade. The
 *   joined text is kept in memory under its content hash and served at /css/bundle/<hash>.css with
 *   a year's immutable caching (server-bootstrap/static-files.ts): a deploy that changes one sheet
 *   changes the hash, and an unchanged run keeps its address.
 *
 *   A sheet whose text would mean something else inside the joined file stays a link of its own and
 *   ends the run: one with an @import (it must stand at the top of a sheet) or a relative url()
 *   (it resolves against the sheet's own address). A link to a file that is not under public/ ends
 *   the run as well. A run of one link is left as it is.
 * @structure bundleStylesheets(html, publicDir) · stylesheetBundle(hash)
 * @version-history
 *   v1.0.0 — 2026-12-02 — Initial.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';

/** The joined text of each bundle this process has built, by content hash. */
// process-local: nothing breaks; another process rebuilds a bundle it lacks from the shell (stylesheetBundle), and the same files give the same hash.
const bundles = new Map<string, string>();
/** Each run's hash, by the run's paths and their files' size and mtime, so an unchanged run is not re-read. */
// process-local: a per-process cache of the map above; each process fills its own.
const runHashes = new Map<string, string>();

const LINK = /<link rel="stylesheet" href="(\/(?!\/)[^"?]+\.css)(?:\?v=[^"]*)?">/;
const RUN = /(?:<link rel="stylesheet" href="\/(?!\/)[^"?]+\.css(?:\?v=[^"]*)?">(?:\s|<!--[\s\S]*?-->)*)+/g;
const IMPORT = /@import\b/i;
const RELATIVE_URL = /url\(\s*(?!['"]?(?:\/|#|data:|https?:))/i;

/** The file under publicDir that a URL path names, or null when it would leave publicDir. */
function fileOf(publicDir: string, urlPath: string): string | null {
  const full = normalize(join(publicDir, urlPath));
  return full.startsWith(normalize(publicDir) + sep) ? full : null;
}

/** The sheet's text when it can join a bundle as it is, or null when it must stay its own link. */
function joinableText(publicDir: string, urlPath: string): string | null {
  const file = fileOf(publicDir, urlPath);
  if (!file) return null;
  let text: string;
  try {
    text = readFileSync(file, 'utf-8');
  // eslint-disable-next-line aimeat/no-silent-catch -- a sheet that cannot be read stays its own link; the static server answers for it
  } catch { return null; }
  if (IMPORT.test(text) || RELATIVE_URL.test(text)) return null;
  return text;
}

/** A key that changes when any file of the run changes: its paths with each file's size and mtime. */
function runKey(publicDir: string, paths: string[]): string | null {
  const parts: string[] = [];
  for (const p of paths) {
    const file = fileOf(publicDir, p);
    if (!file) return null;
    try {
      const s = statSync(file);
      parts.push(`${p}:${s.size}:${s.mtimeMs}`);
    // eslint-disable-next-line aimeat/no-silent-catch -- no key means the run is joined again, which is slower and never wrong
    } catch { return null; }
  }
  return parts.join('|');
}

/** The hash of the joined text of `paths`, building and keeping the bundle when it is new. */
function bundleOf(publicDir: string, paths: string[], texts: string[]): string {
  const key = runKey(publicDir, paths);
  const known = key ? runHashes.get(key) : undefined;
  if (known && bundles.has(known)) return known;
  const joined = paths.map((p, i) => `/* ${p} */\n${texts[i]}\n`).join('');
  const hash = createHash('sha256').update(joined).digest('hex').slice(0, 16);
  bundles.set(hash, joined);
  if (key) runHashes.set(key, hash);
  return hash;
}

/**
 * Replace every run of two or more joinable first-party stylesheet links with one link to their
 * bundle. Links that cannot join stay where they are, in order, between the bundles.
 */
export function bundleStylesheets(html: string, publicDir: string): string {
  return html.replace(RUN, (run) => {
    const links = run.match(new RegExp(LINK.source, 'g')) ?? [];
    if (links.length < 2) return run;
    const out: string[] = [];
    let paths: string[] = [];
    let texts: string[] = [];
    let pending: string[] = [];
    const flush = () => {
      if (paths.length >= 2) out.push(`<link rel="stylesheet" href="/css/bundle/${bundleOf(publicDir, paths, texts)}.css">`);
      else out.push(...pending);
      paths = []; texts = []; pending = [];
    };
    for (const link of links) {
      const path = LINK.exec(link)![1];
      const text = joinableText(publicDir, path);
      if (text === null) { flush(); out.push(link); continue; }
      paths.push(path); texts.push(text); pending.push(link);
    }
    flush();
    // The run's trailing whitespace stays, so the markup after it keeps its line.
    const tail = /\s*$/.exec(run)?.[0] ?? '';
    return out.join('\n  ') + tail;
  });
}

/**
 * The joined text of a bundle, or undefined. A hash this process has not built yet (the page came
 * from another process, or from this one before a restart) is looked for by bundling the shell's own
 * markup once: the bundles depend only on the files, so the same files give the same hash.
 */
export function stylesheetBundle(hash: string, shellPath?: string, publicDir?: string): string | undefined {
  const known = bundles.get(hash);
  if (known !== undefined || !shellPath || !publicDir) return known;
  let shell: string;
  try {
    shell = readFileSync(shellPath, 'utf-8');
  // eslint-disable-next-line aimeat/no-silent-catch -- without the shell there is nothing to rebuild; the caller answers 404
  } catch { return undefined; }
  bundleStylesheets(shell, publicDir);
  return bundles.get(hash);
}
