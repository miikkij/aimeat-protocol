/**
 * @file package-zip.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ZIP serialization/deserialization service for AIMEAT packages.
 *   Converts PackageRecord objects to ZIP buffers (buildZip) and validates/extracts
 *   ZIP buffers back into ParsedPackage objects (parseZip) with a multi-layer
 *   security validation chain (magic bytes, size limits, zip bomb detection,
 *   path traversal prevention, manifest validation).
 * @structure
 *   - ZipValidationError — typed error class with code field
 *   - ZipOptions — configuration for parseZip limits
 *   - ParsedComponent / ParsedPackage — output types from parseZip
 *   - buildZip(pkg) — PackageRecord → ZIP Buffer
 *   - parseZip(buffer, options) — ZIP Buffer → ParsedPackage (with validation)
 * @version-history
 *   2026-12-30 — manifest.yaml is read by utils/read-yaml.ts, within its limits (security review portion 98, V8-1).
 *   2026-12-30 — The fields of manifest.yaml are checked for their type, and a wrong one is INVALID_MANIFEST
 *     with its name (security review portion 98, V4-7).
 *   2026-12-21 — Security review portion 29. parseZip refuses a manifest whose components are no
 *     list, list more than `maxComponents` (default maxFiles), name no file, or name one file twice,
 *     before any file is decoded, so each archive file is decoded and hashed once (F-3060c48601).
 *     buildZip writes a component whose id would make an unsafe entry name under a name from the
 *     id's hash, and manifest.yaml names that file (F-4efd9717fd). The symlink check is safe-zip.ts
 *     isSymlinkEntry (coherence remark 6). Every ZIP this node writes reads back as before.
 *   2026-12-14 — Entries are read through inflate-step.ts openEntryStream (1 MB inflate steps, not
 *     yauzl's 16 KB), and the ratio refusal destroys the entry's stream, which inflated on to the end
 *     of the entry after the refusal. The caps and the error are unchanged (doc-mxmqjs3ohnif).
 *   2026-12-04 — The decompression ratio counts only past RATIO_FLOOR_BYTES (32 MB) in all: an
 *     extension's repeated script text compresses about 30-fold, and the ratio of 10 refused a real
 *     package when another node pulled it.
 *   v1.0.0 — 2026-03-20 — Initial implementation
 *   v1.0.1 — 2026-06-13 — archiver v8: archiver('zip') -> new ZipArchive()
 *   v1.1.0 — 2026-07-05 — Adopt the shared isUnsafeName guard from safe-zip (adds backslash /
 *     drive-letter / null-byte rejection on top of ../ and absolute paths).
 *   v1.2.0 — 2026-09-05 — A component's `meta` survives the round trip. Until now `content` was the
 *     only payload a ZIP carried, so a packaged app came back with no name, icon or category and
 *     installed as "Installed from package". Written only when non-empty, so a package without
 *     metadata produces the same manifest bytes as before; read only when it is a plain object.
 *   v1.3.0 — 2026-09-13 — A manifest.yaml that does not parse answers with the parser's line and
 *     column (yamlErrorText, shared with the extension manifest builder) instead of "not valid YAML".
 *   v1.4.0 — 2026-09-28 — `expects` travels in manifest.yaml (package-expects.ts), written only when
 *     there is some; a ZIP had dropped what the package needs the installing node to have.
 *   v1.5.0 — 2026-09-30 — A `skill` component is written as `components/<id>.json` (its files as JSON).
 *   v1.6.0 — 2026-12-03 — `catalog` travels in manifest.yaml (catalogue/package-catalog.ts), written
 *     only when there is one; parseZip checks it and refuses a ZIP whose catalogue does not check out.
 *     An empty `description` is a description: a package created without one could not be pulled.
 *   v1.7.0 — 2026-12-05 — `expects.packages` travels with the rest of `expects` (hasExpects).
 */

import { createHash } from 'node:crypto';
import { ZipArchive } from 'archiver';
import yauzl from 'yauzl';
import { stringify as stringifyYaml } from 'yaml';
import type { PackageRecord, PackageComponentType } from '../../../storage/interface.js';
import { isUnsafeName, isSymlinkEntry } from '../../compression/safe-zip.js';
import { openEntryStream } from '../../compression/inflate-step.js';
import { deeperThan, JSON_MAX_DEPTH } from '../../../utils/json-depth.js';
import { readYaml } from '../../../utils/read-yaml.js';
import { objectValue } from '../../../utils/stored-value.js';
import { yamlErrorText } from '../../extension/manifest.js';
import { expectsOf, hasExpects, type PackageExpects } from './package-expects.js';
import { parseCatalog, catalogOf, type PackageCatalog } from '../catalogue/package-catalog.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ZipErrorCode =
  | 'INVALID_FORMAT'
  | 'SIZE_EXCEEDED'
  | 'DECOMPRESSION_BOMB'
  | 'PATH_TRAVERSAL'
  | 'MISSING_MANIFEST'
  | 'INVALID_MANIFEST'
  | 'MISSING_COMPONENT';

