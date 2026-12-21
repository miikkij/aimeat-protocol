/**
 * @file test/unit/accessibility-statement.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The accessibility statement the node writes from facts (services/app/accessibility-statement.ts):
 *   what it refuses, the sections in the model statement's order, the language it is written in, and
 *   that the owner's words stay text.
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-an-app-s-accessibility-statement-drafted-by-the-node-and-sho).
 */
import { describe, it, expect } from 'vitest';
import { parseStatementFacts, composeStatement, statementChrome } from '../../src/services/app/accessibility-statement.js';
import { renderMarkdownLite } from '../../src/utils/markdown-lite.js';

const base = { conformance: 'partial', checked: '2026-12-20', limitations: ['The map cannot be used with a keyboard; the list below it has the same places.'] };

function facts(raw: Record<string, unknown>) {
  const out = parseStatementFacts(raw);
  if ('error' in out) throw new Error(out.error);
  return out.facts;
}

describe('parseStatementFacts', () => {
  it('takes the facts and fills the defaults', () => {
    expect(facts(base)).toEqual({ ...base, standard: 'WCAG 2.2 AA', method: 'self', language: 'en' });
  });

  it('refuses each wrong fact by name', () => {
    const wrong: Array<[Record<string, unknown>, string]> = [
      [{ ...base, conformance: 'mostly' }, 'conformance'],
      [{ ...base, checked: '20.12.2026' }, 'checked'],
      [{ ...base, checked: '2026-02-30' }, 'checked'],
      [{ ...base, checked: '2999-01-01' }, 'checked'],
      [{ ...base, method: 'robot' }, 'method'],
      [{ ...base, language: 'de' }, 'language'],
      [{ ...base, limitations: 'one string' }, 'limitations'],
      [{ ...base, limitations: [] }, 'limitations must name'],
      [{ ...base, contact: 'call me' }, 'contact'],
      [{ ...base, contact: 'http://plain.example' }, 'contact'],
    ];
    for (const [raw, field] of wrong) {
      const out = parseStatementFacts(raw);
      expect('error' in out && out.error).toContain(field);
    }
  });

  it('lets a full conformance stand without limitations', () => {
    expect(facts({ conformance: 'full', checked: '2026-12-20' }).limitations).toEqual([]);
  });

  it('takes an email address or an https address as the contact', () => {
    expect(facts({ ...base, contact: 'help@example.org' }).contact).toBe('help@example.org');
    expect(facts({ ...base, contact: 'https://example.org/report' }).contact).toBe('https://example.org/report');
  });
});

describe('composeStatement', () => {
  const ctx = { appName: 'Errands', who: 'alice', supportHref: 'https://aimeat.example/v1/apps/alice/errands.html/legal/support' };

  it('writes the model statement sections in order, in English by default', () => {
    const md = composeStatement(facts(base), ctx);
    const order = ['How far the app meets the standard', 'What does not work for everyone yet', 'How the app was checked', 'Tell us about a barrier', 'If our answer does not help']
      .map((h) => md.indexOf(`## ${h}`));
    expect(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1]))).toBe(true);
    expect(md).toContain('meets WCAG 2.2 level AA in part');
    expect(md).toContain('- The map cannot be used with a keyboard');
    expect(md).toContain('20 December 2026');
    expect(md).toContain(`(${ctx.supportHref})`);
  });

  it('writes Finnish and Spanish, with the day in the language\'s own form', () => {
    expect(composeStatement(facts({ ...base, language: 'fi' }), ctx)).toContain('täyttää WCAG 2.2:n AA-tason vaatimukset osittain');
    expect(composeStatement(facts({ ...base, language: 'fi' }), ctx)).toContain('20.12.2026');
    expect(composeStatement(facts({ ...base, language: 'es' }), ctx)).toContain('cumple en parte el nivel AA');
    expect(composeStatement(facts({ ...base, language: 'es' }), ctx)).toContain('20/12/2026');
  });

  it('points to the contact before the support page', () => {
    const md = composeStatement(facts({ ...base, contact: 'help@example.org' }), ctx);
    expect(md).toContain('[help@example.org](mailto:help@example.org)');
    expect(md).not.toContain(ctx.supportHref);
  });

  it('keeps the owner\'s words as text: no link, emphasis or code is made from a limitation', () => {
    const md = composeStatement(facts({ ...base, limitations: ['**Bold** and `code` and [a link](https://evil.example) and <b>tag</b>'] }), ctx);
    const out = renderMarkdownLite(md);
    expect(out).not.toContain('<strong>');
    expect(out).not.toContain('<code>');
    expect(out).not.toContain('href="https://evil.example"');
    expect(out).not.toContain('<b>');
  });
});

describe('statementChrome', () => {
  it('frames the page in the statement\'s language, with the organism as the one who answers', () => {
    const fi = statementChrome('fi', { appName: 'Asiat', who: 'Kerho', person: 'alice', organism: 'Kerho', updated: '2026-12-21', baseUrl: 'https://aimeat.example' });
    expect(fi).toMatchObject({ lang: 'fi', title: 'Saavutettavuusseloste' });
    expect(fi.meta).toContain('21.12.2026');
    expect(fi.footer).toContain('Sovelluksen yhteyshenkilö on alice');
    const es = statementChrome('es', { appName: 'Recados', who: 'alice', person: 'alice', updated: '2026-12-21', baseUrl: 'https://aimeat.example' });
    expect(es.title).toBe('Declaración de accesibilidad');
    expect(es.footer).toContain('aimeat.example');
  });
});
