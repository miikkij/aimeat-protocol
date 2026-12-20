/**
 * @file sdk-datafile.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The registry entry of aimeat-datafile.js: a person's own data out of an app as a JSON
 *   file or a CSV a spreadsheet opens right, and a file back in, read, checked and shown before the
 *   app saves anything. Its own file because library-packs/sdk.ts is near the line ceiling.
 * @structure DATAFILE_PACKS
 * @usage Spread into SDK_PACKS by library-packs/sdk.ts.
 * @version-history
 *   v1.0.0 - 2026-12-20 - Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import type { LibraryPack } from './types.js';

export const DATAFILE_PACKS: LibraryPack[] = [
  {
    id: 'aimeat-datafile',
    kind: 'sdk',
    category: 'core',
    title: 'Data files in and out (JSON, CSV)',
    description: 'Export a person\'s data as a JSON file or a CSV that Excel opens right (UTF-8 with a byte-order mark, the separator and decimal mark of their region, formula-safe text), and read a JSON or CSV file back in: the encoding found, each column typed and checked, every problem named with its row, and a preview before the app saves anything.',
    url: '/v1/libs/aimeat-datafile.js',
    include: ['<script src="{{BASE_URL}}/v1/libs/aimeat-datafile.js"></script>'],
    requires: [],
    license: 'MIT',
    apiSurface: 'AIMEAT.datafile',
    status: 'preview',
    modelTier: 'needs-doc',
    interviewTriggers: ['export', 'import', 'download', 'backup', 'csv', 'excel', 'json file', 'vienti', 'tuonti', 'varmuuskopio', 'lataa tiedostona', 'exportar', 'importar', 'copia de seguridad'],
    sizeEstimate: '~28KB',
    promptGroup: 'core',
    promptLine: '- aimeat-datafile.js: a person\'s data out as a JSON backup or a CSV Excel opens right, and a JSON or CSV file back in, typed, checked and previewed before saving (`AIMEAT.datafile`). No node calls.',
    aiDoc: 'AIMEAT.datafile moves a person\'s own data between the app and a file on their device. It makes no node call and stores nothing: the app decides where the rows come from and where confirmed rows are saved (AIMEAT.data, the app space, a workspace).\n'
      + 'THE CALLS, WITH THEIR ARGUMENTS AND ANSWERS. Writing (in the browser, a download starts at once): saveCsv(rows, { name?, columns?, separator?, decimal?, safe?, bom? }) → { name, bytes, rows, columns, separator }; saveJson(data, { name?, app?, version? }) → { name, bytes }; toCsv(rows, opts?) → the CSV text without the byte-order mark; toJson(data, { app?, version? }) → the JSON text. Reading (never throws on a file; only a call without a file throws): pick({ accept?: ["json","csv"], ...read options }) → Promise of a result, or null when the person cancels (call it from a click: a browser opens a file picker only on the person\'s own gesture); read(file, read options?) → Promise of a result, for a File from a drop zone or a file field; parse(text, read options?) → a result, for text already in hand (pasted); preview(target, result, { onSave(rows, result), onCancel?, partial?, limit?, title?, lang? }) → { el, destroy() } draws the check before saving.\n'
      + 'READ OPTIONS: kind ("json" | "csv"; else from the file name, else from the first character), columns ({ amount: "number", count: "integer", due: "date", paid: "boolean", note: "string" }: each listed column is turned into its type), required (["name"]), check(row, index) → a sentence when the row is wrong, else null, app and version (expect a backup saveJson wrote), maxBytes (default 10 MB), separator (else sniffed from the header line), lang ("en" | "fi" | "es"; else the page language).\n'
      + 'A RESULT: { ok, kind, name, encoding, separator, data, rows, rowNumbers, columns, good, errors: [{ row, column?, code, message }], meta }. rows is a list of objects (null for JSON that is not a list of objects; then data holds it). good is the rows no problem names. message is a sentence in the person\'s language ("Row 4: amount is not a number (12 e)."). Row numbers are the ones the person sees: in a CSV the header is row 1 and the first data row is row 2; in a JSON list the first item is row 1; row 0 is the whole file (too big, not JSON, another app\'s backup). codes: empty, tooBig, unknownKind, notJson, notRows, wrongApp, newerVersion, missingColumn, fieldCount, required, number, integer, date, boolean, check.\n'
      + 'A CSV FOR A SPREADSHEET. saveCsv writes UTF-8 with a byte-order mark, so Excel shows ä and ö right; separator "auto" (the default) is ";" with a decimal comma where the person\'s region writes 1,5 (Finland, most of Europe) and "," with a decimal point elsewhere, read from the person\'s profile through aimeat-auth when it is loaded, else the browser; text that starts with = + - @ or a tab gets a leading apostrophe so a spreadsheet does not run it as a formula (safe: false turns it off; a number is never changed). columns: ["name", { key: "price", label: "Hinta" }, { label: "Total", value: (row, i) => row.qty * row.price }]; without columns, every field of the rows in the order it first appears. A list or an object in a cell is written as JSON, a Date as ISO 8601.\n'
      + 'A JSON BACKUP. saveJson(all, { app: "expenses", version: 2 }) wraps the data as { "aimeat_export": { app, version, saved_at }, "data": ... }; parse or pick with { app: "expenses", version: 2 } unwraps it, refuses another app\'s backup (wrongApp) and one from a newer version (newerVersion), and answers meta.version so the app can move an older shape forward. A JSON file without the envelope is read as it is.\n'
      + 'READING IS FORGIVING WHERE A SPREADSHEET IS, AND STRICT WHERE A GUESS COSTS. The encoding is found: a UTF-8 or UTF-16 byte-order mark, else UTF-8 when the bytes are valid UTF-8, else Windows-1252 (what Excel on a Finnish Windows writes as CSV). A number is read the way its writer meant it ("1 234,50" and "1,234.50" are 1234.5; in a semicolon file "1,5" is 1.5); "1,000", which two writers read a thousand times apart, is refused rather than guessed. A date is answered as "2026-12-31" from "2026-12-31" or "31.12.2026" (with a time as "2026-12-31T09:30"), never as a Date, so no time zone moves it. Yes and no read in English, Finnish and Spanish (kyllä/ei, sí/no, true/false, 1/0, x). An empty cell is null.\n'
      + 'THE FLOW: a button "Import" calls const r = await AIMEAT.datafile.pick({ app: "expenses", columns: { amount: "number", date: "date" }, required: ["amount"] }); if (r) AIMEAT.datafile.preview("#import", r, { onSave: rows => saveAll(rows), partial: true }). preview shows how many rows came from which file, every problem with its row, the first 20 rows with the wrong cells marked, and Save and Cancel; Save is held while a problem stands, and with partial: true it saves the rows without problems. A promise from onSave holds the button busy, and its refusal is said under it. Never write the rows before the person pressed Save.\n'
      + 'NOT THIS LIBRARY: publishing a table on the node with an address, versions and provenance is aimeat-datapackage. A picture to download is a canvas\'s toBlob. Printing or a PDF is aimeat-print.',
    changelog: [{ version: '1.0.0', date: '2026-12-20', summary: 'JSON and CSV export that a spreadsheet opens right, and import with the encoding found, typed columns, problems per row and a preview before saving.' }],
  },
];
