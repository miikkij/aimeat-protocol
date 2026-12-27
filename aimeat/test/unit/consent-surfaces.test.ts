/**
 * @file consent-surfaces.test.ts
 * @description The consent vocabulary and the anti-drift guards over the consent surfaces.
 *
 *   Two kinds of assertion, on purpose:
 *   1. EXECUTES consent-vocab.js against the real en.json — the sentences the surfaces will
 *      actually render (override chain, preset summaries generated from the real template sets,
 *      the three boundary lines, a sentence for every APP_GRANTABLE scope).
 *   2. READS the standalone pages as text and refuses the private copies that already diverged
 *      once: agent-consent.html carried its own SCOPE_PRESETS whose "Standard" granted a
 *      DIFFERENT set than the SPA's (memory:*, work:*, wallet:read; no storage) for months.
 *      A copy deleted without a guard is a copy that comes back.
 * @version-history
 *   2026-12-22 — The app consent window names a draft on each of its screens.
 *   2026-12-13 — The MCP consent page names saving under the person's name and saying how a text was
 *     made (asYouLines) where the chosen level covers them, and the preselected level gives both.
 *   v1.1.0 — 2026-09-27 — The OAuth consent page carries no per-agent balance and no agentPays line;
 *     its morsel sentence is gated on the node's pacing flag.
 *   v1.0.0 — 2026-08-17 — With the consent-surface rebuild (shared vocabulary, preset unification).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { presetSummary, scopeSentence, boundaryLines, areaLine, asYouLines } from '../../public/js/consent-vocab.js';
import { SCOPE_TEMPLATES, expandScopes, workAccessFor, fullAccessFor } from '../../public/views/profile/agents/scope-model.js';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf-8');

// The same flatten + interpolation contract as public/js/i18n.js, over the real en.json.
function flatten(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) Object.assign(out, flatten(v as Record<string, unknown>, key));
    else out[key] = String(v);
  }
  return out;
}
const dict = flatten(JSON.parse(read('../../locales/en.json')));
const t = (key: string, vars?: Record<string, unknown>) => {
  let s = dict[key] ?? key;
  if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
};

describe('consent vocabulary over the real en.json', () => {
  it('gives three boundary sentences and none of them is a raw key', () => {
    const lines = boundaryLines(t);
    expect(lines).toHaveLength(3);
    for (const l of lines) expect(l).not.toMatch(/^consent\./);
    expect(lines[0]).toContain('AIMEAT account');
  });

  it('generates preset summaries from the REAL template sets', () => {
    const std = presetSummary('standard', t);
    // The families the standard set actually grants, by their friendly names — the sentence can
    // never say less than the set gives, because the set is what generates it.
    expect(std).toContain('your saved data');
    expect(std).toContain('your stored files');
    // Standard sends messages (2026-10-17) and reaches no mailbox: it says so in its own sentence,
    // and the area list does not claim "read and write your messages".
    expect(std).toContain(dict['consent.preset.messagesSend']);
    expect(std).not.toContain(dict['appGrant.area.messages']);
    expect(presetSummary('keep', t)).toBe(dict['consent.preset.keep']);
    expect(presetSummary('full', t)).toBe(dict['consent.preset.full']);
  });

  it('resolves the override chain: app-context sentence beats the shared agent sentence', () => {
    expect(scopeSentence('task:read', t)).toBe(dict['appGrant.scopeText.task.read']);
    expect(scopeSentence('memory:read', t)).toBe(dict['profile.agents.scopeUi.scopeText.memory.read']);
    expect(scopeSentence('never:heard-of-it', t, 'server words')).toBe('server words');
  });

  it('has a localized sentence and a family name for EVERY app-grantable scope', () => {
    // The vocabulary moved out of the route when that file passed 800 lines, and to services/ on
    // 2026-11-04 (codebase analysis D-d); it is the same list.
    const route = read('../../src/services/app-record/grant-vocabulary.ts');
    const block = route.match(/APP_GRANTABLE_SCOPES: Record<string, string> = \{([\s\S]*?)\n\};/);
    expect(block, 'APP_GRANTABLE_SCOPES not found — update this parser with the route').toBeTruthy();
    const scopes = [...block![1].matchAll(/'([a-z-]+:[a-z-]+)':/g)].map((m) => m[1]);
    expect(scopes.length).toBeGreaterThan(20);
    for (const s of scopes) {
      expect(scopeSentence(s, t), `no consent sentence for ${s}`).not.toBe(s);
      const family = s.split(':')[0];
      expect(areaLine([s], t), `no appGrant.area name for family "${family}"`).not.toBe(family);
    }
  });
});

describe('the app consent window says when the code that asks is not the published version', () => {
  const page = read('../../public/views/app-grant.js');

  it('on each of its screens: before the sign-in, on the one-press Continue and on the full screen', () => {
    // One definition and three uses; the request answers `unpublished` (routes/app-grants.ts), read
    // over HTTP in test/e2e-app-shared-host.ts.
    expect(page).toContain('request?.unpublished');
    const login = page.indexOf("if (state.status === 'login')");
    const goesOn = page.indexOf('onlyContinues(req, existingGrant)');
    const uses = [...page.matchAll(/\$\{unpublishedNotice\((state\.request|req)\)\}/g)].map(m => m.index);
    expect(uses).toHaveLength(3);
    expect(uses[0]!).toBeGreaterThan(login);
    expect(uses[0]!).toBeLessThan(page.indexOf("state.status === 'returned'"));
    expect(uses[1]!).toBeGreaterThan(goesOn);
    expect(uses[1]!).toBeLessThan(page.indexOf("tr('appGrant.connectTitle'"));
    expect(uses[2]!).toBeGreaterThan(page.indexOf("tr('appGrant.connectTitle'"));
  });

  it('in English, Finnish and Spanish, each naming the app', () => {
    for (const lang of ['en', 'fi', 'es']) {
      const said = (JSON.parse(read(`../../locales/${lang}.json`)) as { appGrant: Record<string, string> }).appGrant.unpublishedNotice;
      expect(said, lang).toContain('{app}');
    }
  });
});

describe('the chat connector\'s agent saves as the person and says how a text was made', () => {
  const both = [dict['consent.asYou.ownerWrite'], dict['consent.asYou.provenance']];

  it('the preselected level and Full give both words, for a new agent and for one on the node defaults', () => {
    // The consent page saves workAccessFor(the agent's list) for the preselected level; a new agent
    // starts on the node's default list (config.ts SHIPPED_DEFAULT_AGENT_SCOPES), which has neither.
    const defaults = ['memory:read', 'memory:write', 'memory:delete', 'catalogue:read', 'organism:read', 'agent:read', 'messages:send', 'storage:write'];
    for (const list of [SCOPE_TEMPLATES.work, workAccessFor(defaults), workAccessFor([]), fullAccessFor(defaults)]) {
      const held = expandScopes(list);
      expect(held.has('memory:write-as-owner')).toBe(true);
      expect(held.has('provenance:write')).toBe(true);
    }
  });

  it('names both in plain words where the level covers them, and nothing where it does not', () => {
    expect(both.every(Boolean)).toBe(true);
    expect(asYouLines(SCOPE_TEMPLATES.work, t)).toEqual(both);
    expect(asYouLines(['*'], t)).toEqual(both);
    expect(asYouLines(SCOPE_TEMPLATES.standard, t)).toEqual([]);
    expect(asYouLines(SCOPE_TEMPLATES.readonly, t)).toEqual([]);
    expect(asYouLines(['provenance:write'], t)).toEqual([both[1]]);
  });

  it('oauth-consent.html shows the sentences under the levels and keeps them in step with the choice', () => {
    const page = read('../../public/oauth-consent.html');
    expect(page).toContain('id="scopeAsYou"');
    expect(page).toMatch(/asYouLines\(effectiveScopes\(\), t\)/);
    expect(page).toMatch(/function refreshExactList\(\) \{[\s\S]*?scopeAsYou/);
  });

  it('every language has both sentences', () => {
    for (const lang of ['en', 'fi', 'es']) {
      const asYou = JSON.parse(read(`../../locales/${lang}.json`)).consent?.asYou;
      expect(asYou?.ownerWrite, `${lang}.json lacks consent.asYou.ownerWrite`).toBeTruthy();
      expect(asYou?.provenance, `${lang}.json lacks consent.asYou.provenance`).toBeTruthy();
    }
  });
});

describe('the standalone pages keep no private copies', () => {
  it('agent-consent.html reads the shared model, not a preset copy of its own', () => {
    const page = read('../../public/agent-consent.html');
    expect(page).not.toMatch(/const SCOPE_PRESETS\s*=/);
    expect(page).not.toMatch(/const ALL_SCOPES\s*=/);
    expect(page).toContain("from '/views/profile/agents/scope-model.js'");
    expect(page).toContain("from '/js/i18n.js'");
    expect(page).toContain("from '/js/consent-vocab.js'");
  });

  it('oauth-consent.html renders the selected agent, not the static "Full access" line', () => {
    const page = read('../../public/oauth-consent.html');
    expect(page).not.toContain("t('scopeFull')");
    expect(page).toContain("from '/views/profile/agents/scope-model.js'");
    expect(page).toContain("from '/js/consent-vocab.js'");
    expect(page).toContain('default_scopes');
  });

  it('the static scope line is gone from every locale', () => {
    for (const lang of ['en', 'fi', 'es']) {
      const locale = JSON.parse(read(`../../locales/${lang}.json`));
      expect(locale.oauthConsent?.scopeFull, `${lang}.json still carries oauthConsent.scopeFull`).toBeUndefined();
      expect(locale.oauthConsent?.walletNote, `${lang}.json still carries oauthConsent.walletNote`).toBeUndefined();
      // Agents hold no balance of their own (the pace is the owner's), so "paid from this agent's own
      // morsels" was false; the morsel sentence is now pacingNote, shown only on a node that paces.
      expect(locale.oauthConsent?.agentPays, `${lang}.json still carries oauthConsent.agentPays`).toBeUndefined();
      expect(locale.oauthConsent?.pacingNote, `${lang}.json lacks oauthConsent.pacingNote`).toBeTruthy();
    }
  });

  it('oauth-consent.html shows no per-agent balance and gates the morsel sentence on pacing', () => {
    const page = read('../../public/oauth-consent.html');
    expect(page).not.toContain('a.morsel_balance');
    expect(page).not.toContain("t('agentPays')");
    expect(page).toContain('pacing?.enabled');
  });
});
