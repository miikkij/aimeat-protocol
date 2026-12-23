/**
 * @file aimeat-desktop/test/look.test.cjs
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The desktop pages carry the values of the Selkeä theme as literals, because the app
 *   runs outside the node. These tests compare them with the theme's own source, and hold that every
 *   font the pages name is a file in the app with a licence row.
 * @version-history 2026-12-23: first version.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = path.join(__dirname, '..', 'src');
const themes = path.join(__dirname, '..', '..', 'aimeat', 'src', 'services', 'themes');
const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');
const house = read(src, 'house.css');

/** The colours an object literal names, as { name: '#HEX' }. */
function colours(text) {
  return Object.fromEntries([...text.matchAll(/(\w+): '(#[0-9A-Fa-f]{6})'/g)].map((m) => [m[1], m[2]]));
}
/** The custom properties of one `:root` block that are plain hex colours. */
function tokens(block) {
  return Object.fromEntries([...block.matchAll(/(--[\w-]+): (#[0-9A-Fa-f]{6});/g)].map((m) => [m[1], m[2]]));
}

test('the light colours are the ones of the Selkeä theme', () => {
  const theme = read(themes, 'selkea.ts');
  const c = colours(theme.slice(theme.indexOf('SELKEA_COLOURS = {'), theme.indexOf('} as const')));
  const light = tokens(house.slice(house.indexOf(':root {'), house.indexOf('@media (prefers-color-scheme: dark)')));
  const expected = {
    '--text': c.ink, '--bg': c.paper, '--bg-surface': c.paperDeep, '--card-bg': c.white, '--card-border': c.ink,
    '--text-dim': c.textMuted, '--border': c.rule, '--accent': c.accent, '--sun': c.sun, '--on-sun': c.ink,
  };
  for (const [name, value] of Object.entries(expected)) assert.equal(light[name], value, name);
});

test('the dark colours are the ones of its default style, Luumu', () => {
  const theme = read(themes, 'selkea-dark.ts');
  const start = theme.indexOf('luumu: {');
  const c = colours(theme.slice(start, theme.indexOf('},', start)));
  const from = house.indexOf('@media (prefers-color-scheme: dark)');
  const dark = tokens(house.slice(from, house.indexOf('\n}', from)));
  const expected = {
    '--text': c.text, '--bg': c.bg, '--bg-surface': c.surface, '--card-bg': c.card, '--card-border': c.frame,
    '--text-dim': c.muted, '--border': c.rule, '--accent': c.accent,
  };
  for (const [name, value] of Object.entries(expected)) assert.equal(dark[name], value, name);
});

test('every font is a file in the app with a licence row, and no other font is shipped', () => {
  const named = new Set([...house.matchAll(/url\('fonts\/([^']+)'\)/g)].map((m) => m[1]));
  const shipped = fs.readdirSync(path.join(src, 'fonts')).filter((file) => file.endsWith('.woff2'));
  const licences = read(src, 'fonts', 'LICENSE.md');
  assert.deepEqual([...named].sort(), shipped.sort());
  for (const file of shipped) assert.ok(licences.includes(`\`${file}\``), file);
});

test('every custom property a sheet reads is set', () => {
  for (const sheet of fs.readdirSync(src).filter((file) => file.endsWith('.css'))) {
    for (const [, name] of read(src, sheet).matchAll(/var\((--[\w-]+)/g)) {
      assert.ok(house.includes(`${name}:`), `${sheet} reads ${name}`);
    }
  }
});
