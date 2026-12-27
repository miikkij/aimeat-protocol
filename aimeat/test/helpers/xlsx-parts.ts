/**
 * @file test/helpers/xlsx-parts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Workbooks written in the test: the parts by path for the readers that take them
 *   unpacked, and a real .xlsx for the ones that take a file.
 * @structure inline(ref, text) · sheetXml(rows) · workbookXml(names) · partsOf(files, chunk) · xlsxOf(files)
 * @usage const parts = partsOf(sheetXml(`<row r="1">${inline('A1', 'a')}</row>`));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { PassThrough } from 'node:stream';
import { ZipArchive } from 'archiver';
import type { Parts } from '../../src/services/table-file/internal/xlsx-rows.js';

export const inline = (ref: string, text: string): string => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;

/** One sheet, found by its file name because there is no workbook part. */
export const sheetXml = (rows: string): Record<string, string> => ({ 'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${rows}</sheetData></worksheet>` });

/** The workbook and its relations for sheets called `names`, in sheet1.xml, sheet2.xml and so on. */
export const workbookXml = (names: string[], pr = ''): Record<string, string> => ({
    'xl/workbook.xml': `<workbook>${pr}<sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
});

/** The parts as the ZIP gives them, `chunk` bytes at a time. */
export function partsOf(files: Record<string, string>, chunk = 1024 * 1024): Parts {
    return {
        names: new Set(Object.keys(files)),
        async *chunks(name) {
            const bytes = Buffer.from(files[name] ?? '');
            for (let i = 0; i < bytes.length; i += chunk) yield bytes.subarray(i, i + chunk);
        },
    };
}

export async function xlsxOf(files: Record<string, string>): Promise<Buffer> {
    const zip = new ZipArchive({ zlib: { level: 1 } });
    const out: Buffer[] = [];
    const to = new PassThrough();
    to.on('data', (c: Buffer) => out.push(c));
    const done = new Promise<void>((resolve, reject) => { to.on('end', resolve); zip.on('error', reject); });
    zip.pipe(to);
    for (const [name, text] of Object.entries(files)) zip.append(text, { name });
    await zip.finalize();
    await done;
    return Buffer.concat(out);
}
