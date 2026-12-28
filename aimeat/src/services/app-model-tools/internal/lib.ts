/**
 * @file src/services/app-model-tools/internal/lib.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The served data library's collections (sdk-libs/data/model-node.js), loaded by the node
 *   itself from the static tree. An app tool of a data model therefore reads, checks and stores a record
 *   with the code the app's own page runs, and no second implementation of the model exists.
 * @structure ModelCollection · ModelCalls · modelLib()
 * @usage const { nodeModel } = await modelLib(); const model = nodeModel(block, calls, null);
 * @version-history
 *   2026-12-28 — `step` of a kind, and `by` and `required` of its moves.
 *   2026-12-28 — `actor` beside `me`.
 *   2026-12-26 — A built node finds the static tree: it was looked for one folder too deep, so every tool
 *     of a data model answered 502 there.
 *   v1.1.0 — 2026-12-26 — The place of a kind, with its workspaces.
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveAssetDir } from '../../../server-bootstrap/asset-dirs.js';
import { logger } from '../../../utils/logger.js';

export type ModelRecord = Record<string, unknown> & { id: string };

/** One field as the library reads it from the block. */
export interface LibField {
  type: string;
  label: string;
  required: boolean;
  readonly: boolean;
  options?: Array<{ value: string | number; label: string }>;
  languages?: string[];
  fields?: Record<string, LibField>;
  to?: string;
}

/** One step of a choice. */
export interface LibMove {
  id: string;
  label: string;
  field: string;
  from: string[] | null;
  to: string;
  ask?: Array<string | { name: string; required?: boolean }>;
  set?: Record<string, unknown>;
  by?: 'person';
}

/** Who writes: named on the record of a kind that declares `writers`. */
export interface ModelBy { by: 'person' | 'agent' | 'ai'; who: string }

/** What the node uses of a collection (sdk-libs/data/model.js). */
export interface ModelCollection {
  readonly name: string;
  readonly state: 'idle' | 'loading' | 'ready' | 'failed' | 'signedOut' | 'unset';
  readonly error: unknown;
  readonly fields: Record<string, LibField>;
  readonly title: string;
  readonly proposals: ModelCollection;
  /** The place a kind lives in beside the app's main workspace; null for every other kind. */
  readonly place: { name: string; many: boolean; state: string } | null;
  readonly workspaces: Array<{ orgId: string; wsId: string; name: string }>;
  load(): Promise<ModelCollection>;
  items(opts?: { where?: unknown; sort?: string }): ModelRecord[];
  get(id: string): ModelRecord | null;
  text(rec: ModelRecord, field: string): string;
  moves(rec?: ModelRecord): LibMove[];
  save(rec: Record<string, unknown>, by?: ModelBy): Promise<ModelRecord>;
  step(id: string, rec: ModelRecord, values?: Record<string, unknown>, by?: ModelBy): Promise<ModelRecord>;
  propose(recs: Array<Record<string, unknown>>, by?: ModelBy): Promise<ModelRecord[]>;
  removeUnused(id: string): Promise<ModelRecord | null>;
  owns(rec: ModelRecord): boolean;
}

/** The calls of AIMEAT.data, AIMEAT.organism and AIMEAT.rows the stores make (calls.ts answers them). */
export interface ModelCalls {
  data: { me: string; actor?: string } & Record<string, unknown>;
  organism: Record<string, unknown>;
  rows: Record<string, unknown>;
}

export interface ModelLib {
  /** `dropped` collects the pictures a record held and holds no more. */
  nodeModel(
    block: Record<string, unknown>, calls: ModelCalls, at: { orgId: string; wsId: string } | null, dropped?: Set<string>,
  ): Record<string, ModelCollection>;
}

// process-local: the library's code, loaded once per process from a file shipped with the node; every process loads the same.
let lib: Promise<ModelLib> | null = null;

/** The library, loaded once (src/static in a checkout, dist/static in a package). */
export function modelLib(): Promise<ModelLib> {
  lib ??= (async () => {
    // The candidates are counted from a folder one level under src/, and this one lies a level deeper.
    const dir = resolveAssetDir('static', join(dirname(fileURLToPath(import.meta.url)), '..', '..'), process.cwd());
    if (!dir) throw new Error('The static tree is not on this node, so the data library cannot be loaded.');
    return await import(pathToFileURL(join(dir, 'sdk-libs', 'data', 'model-node.js')).href) as ModelLib;
  })();
  // A failed load is tried again on the next call; the call that met the failure gets it.
  lib.catch((err: unknown) => { lib = null; logger.error('app-model-tools: the data library did not load', { error: String(err) }); });
  return lib;
}
