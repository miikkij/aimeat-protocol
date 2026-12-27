/**
 * @file test/unit/compliance-frameworks-words.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance texts stored in English have a Finnish and a Spanish version of the same
 *   shape: each law's note, help, options and obligations, each data domain's requirement, each shipped
 *   classification label's description, and each sentence that says how an app uses AI. A law, an
 *   option, a label or a sentence added in English only fails here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/compliance-frameworks-words.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { COMPLIANCE_FRAMEWORKS } from '../../src/data/compliance-frameworks.js';
import { FRAMEWORK_WORDS } from '../../src/data/compliance-frameworks-words.js';
import { COMPLIANCE_DOMAINS, DOMAIN_REQUIRES } from '../../src/data/compliance-domains.js';
import { CLASSIFICATION_PACKS } from '../../src/data/classification-packs.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { SHIPPED_DESCRIPTIONS, shippedDescriptions } from '../../src/services/classification/internal/label-descriptions.js';
import { aiEvidenceInLanguage, appAiSignals } from '../../src/services/data-map-record/app-signals.js';
import type { DataMap } from '../../src/services/data-map-record/data-map-types.js';

const LANGS = ['fi', 'es'] as const;

describe('each law', () => {
  for (const f of COMPLIANCE_FRAMEWORKS) for (const lang of LANGS) {
    it(`${f.id} has its note, help, options and obligations in ${lang}`, () => {
      const w = FRAMEWORK_WORDS[f.id]?.[lang];
      expect(w).toBeDefined();
      expect(w!.note.trim()).not.toBe('');
      expect(w!.note).not.toBe(f.questionnaire.note);
      const questions = f.questionnaire.questions;
      expect(Object.keys(w!.help ?? {}).sort()).toEqual(questions.filter(q => q.help).map(q => q.id).sort());
      const choices = questions.filter(q => q.options?.length);
      expect(Object.keys(w!.options ?? {}).sort()).toEqual(choices.map(q => q.id).sort());
      for (const q of choices) {
        expect(Object.keys(w!.options![q.id]!).sort()).toEqual(q.options!.map(o => o.value).sort());
      }
      expect(Object.keys(w!.obligations).sort()).toEqual(Object.keys(f.obligations).sort());
      for (const [cls, lines] of Object.entries(f.obligations)) {
        expect(w!.obligations[cls]).toHaveLength(lines.length);
        for (const line of w!.obligations[cls]!) expect(lines).not.toContain(line);
      }
    });
  }
  it('has no words for a law that is not in the catalog', () => {
    expect(Object.keys(FRAMEWORK_WORDS).sort()).toEqual(COMPLIANCE_FRAMEWORKS.map(f => f.id).sort());
  });
});

describe('each data domain', () => {
  it('says what it requires in fi and es', () => {
    expect(Object.keys(DOMAIN_REQUIRES).sort()).toEqual(COMPLIANCE_DOMAINS.map(d => d.id).sort());
    for (const d of COMPLIANCE_DOMAINS) for (const lang of LANGS) {
      expect(DOMAIN_REQUIRES[d.id]![lang].trim()).not.toBe('');
      expect(DOMAIN_REQUIRES[d.id]![lang]).not.toBe(d.requires);
    }
  });
});

describe('a shipped classification label', () => {
  const shipped = [...DEFAULT_LABELS, ...CLASSIFICATION_PACKS.flatMap(p => p.labels)];
  it('has its description in fi and es', () => {
    expect(Object.keys(shippedDescriptions(shipped)).sort()).toEqual([...new Set(shipped.map(l => l.id))].sort());
    for (const l of shipped) for (const lang of LANGS) expect(SHIPPED_DESCRIPTIONS[l.id]?.[lang]?.trim()).toBeTruthy();
  });
  it('gets no translation once the operator wrote their own description', () => {
    const [first, second] = DEFAULT_LABELS;
    const out = shippedDescriptions([{ id: first!.id, description: 'Our own words.' }, second!]);
    expect(Object.keys(out)).toEqual([second!.id]);
  });
});

describe('how an app uses AI', () => {
  it('every sentence the signals write has a fi and an es version, and en stays as it is', () => {
    const leaving = { what: 'the text', to: 'an AI service', recallable: false };
    const mapWith = (leaves: unknown[]) => ({
      what: '', usedFor: '', machinery: ['ai-generation'], leaves,
      held: [{ what: 'summaries', kind: 'ai-generated', personalData: 'no' }],
    }) as unknown as DataMap;
    const posture = { usesAi: true, generates: ['text', 'image'] } as never;
    const sentences = [
      ...appAiSignals(mapWith([leaving]), posture).aiEvidence,
      ...appAiSignals(mapWith([leaving, leaving]), posture).aiEvidence,
    ];
    expect(new Set(sentences).size).toBe(6);
    for (const s of sentences) {
      expect(aiEvidenceInLanguage(s, 'en')).toBe(s);
      for (const lang of LANGS) {
        expect(aiEvidenceInLanguage(s, lang)).not.toBe(s);
        expect(aiEvidenceInLanguage(s, lang)).not.toMatch(/the app|the data map|\{what\}/);
      }
    }
    expect(aiEvidenceInLanguage('the data map sends 2 things to an AI service', 'fi')).toBe('datakartan mukaan sovellus lähettää 2 asiaa tekoälypalveluun');
    expect(aiEvidenceInLanguage('A person wrote this.', 'fi')).toBe('A person wrote this.');
  });
});
