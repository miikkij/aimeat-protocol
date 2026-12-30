/**
 * @file src/services/cortex-record/library.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A library the operator adds to the running node: a third-party browser library
 *   (a chart library, a game engine, a WebAssembly build) installed as a cortex pack, with its
 *   files, its licence and its AI guide, and listed on the node's own shelf of the Libraries page.
 *   Before this such a library reached apps only as a file vendored into the repository, with a
 *   licence entry, a registry entry and a new node version for each one.
 *
 *   IT IS A CORTEX PACK, NOT A SECOND STORE. Install, update, kept versions, the pinned address,
 *   the usage count, packages and the MCP tools are the cortex mechanism's own. This file adds what
 *   a third-party library needs on top of it:
 *
 *   THE NODE'S SHELF. A manifest that says `spec.shelf: node` asks for the node's own shelf: the
 *   pack index lists it with scope `node` and `added: true`, and its files load on a node that shows
 *   its content to signed-in accounts only, as the libraries the node ships do. Only an operator may
 *   ask (shelfRefusal), and the answer is read again on every use: the shelf holds while the account
 *   that installed the cortex is an operator of this node (isNodeShelfLibrary). A manifest stored
 *   before this field existed, or by an account that later lost the role, is an ordinary cortex.
 *
 *   THE LICENCE. `spec.license`, `spec.copyright` (the holder) and `spec.source` (where the files
 *   came from) are what the operator says about the library. Serving a file to a browser is
 *   distribution, and what the operator adds is theirs to answer for: a library without a licence or
 *   a holder is `licence_status: "unknown"`, which the index and the pages show.
 *
 *   FILES. A lib component marked `asset: true` is a file the library needs beside its entry script
 *   (a stylesheet, a worker, a WebAssembly module): it declares no exports. A file is served with the
 *   content type of its extension (LIBRARY_FILE_TYPES). A `.wasm` file is binary: it is base64 in
 *   `libs` and in the store, and its bytes are what the address serves.
 *
 *   THE SIZE. One file of a cortex is at most cortex.max_lib_size_kb. A library on the node's shelf
 *   is bounded by the node's file size setting (quota.storage_max_file_size_mb) when that is larger,
 *   as a font the operator adds is.
 * @structure LIBRARY_FILE_TYPES · libFileType · libFileSizeKb · binaryRefusal · libraryFactsOf ·
 *   shelfAsked · shelfRefusal · libFileLimitKb · libraryZipLimitBytes · isNodeShelfLibrary ·
 *   nodeShelfNames · mainLibOf · libraryFilesOf
 * @usage
 *   const limitKb = libFileLimitKb(config, caller.isOperator && shelfAsked(manifest) === 'node');
 *   if (await isNodeShelfLibrary(storage, record)) { ... }
 * @version-history
 *   2026-12-30 — The manifest is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   v1.0.0 — 2026-12-19 — Initial (wish-kirjastojen-hallinta-operaattorin-valikosta).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, CortexExtensionRecord, CortexLibComponent } from '../../storage/interface.js';
import { isOperatorAccount } from '../../utils/operator-account.js';
import { logger } from '../../utils/logger.js';
import { readYaml } from '../../utils/read-yaml.js';

/** How one file of a library is served, by its extension. */
export interface LibFileType { contentType: string; binary: boolean }

export const LIBRARY_FILE_TYPES: Record<string, LibFileType> = {
  js: { contentType: 'application/javascript; charset=utf-8', binary: false },
  mjs: { contentType: 'application/javascript; charset=utf-8', binary: false },
  css: { contentType: 'text/css; charset=utf-8', binary: false },
  json: { contentType: 'application/json; charset=utf-8', binary: false },
  wasm: { contentType: 'application/wasm', binary: true },
};

/** What a file with no listed extension is served as: a script, as every lib file was before. */
const SCRIPT: LibFileType = LIBRARY_FILE_TYPES.js;

/** The extension of a file name, lower case, or '' when it has none. */
const extensionOf = (filename: string): string => {
  const dot = filename.lastIndexOf('.');
  return dot < 0 ? '' : filename.slice(dot + 1).toLowerCase();
};

