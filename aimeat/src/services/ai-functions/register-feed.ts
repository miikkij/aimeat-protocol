/**
 * @file src/services/ai-functions/register-feed.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every AI function of the node as the compliance registers read it (spec
 *   doc-mxjp18xajruw section 18): what it is for, its AI Act purpose and the Annex III area the purpose
 *   names, the places its data may go and the places its runs went, the places outside the EEA (the
 *   transfers a transfer impact assessment reads), and its findings. The AI Act register draft takes one
 *   entry per function from this (compliance/draft.ts), and the records of processing list it beside the
 *   apps (compliance-report/internal/processing.ts).
 *
 *   Read for the operator, so it reads every owner's functions; it names no caller of any run.
 * @structure FunctionRegisterRow · functionRegisterRows(storage)
 * @version-history
 *   v1.0.1 — 2026-12-22 — The findings ask the same facts as the function's card (trace.ts findingFacts), so a
 *     function a workflow calls every day is not listed as ageing (security review portion 33, C5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 4).
 */
import type { Storage } from '../../storage/interface.js';
import { localAccountOf } from '../../utils/gaii.js';
import { loadFunctionForRow } from '../ai-functions-record/store.js';
import { withDefaults } from '../ai-functions-record/definition.js';
import { functionFindings, highRiskArea, regionAllowed, type FunctionFinding } from '../ai-functions-record/compliance.js';
import { findingFacts, readRuns } from './internal/trace.js';

export interface FunctionRegisterRow {
  id: string;
  ownerGhii: string;
  title: string;
  what?: string;
  usedFor?: string;
  purpose?: string;
  /** The Annex III area the purpose names, read by rule; the author's own statement is `highRisk`. */
  annex3?: string;
  highRisk: boolean;
  personalData: string[];
  regions: string[];
  /** The places its runs of the last 30 days went. */
  places: string[];
  /** The places outside the EEA its runs went: transfers. */
  transfers: string[];
  models: string[];
  findings: FunctionFinding[];
}

const PAGE = 200;
const MAX_ROWS = 5000;

/** Every AI function's register row, read for the operator. */
export async function functionRegisterRows(storage: Storage): Promise<FunctionRegisterRow[]> {
  const out: FunctionRegisterRow[] = [];
  for (let page = 1; out.length < MAX_ROWS; page++) {
    const { capabilities } = await storage.listCapabilities({ sourceType: 'ai-function', page, perPage: PAGE });
    for (const cap of capabilities) {
      const rec = await loadFunctionForRow(storage, cap);
      const cur = rec?.versions.find(v => v.version === rec.current)?.def;
      if (!rec || !cur) continue;
      const def = withDefaults(cur);
      const runs = await readRuns(storage, rec.ownerGhii, rec.name);
      const facts = findingFacts(def, cap, rec, runs);
      const { places } = facts;
      const regions = def.dataMap?.regions.length ? def.dataMap.regions : (def.floor?.countries ?? []);
      const annex3 = def.aiAct ? highRiskArea(def.aiAct.purpose) : null;
      out.push({
        id: cap.id, ownerGhii: rec.ownerGhii, title: def.title,
        ...(def.dataMap ? { what: def.dataMap.what, usedFor: def.dataMap.usedFor } : {}),
        ...(def.aiAct ? { purpose: def.aiAct.purpose } : {}),
        ...(annex3 ? { annex3 } : {}),
        highRisk: def.aiAct?.highRisk === true || !!annex3,
        personalData: def.dataMap?.personalData ?? def.floor?.personalData ?? [],
        regions,
        places: places.map(p => p.place),
        transfers: places.map(p => p.place).filter(p => p !== 'unknown' && regionAllowed(p, ['EEA']) === false),
        models: [...new Set(runs.map(r => r.model).filter((m): m is string => !!m))].slice(0, 20),
        findings: functionFindings(def, facts),
      });
      if (out.length >= MAX_ROWS) break;
    }
    if (capabilities.length < PAGE) break;
  }
  return out;
}

/** The owner's name of a row, for a register entry's owner line. */
export const ownerNameOf = (row: FunctionRegisterRow): string => localAccountOf(row.ownerGhii) ?? row.ownerGhii;
