/**
 * @file datafile/index.js
 * @description The aimeat-datafile library: AIMEAT.datafile. A person's own data out of an app as a
 *   JSON file or a CSV a spreadsheet opens right, and a file back in, read, checked and shown before
 *   anything is saved. No node calls: the file goes between the page and the person's device.
 *
 *   WHY IT EXISTS. Measured on 283 public apps on 2026-12-19: 48 built a file download by hand
 *   (42 of them JSON, 9 CSV) and 28 read a file in by hand (21 of them a JSON backup). 5 of the 9
 *   CSV exports wrote no byte-order mark, so Excel showed ä and ö wrong, and none of the imports
 *   showed the person what would be saved before it was. This is that code once.
 *
 *   NOT A DATA PACKAGE. aimeat-datapackage publishes a table on the node with an address, a
 *   version and provenance; this library hands a file to the person and takes one back.
 * @structure saveJson · saveCsv · toJson · toCsv · pick · read · parse · preview · attach('datafile', …)
 * @usage
 *   <script src="/v1/libs/aimeat-datafile.js"></script>
 *   AIMEAT.datafile.saveCsv(rows, { name: 'expenses' });                // expenses.csv, opens in Excel
 *   AIMEAT.datafile.saveJson(all, { app: 'expenses', version: 2 });   // a backup this app reads back
 *   const r = await AIMEAT.datafile.pick({ app: 'expenses', columns: { amount: 'number' } });
 *   if (r) AIMEAT.datafile.preview('#import', r, { onSave: rows => store(rows) });
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-tietojen-vientiin-ja-tuontiin-json-csv).
 */
import { attach } from '../_core/namespace.js';
import { toCsv, toJson, saveCsv, saveJson } from './write.js';
import { parse, read, pick } from './read.js';
import { preview } from './preview.js';

const datafile = {
  version: '1.0.0',
  saveJson,
  saveCsv,
  toJson,
  toCsv,
  pick,
  read,
  parse,
  preview,
};

attach('datafile', datafile);
