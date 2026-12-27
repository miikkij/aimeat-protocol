/**
 * @file src/services/file-text/index.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Turns the three file formats people actually attach -- a spreadsheet, a Word
 *   document, a PDF -- into text a model can read.
 *
 *   WHY THIS EXISTS AT ALL. Every path into this node that accepts a file already handles text: a
 *   .csv, a .log, a piece of code go straight into a prompt and work. A .xlsx does not, and it is
 *   the single most common thing a person has when they say "I have data". Asking them to open
 *   Excel and Save As CSV first is the step where an ordinary person stops, and it is the only step
 *   between them and everything the node can do with a table.
 *
 *   ONE HOME, BECAUSE THERE IS MORE THAN ONE DOOR. Chat attachments are the first caller and not
 *   the last: an agent downloading a stored file, an extension handed an upload and an import
 *   surface all face the same question about the same bytes. The extraction lives here so that
 *   answer is written once.
 *
 *   WHAT IT DOES NOT DO. The pre-2007 binary formats -- .xls, .doc, .ppt -- are a different file
 *   format wearing a similar name, and nothing here reads them. They are NAMED as unsupported
 *   rather than failing quietly, because "nothing happened" is the worst answer and a person who is
 *   told to save it again as .xlsx can act.
 * @structure ExtractedText; ExtractOptions; extractableKind(); extractFileText(); normalisePdfText();
 *   pdfLimitNote(); pdfTextResult()
 * @usage
 *   const got = await extractFileText(bytes, mimeType, filename, { pdfLimits: pdfReadLimits(config) });
 *   if (got) prompt.push(`Attached file: ${filename}\n\n${got.text}`);
 * @version-history
 *   2026-12-26 -- `account`: a spreadsheet is read in its account's turn (security review, portion 80).
 *   v1.2.0 -- 2026-12-24 -- A spreadsheet is read by services/table-file, and the note says how many
 *     of its rows are shown. A sheet ended at 2 000 rows without a note, and a large one did not open.
 *   v1.1.0 -- 2026-10-29 -- secaudit2026oct26 round 8c (memory-b-09): a PDF whose decode cost the
 *     budget cannot measure is read in a worker under the time and memory limits (pdf-bounded.ts);
 *     past one, its text is not read and the note says so (`limit`).
 *   v1.0.0 -- 2026-08-17 -- Initial: xlsx, docx and pdf.
 *   v1.0.1 -- 2026-10-25 -- secaudit2026oct22: a PDF whose streams decode past 256 MB is not handed
 *     to pdf.js (pdf-budget.ts); the person hears that it was not read.
 *   v1.1.1 -- 2026-12-13 -- normalisePdfText trims each line in one pass (security audit 2026-12:
 *     end-anchored and line-end whitespace regexes ran in quadratic time on long runs of spaces).
 */
import { extractText as extractPdfText } from 'unpdf';
import { pdfDecodeMeasure } from './pdf-budget.js';
import { DEFAULT_PDF_READ_LIMITS, PdfLimitReached, limitsActive, readPdfBounded, type PdfReadLimits } from './pdf-bounded.js';
import { safeUnzip, ZipSecurityError, type SafeZipLimits } from '../compression/safe-zip.js';
import { logger } from '../../utils/logger.js';
import { previewTable } from '../table-file/read-bounded.js';
import { TableFileError, count } from '../table-file/contract.js';
import { extractDocxText, trimSpacesAndTabsEnd } from './internal/docx.js';

/** What came out, and anything the reader has to be told about it. */
export interface ExtractedText {
    text: string;
    kind: ExtractableKind;
    /** Said out loud in the prompt when present: clipped, empty, or a format that failed. */
    note?: string;
    /** A PDF whose text was not read because its read reached this limit (pdf-bounded.ts). */
    limit?: 'time' | 'memory';
}

