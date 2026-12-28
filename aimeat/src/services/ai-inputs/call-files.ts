/**
 * @file ai-inputs/call-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The files of a text call (the `files` capability, System 2 plan V5; docs/internal/
 *   llmproviderintegrations/07 section 5 and 11 section 3b), read into what the gateway sends: a file
 *   in the caller's own storage by its key, or a data: URL. The model reads the file itself; the node
 *   converts nothing.
 *
 *   A storage key is resolved in the CALLER's own namespace, as /v1/ai/transcribe does, and a key
 *   that is not there answers 404: whether someone else's file exists is not something this says.
 *   An https URL is not accepted: the provider would fetch an address a caller chose, from outside.
 * @structure CALL_FILE_LIMITS · readCallFiles(deps, reader, callerGaii, files) · readCallerAudio(deps, reader, callerGaii, key)
 *   · countCallBeforeFiles(config, payer) · assertStoredAudioSize
 *   · IMAGE_INPUT_LIMITS · readImageInputs(deps, reader, callerGaii, { references, mask }, payerGaii?)
 * @version-history
 *   2026-12-28 — The readers take `models`, the models that may answer the call (ai-record/models-of-call.ts;
 *     security review portion 89).
 *   2026-12-27 — ImageInput moved to ai-record/image-input.ts (folder boundaries).
 *   2026-12-25 — assertAudioSize moved unchanged to audio-size.ts, which ends an import cycle.
 *   v1.5.0 — 2026-12-22 — A `viewer` without storage:read (an app grant) is refused a storage key it names,
 *     before the size or the existence of the file is answered, unless the same app made the file with
 *     an AI call (security review portion 33, F-c06a8d99f2).
 *   v1.4.0 — 2026-12-22 — A call is counted before its stored files are read (countCallBeforeFiles), and
 *     a file that does not fit the ceiling of the call is refused by its stored size, before its bytes
 *     are loaded (security review portion 31, F-6e0370d5a2).
 *   v1.3.1 — 2026-11-26 — A data URL's bytes are checked one character at a time (parseDataUrl); the
 *     regular expression over the whole URL threw past 4 MiB characters.
 *   v1.3.0 — 2026-11-08 — Each reader takes { storage, config } (or a bare storage, as before) for
 *     readAiFile, which asks the labels a data package version keeps of a package file
 *     (secaudit2026nov08b round 15b).
 *   v1.2.0 — 2026-10-18 — readImageInputs: the reference pictures and the mask of an image call, read
 *     the same way and under the same classification gate (Comicland v3 A-1, A-2).
 *   v1.1.0 — 2026-09-29 — Both read through readAiFile (services/ai-inputs.ts) with the caller's
 *     classification reader, so a file a model may not read is refused before the call (TARGET-082).
 *   v1.0.0 — 2026-09-28 — Initial (V5 of the System 2 plan).
 */
import type { Storage } from '../../storage/interface.js';
import { AiCompletionError } from '../ai-record/errors.js';
import { assertAudioSize } from '../ai/audio-size.js';
import type { TextFile } from '../ai/gateway.js';
import { readAiFile, aiFileDeps, type AiFileSource } from './inputs.js';
import { fileWordError, type AiReadViewer } from '../ai/read-viewer.js';
import type { ContentReader } from '../classification/reader.js';
import { requireAiCallTurnOnNode, type AiCallLimitConfig, type AiCallLimitMark } from '../account/limits.js';
import { sniffImage } from '../ai/openrouter.js';
import { isBase64Text, withoutWhitespace } from '../../utils/base64.js';
import { type ImageInput } from '../ai-record/image-input.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';

/** At most this many files, and this many bytes in all: a few documents, inside one request. */
export const CALL_FILE_LIMITS = { maxFiles: 5, maxTotalBytes: 20 * 1024 * 1024 } as const;

/** One file as a caller names it. */
export interface CallFileInput {
  storage_key?: string;
  /** `data:<mime>;base64,<bytes>`. */
  data_url?: string;
  filename?: string;
  mime?: string;
}

/** The head of a data URL, read from its first 300 characters: a media type is short. */
const DATA_URL_HEAD = /^data:([\w.+-]+\/[\w.+-]+);base64,/;

