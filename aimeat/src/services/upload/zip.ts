/**
 * @file src/services/upload/zip.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description ZIP parsing for extension and cortex uploads via presigned URL.
 *   Validates ZIP structure, extracts manifest + scripts/libs, applies security checks
 *   (magic bytes, zip bomb detection, path traversal prevention).
 * @structure
 *   - parseExtensionZip() — ZIP buffer -> ExtensionRecord
 *   - parseCortexZip() — ZIP buffer -> CortexExtensionRecord + libs
 *   - extractZipEntries() — internal secure ZIP extraction
 * @usage
 *   import { parseExtensionZip, parseCortexZip } from './zip.js';
 * @version-history
 *   v1.7.0 — 2026-12-30 — One ZIP unpacks to at most 64 MB in all, or to what the node's settings let one
 *     install when that is more. The ratio to the ZIP's own size was the only limit on the total.
 *   2026-12-29 — parseExtensionZip answers `manifestYaml`, so the upload route can ask about an
 *     emailPolicy the builder stripped (services/extension/email-policy-ask.ts).
 *   2026-12-21 — The symlink check is safe-zip.ts isSymlinkEntry, the one the other archive readers
 *     ask; the answer is unchanged (security review portion 29, coherence remark 6).
 *   v1.6.0 — 2026-12-19 — parseCortexZip keeps a binary lib file (.wasm) as base64 text, and takes
 *     `operator`: an operator's library on the node's shelf is bounded by the node's file size, one
 *     file and the ZIP (services/cortex-record/library.ts).
 *   v1.5.0 — 2026-12-14 — Entries are read through inflate-step.ts openEntryStream (1 MB inflate
 *     steps, not yauzl's 16 KB), and the ratio refusal destroys the entry's stream, which inflated on
 *     to the end of the entry after the refusal. The caps and the error are unchanged.
 *   v1.4.0 — 2026-11-06 — The file cap is config.extensionZipMaxFiles (AIMEAT_EXT_ZIP_MAX_FILES,
 *     default 1000) instead of a fixed 50. An extension built from a route table has one script per
 *     action, so a 130-action extension (131 files with its manifest) was refused with "ZIP contains
 *     more than 50 files" although every script was within its size cap and the inline door has no
 *     file cap at all. The refusal now names the setting. Cortex ZIPs share the cap.
 *   v1.0.0 — 2026-05-02 — Initial implementation
 *   v1.1.0 — 2026-07-05 — Adopt the shared isUnsafeName guard from safe-zip (adds backslash /
 *     drive-letter / null-byte rejection on top of ../ and absolute paths).
 *   v1.3.0 — 2026-08-23 — parseExtensionZip takes the installer instead of passing the literal
 *     'upload' to the shared builder. config.app compares the app's owner against the installer,
 *     so every extension that gates an app was refused on the presigned path, which is the path
 *     an author is told to use. parseCortexZip below has taken an ownerName from the start.
 *   v1.2.0 — 2026-07-26 — parseExtensionZip delegates validation + record building to the shared
 *     buildExtensionRecordFromManifest (services/extension-manifest.ts) instead of keeping a thinner
 *     third copy. The copy had drifted: per-action pricing (tollMorsels / commercial / ODPS), the
 *     pricing validator, instances validation and the `type: secret` config marker were all missing,
 *     so a priced EXCHANGE capability became free just by being installed as a ZIP.
 */

import yauzl from 'yauzl';
import type { AimeatConfig } from '../../config.js';
import type { ExtensionRecord, CortexExtensionRecord } from '../../storage/interface.js';
import { parseCortexManifest } from '../cortex-record/manifest.js';
import { libFileLimitKb, libFileType, libraryZipLimitBytes, shelfAsked } from '../cortex-record/library.js';
import { isUnsafeName, isSymlinkEntry } from '../compression/safe-zip.js';
import { openEntryStream } from '../compression/inflate-step.js';
import { buildExtensionRecordFromManifest } from '../extension/manifest.js';
import { EXT_MAX_STORED_CODE_FACTOR } from '../extension-record/manifest-bounds.js';

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
/** Files one extension or cortex ZIP may hold when config.extensionZipMaxFiles is unset (tests). */
export const DEFAULT_ZIP_MAX_FILES = 1000;
const MAX_DEPTH = 5;
const DECOMPRESSION_RATIO = 10;
/** The bytes one ZIP may unpack to in all. It is held in memory, and a real extension or library is far smaller. */
const MAX_UNPACKED_BYTES = 64 * 1024 * 1024;
/** Files of the largest size a cortex upload address takes in one ZIP (services/cortex/upload-offer.ts). */
const CORTEX_ZIP_FULL_FILES = 50;

/** The ceiling for one ZIP: MAX_UNPACKED_BYTES, or what this node's settings let one install, when that is more. */
function unpackedCeiling(installableBytes: number): number {
    return Math.max(MAX_UNPACKED_BYTES, Number.isFinite(installableBytes) ? installableBytes : 0);
}

