/**
 * @file src/utils/document-file-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name a document the node renders is saved under. A person who downloads an
 *   invoice or a quote should not have to type what the file is: the name says the kind, the number
 *   and whose it is ("Tarjous T-0001 Keittiöremontti Alice Remontti Oy.pdf"). The service that knows
 *   the document names its parts; this builds one legal file name out of them. The route sends it
 *   with attachmentDisposition() (utils/file-download-headers.ts), which carries the non-ASCII
 *   letters in the RFC 5987 form.
 * @structure documentFileName(parts, extension)
 * @usage documentFileName(['Lasku', inv.invoiceNumber, inv.buyer.name, inv.seller.name], 'pdf')
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial: the invoice and quote PDFs were saved as "lasku-<n>.pdf" and
 *     "tarjous.pdf".
 */
import { trimEndOf } from './trim-end.js';

/**
 * The parts are joined with a space; an empty part is left out. The characters a file system
 * refuses (`\ / : * ? " < > |` and control characters) are removed, runs of spaces become one, and a
 * dot or space at the end goes (Windows refuses both). The stem is capped at 120 characters, so the
 * whole name stays under what any file system takes.
 */
export function documentFileName(parts: Array<string | null | undefined>, extension: string): string {
    const stem = trimEndOf(parts
        .map(p => String(p ?? '')
            // eslint-disable-next-line no-control-regex -- control characters cannot be part of a file name
            .replace(/[\\/:*?"<>|\x00-\x1F\x7F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim())
        .filter(Boolean)
        .join(' ')
        .slice(0, 120), '. ');
    return `${stem || 'document'}.${extension}`;
}