/**
 * A `data:<mime>;base64,<bytes>` URL read into its media type and its base64 text, or null. The bytes
 * are checked one character at a time: the one regular expression over the whole URL that this was
 * threw past 4 MiB characters, and a reference picture is often larger (utils/base64.ts).
 */
function parseDataUrl(url: string): [string, string, string] | null {
  const head = DATA_URL_HEAD.exec(url.slice(0, 300));
  if (!head) return null;
  const bytes = url.slice(head[0].length);
  return isBase64Text(withoutWhitespace(bytes), { urlSafe: false, padding: 'anywhere' }) ? [url, head[1], bytes] : null;
}

/**
 * Count one AI call before its stored files are read, and answer the mark its service takes, so the
 * call is counted once. A service counts its own call, which was too late for a call with stored
 * files: the route had loaded them, up to the ceiling of the call and past it, before a call over the
 * account's limit was refused (security review portion 31, F-6e0370d5a2). Throws the limit's
 * RATE_LIMITED 429.
 */
export async function countCallBeforeFiles(config: AiCallLimitConfig, payer: string): Promise<AiCallLimitMark> {
  await requireAiCallTurnOnNode(config, payer, undefined);
  return 'exempt';
}

/**
 * The size of a stored file, read without its bytes, or null when it is not there. A store that
 * answers no metadata (a unit test's) says null, and the size is then checked after the read.
 * A `viewer` that lacks storage:read (an app grant, services/ai/use-reach.ts) is refused first, so
 * neither the size nor the existence of a file it may not read is answered.
 */
async function storedSize(storage: Storage, owner: string, key: string, viewer?: AiReadViewer): Promise<number | null> {
  const meta = await storage.getStorageFileMeta?.(owner, key);
  const missing = await fileWordError(storage, viewer, key, meta);
  if (missing) throw new AiCompletionError(missing.code, missing.status, missing.message, missing.details);
  return meta?.size ?? null;
}

/** assertAudioSize on a stored recording, before its bytes are loaded; a `viewer` without storage:read is refused before. */
export async function assertStoredAudioSize(
  deps: { storage: Storage; config: { sttMaxMb: number } }, owner: string, key: string, viewer?: AiReadViewer,
): Promise<void> {
  const size = await storedSize(deps.storage, owner, key, viewer);
  if (size !== null) assertAudioSize(deps.config, size);
}

/**
 * An audio file in the caller's own storage, for a transcription: POST /v1/ai/transcribe and
 * aimeat_ai_transcribe read it here, so the lookup is one implementation. Null when it is not there,
 * which the caller answers as 404: whether someone else's file exists is not something it says.
 */
export async function readCallerAudio(
  deps: AiFileSource, reader: ContentReader, callerGaii: string, storageKey: string,
  opts: { mime?: string; filename?: string; models?: ModelsOfCall } = {},
): Promise<{ data: Buffer; mime: string; filename: string } | null> {
  // The one loader of content a model reads (services/ai-inputs/inputs.ts): classification first.
  const file = await readAiFile(deps, reader, callerGaii, storageKey, { capability: 'transcription', models: opts.models });
  if (!file) return null;
  return {
    data: file.data,
    mime: opts.mime || file.mimeType || 'application/octet-stream',
    filename: opts.filename || storageKey.split('/').pop() || 'audio',
  };
}

/**
 * The bytes one call may still load. `check` refuses a stored file whose size does not fit, before the
 * file is loaded, so a call never holds more than its ceiling; `take` counts the bytes that were read.
 */
interface ByteRoom { check(size: number | null): void; take(bytes: number): void }
function byteRoom(maxBytes: number, what: string): ByteRoom {
  let left = maxBytes;
  const check = (size: number | null): void => {
    if (size !== null && size > left) {
      throw new AiCompletionError('FILES_TOO_LARGE', 400, `${what}: at most ${maxBytes / 1048576} MB in one call.`);
    }
  };
  return { check, take: (bytes) => { check(bytes); left -= bytes; } };
}

/**
 * The files of one text call, read in the order given and counted against CALL_FILE_LIMITS together.
 * `viewer`: who the caller is (read-viewer.ts aiReadViewerOf); an app grant without storage:read names
 * only files it made itself.
 */
