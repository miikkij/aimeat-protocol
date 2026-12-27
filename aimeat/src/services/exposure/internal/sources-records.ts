/**
 * @file src/services/exposure/internal/sources-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The exposure sources whose content is a memory record or a stored file: memory
 *   records, files, knowledge packages, skills and data packages (plan doc-mvcn6c7e4e5q, V6.1).
 *
 *   ONE THING, ONE KIND. Several kinds are stored as memory records or files: a skill is a manifest
 *   record under `skills.`, a knowledge package a manifest under `packages/<id>/`, an exchange
 *   offering a public record under `exchange.offering.`, a data package files under `datapkg/`
 *   plus a catalogue manifest. Each of those is counted once, by the kind a person knows it as, and
 *   the memory and file sources leave it out, so the report says "a skill" and not "a skill and two
 *   memory records".
 *
 *   An agent's record is the person's own (CLAUDE.md, the owner sees what their agents hold), so the
 *   memory and file sources read the GHII, every agent's GAII and every ecosystem app's GEAI.
 *
 *   Each record and file item carries its content address (`content`), and the report passes it
 *   through the caller's classification reader before it lists the item (exposure-report.ts). The
 *   reads here load metadata only, except one knowledge manifest per exposed package, for its name.
 * @structure memorySource · fileSource · knowledgeSource · skillSource · dataPackageContent · datapackageSource
 * @usage import { memorySource } from './sources-records.js';
 * @version-history
 *   v1.4.0 — 2026-12-14 — A data package item carries its content address (its catalogue manifest,
 *     dataPackageContent), so a package the caller's classification reader hides is counted and not
 *     listed; it carried none and was listed to every reader (F-f40e21b1e8).
 *   v1.3.0 — 2026-11-01 — Each item carries `close` (a row another identity stored `title_parts`): the
 *     code and identifiers a page says the instruction and the title with in its language (WP9c).
 *   v1.2.0 — 2026-11-01 — A data package item carries its freshness (plan doc-mvwxcas3dom3, D6.1).
 *   v1.1.0 — 2026-11-01 — datapackageSource lists each package at its own audience (members as
 *     signed-in, organism:<id> as organism) and leaves out a private, a withdrawn and a never-published
 *     one; it listed every package as public. how_to_close names the withdrawal (DELETE
 *     /v1/datapackages/{owner}/{name}, aimeat_datapackage_withdraw) instead of deleting files by hand
 *     (plan doc-mvwxcas3dom3, D0.2).
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V6.1).
 */
import type { MemoryMetaRow } from '../../../storage/repositories/memory.repository.js';
import { listPackages as listDataPackages } from '../../datapackage/store.js';
import { packageFreshness } from '../../datapackage/freshness-read.js';
import { MANIFEST_KEY_RE } from '../../skill/refs.js';
import { memoryTarget, fileTarget } from '../../classification/labels.js';
import { catalogueKeyRoot } from '../../../utils/package-catalogue-key.js';
import type { ContentLabelTarget } from '../../../storage/types/content-labels.js';
import {
  type ExposureFound, type ExposureSource, type ExposureClose,
  levelOfVisibility, ownerIdentities, ownerMemoryMeta, closeAs,
} from '../../classification/exposure-types.js';

/** Memory keys another source counts, by the kind a person knows them as. */
const COUNTED_ELSEWHERE_PREFIXES = ['skills.', 'exchange.offering.', 'exchange.need.'];
/** Memory tags another source counts (the knowledge source). */
const KNOWLEDGE_TAGS = ['knowledge-package', 'knowledge-entry'];
/** File keys another source counts (the data package source). */
const DATAPACKAGE_FILE_PREFIX = 'datapkg/';

const KNOWLEDGE_MANIFEST_RE = /^packages\/([^/]+)\/manifest$/;
const KNOWLEDGE_ENTRY_RE = /^packages\/([^/]+)\/(.+)$/;

const enc = encodeURIComponent;
/** A storage key as a path: each segment encoded, the slashes kept. */
const keyPath = (key: string): string => key.split('/').map(enc).join('/');

/** Who holds a row, in words, when it is not the person's own identity. */
function heldBy(ownerGhii: string, holder: string): string {
  if (holder === ownerGhii) return '';
  const hash = holder.indexOf('#');
  return ` (stored by ${hash > 0 ? holder.slice(0, hash) : holder})`;
}

/** The title's parts when another identity holds the row: the key and who stored it. */
function storedByParts(ownerGhii: string, holder: string, key: string): { title_parts?: ExposureClose } {
  if (holder === ownerGhii) return {};
  const hash = holder.indexOf('#');
  return { title_parts: closeAs('stored-by', { name: key, holder: hash > 0 ? holder.slice(0, hash) : holder }) };
}

const isKnowledgeRow = (r: MemoryMetaRow): boolean => r.tags.some(t => KNOWLEDGE_TAGS.includes(t));

