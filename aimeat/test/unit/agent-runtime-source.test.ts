/**
 * @file test/unit/agent-runtime-source.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent card's Code version line (public/views/profile/agents/agent-runtime-source.js):
 *   what it says for a runtime report as GET /v1/agents returns it in `runtime_source`. A Python crew
 *   with every field, a crew definition with no file, an older report without a commit, a kind the page
 *   does not know, and an agent with no report, which has no line. A field the report lacks is left out,
 *   never filled in. The words are Finnish, from locales/fi.json served to the page's own
 *   loadTranslations, so a key with no text would fail; the other languages are checked for the same keys.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-runtime-source.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const locale = (tag: string) => JSON.parse(readFileSync(join(here, '../../locales', `${tag}.json`), 'utf-8'));
vi.stubGlobal('fetch', async (url: string) => {
  const tag = /\/locales\/([a-z]+)\.json/.exec(url)?.[1];
  return { ok: !!tag, json: async () => (tag ? locale(tag) : {}) };
});
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
vi.stubGlobal('document', { documentElement: {}, cookie: '', addEventListener: () => undefined, removeEventListener: () => undefined });

// @ts-expect-error a browser module under public/ with no declaration file
const { loadTranslations } = await import('../../public/js/i18n.js');
await loadTranslations('fi');
// @ts-expect-error a browser module under public/ with no declaration file
const { runtimeSourceParts, RuntimeSourceLine } = await import('../../public/views/profile/agents/agent-runtime-source.js');

interface Part { key: string; text: string; code?: string; full?: string; title?: string }
const parts = (src: unknown): Part[] => runtimeSourceParts(src);
const byKey = (src: unknown): Record<string, Part> => Object.fromEntries(parts(src).map((p) => [p.key, p]));

const COMMIT = '071c558cff41da5af5d462f064613a9114b61004';
const SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const PYTHON = {
  kind: 'python', file: 'crews/concierge_crew.py', sha256: SHA256, commit: COMMIT,
  runtime: 'crewaimeat 0.10.1', llm: 'machine', reportedAt: '2026-12-21T15:31:31.116Z',
};
const CREW_DEF = {
  kind: 'crew-def', commit: COMMIT, runtime: 'crewaimeat 0.10.1', definitionRevision: 1, llm: 'node',
  reportedAt: '2026-12-21T15:31:31.116Z',
};

describe('the Code version line', () => {
  it('a Python crew with every field: runtime, commit, file, checksum, model calls and the report time', () => {
    expect(parts(PYTHON).map((p) => p.key)).toEqual(['runtime', 'commit', 'source', 'sha256', 'llm', 'reported']);
    const p = byKey(PYTHON);
    expect(p.runtime.text).toBe('crewaimeat 0.10.1');
    // Seven characters on the page, the full id in the tooltip and on the clipboard.
    expect(p.commit).toMatchObject({ code: '071c558', full: COMMIT });
    expect(p.source.text).toBe('Python-crew: crews/concierge_crew.py');
    expect(p.sha256.full).toBe(SHA256);
    expect(SHA256.startsWith(p.sha256.code!)).toBe(true);
    expect(p.sha256.code!.length).toBeLessThan(SHA256.length);
    expect(p.llm.text).toContain('sen koneen avaimella');
    expect(p.reported.title).toContain('2026');
  });

  it('a crew definition: its revision, and no file or checksum', () => {
    expect(parts(CREW_DEF).map((p) => p.key)).toEqual(['runtime', 'commit', 'source', 'llm', 'reported']);
    const p = byKey(CREW_DEF);
    expect(p.source.text).toBe('Crew-määrittely, versio 1');
    expect(p.llm.text).toContain('tämän palvelimen kautta');
  });

  it('an older report without a commit, a file or a revision shows only what it carries', () => {
    expect(parts({ kind: 'python', runtime: 'crewaimeat 0.9.0', reportedAt: '2026-12-01T00:00:00.000Z' }).map((p) => p.key))
      .toEqual(['runtime', 'source', 'reported']);
    expect(byKey({ kind: 'python' }).source.text).toBe('Python-crew');
    expect(byKey({ kind: 'crew-def' }).source.text).toBe('Crew-määrittely');
  });

  it('a kind this page has no word for is shown as reported, with its file', () => {
    expect(byKey({ kind: 'wasm' }).source.text).toBe('wasm');
    expect(byKey({ kind: 'wasm', file: 'a.wasm' }).source.text).toBe('wasm: a.wasm');
  });

  it('a model call route the page does not know is left out', () => {
    expect(parts({ kind: 'python', llm: 'elsewhere' }).map((p) => p.key)).toEqual(['source']);
  });

  it('an agent with no report has no line', () => {
    expect(parts(null)).toEqual([]);
    expect(parts(undefined)).toEqual([]);
    expect(RuntimeSourceLine({ agent: { name: 'joker', runtime_source: null } })).toBeNull();
    expect(RuntimeSourceLine({ agent: { name: 'joker', runtime_source: CREW_DEF } })).not.toBeNull();
  });

  it('no text on the line is a bare key, and the three languages hold the same keys', () => {
    for (const src of [PYTHON, CREW_DEF, { ...PYTHON, llm: 'local' }]) {
      for (const p of parts(src)) expect(p.text).not.toContain('profile.agents.');
    }
    const keys = (tag: string) => JSON.stringify(locale(tag).profile.agents.runtimeSource, (_k, v) => (typeof v === 'string' ? '' : v));
    expect(keys('fi')).toBe(keys('en'));
    expect(keys('es')).toBe(keys('en'));
  });

  it('the open card draws the line', () => {
    const card = readFileSync(join(here, '../../public/views/profile/agents/agent-card.js'), 'utf8');
    expect(card).toContain('<${RuntimeSourceLine} agent=${agent} />');
  });
});