function zipMaxFiles(config: AimeatConfig): number {
    const n = config.extensionZipMaxFiles;
    return Number.isInteger(n) && n > 0 ? n : DEFAULT_ZIP_MAX_FILES;
}

// ── Extension ZIP ──

interface ExtensionZipResult {
    ok: boolean;
    error?: string;
    /** Machine-readable reason from the shared manifest builder (INVALID_MANIFEST, MISSING_SCRIPT, …). */
    code?: string;
    record?: ExtensionRecord;
    /** manifest.yaml as it was sent, for what the builder strips from the record (emailPolicy). */
    manifestYaml?: string;
    /** Non-blocking sandbox-capability notes (crypto.subtle, Date.now, Math.random, eval). */
    warnings?: string[];
}

/**
 * @param installedBy The principal the presigned token was minted for: a bare owner name or a full
 *   GAII. REQUIRED and never defaulted. This used to be the literal string `upload`, which the
 *   route then overwrote on the record it got back, so the placeholder was invisible everywhere
 *   except the one gate that reads the installer while the record is still being built.
 */
export async function parseExtensionZip(
    buffer: Buffer, config: AimeatConfig, installedBy: string,
): Promise<ExtensionZipResult> {
    if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
        return { ok: false, error: 'Not a valid ZIP file (missing magic bytes)' };
    }

    const maxFiles = zipMaxFiles(config);
    const maxBytes = config.extensionMaxCodeSizeKb * 1024 * maxFiles;
    if (buffer.length > maxBytes) {
        return { ok: false, error: `ZIP exceeds maximum size of ${Math.round(maxBytes / 1024)}KB` };
    }

    let files: Map<string, Buffer>;
    try {
        files = await extractZipEntries(buffer, maxFiles, unpackedCeiling(config.extensionMaxCodeSizeKb * 1024 * EXT_MAX_STORED_CODE_FACTOR));
    } catch (err) {
        return { ok: false, error: `ZIP extraction failed: ${(err as Error).message}` };
    }

    const manifestBuf = files.get('manifest.yaml');
    if (!manifestBuf) {
        return { ok: false, error: 'ZIP must contain manifest.yaml at root' };
    }

    // Extract scripts from scripts/ directory
    const scripts: Record<string, string> = {};
    for (const [path, buf] of files) {
        if (path.startsWith('scripts/') && path.length > 'scripts/'.length) {
            const filename = path.slice('scripts/'.length);
            scripts[filename] = buf.toString('utf-8');
        }
    }

    // Validation + record building is the SHARED builder the REST and MCP paths use. This function
    // used to carry its own thinner copy, and the copies drifted: the ZIP path silently dropped
    // per-action pricing (tollMorsels / commercial / ODPS), skipped validateActionPricing and
    // skipped the `type: secret` config marker, so an extension published as a priced EXCHANGE
    // provider became a free one purely by being installed as a ZIP. Only ZIP-shaped concerns
    // (magic bytes, entry extraction, the scripts/ layout) belong here.
    const manifestYaml = manifestBuf.toString('utf-8');
    const built = buildExtensionRecordFromManifest(
        manifestYaml, scripts, config, installedBy, new Date().toISOString(),
    );
    if (!built.ok) {
        return { ok: false, error: built.message, code: built.code };
    }

    return built.warnings?.length
        ? { ok: true, record: built.record, manifestYaml, warnings: built.warnings }
        : { ok: true, record: built.record, manifestYaml };
}

// ── Cortex ZIP ──

interface CortexZipResult {
    ok: boolean;
    error?: string;
    extension?: CortexExtensionRecord;
    libs?: Record<string, string>;
}

