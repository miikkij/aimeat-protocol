/**
 * @file src/services/knowledge-record/manifest-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored knowledge package manifest, read field by field. The write check
 *   (manifest-write.ts) holds a new manifest to its schema; a manifest stored before it, or by an older
 *   node, can be of another form, and one such package ended the operator's list of every package.
 * @structure ManifestCard · manifestCard(value) · manifestLines(manifest)
 * @usage
 *   const card = manifestCard(record.value);
 *   for (const line of manifestLines(manifest)) await read(line.key);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V1-10 and V1-14).
 */
import type { KnowledgeEntryDescriptor } from '../../storage/interface.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { cutText, dateValue, objectValue, textList } from '../../utils/stored-value.js';

/** The most tags of one package a list shows; a new manifest takes 30, and an older one had no limit. */
const TAGS_SHOWN = 200;

/** What a list shows of a package. A field that is absent, or of another type, is undefined. */
export interface ManifestCard {
  name?: string;
  author?: string;
  content_type?: string;
  maturity?: string;
  tags: string[];
  entries: number;
  created?: string;
}

/** The lines of a manifest that name an entry, as they are stored; a value that is no list has none. */
export function manifestLines(manifest: unknown): KnowledgeEntryDescriptor[] {
  const lines = objectValue(manifest)?.entries;
  return Array.isArray(lines) ? lines.filter(l => typeof objectValue(l)?.key === 'string') as KnowledgeEntryDescriptor[] : [];
}

/** The fields a list of packages shows and searches. */
export function manifestCard(value: unknown): ManifestCard {
  const v = objectValue(value) ?? {};
  return {
    name: cutText(v.name, INPUT_LIMITS.title),
    author: cutText(v.author, INPUT_LIMITS.id),
    content_type: cutText(v.content_type, INPUT_LIMITS.name),
    maturity: cutText(v.maturity, INPUT_LIMITS.name),
    tags: textList(v.tags, TAGS_SHOWN, INPUT_LIMITS.name) ?? [],
    entries: manifestLines(v).length,
    created: dateValue(v.created),
  };
}
