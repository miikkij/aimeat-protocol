/**
 * @file test/unit/shell-records-template.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The template an app that keeps records starts from (data/app-templates/shell-records.ts) is a
 *   working app as it stands: the node reads its data model, a publish finds nothing missing in it, and the
 *   words of its steps, names and texts are given in each language the page names.
 * @usage cd aimeat && pnpm exec vitest run test/unit/shell-records-template.test.ts
 * @version-history
 *   v2.1.0 — 2026-12-28 — What a person decided or approved is no AI's to open again.
 *   v2.0.0 — 2026-12-28 — The template is a group's projects, made with Atelier 2.
 *   v1.0.0 — 2026-12-28 — Initial (wish-uusi-sovellus-ei-julkaistu-ilman-tietomallia-ja-tietomalli-n).
 */
import { describe, it, expect } from 'vitest';
import { SHELL_RECORDS } from '../../src/data/app-templates/shell-records.js';
import { getAppTemplates, getAppTemplateIndex } from '../../src/data/app-templates.js';
import { parseAppModel, modelBlock, type AppModel } from '../../src/services/app-model/data-model.js';
import { modelReport } from '../../src/services/app/data-model-report.js';
import { modelGap, onlyRead } from '../../src/services/app/internal/data-model-owed.js';
import { undeclaredScopeNeeds, scanScopeNeeds } from '../../src/services/app/scope-needs.js';
import { mapFromModel, modelAppHandsOut, modelAppInvites, modelAppVisits } from '../../src/services/data-map/data-map-from-model.js';
import { checkMap } from '../../src/services/data-map/data-map-check.js';
import { toolsFromModel } from '../../src/services/app-model-tools/internal/tools.js';
import { parseAppScopes } from '../../src/services/subdomain/protected-resource.js';
import type { Storage } from '../../src/storage/interface.js';

const AT = '2026-12-28T12:00:00.000Z';
const model = (): AppModel => {
  const read = parseAppModel(SHELL_RECORDS);
  if (!read || 'error' in read) throw new Error(read ? read.error : 'no block');
  return read.model;
};
const noExtensions = { listExtensions: async () => [] } as unknown as Storage;

describe('the template shell-records', () => {
  it('is the first shell of the list, and is served whole', () => {
    expect(getAppTemplateIndex().filter((t) => t.id.startsWith('shell-')).map((t) => t.id)[0]).toBe('shell-records');
    expect(getAppTemplates().find((t) => t.id === 'shell-records')!.content).toBe(SHELL_RECORDS);
  });

  it('has a data model the node reads, which a publish finds in use and written through', async () => {
    expect(Object.keys(model().kinds)).toEqual(['task', 'question', 'rule', 'project']);
    expect(onlyRead(model())).toBe(false);
    expect(await modelGap(noExtensions, SHELL_RECORDS)).toBeNull();
    const report = modelReport(null, SHELL_RECORDS)!;
    expect(report.problems).toEqual([]);
    for (const kind of Object.values(report.kinds)) expect(kind.components).toBeGreaterThan(0);
  });

  it('asks for the rights it uses, and its data map has no finding', () => {
    expect(scanScopeNeeds([{ source: 'page', text: SHELL_RECORDS }], { publish: true }).map((n) => n.word)).toContain('organism:invite');
    expect(undeclaredScopeNeeds(SHELL_RECORDS).missing).toEqual([]);
    const map = mapFromModel(model(), AT, { invites: modelAppInvites(SHELL_RECORDS, model(), parseAppScopes(SHELL_RECORDS)), visits: modelAppVisits(SHELL_RECORDS, model()), handsOut: modelAppHandsOut(SHELL_RECORDS, model()) });
    expect(map.machinery).toEqual(['invites-people']);
    expect(map.held.at(-1)!.what).toBe(`${model().app}.__visits`);
    expect(map.leaves).toHaveLength(1);
    expect(checkMap(map, AT, parseAppScopes(SHELL_RECORDS)).findings).toEqual([]);
  });

  it('gives the person\'s AI the same steps the page has', () => {
    const names = toolsFromModel('tool-shed.html', modelBlock(SHELL_RECORDS)!, model()).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(['task_list', 'task_save', 'task_move', 'question_save', 'rule_list', 'rule_propose']));
    // A rule is a person's to change: an AI proposes it and never writes it.
    expect(names).not.toContain('rule_save');
  });

  it('lets no AI undo what a person approved or decided, and keeps the earlier decision', () => {
    const block = modelBlock(SHELL_RECORDS) as any;
    for (const kind of ['task', 'question']) {
      const { fields } = block.kinds[kind];
      const finished = Object.entries<any>(fields.state.options).filter(([, o]) => o.tone === 'quiet').map(([v]) => v);
      const back = fields.state.moves.filter((m: any) => [m.from].flat().some((f: string) => finished.includes(f)));
      expect(back.length).toBeGreaterThan(0);
      expect(back.map((m: any) => m.by)).toEqual(back.map(() => 'person'));
      for (const n of [fields.earlier.keeps].flat()) expect(fields).toHaveProperty(n);
      for (const n of Object.keys(fields.earlier.fields)) expect(fields).toHaveProperty(n);
    }
    const named = Object.values<any>(block.kinds).flatMap((k) => Object.values<any>(k.fields).flatMap((f) => (f.moves ?? []).filter((m: any) => m.for).map((m: any) => k.fields[m.for]?.type)));
    expect(named).toEqual(['person']);
  });

  it('empties no result or answer that no earlier line keeps', () => {
    const block = modelBlock(SHELL_RECORDS) as any;
    for (const { fields } of Object.values<any>(block.kinds)) for (const m of fields.state?.moves ?? []) {
      const lost = Object.entries<any>(m.set ?? {}).filter(([n, v]) => v === null && ['result', 'answer'].includes(n)).map(([n]) => n);
      expect(lost.filter((n) => ![fields.earlier?.keeps].flat().includes(n)), m.id).toEqual([]);
    }
    // The same answer on a later day is a new decision, so the first day is kept too.
    expect(block.kinds.question.fields.earlier.keeps).toEqual(['answer', 'decider', 'decided']);
  });

  it('says every text of the model in each language of the page', () => {
    const missing: string[] = [];
    const look = (v: unknown, at: string): void => {
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v)) {
        if (['label', 'plural', 'why'].includes(k) && !(x as { en?: string; fi?: string }).fi) missing.push(`${at}.${k}`);
        look(x, `${at}.${k}`);
      }
    };
    look(modelBlock(SHELL_RECORDS), 'model');
    expect(missing).toEqual([]);
  });
});
