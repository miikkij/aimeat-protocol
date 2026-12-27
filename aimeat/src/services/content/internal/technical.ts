/**
 * @file src/services/content/internal/technical.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `technical` stage of the content class pipeline: everything a file says about
 *   itself, read without any AI model (types.ts TechnicalFacts). It computes the content hash and
 *   the kind, runs the readers for that kind (extract-pdf, extract-image, extract-c2pa,
 *   extract-video, extract-text), looks up the node's own provenance record when the file names one,
 *   and builds the AI marks from what the file declares (provenance-read.ts).
 *
 *   ONE FAILING READER DOES NOT STOP THE OTHERS. Each reader runs inside its own try/catch; a reader
 *   that throws is recorded in `errors` under its name and the facts from the rest are still
 *   returned. The readers themselves also report partial failures in `errors`.
 *
 *   The picture and C2PA readers run under the node's media read limits (media-read-bounded.ts,
 *   content_class.media_read_seconds and media_read_memory_mb); past one, the reader's error names it.
 *
 *   TEXT. For a text file the bytes are decoded as UTF-8 and returned as `text` with
 *   `textFrom: 'file'`; for a PDF the text layer is returned with `textFrom: 'pdf-text-layer'`. The
 *   caller stores that text as its own file; only the counts go into the facts.
 * @structure readTechnicalFacts · extOf
 * @usage
 *   const { technical, text, textFrom } = await readTechnicalFacts({ config, storage },
 *     { bytes, mimeType, filename, aiProvenanceId, ffprobePath: config.ffprobePath });
 * @version-history
 *   v1.0.2 — 2026-12-23 — The facts are cut to a length per value and a size per item (meta-text.ts), and
 *     say so in `cut` (security review portion 41, F-f520882a6c).
 *   v1.0.1 — 2026-11-01 — readImageFacts and readC2pa get the node's media read limits
 *     (secaudit2026oct31w2 round 12).
 *   v1.0.0 — 2026-10-20 — Initial.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { contentKindOf } from './kind.js';
import { readPdfFacts } from './extract-pdf.js';
import { readImageFacts } from './extract-image.js';
import { readC2pa } from './extract-c2pa.js';
import { mediaReadLimits } from './media-read-bounded.js';
import { probeVideo } from './extract-video.js';
import { measureText } from './extract-text.js';
import { aiMarksOf } from '../../content-record/provenance-read.js';
import { boundTechnical } from './meta-text.js';
import type { AiMarks, TechnicalFacts, TextFacts } from '../../content-record/types.js';

/** The file name's extension, lower case, without the dot; '' when there is none. */
function extOf(filename: string): string {
  const dot = (filename || '').lastIndexOf('.');
  return dot >= 0 ? filename.slice(dot + 1).toLowerCase() : '';
}

const errText = (err: unknown): string => ((err as Error)?.message || String(err)).slice(0, 300);

/**
 * The technical facts of a file.
 * @param {{config: AimeatConfig, storage: Storage}} deps - The node's settings (docsign) and storage
 *   (only getAiProvenance is called).
 * @param {object} input - bytes, mimeType, filename; aiProvenanceId (the node's own record, when the
 *   file carries one); onlineSignatures (let PDF signature validation go online); ffprobePath.
 * @returns {Promise<{technical: TechnicalFacts, text: string|null, textFrom?: TextFacts['from']}>}
 */
export async function readTechnicalFacts(
  deps: { config: AimeatConfig; storage: Pick<Storage, 'getAiProvenance'> },
  input: {
    bytes: Buffer;
    mimeType: string;
    filename: string;
    aiProvenanceId?: string | null;
    onlineSignatures?: boolean;
    ffprobePath: string;
  },
): Promise<{ technical: TechnicalFacts; text: string | null; textFrom?: TextFacts['from'] }> {
  const { bytes, mimeType, filename } = input;
  const errors: Record<string, string> = {};
  const kind = contentKindOf(mimeType, filename);
  const technical: TechnicalFacts = {
    kind,
    mimeType,
    size: bytes.length,
    contentHash: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    ai: { verdict: 'unknown', sources: [], euAiAct: { marked: false, how: [], markMissing: false } },
  };
  let text: string | null = null;
  let textFrom: TextFacts['from'] | undefined;
  let digitalSourceType: string | undefined;
  let software: string | undefined;
  let c2pa: AiMarks['c2pa'] | null = null;
  let nodeRecord: { id: string; level?: string } | null = null;

  const addErrors = (from: Record<string, string>): void => { Object.assign(errors, from); };
  const mediaLimits = mediaReadLimits(deps.config);

  if (kind === 'pdf') {
    try {
      const got = await readPdfFacts(deps.config, bytes, { online: !!input.onlineSignatures });
      technical.pdf = got.facts;
      addErrors(got.errors);
      if (got.text) {
        text = got.text;
        textFrom = 'pdf-text-layer';
        technical.text = measureText(got.text, 'pdf-text-layer');
      }
    } catch (err) {
      errors.pdf = errText(err);
    }
  } else if (kind === 'image') {
    try {
      const got = await readImageFacts(bytes, mimeType, mediaLimits);
      technical.image = got.facts;
      digitalSourceType = got.digitalSourceType;
      software = got.software;
      addErrors(got.errors);
    } catch (err) {
      errors.image = errText(err);
    }
  } else if (kind === 'video') {
    try {
      technical.video = await probeVideo({ ffprobePath: input.ffprobePath }, bytes, extOf(filename) || 'bin');
    } catch (err) {
      errors.video = errText(err);
    }
  } else if (kind === 'text') {
    try {
      // TextDecoder drops a leading byte order mark by default (ignoreBOM: false).
      text = new TextDecoder('utf-8').decode(bytes);
      textFrom = 'file';
      technical.text = measureText(text, 'file');
    } catch (err) {
      errors.text = errText(err);
    }
  }

  if (kind === 'image' || kind === 'video') {
    try {
      c2pa = await readC2pa(bytes, mediaLimits);
    } catch (err) {
      errors.c2pa = errText(err);
    }
  }

  if (input.aiProvenanceId) {
    try {
      const row = await deps.storage.getAiProvenance(input.aiProvenanceId);
      if (row) nodeRecord = { id: row.id, level: row.record?.level };
      else errors.provenance = `no provenance record ${input.aiProvenanceId} on this node`;
    } catch (err) {
      errors.provenance = errText(err);
    }
  }

  technical.ai = aiMarksOf({ nodeRecord, digitalSourceType, c2pa, software });
  if (Object.keys(errors).length) technical.errors = errors;
  // Every reader's values pass one limit here: the file's maker chose them and their length.
  const result: { technical: TechnicalFacts; text: string | null; textFrom?: TextFacts['from'] } = { technical: boundTechnical(technical), text };
  if (textFrom) result.textFrom = textFrom;
  return result;
}