export async function readCallFiles(
  deps: AiFileSource, reader: ContentReader, callerGaii: string, files: unknown, viewer?: AiReadViewer, models?: ModelsOfCall,
): Promise<TextFile[]> {
  if (!Array.isArray(files) || files.length === 0) {
    throw new AiCompletionError('INVALID_BODY', 400, 'files must be a list of { storage_key } or { data_url } objects.');
  }
  if (files.length > CALL_FILE_LIMITS.maxFiles) {
    throw new AiCompletionError('INVALID_BODY', 400, `files: at most ${CALL_FILE_LIMITS.maxFiles} per call.`);
  }
  const out: TextFile[] = [];
  const room = byteRoom(CALL_FILE_LIMITS.maxTotalBytes, 'files');
  for (const raw of files as CallFileInput[]) {
    if (!raw || typeof raw !== 'object') throw new AiCompletionError('INVALID_BODY', 400, 'files: each entry is an object.');
    let data: Buffer;
    let mediaType: string;
    let filename = typeof raw.filename === 'string' && raw.filename ? raw.filename.slice(0, 200) : undefined;
    if (typeof raw.storage_key === 'string' && raw.storage_key) {
      room.check(await storedSize(aiFileDeps(deps).storage, callerGaii, raw.storage_key, viewer));
      const file = await readAiFile(deps, reader, callerGaii, raw.storage_key, { capability: 'text', models });
      if (!file) throw new AiCompletionError('NOT_FOUND', 404, `No such file in your storage: ${raw.storage_key}.`);
      data = file.data;
      mediaType = (typeof raw.mime === 'string' && raw.mime) || file.mimeType || 'application/octet-stream';
      filename ??= raw.storage_key.split('/').pop();
    } else if (typeof raw.data_url === 'string' && raw.data_url) {
      const m = parseDataUrl(raw.data_url);
      if (!m) throw new AiCompletionError('INVALID_BODY', 400, 'files: data_url must be data:<mime>;base64,<bytes>. An https URL is not accepted; store the file and pass storage_key.');
      data = Buffer.from(m[2], 'base64');
      mediaType = m[1];
    } else {
      throw new AiCompletionError('INVALID_BODY', 400, 'files: each entry needs storage_key (preferred) or data_url.');
    }
    room.take(data.length);
    out.push({ data: new Uint8Array(data), mediaType, ...(filename ? { filename } : {}) });
  }
  return out;
}

/**
 * At most this many reference pictures in one image call, and this many bytes in all. Sixteen is
 * OpenRouter's own ceiling on `input_references`; a comic page names a few character sheets, a
 * setting, the previous page and a style sample, which is well inside it.
 */
export const IMAGE_INPUT_LIMITS = { maxImages: 16, maxTotalBytes: 40 * 1024 * 1024 } as const;

/** The formats an image model takes as input. A file of another kind is refused before the call. */
const IMAGE_INPUT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

/**
 * Read one picture a caller names for an image call: a file in the caller's own storage by its
 * key, or a data: URL. The format comes from the bytes, never from the name or the caller's word,
 * because a provider refuses a picture whose declared type is wrong. `field` names the parameter
 * in the refusal.
 */