export class ZipValidationError extends Error {
  public readonly code: ZipErrorCode;
  constructor(code: ZipErrorCode, message: string) {
    super(message);
    this.name = 'ZipValidationError';
    this.code = code;
  }
}

export interface ZipOptions {
  maxSizeMb: number;
  maxFiles?: number;           // default 200
  maxDepth?: number;           // default 5
  maxFileSizeMb?: number;      // default 20
  decompressionRatio?: number; // default 10, over RATIO_FLOOR_BYTES only
  /** The most components manifest.yaml may list (config.packageMaxComponents); default maxFiles. */
  maxComponents?: number;
}

export interface ParsedComponent {
  id: string;
  type: string;
  label: string;
  content: string;
  contentHash: string;
  dependencies: string[];
  /** Per-component metadata carried in the manifest entry. Absent on a package written before it. */
  meta?: Record<string, unknown>;
}

export interface ParsedPackage {
  name: string;
  author: string;
  authorGhii?: string;
  version: string;
  description: string;
  category: string;
  tags: string[];
  blueprint?: Record<string, unknown>;
  changelog?: string;
  /** What the installing node must have already (package-expects.ts). Empty lists when none. */
  expects?: PackageExpects;
  /** What the Apps view shows (catalogue/package-catalog.ts), when the package has it. */
  catalog?: PackageCatalog;
  components: ParsedComponent[];
  /** The serving node's signed statement, if the ZIP carried one. Read, never verified here. */
  attestation?: unknown;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const COMPONENT_EXTENSIONS: Record<PackageComponentType, string> = {
  csm: '.yaml',
  extension: '.yaml',
  cortex: '.yaml',
  app: '.html',
  msm: '.yaml',
  memory: '.json',
  translation: '.json',
  skill: '.json',
  function: '.json',
};

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** The uncompressed total every archive may reach whatever its ratio; each file stays under maxFileSizeMb. */
export const RATIO_FLOOR_BYTES = 32 * 1024 * 1024;

// ---------------------------------------------------------------------------
// buildZip
// ---------------------------------------------------------------------------

/**
 * The archive entry a component's content is written under: `components/<id><ext>`. A component id
 * is any non-empty string, so an id such as `../../x` made the entry name climb out of the folder an
 * extraction writes to (security review portion 29, F-4efd9717fd). Such an id gets a name from its
 * hash instead; manifest.yaml names the file, so the id itself travels unchanged and an import
 * reads the component back under it. Every other id keeps the name it always had.
 */
function componentFileName(c: { id: string; type: PackageComponentType }): string {
  const ext = COMPONENT_EXTENSIONS[c.type];
  const plain = `components/${c.id}${ext}`;
  if (!isUnsafeName(plain)) return plain;
  return `components/id-${createHash('sha256').update(c.id).digest('hex').slice(0, 32)}${ext}`;
}

/**
 * Convert a PackageRecord into a ZIP buffer containing manifest.yaml
 * and all component files under components/.
 */
export async function buildZip(pkg: PackageRecord, attestation?: unknown): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const chunks: Buffer[] = [];

    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.on('end', () => resolve(Buffer.concat(chunks)));
    archive.on('error', reject);

    // Build manifest object
    const pkgExpects = expectsOf(pkg.manifest);
    const pkgCatalog = catalogOf(pkg.manifest);
    const manifest: Record<string, unknown> = {
      'aimeat-package': '1.0',
      name: pkg.name,
      author: pkg.author,
      authorGhii: pkg.authorGhii,
      version: pkg.version,
      description: pkg.description,
      category: pkg.category,
      tags: pkg.tags,
      components: pkg.components.map(c => ({
        id: c.id,
        type: c.type,
        label: c.label,
        file: componentFileName(c),
        dependencies: c.dependencies,
        // Only when there is something to say, so a package without metadata produces the same
        // manifest bytes it produced before this field existed.
        ...(c.meta && Object.keys(c.meta).length > 0 ? { meta: c.meta } : {}),
      })),
      changelog: pkg.changelog,
      // What the installing node must have already (package-expects.ts); only when there is some,
      // so a package without expectations produces the same manifest bytes as before.
      ...(hasExpects(pkgExpects) ? { expects: pkgExpects } : {}),
      // What the Apps view shows (package-catalog.ts); only when there is one, for the same reason.
      ...(pkgCatalog ? { catalog: pkgCatalog } : {}),
    };

