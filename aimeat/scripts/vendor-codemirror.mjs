/**
 * @file vendor-codemirror.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reproducible builder for the vendored `codemirror-md` bundle: the CodeMirror 6
 *   markdown editor the served aimeat-editor library mounts. It downloads 25 PINNED packages from
 *   the npm registry (the three the library names: codemirror, @codemirror/lang-markdown and
 *   @codemirror/theme-one-dark, and every package they need), checks each tarball against the
 *   registry integrity written below, bundles them into ONE classic script that sets
 *   window.CodeMirrorMd = { basicSetup, EditorView, markdown, oneDark }, and writes
 *   public/lib/codemirror-md@1.min.js with public/lib/LICENSES/codemirror-md.txt, the licence
 *   text of each package. Until 2026-12-19 the library imported the three modules from esm.sh,
 *   which resolved every other package by a range on the day a visitor opened the editor.
 *   Per the VENDORED.md policy the file name carries the bundle major: a newer CodeMirror ships
 *   as codemirror-md@2 and never changes @1 in place.
 * @usage node scripts/vendor-codemirror.mjs   (from aimeat/; needs network and the local esbuild)
 * @version-history
 *   v1.0.0 — 2026-12-19 — Initial bundle: codemirror 6.0.2, @codemirror/lang-markdown 6.5.3,
 *     @codemirror/theme-one-dark 6.1.3 and their 22 dependencies.
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

/** Every package in the bundle: name, exact version, the registry's integrity of its tarball. */
const PACKAGES = [
  ['@codemirror/autocomplete', '6.20.4', 'sha512-yF8RhOf2SXlg00+qtupzLhrglcas61boqaONiNcbPIebHCpJocpqTBA6dyrtUrQO47hqyTdeob/3XnYilT7TaQ=='],
  ['@codemirror/commands', '6.11.2', 'sha512-NbH6Q9lmcXvf9s5/mMJIwL2Hjl2NEdsN/dDlezGnaFOQgNZ59dT7ndKUf21/PIjJacD/Ti2Ifi4TsBkO6WHvsg=='],
  ['@codemirror/lang-css', '6.3.1', 'sha512-kr5fwBGiGtmz6l0LSJIbno9QrifNMUusivHbnA1H6Dmqy4HZFte3UAICix1VuKo0lMPKQr2rqB+0BkKi/S3Ejg=='],
  ['@codemirror/lang-html', '6.4.12', 'sha512-pw2ReWKUqSkbvh76RAT4NYxiogRu+PWkR2ukAwO9uOgrm8uipkzjtKKtNpyeAQwHOqxEeSvAXZ6vr3AfyB9y/w=='],
  ['@codemirror/lang-javascript', '6.2.5', 'sha512-zD4e5mS+50htS7F+TYjBPsiIFGanfVqg4HyUz6WNFikgOPf2BgKlx+TQedI1w6n/IqRBVBbBWmGFdLB/7uxO4A=='],
  ['@codemirror/lang-markdown', '6.5.3', 'sha512-gNfFYi5jS6JkWD5kLW3cXB3g2uMYec9wzjYurMLDHeB0P2Ppc/Qe8UtDv7EBR5BzPQbkaW3/50+7qLtS//1Pqw=='],
  ['@codemirror/language', '6.13.1', 'sha512-zfvU2r3TyylQLMj/te+5CnQ0rSqZi8B1oTCBbQkagcLW4Xc6imab6qN+pEJhsuNOLaJqiRyBXp9UhWA1DhVvDw=='],
  ['@codemirror/lint', '6.9.8', 'sha512-qNvtcE73xUto/D1RvtgSRI4A1Hg8ekxlvtZpjHpdpisLBnhyu82EUEJMEgaxkjuQCA8vqnrylENWKOsEDCOHcw=='],
  ['@codemirror/search', '6.7.3', 'sha512-pD3bONMUhzkg4+cTpk3mkh3UAveJbZ5fhqPlRhYsP7mgBPEGhyy+8aUvy7Nggsc8MlZMkS1SKGzC7iFGh4YkUw=='],
  ['@codemirror/state', '6.7.6', 'sha512-kAz+AncRtKuIknedxT1bq4XwXv4UowhbkHU1myPrtVb/jZtImWuV5BXzv5vK6i3kYACsdiZiQKFQQ5Mq7elW8w=='],
  ['@codemirror/streamparser', '6.0.0', 'sha512-JTFPF6xrfjt0mnfGPgzcLiMwYmvIyNaoizp8BYzv8FE8KrT6GBGDZ190rtt+O7Wke3gG/MFHyiY9YGNeimof4w=='],
  ['@codemirror/theme-one-dark', '6.1.3', 'sha512-NzBdIvEJmx6fjeremiGp3t/okrLPYT0d9orIc7AFun8oZcRk58aejkqhv6spnz4MLAevrKNPMQYXEWMg4s+sKA=='],
  ['@codemirror/view', '6.44.3', 'sha512-mPhbIjcKO7ZM87ewSWnpQzatJgteDP9MQ8SFUtn0rluXiCPPot18Cu1PNlcrg+Ckt0+1uO2L0/2HqTC0eboi+g=='],
  ['@lezer/common', '1.5.7', 'sha512-3+3PN+M/3xSjrlQz8/wBPOl+JYGJ+G37ZszHfnhphFwj41qPUPxsz4WEic3ZyVpL23rX1qefaGqz0lA7jGUqwg=='],
  ['@lezer/css', '1.3.9', 'sha512-ZmzgvTOBdJWGIsY/ItAfN7UW8DV802oZG+jeG6E508SwEzz5YhuAajptpWPICvIyqYAD2+VjMdOS40GgGkyEOQ=='],
  ['@lezer/highlight', '1.2.5', 'sha512-O1GMVKgtf5YspFaRzpmqkVgMtIk2HG9uMAbH6wdAIdNh3TVzCsch/+cRi+6l2//UGDKe6NB9BW3cvuR5ezMQ0w=='],
  ['@lezer/html', '1.3.14', 'sha512-eX9cwtLgt4q+C+M0ILnAf83PWkoF4OWijkk7sJmmnHhG/hZNKi4CHS1Fsk2xrvL3LkpaBokNuK7awwyL/Hc6kA=='],
  ['@lezer/javascript', '1.5.8', 'sha512-iUlrcmNPQNI4oK+a4dQsuswiLrXcUqXH2lWuVSxaRsLyWkQC/sla2qKwQQeiEL/lMDTwGNinQUQwRCvEjkiO8A=='],
  ['@lezer/lr', '1.4.14', 'sha512-f1RBJ41YrcpBXZZyQ29T47mF0QiMlkyPzmAfjejqBIl4pbtsF2lXMVcxI6KR4JjDvT4Jn3Jl2KlQECP74L8r3Q=='],
  ['@lezer/markdown', '1.8.3', 'sha512-rI5BN6IpWmigtUPwvWvFck8/nptMhyYshEKCnyponMu8B+lBlt1d9rMbwHm4ejS+wd1fwd6P7hgAWZirfZ1lYg=='],
  ['@marijn/find-cluster-break', '1.0.4', 'sha512-Wy0V7+SGUjnF9/TkiM1hKVDPj7jKXduPNboMVtHTA8dySMURWqfg/JZ9E2Sq8JgSJmkl7k7Qe9FLeMSrSraWmQ=='],
  ['codemirror', '6.0.2', 'sha512-VhydHotNW5w1UGK0Qj96BwSk/Zqbp9WbnyK2W/eVMv4QyF41INRGpjUhFJY7/uDNuudSc33a/PKr4iDqRduvHw=='],
  ['crelt', '1.0.7', 'sha512-aK6BbWfhf4U/wCcLHKPJl/xa6VkVstRaPywWtMKGwuOLc/wZTyQYuoxgvZnNsBvv7Kg3YTBQYYBCggcviQczuA=='],
  ['style-mod', '4.1.5', 'sha512-WQ2llCZa9sZSkJA+aOwpg5DkfbAXFKGh//t3MRTBeruFiSBC+GXUmbBzrw3bXyboCWAbtCW9InDfBsXrRD/rAg=='],
  ['w3c-keyname', '2.2.8', 'sha512-dpojBhNsCNN7T82Tm7k26A6G9ML3NkhDsnw9n/eoxSRlVBB4CEtIQ/KTCLI2Fwf3ataSXRhYFkQi3SlnFwPvPQ=='],
];