export const memorySource: ExposureSource = {
  kind: 'memory',
  async list(ctx, ownerName, ownerGhii) {
    const rows = await ownerMemoryMeta(ctx, ownerName, ownerGhii);
    const out: ExposureFound[] = [];
    for (const r of rows) {
      if (COUNTED_ELSEWHERE_PREFIXES.some(p => r.key.startsWith(p)) || isKnowledgeRow(r)) continue;
      const lv = levelOfVisibility(r.visibility);
      if (!lv) continue;
      out.push({
        kind: 'memory', content: memoryTarget(r.ownerGaii, r.key),
        id: r.ownerGaii === ownerGhii ? r.key : `${r.ownerGaii}:${r.key}`,
        title: `${r.key}${heldBy(ownerGhii, r.ownerGaii)}`, ...storedByParts(ownerGhii, r.ownerGaii, r.key),
        ...lv,
        ...(lv.level === 'public' ? { url: `${ctx.base}/v1/memory/${enc(r.ownerGaii)}/${enc(r.key)}` } : {}),
        how_to_close: `Make it private with aimeat_memory_write and visibility "private" (PATCH /v1/memory/${enc(r.key)} with {"patch":{},"visibility":"private"}), or remove it with aimeat_memory_delete (DELETE /v1/memory/${enc(r.key)}).`,
        close: closeAs('memory', {
          tool: 'aimeat_memory_write', route: `PATCH /v1/memory/${enc(r.key)} {"patch":{},"visibility":"private"}`,
          remove: 'aimeat_memory_delete', removeRoute: `DELETE /v1/memory/${enc(r.key)}`,
        }),
      });
    }
    return out;
  },
};

export const fileSource: ExposureSource = {
  kind: 'file',
  async list(ctx, ownerName, ownerGhii) {
    const ids = await ownerIdentities(ctx, ownerName, ownerGhii);
    const byOwner = await ctx.storage.listStorageFilesForOwners(ids.all);
    const out: ExposureFound[] = [];
    for (const [holder, files] of Object.entries(byOwner)) {
      for (const f of files) {
        if (f.key.startsWith(DATAPACKAGE_FILE_PREFIX)) continue;
        const lv = levelOfVisibility(f.visibility);
        if (!lv) continue;
        out.push({
          kind: 'file', content: fileTarget(holder, f.key, f.workspaceRef),
          id: holder === ownerGhii ? f.key : `${holder}:${f.key}`,
          title: `${f.key}${heldBy(ownerGhii, holder)}`, ...storedByParts(ownerGhii, holder, f.key),
          ...lv,
          ...(lv.level === 'public' ? { url: `${ctx.base}/v1/pub/${enc(holder)}/${keyPath(f.key)}` } : {}),
          how_to_close: `Make it private with PATCH /v1/storage/${keyPath(f.key)}/visibility and {"visibility":"private"}, or remove it with aimeat_storage_delete (DELETE /v1/storage/${keyPath(f.key)}).`,
          close: closeAs('file', {
            route: `PATCH /v1/storage/${keyPath(f.key)}/visibility {"visibility":"private"}`,
            remove: 'aimeat_storage_delete', removeRoute: `DELETE /v1/storage/${keyPath(f.key)}`,
          }),
        });
      }
    }
    return out;
  },
};

/** The knowledge-package ids that are a data package's catalogue entry: the data package source counts those. */
function dataPackageCatalogueIds(rows: MemoryMetaRow[]): Set<string> {
  const ids = new Set<string>();
  for (const r of rows) {
    const m = KNOWLEDGE_MANIFEST_RE.exec(r.key);
    if (m && r.tags.includes('data-package')) ids.add(m[1]);
  }
  return ids;
}

export const knowledgeSource: ExposureSource = {
  kind: 'knowledge',
  async list(ctx, ownerName, ownerGhii) {
    const rows = (await ownerMemoryMeta(ctx, ownerName, ownerGhii)).filter(isKnowledgeRow);
    const fromDataPackages = dataPackageCatalogueIds(rows);
    const out: ExposureFound[] = [];
    for (const r of rows) {
      const lv = levelOfVisibility(r.visibility);
      if (!lv) continue;
      const manifest = KNOWLEDGE_MANIFEST_RE.exec(r.key);
      const entry = manifest ? null : KNOWLEDGE_ENTRY_RE.exec(r.key);
      const pkgId = manifest?.[1] ?? entry?.[1];
      if (pkgId && fromDataPackages.has(pkgId)) continue;
      const content = memoryTarget(r.ownerGaii, r.key);
      if (manifest && r.tags.includes('knowledge-package')) {
        // The package's name is in the manifest's value; the meta row carries none. The item passes
        // the caller's classification reader in the report before the name is shown.
        const value = (await ctx.storage.getMemory(r.ownerGaii, r.key))?.value as { name?: unknown } | undefined;
        out.push({
          kind: 'knowledge', content, id: manifest[1],
          title: typeof value?.name === 'string' && value.name ? value.name : manifest[1],
          ...lv,
          ...(lv.level === 'public' ? { url: `${ctx.base}/v1/knowledge/${enc(manifest[1])}` } : {}),
          how_to_close: `Take the package out of the catalogue with PATCH /v1/knowledge/${enc(manifest[1])}/sharing and {"catalog_listed":false}; aimeat_memory_delete on ${r.key} removes it.`,
          close: closeAs('knowledge-package', { route: `PATCH /v1/knowledge/${enc(manifest[1])}/sharing {"catalog_listed":false}`, remove: 'aimeat_memory_delete', key: r.key }),
        });
        continue;
      }
      out.push({
        kind: 'knowledge', content, id: r.key, title: r.key, ...lv,
        how_to_close: entry
          ? `Make the entry private with PATCH /v1/knowledge/${enc(entry[1])}/entries/${enc(r.key)}/visibility and {"visibility":"private"}, or with aimeat_memory_write and visibility "private".`
          : 'Make the entry private with aimeat_memory_write and visibility "private", or remove it with aimeat_memory_delete.',
        close: entry
          ? closeAs('knowledge-entry', { route: `PATCH /v1/knowledge/${enc(entry[1])}/entries/${enc(r.key)}/visibility {"visibility":"private"}`, tool: 'aimeat_memory_write' })
          : closeAs('knowledge-record', { tool: 'aimeat_memory_write', remove: 'aimeat_memory_delete' }),
      });
    }
    return out;
  },
};