    // Append manifest.yaml
    archive.append(stringifyYaml(manifest), { name: 'manifest.yaml' });

    // The serving node's signed statement about this version, beside the manifest rather than as a
    // second format. Absent when the node has no key of its own, which is the only case a package
    // leaves here unsigned.
    if (attestation) {
      archive.append(JSON.stringify(attestation, null, 2), { name: 'signature.json' });
    }

    // Append each component file
    for (const comp of pkg.components) {
      archive.append(comp.content, { name: componentFileName(comp) });
    }

    archive.finalize();
  });
}

// ---------------------------------------------------------------------------
// parseZip — internal helpers
// ---------------------------------------------------------------------------

/** Read all entries from a yauzl zipfile into a map of filename → Buffer. */
function readAllEntries(
  zipfile: yauzl.ZipFile,
  opts: Required<Pick<ZipOptions, 'maxFiles' | 'maxDepth' | 'maxFileSizeMb' | 'decompressionRatio'>>,
  zipSize: number,
): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    const files = new Map<string, Buffer>();
    let totalDecompressed = 0;
    // The ratio stops a small archive from inflating into a large one. Below RATIO_FLOOR_BYTES in all,
    // the total is no threat to memory, and an extension whose actions repeat the same script text
    // compresses about 30-fold, so the ratio alone refused a real package (2026-12-04).
    const maxDecompressed = Math.max(zipSize * opts.decompressionRatio, RATIO_FLOOR_BYTES);
    let fileCount = 0;

    zipfile.on('error', reject);

    zipfile.on('entry', (entry: yauzl.Entry) => {
      fileCount++;

      // Max files
      if (fileCount > opts.maxFiles) {
        zipfile.close();
        return reject(new ZipValidationError('DECOMPRESSION_BOMB', `ZIP contains more than ${opts.maxFiles} files`));
      }

      const fileName: string = entry.fileName;

      // Path traversal checks (shared guard: ../, absolute, drive-letter, backslash, null byte)
      if (isUnsafeName(fileName)) {
        zipfile.close();
        return reject(new ZipValidationError('PATH_TRAVERSAL', `Dangerous path detected: ${fileName}`));
      }

      // Symlink check (Unix external attributes, upper 16 bits): the shared one in safe-zip.ts.
      if (isSymlinkEntry(entry)) {
        zipfile.close();
        return reject(new ZipValidationError('PATH_TRAVERSAL', `Symlink detected: ${fileName}`));
      }

      // Directory depth
      const depth = fileName.split('/').length - 1;
      if (depth > opts.maxDepth) {
        zipfile.close();
        return reject(new ZipValidationError('DECOMPRESSION_BOMB', `Directory depth exceeds ${opts.maxDepth}: ${fileName}`));
      }

      // Skip directories
      if (fileName.endsWith('/')) {
        zipfile.readEntry();
        return;
      }

      // Individual file size check (uncompressed)
      const maxFileBytes = opts.maxFileSizeMb * 1024 * 1024;
      if (entry.uncompressedSize > maxFileBytes) {
        zipfile.close();
        return reject(new ZipValidationError('DECOMPRESSION_BOMB', `File ${fileName} exceeds ${opts.maxFileSizeMb} MB`));
      }

      // Deflated entries inflate in steps of up to 1 MB (inflate-step.ts).
      openEntryStream(zipfile, entry, (err, stream) => {
        if (err) { zipfile.close(); return reject(err); }
        const chunks: Buffer[] = [];
        stream!.on('data', (chunk: Buffer) => {
          totalDecompressed += chunk.length;
          if (totalDecompressed > maxDecompressed) {
            // The inflate stops here: it went on through the rest of the entry after the refusal.
            stream!.destroy();
            zipfile.close();
            return reject(new ZipValidationError('DECOMPRESSION_BOMB', 'Decompression ratio exceeded'));
          }
          chunks.push(chunk);
        });
        stream!.on('end', () => {
          files.set(fileName, Buffer.concat(chunks));
          zipfile.readEntry();
        });
        stream!.on('error', (e) => { zipfile.close(); reject(e); });
      });
    });

    zipfile.on('end', () => resolve(files));
    zipfile.readEntry();
  });
}

