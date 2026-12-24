/**
 * @file src/services/finance/export.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Accountant-facing exports: voucher and invoice CSVs (semicolon-separated,
 *   comma decimals — the format Finnish bookkeeping software imports without a mapping
 *   step) and a ZIP bundle of Finvoice XML documents. The ZIP is a hand-rolled STORE-only
 *   (no compression) writer over node:zlib crc32 — XML this small doesn't justify a
 *   dependency, and store-only ZIPs open everywhere.
 *
 *   EVERY ROW, A PIECE AT A TIME. Each export is an async generator of the pieces of its file: the rows
 *   are read a page at a time (book-rows.ts) and one piece is in memory, however many rows there are.
 *
 *   THE EURO COLUMNS HOLD EUROS. An amount in another currency is empty there, and every row has its
 *   amounts in its own currency in the last columns, so a sum of a euro column never adds dollars.
 *
 *   THE ZIP SAYS WHAT IT LACKS. An invoice that cannot be written as a Finvoice is named with the reason
 *   in puuttuvat-laskut.txt, and two invoices with one number get a file each.
 * @structure vouchersCsv · invoicesCsv · finvoiceEntries · zipStream (store-only ZIP writer) · MAX_ZIP_ENTRIES
 * @usage await pipeline(Readable.from(vouchersCsv(eachVoucher(storage, query))), res);
 * @version-history
 *   v2.0.1 — 2026-12-24 — The paid column of the invoice CSV has the day the payment's voucher has
 *     (business-day.ts dayReader). It had the UTC day.
 *   v2.0.0 — 2026-12-23 — Streams of every row in place of one buffer of at most 10,000; text a spreadsheet
 *     would run as a formula is text; euro columns hold euros; the ZIP names what it lacks and gives each
 *     invoice its own file (security review portion 44: F-cbf6ddec86, F-b3ef4f2140, F-2e6f36025c).
 *   v1.0.0 — 2026-08-06 — Company-in-a-box phase 1.
 */
import { crc32 } from 'node:zlib';
import type { Storage } from '../../storage/interface.js';
import type { VoucherRecord, InvoiceRecord } from '../../models/finance-schemas.js';
import { csvCell } from '../../utils/csv-cell.js';
import { originalNumberOf } from './credit-notes.js';
import { FinanceError } from './errors.js';
import { buildFinvoiceXml } from './finvoice.js';