/**
 * How a file is read. `pdfLimits` are the node's settings for a PDF the budget cannot measure; `account`
 * is who a spreadsheet is read for, because its reads take turns between accounts (table-file).
 */
export interface ExtractOptions {
    pdfLimits?: PdfReadLimits;
    account?: string;
}

export type ExtractableKind = 'spreadsheet' | 'document' | 'pdf';

/** What to call each one in a sentence a person will hear. */
export const NAME: Record<ExtractableKind, string> = {
    spreadsheet: 'spreadsheet',
    document: 'Word document',
    pdf: 'PDF',
};

/** How much text one file may contribute. The same ceiling a plain text attachment has. */
const MAX_TEXT_BYTES = 200 * 1024;

/**
 * Limits for a Word file, which is a ZIP written by a program that is usually not hostile.
 *
 * Tighter than the backup limits because the whole archive is decompressed into memory here to
 * reach three parts inside it, and a chat turn holds four of these at once.
 */
const OFFICE_ZIP_LIMITS: SafeZipLimits = {
    maxFiles: 2000,
    maxFileBytes: 24 * 1024 * 1024,
    maxTotalBytes: 64 * 1024 * 1024,
    maxRatio: 300,
};

/** The old binary formats, which look close enough to their successors to be worth naming. */
const LEGACY = /\.(xls|doc|ppt)$/i;

/**
 * Which reader this file needs, or null when it needs none of them.
 *
 * By extension first and mime second, the opposite way round from plain text, because a browser
 * hands `application/octet-stream` for an .xlsx often enough that trusting the mime alone would
 * turn the most common case away.
 */
export function extractableKind(mimeType: string, filename: string): ExtractableKind | null {
    if (/\.(xlsx|xlsm)$/i.test(filename)) return 'spreadsheet';
    if (/\.docx$/i.test(filename)) return 'document';
    if (/\.pdf$/i.test(filename)) return 'pdf';

    if (mimeType === 'application/pdf') return 'pdf';
    if (mimeType.includes('spreadsheetml.sheet')) return 'spreadsheet';
    if (mimeType.includes('wordprocessingml.document')) return 'document';
    return null;
}

/** Whether this is one of the pre-2007 formats, which is worth saying differently from "no". */
export function isLegacyOfficeFile(filename: string): boolean {
    return LEGACY.test(filename);
}

/**
 * The file as text, or null when nothing here can read it.
 *
 * Every failure returns rather than throws. A file that cannot be read is a thing the person needs
 * telling about, not a chat turn that dies: the caller puts the note in the prompt and the agent
 * says it out loud.
 */
export async function extractFileText(
    bytes: Buffer, mimeType: string, filename: string, opts: ExtractOptions = {},
): Promise<ExtractedText | null> {
    const kind = extractableKind(mimeType, filename);
    if (!kind) return null;

    try {
        if (kind === 'spreadsheet') return await readSpreadsheet(bytes, opts.account);
        const text = kind === 'pdf'
            ? await readPdf(bytes, opts.pdfLimits ?? DEFAULT_PDF_READ_LIMITS)
            : extractDocxText(await safeUnzip(bytes, OFFICE_ZIP_LIMITS));
        return finish(text, kind);
    } catch (err) {
        if (err instanceof PdfLimitReached) {
            logger.warn(`[file-text] pdf text of ${filename} not read: ${err.message}`);
            return { text: '', kind, limit: err.limit, note: pdfLimitNote(filename, err) };
        }
        const why = err instanceof ZipSecurityError || (err instanceof TableFileError && err.code === 'NOT_A_TABLE')
            ? 'it does not open as one'
            : 'it could not be read';
        logger.warn(`[file-text] ${kind} extraction failed for ${filename}: ${(err as Error).message}`);
        // The person's own file name never reaches this node -- an attachment is stored under a
        // generated key -- so the sentence leads with WHAT the file is and carries the key only as
        // the identifier it is. The agent has the person's own name for it from the conversation.
        return {
            text: '', kind,
            note: `An attached ${NAME[kind]} (${filename}) was not read because ${why}. Say so, and offer to try it again.`,
        };
    }
}