const LIB = path.resolve(import.meta.dirname, '..', 'public', 'lib');
const OUT = path.join(LIB, 'codemirror-md@1.min.js');
const OUT_LICENCE = path.join(LIB, 'LICENSES', 'codemirror-md.txt');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'codemirror-md-'));
const modules = path.join(work, 'node_modules');

for (const [name, version, integrity] of PACKAGES) {
  const base = name.split('/').pop();
  const res = await fetch(`https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`);
  if (!res.ok) throw new Error(`${name}@${version}: the registry answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const got = 'sha512-' + createHash('sha512').update(bytes).digest('base64');
  if (got !== integrity) throw new Error(`${name}@${version}: the tarball is not the pinned one (${got})`);
  const dir = path.join(modules, ...name.split('/'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'p.tgz'), bytes);
  // A relative name with cwd: GNU tar reads "C:\..." as a remote host. --strip-components drops
  // the tarball's top folder, so the package's files are the folder's own.
  execFileSync('tar', ['-xzf', 'p.tgz', '--strip-components=1'], { cwd: dir });
  fs.rmSync(path.join(dir, 'p.tgz'));
  console.log(`  ${name}@${version}`);
}

const entry = path.join(work, 'entry.js');
fs.writeFileSync(entry, `
import { basicSetup, EditorView } from 'codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { oneDark } from '@codemirror/theme-one-dark';
window.CodeMirrorMd = { basicSetup, EditorView, markdown, oneDark };
`);

const banner = `/*! codemirror-md@1: CodeMirror 6 for markdown (MIT, (c) Marijn Haverbeke and others, https://codemirror.net).
 * codemirror 6.0.2, @codemirror/lang-markdown 6.5.3, @codemirror/theme-one-dark 6.1.3 and their dependencies in one
 * classic script: window.CodeMirrorMd = { basicSetup, EditorView, markdown, oneDark }. The licence text of every
 * package is in /lib/LICENSES/codemirror-md.txt. Built by aimeat/scripts/vendor-codemirror.mjs: change it there,
 * never in this file (VENDORED.md policy). */`;

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2020',
  legalComments: 'none',
  banner: { js: banner },
  nodePaths: [modules],
  outfile: OUT,
});

// The licence text each package ships, in the order of the list above.
const rule = '\n\n' + '-'.repeat(78) + '\n';
const texts = PACKAGES.map(([name, version]) => {
  const dir = path.join(modules, ...name.split('/'));
  const file = fs.readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  if (!file) throw new Error(`${name}@${version} ships no licence file`);
  const spdx = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).license;
  return `${name} ${version} (${spdx})\n\n` + fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim();
});
const head = 'codemirror-md@1\n\nThe file codemirror-md@1.min.js is one bundle of the 25 packages below. The licence text each\npackage ships follows.';
fs.writeFileSync(OUT_LICENCE, Buffer.from([head, ...texts].join(rule) + '\n', 'utf8'));

const kb = fs.statSync(OUT).size / 1024;
const sha = createHash('sha256').update(fs.readFileSync(OUT)).digest('hex');
console.log(`wrote ${OUT} (${kb.toFixed(0)} KB, sha256 ${sha})`);
console.log(`wrote ${OUT_LICENCE}`);
fs.rmSync(work, { recursive: true, force: true });
