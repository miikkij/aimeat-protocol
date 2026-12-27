/**
 * @file src/services/connections/outside-content.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one function that gives text read from a connected account its content risk marks.
 *   A mail, the replies to a post, a library's file names and a drive file are all words that somebody
 *   else wrote, read live and stored nowhere, so no intake point marked them. Every REST route and MCP
 *   tool that answers such a read builds its answer here, and an AI reader gets the same two fields on
 *   each of them.
 *
 *   The account holder in person gets the answer with no field added, as on every read
 *   (services/content/risk-read.ts).
 * @structure OutsideContent · withOutsideRisk(deps, reader, read, answer)
 * @usage res.json(success(node, await withOutsideRisk(deps, who, { ref: `${id}:messages`, content: out.data }, { data: out.data })));
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: the read route, the mail tools and the drive text built the fields
 *     themselves, and the replies and the library listing had none (security review portion 54).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { riskForRead, type RiskReader } from '../content/risk-read.js';
import { contentRiskTextOf } from '../content/risk-intake.js';
import type { ContentRisk } from '../content-risk/risk-types.js';

export interface OutsideContent {
  /** What was read, as the marks name it: the connection or the published item, and the resource. */
  ref: string;
  /** The outside words: a string, or the provider's answer, of which every string value is read. */
  content: unknown;
}

/** `answer` with the risk marks of the outside words in it: the warning first, so it is read first. */
export async function withOutsideRisk<T extends object>(
  deps: { storage: Storage; config: AimeatConfig }, reader: RiskReader, read: OutsideContent, answer: T,
): Promise<T & { content_risk_warning?: string; content_risk?: ContentRisk }> {
  const [risk] = (await riskForRead(deps, reader, [{
    subject: { kind: 'external', owner: reader.ownerGhii, ref: read.ref },
    text: contentRiskTextOf(read.content),
  }])).items;
  return {
    ...(risk?.warning ? { content_risk_warning: risk.warning } : {}),
    ...answer,
    ...(risk ? { content_risk: risk } : {}),
  };
}
