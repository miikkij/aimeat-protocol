/**
 * @file src/services/chat/internal/attachments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the person attached to this turn, turned into the two things a model takes:
 *   image blocks, and text quoted into the prompt.
 *
 *   PULLED OUT OF THE TURN SO IT CAN BE PROVED. This ran inside runChatTurn, which needs a live
 *   agent process before a single line of it executes, so the only way to test a file arriving was
 *   to have goose installed. The decisions here -- picture or text, readable or not, which sentence
 *   the agent is given about a file it never saw -- are the part that is worth asserting, and they
 *   need nothing but bytes and a storage.
 *
 *   THREE KINDS, AND A FOURTH THAT IS SAID OUT LOUD. A picture goes as an image block. Text goes as
 *   text. A spreadsheet, a Word document or a PDF goes through the extractor and becomes text.
 *   Anything left over is NAMED in the prompt rather than dropped, because the agent is the one who
 *   has to tell the person their file was not read, and it can only do that if it knows.
 * @structure ReadAttachments; readAttachments()
 * @usage const { images, quoted, notes, skipped } = await readAttachments({ storage, config }, reader, gaii, keys, { pdfLimits });
 * @version-history
 *   v1.5.0 -- 2026-12-29 -- A file is read for the models of the chat's own calls (opts.hold, ../model-holds.ts), and
 *     one that its rules keep from them is named to the agent; until now it ended the turn.
 *   v1.4.0 -- 2026-12-23 -- Security review portion 42. A file's words stand between tags as data and never
 *     begin as a note of the node (F-72c0139285); its size is asked before its bytes, and the files of
 *     a turn that are loaded whole are together at most what an image call takes (F-959638f7da).
 *   v1.3.0 -- 2026-11-08 -- Takes { storage, config } (or a bare storage, as before) for readAiFile, which asks
 *     the labels a data package version keeps of a package file (secaudit2026nov08b round 15b).
 *   v1.2.0 -- 2026-10-29 -- The node's PDF read limits reach the extractor (secaudit2026oct26 round 8c, memory-b-09).
 *   v1.0.0 -- 2026-08-17 -- Initial: pure extraction out of chat-session, plus office and PDF files.
 *   v1.1.0 -- 2026-09-29 -- Files are read through readAiFile with a classification reader (TARGET-082).
 */
import { aiFileDeps, readAiFile, type AiFileSource } from '../../ai-inputs/inputs.js';
import { IMAGE_INPUT_LIMITS } from '../../ai-inputs/call-files.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { ClassificationError } from '../../classification/label-core.js';
import type { ContentReader } from '../../classification/reader.js';
import type { ReadForChat } from '../model-holds.js';
import type { PromptImage } from '../../goose/acp.js';
import { extractFileText, extractableKind, isLegacyOfficeFile, NAME, type ExtractOptions } from '../../file-text/index.js';
import { logger } from '../../../utils/logger.js';
import { dataBlock } from '../../../utils/prompt-data-block.js';
import { withoutNodeNotes } from './turn-guard.js';

/**
 * How many files one turn may carry.
 *
 * Each one is read whole and either base64-encoded or quoted into the prompt, so the ceiling is
 * about the model's context and the node's memory rather than about politeness. Four is more than
 * any real question needs and small enough that a mistake costs a request rather than a process.
 */
export const MAX_ATTACHMENTS_PER_TURN = 4;

/** How much of a text file is quoted into the prompt. Beyond this the model is told what it has. */
const MAX_TEXT_BYTES = 200 * 1024;

/** How much the files a turn loads whole may be together: what an image call takes (services/ai-inputs/call-files.ts). */
const MAX_LOADED_BYTES = IMAGE_INPUT_LIMITS.maxTotalBytes;

/** A name or a short line that stands outside a file's own block: one line, and never a note of the node. */
const shownName = (words: string): string => withoutNodeNotes(words.replace(/\s+/g, ' '));

/**
 * A file's label and words as the prompt carries them: between tags, named as data, and with no line
 * that begins as a note of the node. Whoever wrote the file chose its words (security review portion
 * 42, F-72c0139285).
 */
const asData = (label: string, words: string): string =>
    dataBlock('content', 'a file the person attached to this message', withoutNodeNotes(`${label}\n\n${words}`));

export interface ReadAttachments {
    /** Pictures, as the ACP image blocks the agent takes. */
    images: PromptImage[];
    /** File contents, each already labelled with what it is and where it came from. */
    quoted: string[];
    /** Things the agent has to SAY about a file rather than read from it. */
    notes: string[];
    /** Files nothing here could open, named so the agent can admit it. */
    skipped: string[];
}

/**
 * Can this be handed to a model as text with no parsing at all?
 *
 * By mime first, because that is what the upload declared, and by extension second, because a
 * browser hands `text/plain` or nothing at all to plenty of files it has no opinion about. A format
 * that needs parsing to become text -- pdf, docx, xlsx -- answers no here and goes to the extractor.
 */