/** The listed type of a file, or null when its extension is not one a library file may have. */
export function listedFileType(filename: string): LibFileType | null {
  return LIBRARY_FILE_TYPES[extensionOf(filename)] ?? null;
}

/** How a stored file is served: its listed type, else a script. */
export function libFileType(filename: string): LibFileType {
  return listedFileType(filename) ?? SCRIPT;
}

/** The size of one file in kB as the limit counts it: the bytes it serves, not their base64 text. */
export function libFileSizeKb(filename: string, content: string): number {
  if (!libFileType(filename).binary) return Buffer.byteLength(content, 'utf8') / 1024;
  const padding = content.endsWith('==') ? 2 : content.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor(content.length * 3 / 4) - padding) / 1024;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Why a binary file's text is not base64, or null. A text file is never refused here. */
export function binaryRefusal(filename: string, content: string): string | null {
  if (!libFileType(filename).binary) return null;
  if (content.length === 0 || content.length % 4 !== 0 || !BASE64.test(content)) {
    return `libs["${filename}"] is a binary file and must be base64 text (standard alphabet, padded). `
      + 'A ZIP upload takes the file as it is.';
  }
  return null;
}

/** The bytes a stored file serves. */
export function libFileBody(filename: string, content: string): string | Buffer {
  return libFileType(filename).binary ? Buffer.from(content, 'base64') : content;
}

/** What a manifest says about the library it describes. */
export interface LibraryFacts {
  /** 'node' when the manifest asks for the node's own shelf. */
  shelf: 'node' | null;
  licence: string | null;
  /** The copyright holder. */
  copyright: string | null;
  /** Where the files came from. */
  source: string | null;
}

const NO_FACTS: LibraryFacts = { shelf: null, licence: null, copyright: null, source: null };

const text = (v: unknown, max: number): string | null =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null;

const httpUrl = (v: unknown): string | null => {
  const s = text(v, 2048);
  if (!s) return null;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:' ? s : null;
  } catch (err) {
    logger.debug('Library source is not an address', { error: String(err) });
    return null;
  }
};

/** The `spec` block of a manifest text, or null when the text is not a manifest. */
function specOf(manifest: string): Record<string, unknown> | null {
  try {
    const doc = readYaml(manifest) as { spec?: unknown } | null;
    const spec = doc && typeof doc === 'object' ? doc.spec : null;
    return spec && typeof spec === 'object' && !Array.isArray(spec) ? spec as Record<string, unknown> : null;
  } catch (err) {
    // A text that does not parse is refused by the install with its own error; here it has no facts.
    logger.debug('Library facts: manifest does not parse', { error: String(err) });
    return null;
  }
}

/** The words one of which a manifest holds when it states any library fact. */
const FACT_WORDS = /\b(?:shelf|license|copyright|source)\b/;

/** The library facts of a manifest text. A text that names none of the fields is not parsed. */
export function libraryFactsOfManifest(manifest: string): LibraryFacts {
  if (!FACT_WORDS.test(manifest)) return NO_FACTS;
  const spec = specOf(manifest);
  if (!spec) return NO_FACTS;
  return {
    shelf: spec.shelf === 'node' ? 'node' : null,
    licence: text(spec.license, 200),
    copyright: text(spec.copyright, 300),
    source: httpUrl(spec.source),
  };
}

/** The library facts of an installed cortex, read from the manifest it was installed with. */
export function libraryFactsOf(record: Pick<CortexExtensionRecord, 'name' | 'version' | 'manifest'>): LibraryFacts {
  return libraryFactsOfManifest(record.manifest ?? '');
}

/** 'declared' when the library names a licence and a holder, else 'unknown'. */
export function licenceStatusOf(facts: LibraryFacts): 'declared' | 'unknown' {
  return facts.licence && facts.copyright ? 'declared' : 'unknown';
}

/** The shelf a manifest text asks for. */
export function shelfAsked(manifest: string): 'node' | null {
  return libraryFactsOfManifest(manifest).shelf;
}

/**
 * Why a manifest's library fields are refused, or null. `spec.shelf` takes one value and only from
 * an operator; `spec.copyright` and `spec.source` are text and an http(s) address.
 */