async function readImageInput(
  deps: AiFileSource, reader: ContentReader, callerGaii: string, raw: unknown, field: string, payerGaii: string | undefined, room: ByteRoom,
  viewer: AiReadViewer | undefined, models: ModelsOfCall | undefined,
): Promise<ImageInput> {
  if (!raw || typeof raw !== 'object') throw new AiCompletionError('INVALID_BODY', 400, `${field}: each entry is an object with storage_key or data_url.`);
  const input = raw as CallFileInput;
  let data: Buffer;
  if (typeof input.storage_key === 'string' && input.storage_key) {
    room.check(await storedSize(aiFileDeps(deps).storage, callerGaii, input.storage_key, viewer));
    const file = await readAiFile(deps, reader, callerGaii, input.storage_key, { capability: 'image', models })
      ?? await readOwnPictureInPayerStorage(deps, reader, callerGaii, payerGaii, input.storage_key, room, models);
    if (!file) throw new AiCompletionError('NOT_FOUND', 404, `${field}: no such file in your storage: ${input.storage_key}.`);
    data = file.data;
  } else if (typeof input.data_url === 'string' && input.data_url) {
    const m = parseDataUrl(input.data_url);
    if (!m) throw new AiCompletionError('INVALID_BODY', 400, `${field}: data_url must be data:<mime>;base64,<bytes>. An https URL is not accepted; store the picture and pass storage_key.`);
    data = Buffer.from(m[2], 'base64');
  } else {
    throw new AiCompletionError('INVALID_BODY', 400, `${field}: each entry needs storage_key (preferred) or data_url.`);
  }
  room.take(data.length);
  const mime = sniffImage(data).mime;
  if (!mime || !IMAGE_INPUT_TYPES.has(mime)) {
    throw new AiCompletionError('INVALID_BODY', 400, `${field}: ${input.storage_key ?? 'the data_url'} is not a PNG, JPEG, WebP or GIF picture.`);
  }
  return { data, mime };
}

/**
 * A picture an agent made earlier, which the image call stored in its owner's storage (the payer's,
 * services/ai/image.ts). It is the agent's to reuse only when the picture's provenance record names
 * this agent as the principal it was made for; any other file of the owner stays out of reach,
 * because an agent reading its owner's private files goes through the ordinary checks.
 */
async function readOwnPictureInPayerStorage(
  deps: AiFileSource, reader: ContentReader, callerGaii: string, payerGaii: string | undefined, key: string, room: ByteRoom,
  models: ModelsOfCall | undefined,
) {
  if (!payerGaii || payerGaii === callerGaii) return null;
  const { storage } = aiFileDeps(deps);
  // Whose picture it is, from its row alone; the bytes are loaded once, below.
  const file = await storage.getStorageFileMeta(payerGaii, key);
  if (!file?.aiProvenanceId) return null;
  const record = await storage.getAiProvenance(file.aiProvenanceId);
  if (record?.principal !== callerGaii) return null;
  room.check(file.size);
  return readAiFile(deps, reader, payerGaii, key, { capability: 'image', models });
}

/**
 * The input pictures of an image call (POST /v1/ai/image `reference_images` and `mask`, and the MCP
 * tool that calls the same service): read in the caller's own storage under the same
 * classification gate as a text call's files, counted against IMAGE_INPUT_LIMITS together. An
 * agent's call also finds the pictures it made itself in its owner's storage (`payerGaii`).
 */
export async function readImageInputs(
  deps: AiFileSource, reader: ContentReader, callerGaii: string,
  input: { references?: unknown; mask?: unknown },
  payerGaii?: string,
  viewer?: AiReadViewer,
  models?: ModelsOfCall,
): Promise<{ references: ImageInput[]; mask?: ImageInput }> {
  const refs = input.references === undefined ? [] : input.references;
  if (!Array.isArray(refs)) throw new AiCompletionError('INVALID_BODY', 400, 'reference_images must be a list of { storage_key } or { data_url } objects.');
  if (refs.length > IMAGE_INPUT_LIMITS.maxImages) {
    throw new AiCompletionError('INVALID_BODY', 400, `reference_images: at most ${IMAGE_INPUT_LIMITS.maxImages} per call.`);
  }
  const references: ImageInput[] = [];
  const room = byteRoom(IMAGE_INPUT_LIMITS.maxTotalBytes, 'reference_images and mask');
  for (const r of refs) references.push(await readImageInput(deps, reader, callerGaii, r, 'reference_images', payerGaii, room, viewer, models));
  const mask = input.mask === undefined || input.mask === null
    ? undefined
    : await readImageInput(deps, reader, callerGaii, input.mask, 'mask', payerGaii, room, viewer, models);
  if (mask && references.length === 0) {
    throw new AiCompletionError('INVALID_BODY', 400, 'mask edits the first reference image, so it needs reference_images with the picture to edit first.');
  }
  if (mask && mask.mime !== 'image/png') {
    throw new AiCompletionError('INVALID_BODY', 400, 'mask must be a PNG: its transparent pixels mark the area to redraw.');
  }
  return { references, ...(mask ? { mask } : {}) };
}