export function readableAsText(mimeType: string, key: string): boolean {
    if (mimeType.startsWith('text/')) return true;
    if (/^application\/(json|xml|yaml|x-yaml|javascript|typescript|sql|toml|x-ndjson)$/.test(mimeType)) return true;
    if (/\+(json|xml|yaml)$/.test(mimeType)) return true;
    return /\.(txt|md|markdown|csv|tsv|json|ya?ml|toml|ini|conf|log|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|kt|c|h|cpp|cs|sh|sql|env|srt|vtt)$/i.test(key);
}

/**
 * Read the attached files from the person's OWN namespace by key.
 *
 * The browser uploaded through the ordinary presigned path, so these are their files under their
 * quota, and the key is all that travelled through the request: bytes never go through a JSON body.
 * A key that resolves to nothing is logged and skipped rather than reported, because it is a bug on
 * our side and not something the person can act on.
 *
 * The size of a file is asked before its bytes. A text file is loaded only as far as it is quoted, a
 * file nothing here can open is not loaded, and the files that are loaded whole (a picture, a sheet, a
 * document) are together at most MAX_LOADED_BYTES; one past that is named to the agent with its size,
 * so the person hears it, and the rest of the turn goes on.
 */
export async function readAttachments(
    source: AiFileSource, reader: ContentReader, gaii: string, keys: string[], opts: ExtractOptions & { hold?: ReadForChat } = {},
): Promise<ReadAttachments> {
    const out: ReadAttachments = { images: [], quoted: [], notes: [], skipped: [] };
    const { storage } = aiFileDeps(source);
    let room = MAX_LOADED_BYTES;

    for (const key of keys.slice(0, MAX_ATTACHMENTS_PER_TURN)) {
        // A storage that answers no sizes is a unit test's, which holds the bytes in memory already.
        const meta = await storage.getStorageFileMeta?.(gaii, key);
        const name = shownName(key);
        const whole = !meta || meta.mimeType.startsWith('image/')
            || (!readableAsText(meta.mimeType, key) && !!extractableKind(meta.mimeType, key));
        if (meta && whole && meta.size > room) {
            out.notes.push(`An attached file (${name}, ${(meta.size / 1048576).toFixed(1)} MB) was not read: the files of one message can be ${MAX_LOADED_BYTES / 1048576} MB together. Tell the person to send it in a message of its own, or to make it smaller.`);
            continue;
        }
        // The one loader of what a model reads (services/ai-inputs/inputs.ts): classification first.
        const load = (models?: ModelsOfCall) => readAiFile(source, reader, gaii, key, {
            capability: 'text', ...(models ? { models } : {}), ...(whole ? {} : { firstBytes: readableAsText(meta.mimeType, key) ? MAX_TEXT_BYTES : 1 }),
        });
        let file: Awaited<ReturnType<typeof load>>;
        try {
            file = await (opts.hold ? opts.hold(load) : load());
        } catch (err) {
            if (!(err instanceof ClassificationError)) throw err;
            // Its classification or the permission of its owner keeps it from the chat's model. The rest of the turn goes on.
            out.notes.push(`An attached file (${name}) was not given to you, because the rules on the file do not let this chat's AI read it: ${shownName(err.message)} Tell the person that, in their own language.`);
            continue;
        }
        if (!file) {
            logger.warn(`[chat] attachment not found for ${gaii}: ${key}`);
            continue;
        }
        const mimeType = file.mimeType || 'application/octet-stream';
        const bytes = Buffer.from(file.data);
        if (whole) room -= bytes.length;

        if (mimeType.startsWith('image/')) {
            out.images.push({ mimeType, base64: bytes.toString('base64') });
            continue;
        }

        if (readableAsText(mimeType, key)) {
            const total = Math.max(file.size ?? 0, bytes.length);
            const size = total > MAX_TEXT_BYTES
                ? ` (first ${Math.round(MAX_TEXT_BYTES / 1024)} kB of ${Math.round(total / 1024)} kB)`
                : '';
            out.quoted.push(asData(`Attached file: ${name}${size}`, bytes.subarray(0, MAX_TEXT_BYTES).toString('utf8')));
            continue;
        }

        // A spreadsheet, a Word document or a PDF becomes text here rather than being turned away.
        // A sheet arrives as CSV, which is the shape the person's next question usually wants it in.
        const kind = extractableKind(mimeType, key);
        if (kind) {
            const got = await extractFileText(bytes, mimeType, key, opts);
            if (got?.text) {
                out.quoted.push(asData(`Attached ${NAME[kind]}: ${name}${got.note ? ` (${got.note})` : ''}`, got.text));
                continue;
            }
            if (got?.note) { out.notes.push(shownName(got.note)); continue; }
        }

        // Named separately from the rest: a .xls or a .doc is one Save As away from working, and
        // that is a thing the person can act on the moment they are told.
        if (isLegacyOfficeFile(key)) {
            out.notes.push('An attached file is in an older Office format that cannot be read here. Tell the person to open it and save it again as .xlsx, .docx or .pdf, then attach that.');
            continue;
        }

        out.skipped.push(`${name} (${shownName(mimeType)})`);
    }
    return out;
}
