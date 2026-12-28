/**
 * @file scripts/lib/readme-rules.mjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rules check:docs holds the root README.md to. The README is the first page a
 *   reader sees on GitHub and on npm, so it links with absolute URLs, and until 2026-12-28 no check
 *   read them: a guide could move and its link stay. readmeProblems fails on what a program can
 *   prove: a link or a picture of this repository that names no tracked file, a heading that does
 *   not exist, a screenshot no page shows, a Node version other than the package's, and an area of
 *   the feature list the README neither links nor is listed here as leaving out. What only a reader
 *   can judge (is the text still true) is the date on the README's row in docs/catalog.md.
 * @structure LEFT_OUT_SECTIONS, headingAnchors, readmeProblems.
 * @usage import { readmeProblems } from './lib/readme-rules.mjs' (check-docs.mjs)
 * @version-history
 *   v1.0.0 - 2026-12-28 - Initial.
 */

/** A link to a file, a folder or the raw bytes of a file on this repository's main branch. */
const REPO_URL = /https:\/\/(?:github\.com\/miikkij\/aimeat-protocol\/(?:blob|tree)\/main|raw\.githubusercontent\.com\/miikkij\/aimeat-protocol\/main)\/([^\s"'<>)\]]+)/g;

const FEATURE_LIST = 'docs/AIMEAT-Feature-List.md';
const SCREENSHOTS = 'assets/screenshots/';

/**
 * Areas of the feature list the README leaves out, each with the reason. A new area is in neither
 * place, so the check asks: name it in the README, or add it here.
 */
export const LEFT_OUT_SECTIONS = new Map([
  ['1', 'the README has its own part on connecting an AI'],
  ['2', 'sign-in is part of connecting and of the company part'],
  ['3', 'the machine identity detail is for builders, who start at the agent guide'],
  ['11', 'the served libraries are for app builders; the Design Book is linked as an app'],
  ['15', 'bookkeeping is one line of business use, found from the feature list'],
  ['16', 'public presence is found from the feature list'],
  ['19', 'operating a node is linked guide by guide'],
  ['20', 'the README links the security policy and the deployment checklist'],
  ['22', 'the desktop app and the CrewAI package are linked at their own READMEs'],
  ['23', 'what was removed is history'],
]);

/**
 * The anchors GitHub gives a Markdown file's headings: lower case, punctuation gone, each space a
 * hyphen, and -1, -2 for a repeated heading. Fenced blocks hold no headings.
 * @param {string} markdown
 * @returns {Set<string>}
 */
export function headingAnchors(markdown) {
  const anchors = new Set();
  const seen = new Map();
  let fence = null;
  for (const line of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (fence) continue;
    for (const id of line.matchAll(/<a (?:id|name)="([^"]+)"/g)) anchors.add(id[1]);
    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (!heading) continue;
    const text = heading[1].replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1');
    const slug = text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    anchors.add(count ? `${slug}-${count}` : slug);
  }
  return anchors;
}

/**
 * What is wrong with the README, one line per problem.
 * @param {{ content: string, tracked: Set<string>, read: (path: string) => string, nodeVersion: string }} input
 *   tracked: every file in git; read: a tracked file's text; nodeVersion: `engines.node` of the
 *   package without its range sign.
 * @returns {string[]}
 */
export function readmeProblems({ content, tracked, read, nodeVersion }) {
  const text = content.replace(/\r\n/g, '\n');
  const problems = [];
  const folders = new Set();
  for (const file of tracked) {
    const parts = file.split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
  }
  const anchorsOf = new Map();
  const hasAnchor = (path, anchor) => {
    if (!anchorsOf.has(path)) anchorsOf.set(path, headingAnchors(path === 'README.md' ? text : read(path)));
    return anchorsOf.get(path).has(anchor);
  };

  const linked = new Set();
  const linkedSections = new Set();
  for (const match of text.matchAll(REPO_URL)) {
    const [rawPath, anchor] = match[1].split('#');
    const path = decodeURIComponent(rawPath.split('?')[0]).replace(/\/$/, '');
    if (!tracked.has(path) && !folders.has(path)) {
      problems.push(`links ${path}, which is not in the repository`);
      continue;
    }
    linked.add(path);
    if (!anchor) continue;
    if (path === FEATURE_LIST) linkedSections.add(anchor);
    if (path.endsWith('.md') && !hasAnchor(path, anchor)) problems.push(`links ${path}#${anchor}, and that file has no such heading`);
  }
  for (const match of text.matchAll(/\]\(#([^)\s]+)\)/g)) {
    if (!hasAnchor('README.md', match[1])) problems.push(`links #${match[1]}, and it has no such heading`);
  }

  for (const file of tracked) {
    if (file.startsWith(SCREENSHOTS) && !linked.has(file)) {
      problems.push(`does not show ${file}; use the picture or remove the file`);
    }
  }

  const stated = [...text.matchAll(/Node\.js (\d+\.\d+\.\d+) or later/g)].map(match => match[1]);
  if (!stated.length) problems.push(`does not say which Node.js version a node needs ("Node.js ${nodeVersion} or later")`);
  for (const version of stated) {
    if (version !== nodeVersion) problems.push(`says Node.js ${version}, and aimeat/package.json asks for ${nodeVersion}`);
  }

  const sections = [...read(FEATURE_LIST).replace(/\r\n/g, '\n').matchAll(/^## (\d+)\. (.+)$/gm)];
  for (const [heading, number, title] of sections) {
    const [anchor] = headingAnchors(heading);
    const isLinked = linkedSections.has(anchor);
    if (!isLinked && !LEFT_OUT_SECTIONS.has(number)) {
      problems.push(`says nothing about "${number}. ${title}" of the feature list; link it, or name it in LEFT_OUT_SECTIONS (aimeat/scripts/lib/readme-rules.mjs) with the reason`);
    }
    if (isLinked && LEFT_OUT_SECTIONS.has(number)) {
      problems.push(`links "${number}. ${title}" of the feature list, and LEFT_OUT_SECTIONS says it leaves it out; take it off that list`);
    }
  }
  const numbers = new Set(sections.map(section => section[1]));
  for (const number of LEFT_OUT_SECTIONS.keys()) {
    if (!numbers.has(number)) problems.push(`leaves out section ${number} of the feature list, which does not exist; take it off LEFT_OUT_SECTIONS`);
  }
  return problems;
}