/** Cents → "1234,56" for CSV (Finnish locale comma decimal). */
function euros(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

/** The amount for a column named _eur: empty when the money is in another currency. */
const onlyEuros = (minor: number, currency: string): string => (currency.toUpperCase() === 'EUR' ? euros(minor) : '');

const row = (cells: (string | number | null | undefined)[]): string => `${cells.map((c) => csvCell(c, { separator: ';' })).join(';')}\r\n`;

/** The byte order mark, so Excel opens UTF-8 with ä/ö intact. */
const BOM = String.fromCharCode(0xFEFF);

/** Voucher journal CSV: one row per voucher, VAT itemized per code in packed columns. */
export async function* vouchersCsv(vouchers: AsyncIterable<VoucherRecord>): AsyncGenerator<string> {
  yield BOM + row([
    'tositenumero', 'paivays', 'selite', 'suunta', 'lahde', 'summa_eur', 'valuutta',
    'alv_erittely', 'vastapuoli', 'lasku_id', 'tracking_code', 'ulkoinen_viite', 'liitteet', 'korjaa_tositteen',
    'summa_valuutassa',
  ]);
  for await (const v of vouchers) {
    yield row([
      v.voucherNumber, v.date, v.description,
      v.direction === 'income' ? 'tulo' : (v.direction === 'transfer' ? 'siirto' : 'meno'),
      v.source, onlyEuros(v.amountMinor, v.currency), v.currency,
      v.vatBreakdown.map((e) => `${(e.vatRateBp / 100).toString().replace('.', ',')}%: netto ${euros(e.netMinor)} alv ${euros(e.vatMinor)}`).join(' | '),
      v.counterparty, v.invoiceId, v.trackingCode, v.externalRef,
      v.attachments.length, v.reversesVoucherId,
      euros(v.amountMinor),
    ]);
  }
}

/** Invoice ledger CSV: one row per invoice. `dayOf` is the owner's dayReader() (business-day.ts). */
export async function* invoicesCsv(
  invoices: AsyncIterable<InvoiceRecord>, dayOf: (seller: InvoiceRecord['seller'], instant: string) => string,
): AsyncGenerator<string> {
  yield BOM + row([
    'laskunumero', 'tyyppi', 'tila', 'laskun_paivays', 'erapaiva', 'viitenumero',
    'ostaja', 'ostajan_ytunnus', 'netto_eur', 'alv_eur', 'brutto_eur', 'valuutta',
    'maksettu', 'toimitustapa', 'hyvittaa_laskun',
    'netto_valuutassa', 'alv_valuutassa', 'brutto_valuutassa',
  ]);
  for await (const i of invoices) {
    yield row([
      i.invoiceNumber ?? `(luonnos ${i.id.slice(0, 8)})`,
      i.type === 'credit_note' ? 'hyvityslasku' : 'lasku',
      i.status, i.invoiceDate, i.dueDate, i.referenceNumber,
      i.buyer.name, i.buyer.businessId,
      onlyEuros(i.totalNetMinor, i.currency), onlyEuros(i.totalVatMinor, i.currency), onlyEuros(i.totalGrossMinor, i.currency), i.currency,
      i.paidAt ? dayOf(i.seller, i.paidAt) : '', i.deliveryMethod, i.creditsInvoiceId,
      euros(i.totalNetMinor), euros(i.totalVatMinor), euros(i.totalGrossMinor),
    ]);
  }
}

export interface ZipEntry {
  /** Entry filename (forward slashes, UTF-8). */
  name: string;
  data: Buffer;
}

/** The invoices as Finvoice files, and last a list of the ones that have no file when there are any. */
export async function* finvoiceEntries(storage: Storage, invoices: AsyncIterable<InvoiceRecord>): AsyncGenerator<ZipEntry> {
  const used = new Set<string>();
  const missing: string[] = [];
  for await (const inv of invoices) {
    let xml: string;
    try {
      xml = buildFinvoiceXml(inv, { originalInvoiceNumber: await originalNumberOf(storage, inv) });
    } catch (e) {
      if (!(e instanceof FinanceError)) throw e;
      missing.push(`${inv.invoiceNumber ?? inv.id} (${inv.invoiceDate ?? ''}, ${inv.buyer.name}): ${e.message}`);
      continue;
    }
    // Two companies of one owner both have an invoice 2026-1.
    const plain = `finvoice-${inv.invoiceNumber}.xml`;
    const name = used.has(plain) ? `finvoice-${inv.invoiceNumber}-${inv.id.slice(0, 8)}.xml` : plain;
    used.add(name);
    yield { name, data: Buffer.from(xml, 'utf-8') };
  }
  if (missing.length > 0) {
    const text = ['Näistä laskuista ei ole Finvoice-tiedostoa. These invoices have no Finvoice file.', '', ...missing, ''].join('\r\n');
    yield { name: 'puuttuvat-laskut.txt', data: Buffer.from(BOM + text, 'utf-8') };
  }
}

/** A ZIP of this layout counts its files in 16 bits; one place is left for the list of missing ones. */
export const MAX_ZIP_ENTRIES = 0xFFFF - 1;

/**
 * Store-only ZIP writer (PKZIP 2.0 layout, UTF-8 filename flag), one piece at a time. Enough for a bundle
 * of XML files; every unzip tool reads it. DOS timestamps are fixed to the build moment. Only the
 * directory of names at the end is kept while the files go by.
 */
export async function* zipStream(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Buffer> {
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  const centralParts: Buffer[] = [];
  let count = 0;
  let offset = 0;

  for await (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf-8');
    const crc = crc32(entry.data) >>> 0;
    const size = entry.data.length;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);      // local file header signature
    local.writeUInt16LE(20, 4);              // version needed
    local.writeUInt16LE(0x0800, 6);          // flags: UTF-8 filenames
    local.writeUInt16LE(0, 8);               // method: store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);           // compressed = uncompressed (store)
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);              // extra length
    yield Buffer.concat([local, nameBuf, entry.data]);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);    // central directory signature
    central.writeUInt16LE(20, 4);            // version made by
    central.writeUInt16LE(20, 6);            // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    // extra(30)=0, comment(32)=0, disk(34)=0, internal attrs(36)=0, external attrs(38)=0
    central.writeUInt32LE(offset, 42);       // local header offset
    centralParts.push(central, nameBuf);

    offset += 30 + nameBuf.length + size;
    count += 1;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);          // end of central directory
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([...centralParts, end]);
}