/** Whole rows up to the text limit, and how many rows the workbook has when that is not all of them. */
async function readSpreadsheet(bytes: Buffer, account?: string): Promise<ExtractedText> {
    const { text, shown, total } = await previewTable(bytes, MAX_TEXT_BYTES, account ? { account } : {});
    if (!total) return finish('', 'spreadsheet');
    return {
        text, kind: 'spreadsheet',
        ...(shown < total ? { note: `Only ${count(shown)} of its ${count(total)} rows are shown here. Say so when an answer needs all of them.` } : {}),
    };
}

/**
 * A PDF's text layer.
 *
 * A scan has no text layer at all, and pdf.js answers that with an empty string rather than an
 * error. That case is caught by the emptiness check below and reported, because a person who
 * photographed a document needs to hear "this is a picture of text" and not silence.
 */
async function readPdf(bytes: Buffer, limits: PdfReadLimits): Promise<string> {
    // pdf.js inflates streams with no size limit; a PDF whose streams decode past the budget is not
    // handed to it (pdf-budget.ts), and one the budget cannot measure is read in a worker under the
    // time and memory limits (pdf-bounded.ts).
    const measure = await pdfDecodeMeasure(bytes);
    if (measure.verdict === 'over') throw new Error('the PDF\'s content decodes to more than 256 MB');
    if (measure.verdict === 'unmeasured' && limitsActive(limits)) {
        return normalisePdfText((await readPdfBounded(bytes, limits, { text: true })).text ?? '');
    }
    const { text } = await extractPdfText(new Uint8Array(bytes), { mergePages: true });
    return normalisePdfText(text);
}

/**
 * pdf.js's text with the spaces before a line end and the runs of empty lines taken out. Each line
 * but the last is trimmed in one pass (the last has no line end; trim() takes its spaces): the
 * regular expression this replaces, /[ \t]+\n/g, took time quadratic in a run of spaces that a
 * letter, not a line end, follows.
 */
export function normalisePdfText(text: string): string {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length - 1; i++) lines[i] = trimSpacesAndTabsEnd(lines[i]!);
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** What a reader is told when a PDF's text was not read at a limit. The file itself stays stored. */
export function pdfLimitNote(filename: string, err: PdfLimitReached): string {
    return `An attached PDF (${filename}) is stored, but its text was not read: ${err.message}, which this node sets for PDFs whose size it cannot check first. Say so: the file is kept, and only its text was not read.`;
}

/** The text of a PDF read elsewhere (pdf-bounded.ts), clipped and noted as extractFileText does. */
export function pdfTextResult(raw: string): ExtractedText {
    return finish(normalisePdfText(raw), 'pdf');
}

function finish(text: string, kind: ExtractableKind): ExtractedText {
    if (!text.trim()) {
        return {
            text: '', kind,
            note: kind === 'pdf'
                ? 'This PDF holds no text, which usually means it is a scan or a photograph of a page. Say so, and offer to read it as a picture instead.'
                : 'This file opened but held no text at all.',
        };
    }

    const buffer = Buffer.from(text, 'utf8');
    if (buffer.length <= MAX_TEXT_BYTES) return { text, kind };

    // Cut on a character boundary rather than a byte one: a multi-byte character split in half
    // arrives as a replacement character, and in a table that lands mid-value.
    const clipped = new TextDecoder('utf8').decode(buffer.subarray(0, MAX_TEXT_BYTES)).replace(/�$/, '');
    return {
        text: clipped,
        kind,
        note: `Only the first ${Math.round(MAX_TEXT_BYTES / 1024)} kB of this file is shown, out of ${Math.round(buffer.length / 1024)} kB.`,
    };
}