export async function parseCortexZip(
    buffer: Buffer, config: AimeatConfig, ownerName: string,
    /** `operator`: the uploader is an operator, who may put a library on the node's shelf. */
    opts: { operator?: boolean } = {},
): Promise<CortexZipResult> {
    if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
        return { ok: false, error: 'Not a valid ZIP file (missing magic bytes)' };
    }

    const maxFiles = zipMaxFiles(config);
    const usualBytes = config.cortexMaxLibSizeKb * 1024 * maxFiles;
    const maxBytes = opts.operator ? libraryZipLimitBytes(config, usualBytes) : usualBytes;
    if (buffer.length > maxBytes) {
        return { ok: false, error: 'ZIP exceeds maximum size' };
    }
    // What the upload address takes, so a ZIP of files that do not compress still installs.
    const offered = config.cortexMaxLibSizeKb * 1024 * CORTEX_ZIP_FULL_FILES;

    let files: Map<string, Buffer>;
    try {
        files = await extractZipEntries(buffer, maxFiles, unpackedCeiling(opts.operator ? libraryZipLimitBytes(config, offered) : offered));
    } catch (err) {
        return { ok: false, error: `ZIP extraction failed: ${(err as Error).message}` };
    }

    const manifestBuf = files.get('manifest.yaml');
    if (!manifestBuf) {
        return { ok: false, error: 'ZIP must contain manifest.yaml at root' };
    }

    const manifestStr = manifestBuf.toString('utf-8');

    const manifestSizeKb = Buffer.byteLength(manifestStr, 'utf-8') / 1024;
    if (manifestSizeKb > config.cortexMaxLibSizeKb) {
        return { ok: false, error: `Manifest size ${Math.round(manifestSizeKb)}KB exceeds limit of ${config.cortexMaxLibSizeKb}KB` };
    }

    // Extract libs from libs/ directory. A binary file (a .wasm) is kept as base64 text, which is
    // how the store and the inline door hold it (services/cortex-record/library.ts). One file's ceiling is
    // the cortex setting, or the node's file size for an operator's library on the node's shelf.
    const fileLimitKb = libFileLimitKb(config, opts.operator === true && shelfAsked(manifestStr) === 'node');
    const libs: Record<string, string> = {};
    for (const [path, buf] of files) {
        if (path.startsWith('libs/') && path.length > 'libs/'.length) {
            const filename = path.slice('libs/'.length);
            const sizeKb = buf.length / 1024;
            if (sizeKb > fileLimitKb) {
                return { ok: false, error: `Lib "${filename}" is ${sizeKb.toFixed(1)}KB, max is ${fileLimitKb}KB` };
            }
            libs[filename] = libFileType(filename).binary ? buf.toString('base64') : buf.toString('utf-8');
        }
    }

    const result = parseCortexManifest(manifestStr, ownerName, Object.keys(libs).length > 0 ? libs : undefined);

    if (!result.ok || !result.extension) {
        return { ok: false, error: result.errors?.join('; ') ?? 'Manifest validation failed' };
    }

    return { ok: true, extension: result.extension, libs: Object.keys(libs).length > 0 ? libs : undefined };
}

// ── Internal ZIP extraction ──

function extractZipEntries(buffer: Buffer, maxFiles: number, maxUnpacked: number): Promise<Map<string, Buffer>> {
    return new Promise((resolve, reject) => {
        yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
            if (err) return reject(err);

            const files = new Map<string, Buffer>();
            let totalDecompressed = 0;
            const maxDecompressed = Math.min(buffer.length * DECOMPRESSION_RATIO, maxUnpacked);
            let fileCount = 0;

            zipfile!.on('error', reject);

            zipfile!.on('entry', (entry: yauzl.Entry) => {
                fileCount++;
                if (fileCount > maxFiles) {
                    zipfile!.close();
                    return reject(new Error(`ZIP contains more than ${maxFiles} files (this node's AIMEAT_EXT_ZIP_MAX_FILES)`));
                }

                const fileName: string = entry.fileName;

                if (isUnsafeName(fileName)) {
                    zipfile!.close();
                    return reject(new Error(`Dangerous path detected: ${fileName}`));
                }

                // Symlink check (Unix external attributes): the shared one in safe-zip.ts.
                if (isSymlinkEntry(entry)) {
                    zipfile!.close();
                    return reject(new Error(`Symlink detected: ${fileName}`));
                }

                const depth = fileName.split('/').length - 1;
                if (depth > MAX_DEPTH) {
                    zipfile!.close();
                    return reject(new Error(`Directory depth exceeds ${MAX_DEPTH}: ${fileName}`));
                }

                if (fileName.endsWith('/')) {
                    zipfile!.readEntry();
                    return;
                }

                // Deflated entries inflate in steps of up to 1 MB (inflate-step.ts).
                openEntryStream(zipfile!, entry, (readErr, stream) => {
                    if (readErr) { zipfile!.close(); return reject(readErr); }
                    const chunks: Buffer[] = [];
                    stream!.on('data', (chunk: Buffer) => {
                        totalDecompressed += chunk.length;
                        if (totalDecompressed > maxDecompressed) {
                            // The inflate stops here: it went on through the rest of the entry after the refusal.
                            stream!.destroy();
                            zipfile!.close();
                            return reject(new Error(totalDecompressed > maxUnpacked
                                ? `The ZIP unpacks to more than ${Math.floor(maxUnpacked / (1024 * 1024))} MB in all, the most one install may unpack to`
                                : 'Decompression ratio exceeded (possible zip bomb)'));
                        }
                        chunks.push(chunk);
                    });
                    stream!.on('end', () => {
                        files.set(fileName, Buffer.concat(chunks));
                        zipfile!.readEntry();
                    });
                    stream!.on('error', (e) => { zipfile!.close(); reject(e); });
                });
            });

            zipfile!.on('end', () => resolve(files));
            zipfile!.readEntry();
        });
    });
}