export const skillSource: ExposureSource = {
  kind: 'skill',
  async list(ctx, ownerName, ownerGhii) {
    // A person's own skills are the user-scope registry, kept under their GHII (services/skill/refs.ts).
    const rows = (await ownerMemoryMeta(ctx, ownerName, ownerGhii)).filter(r => r.ownerGaii === ownerGhii);
    const out: ExposureFound[] = [];
    for (const r of rows) {
      const m = MANIFEST_KEY_RE.exec(r.key);
      if (!m) continue;
      const lv = levelOfVisibility(r.visibility);
      if (!lv) continue;
      out.push({
        kind: 'skill', content: memoryTarget(r.ownerGaii, r.key), id: m[1], title: m[1], ...lv,
        url: `${ctx.base}/v1/skills/${enc(m[1])}?scope=user&owner=${enc(ownerName)}`,
        how_to_close: `Make it yours alone with aimeat_skill_update and visibility "owner" (PATCH /v1/skills/${enc(m[1])} with {"visibility":"owner"}).`,
        close: closeAs('skill', { tool: 'aimeat_skill_update', route: `PATCH /v1/skills/${enc(m[1])} {"visibility":"owner"}` }),
      });
    }
    return out;
  },
};

/**
 * A data package's classification address: its catalogue manifest `packages/{id}/manifest`, which the
 * library, the catalogue and the DCAT listings pass through the reader (datapackage/visible.ts,
 * catalogue-facts.ts). The named share source names a shared package by the same address.
 */
export function dataPackageContent(ownerGhii: string, packageIdValue: string): ContentLabelTarget {
  return memoryTarget(ownerGhii, `${catalogueKeyRoot(packageIdValue)}/manifest`);
}

export const datapackageSource: ExposureSource = {
  kind: 'datapackage',
  async list(ctx, ownerName, ownerGhii) {
    // Each package at its own audience, kept on its pointer (services/datapackage-record/audience.ts): public,
    // members as signed-in, organism:<id> as organism. A private package is exposed to nobody, and a
    // withdrawn one, or one with only a failed run, has no version anyone reads.
    const pointers = await listDataPackages({ storage: ctx.storage, config: ctx.config }, ownerGhii);
    const out: ExposureFound[] = [];
    for (const p of pointers) {
      if (!p.contentHash || p.status === 'withdrawn') continue;
      const lv = levelOfVisibility(p.visibility ?? 'public');
      if (!lv) continue;
      const path = `/v1/datapackages/${enc(ownerName)}/${enc(p.name)}`;
      // Against its producer's promise (services/datapackage-record/freshness.ts, plan D6.1).
      const fresh = await packageFreshness({ storage: ctx.storage, config: ctx.config }, ownerGhii, p.name, { pointer: p, now: new Date(ctx.nowMs) });
      out.push({
        // The package's catalogue entry: the address the library and catalogue listings ask the
        // reader about (datapackage/visible.ts), so a package hidden from this reader is not named here.
        kind: 'datapackage', content: dataPackageContent(ownerGhii, p.packageId), id: p.packageId, title: p.name, ...lv,
        ...(lv.level === 'public' ? { url: p.descriptorUrl } : {}),
        how_to_close: `Withdraw it with aimeat_datapackage_withdraw and ref "${p.packageId}" (DELETE ${path}): every read answers 410 and it leaves the catalogue; add ?purge=true to delete its files too. To narrow who reads it instead, publish it again with visibility "private".`,
        close: closeAs('datapackage', { tool: 'aimeat_datapackage_withdraw', ref: p.packageId, route: `DELETE ${path}` }),
        ...(fresh ? { freshness: fresh.state } : {}),
      });
    }
    return out;
  },
};