/** A text of the manifest; a number a person wrote without quotes (`version: 2`) is that text, null is absent. */
function manifestText(raw: unknown, field: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return String(raw);
  throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml ${field} is a ${field === 'tags' ? 'list of texts' : 'text'}`);
}

/** Open a buffer with yauzl (promisified). */
function openZipBuffer(buffer: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
      if (err) return reject(err);
      resolve(zipfile!);
    });
  });
}

// ---------------------------------------------------------------------------
// parseZip
// ---------------------------------------------------------------------------

/**
 * Validate and extract a ZIP buffer into a ParsedPackage.
 * Applies a multi-layer security validation chain in order.
 */
export async function parseZip(buffer: Buffer, options: ZipOptions): Promise<ParsedPackage> {
  // 1. Magic bytes
  if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
    throw new ZipValidationError('INVALID_FORMAT', 'Buffer does not start with ZIP magic bytes (PK\\x03\\x04)');
  }

  // 2. ZIP size
  const maxBytes = options.maxSizeMb * 1024 * 1024;
  if (buffer.length > maxBytes) {
    throw new ZipValidationError('SIZE_EXCEEDED', `ZIP size ${buffer.length} exceeds limit of ${maxBytes} bytes`);
  }

  // 3. Open and read entries with bomb protection + path traversal checks
  const opts = {
    maxFiles: options.maxFiles ?? 200,
    maxDepth: options.maxDepth ?? 5,
    maxFileSizeMb: options.maxFileSizeMb ?? 20,
    decompressionRatio: options.decompressionRatio ?? 10,
  };

  let zipfile: yauzl.ZipFile;
  try {
    zipfile = await openZipBuffer(buffer);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('relative path') || msg.includes('absolute path')) {
      throw new ZipValidationError('PATH_TRAVERSAL', msg);
    }
    throw new ZipValidationError('INVALID_FORMAT', `Failed to open ZIP: ${msg}`);
  }

  let files: Map<string, Buffer>;
  try {
    files = await readAllEntries(zipfile, opts, buffer.length);
  } catch (err: unknown) {
    if (err instanceof ZipValidationError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('relative path') || msg.includes('absolute path')) {
      throw new ZipValidationError('PATH_TRAVERSAL', msg);
    }
    throw err;
  }

  // 5. Manifest presence
  const manifestBuf = files.get('manifest.yaml');
  if (!manifestBuf) {
    throw new ZipValidationError('MISSING_MANIFEST', 'ZIP does not contain manifest.yaml at root');
  }

  // 6. Manifest validation
  let parsedManifest: unknown;
  try {
    parsedManifest = readYaml(manifestBuf.toString('utf-8'));
  } catch (err) {
    // The parser's line and column, not just "invalid": the usual cause is an unquoted ": " inside a
    // description, and the position is what an author needs to find it.
    throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml is not valid YAML: ${yamlErrorText(err)}`);
  }
  const manifest = objectValue(parsedManifest);
  if (!manifest) throw new ZipValidationError('INVALID_MANIFEST', 'manifest.yaml is a YAML object with name, author, version, description and category');
  // A component's metadata sits under `components`, a few levels inside the document the export writes.
  if (deeperThan(manifest, JSON_MAX_DEPTH + 10)) {
    throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml has lists or objects nested more than ${JSON_MAX_DEPTH} levels deep`);
  }

  const requiredFields = ['name', 'author', 'version', 'description', 'category'];
  for (const field of requiredFields) {
    // A description may be empty: a package created without one has '', and its own export must import.
    if (field === 'description' ? typeof manifest[field] !== 'string' : !manifest[field]) {
      throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml missing required field: ${field}`);
    }
  }

  const text = (field: string): string | undefined => manifestText(manifest[field], field);
  const tags = manifest.tags ?? [];
  if (!Array.isArray(tags)) throw new ZipValidationError('INVALID_MANIFEST', 'manifest.yaml tags is a list of texts');

  // 7. Component files exist + 8. Compute contentHash
  const listed = manifest.components ?? [];
  if (!Array.isArray(listed)) {
    throw new ZipValidationError('INVALID_MANIFEST', 'manifest.yaml components is a list of { id, type, label, file }');
  }
  const manifestComponents = listed as Array<{
    id: string;
    type: string;
    label: string;
    file: string;
    dependencies?: string[];
    meta?: unknown;
  }>;
  // Bounded before any file is decoded, and each archive file is named by one component at most: a
  // manifest of a few hundred entries naming one large file decoded and hashed that file once per
  // entry, hundreds of copies of it in memory from an archive of a few kilobytes (security review
  // portion 29, F-3060c48601). buildZip names one file per component id, and ids are unique in a
  // package, so no ZIP this node writes names a file twice.
  const maxComponents = options.maxComponents ?? opts.maxFiles;
  if (manifestComponents.length > maxComponents) {
    throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml lists ${manifestComponents.length} components, and a package has at most ${maxComponents}`);
  }
  const named = new Set<string>();
  for (const mc of manifestComponents) {
    const file = mc && typeof mc === 'object' ? (mc as { file?: unknown }).file : undefined;
    if (typeof file !== 'string') {
      throw new ZipValidationError('INVALID_MANIFEST', 'Every component in manifest.yaml names its file as a string');
    }
    if (named.has(file)) {
      throw new ZipValidationError('INVALID_MANIFEST', `Two components in manifest.yaml name the same file ${file}; each component has a file of its own`);
    }
    named.add(file);
    // The id and the type are named by the content checks of the import (package-validate.ts).
    const { label, dependencies } = mc as { label?: unknown; dependencies?: unknown };
    if (label != null && typeof label !== 'string' && typeof label !== 'number') {
      throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml: the label of the component with the file ${file} is a text`);
    }
    if (dependencies != null && !(Array.isArray(dependencies) && dependencies.every(d => typeof d === 'string'))) {
      throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml: the dependencies of the component with the file ${file} are a list of component ids`);
    }
  }

  const components: ParsedComponent[] = [];
  for (const mc of manifestComponents) {
    const fileBuf = files.get(mc.file);
    if (!fileBuf) {
      throw new ZipValidationError('MISSING_COMPONENT', `Component file not found in ZIP: ${mc.file}`);
    }
    const content = fileBuf.toString('utf-8');
    const contentHash = createHash('sha256').update(content).digest('hex');

    // A ZIP is somebody else's file, so `meta` is admitted only when it is a plain object. Anything
    // else (a string, an array, null) is dropped rather than refused: it costs the reader a name and
    // an icon, and refusing would make one malformed entry reject a package whose bytes are fine.
    const meta = mc.meta && typeof mc.meta === 'object' && !Array.isArray(mc.meta)
      ? mc.meta as Record<string, unknown>
      : undefined;

    components.push({
      id: mc.id,
      type: mc.type,
      label: typeof mc.label === 'number' ? String(mc.label) : mc.label,
      content,
      contentHash,
      dependencies: mc.dependencies ?? [],
      ...(meta ? { meta } : {}),
    });
  }

  // The serving node's signed statement, READ but deliberately NOT verified here. Same split as
  // gatePeer: this function finds what arrived, and the caller — which alone knows whose key to
  // trust and whether a signature is required on the road it came in on — decides about it.
  let attestation: unknown;
  const sigBuf = files.get('signature.json');
  if (sigBuf) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(sigBuf.toString('utf-8')) as unknown;
    } catch {
      // A malformed signature file is not a malformed package. It is reported as "no attestation",
      // which the federation road refuses and the manual import road records as unverified — both
      // better answers than rejecting a package whose components are fine.
      throw new ZipValidationError('INVALID_MANIFEST', 'signature.json is not valid JSON');
    }
    // The bound of the manifest above: the statement is canonicalised level by level when it is checked.
    if (deeperThan(parsed, JSON_MAX_DEPTH + 10)) {
      throw new ZipValidationError('INVALID_MANIFEST', `signature.json is nested more than ${JSON_MAX_DEPTH} levels deep`);
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) attestation = parsed;
  }

  // The catalogue is checked as the create body's is: a field that does not check out is an error the
  // author sees at import, not an empty line on a customer's screen later.
  const catalog = parseCatalog(manifest.catalog);
  if (!catalog.ok) throw new ZipValidationError('INVALID_MANIFEST', `manifest.yaml catalog: ${catalog.problems.join(' ')}`);

  return {
    ...(catalog.catalog ? { catalog: catalog.catalog } : {}),
    name: text('name')!,
    author: text('author')!,
    authorGhii: text('authorGhii'),
    version: text('version')!,
    description: text('description')!,
    category: text('category')!,
    tags: tags.map(tag => {
      const word = manifestText(tag, 'tags');
      if (word === undefined) throw new ZipValidationError('INVALID_MANIFEST', 'manifest.yaml tags is a list of texts');
      return word;
    }),
    blueprint: objectValue(manifest.blueprint),
    changelog: text('changelog'),
    expects: expectsOf({ expects: manifest.expects }),
    components,
    attestation,
  };
}