export function shelfRefusal(manifest: string, isOperator: boolean): { status: 400 | 403; code: string; message: string } | null {
  const spec = specOf(manifest);
  if (!spec) return null;
  if (spec.shelf !== undefined && spec.shelf !== null && spec.shelf !== 'node') {
    return { status: 400, code: 'INVALID_MANIFEST', message: 'spec.shelf takes one value, "node": the node\'s own shelf of libraries. Leave it out for a cortex of your own.' };
  }
  if (spec.copyright !== undefined && spec.copyright !== null && typeof spec.copyright !== 'string') {
    return { status: 400, code: 'INVALID_MANIFEST', message: 'spec.copyright must be a string: the copyright holder of the library.' };
  }
  if (spec.source !== undefined && spec.source !== null && httpUrl(spec.source) === null) {
    return { status: 400, code: 'INVALID_MANIFEST', message: 'spec.source must be an http(s) address: where the library\'s files came from.' };
  }
  if (spec.shelf === 'node' && !isOperator) {
    return { status: 403, code: 'FORBIDDEN', message: 'spec.shelf: node puts a library on the node\'s own shelf, which only the node\'s operator may do. Leave the field out to install it as a cortex of your own.' };
  }
  return null;
}

/** The largest one file may be, in kB: the cortex setting, or for the node's shelf the node's file size when larger. */
export function libFileLimitKb(config: Pick<AimeatConfig, 'cortexMaxLibSizeKb' | 'storageMaxFileSizeMb'>, nodeShelf: boolean): number {
  const own = config.cortexMaxLibSizeKb;
  return nodeShelf ? Math.max(own, config.storageMaxFileSizeMb * 1024) : own;
}

/** How many files of the largest size an operator's library ZIP may hold. */
const OPERATOR_ZIP_FILES = 3;

/** The largest ZIP an operator's upload address takes, in bytes, when that is more than `usual`. */
export function libraryZipLimitBytes(config: Pick<AimeatConfig, 'cortexMaxLibSizeKb' | 'storageMaxFileSizeMb'>, usual: number): number {
  return Math.max(usual, libFileLimitKb(config, true) * 1024 * OPERATOR_ZIP_FILES);
}

/**
 * Is this installed cortex a library on the node's own shelf? The manifest asks, and the account
 * that installed it is an operator of this node now. Reads that account once.
 */
export async function isNodeShelfLibrary(
  storage: Pick<Storage, 'getOwner'>,
  record: Pick<CortexExtensionRecord, 'name' | 'version' | 'manifest' | 'installedBy'>,
): Promise<boolean> {
  if (libraryFactsOf(record).shelf !== 'node') return false;
  const owner = await storage.getOwner(record.installedBy);
  return !!owner && isOperatorAccount(owner);
}

/**
 * The cortexes among `records` that stand on the node's own shelf. One owner read per installing
 * account, so a list of any length costs as many reads as it has installers that ask for the shelf.
 */
export async function nodeShelfNames(
  storage: Pick<Storage, 'getOwner'>,
  records: ReadonlyArray<Pick<CortexExtensionRecord, 'name' | 'version' | 'manifest' | 'installedBy'>>,
): Promise<Set<string>> {
  const out = new Set<string>();
  const byInstaller = new Map<string, boolean>();
  for (const record of records) {
    if (libraryFactsOf(record).shelf !== 'node') continue;
    let operator = byInstaller.get(record.installedBy);
    if (operator === undefined) {
      operator = await isNodeShelfLibrary(storage, record);
      byInstaller.set(record.installedBy, operator);
    }
    if (operator) out.add(record.name);
  }
  return out;
}

const isLib = (c: { type: string }): c is CortexLibComponent => c.type === 'lib';

/** The entry script of a library: its first lib component that is not an asset. */
export function mainLibOf(record: Pick<CortexExtensionRecord, 'components'>): CortexLibComponent | null {
  return record.components.filter(isLib).find(c => !c.asset) ?? null;
}

/** Every file of a library, the entry script first, with what each is. */
export function libraryFilesOf(record: Pick<CortexExtensionRecord, 'components'>): Array<{ filename: string; asset: boolean; content_type: string }> {
  return record.components.filter(isLib)
    .map(c => ({ filename: c.filename, asset: c.asset === true, content_type: libFileType(c.filename).contentType }))
    .sort((a, b) => Number(a.asset) - Number(b.asset));
}
