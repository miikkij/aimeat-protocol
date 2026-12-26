/**
 * @file scripts/lib/fake-company-registers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Stand-ins for the two public registers a company check calls
 *   (src/services/company-verification/internal/registers.ts) and for the model that reads a trade register
 *   extract (signatories.ts), so the sandbox and an E2E run walk the whole feature with invented
 *   companies and no outside call. Served by the sandbox's local server (fake-mail-server.ts).
 *
 *   - YTJ: GET /registers/ytj/companies?businessId=… answers in the shape of the PRH open data
 *     interface v3. It knows the companies in KNOWN; any other id answers totalResults 0, as the real
 *     interface does for an id it does not know. The id in DOWN answers 503.
 *   - VIES: POST /registers/vies/check-vat-number answers in the shape of the Commission's REST
 *     interface: `valid` true for the VAT numbers of KNOWN, false for others, and the member state
 *     error body for the number in DOWN.
 *   - The extract reader: for the prompt that opens "You read a trade register extract" it finds the
 *     PDF in the request, reads the text of its uncompressed content stream and answers the JSON the
 *     prompt asks for, from the labelled lines of the sample extract (sampleExtractPdf). It reads no
 *     other layout: a file without those lines answers an empty list with a note.
 *
 *   Every name here is invented. No real register is called.
 * @structure KNOWN · DOWN · registerStandIn · sampleExtractPdf · extractChatAnswer
 * @usage const a = registerStandIn(path, method, url, body); if (a) json(res, a.status, a.body);
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #17).
 */

interface StandInCompany { businessId: string; vat: string; name: string; form: string; status: string; tradeRegister: string; situations: string[] }

/** The companies the stand-in registers know. The check digits are valid; the companies are not real. */
export const KNOWN: StandInCompany[] = [
  { businessId: '1234567-1', vat: 'FI12345671', name: 'Esimerkki Oy', form: 'Limited company', status: '2', tradeRegister: '1', situations: [] },
  { businessId: '7654321-2', vat: 'FI76543212', name: 'Vanha Paja Oy', form: 'Limited company', status: '2', tradeRegister: '4', situations: ['SELTILA'] },
];
/** The identifiers for which the stand-in registers do not answer. */
export const DOWN = { businessId: '9999999-2', vat: 'FI99999992' };

function ytjCompany(c: StandInCompany): Record<string, unknown> {
  return {
    businessId: { value: c.businessId, registrationDate: '2015-03-02', source: '3' },
    names: [
      { name: c.name, type: '1', registrationDate: '2015-03-02', version: 1, source: '1' },
      { name: `${c.name} (former)`, type: '1', registrationDate: '2010-01-01', endDate: '2015-03-01', version: 2, source: '1' },
    ],
    companyForms: [{ type: '16', descriptions: [{ languageCode: '1', description: 'Osakeyhtiö' }, { languageCode: '3', description: c.form }], registrationDate: '2015-03-02', version: 1, source: '1' }],
    companySituations: c.situations.map(type => ({ type, registrationDate: '2026-09-01', source: '1' })),
    tradeRegisterStatus: c.tradeRegister, status: c.status, registrationDate: '2015-03-02', lastModified: '2026-11-10T17:07:58',
  };
}

/** The answer of a stand-in register for this request, or null when the path is not one of theirs. */
export function registerStandIn(path: string, method: string, url: URL, body: Record<string, unknown>): { status: number; body: unknown } | null {
  if (path === '/registers/ytj/companies' && method === 'GET') {
    const id = url.searchParams.get('businessId') ?? '';
    if (id === DOWN.businessId) return { status: 503, body: { timestamp: new Date().toISOString(), message: 'Service unavailable', errorcode: 503 } };
    const hit = KNOWN.filter(c => c.businessId === id);
    return { status: 200, body: { totalResults: hit.length, companies: hit.map(ytjCompany) } };
  }
  if (path === '/registers/vies/check-vat-number' && method === 'POST') {
    const value = `${String(body.countryCode ?? '')}${String(body.vatNumber ?? '')}`;
    if (value === DOWN.vat) return { status: 200, body: { actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE', message: 'The member state service is unavailable.' }] } };
    const hit = KNOWN.find(c => c.vat === value);
    return {
      status: 200,
      body: {
        countryCode: body.countryCode, vatNumber: body.vatNumber, requestDate: new Date().toISOString(), valid: !!hit, requestIdentifier: '',
        name: hit ? hit.name : '', address: hit ? 'Esimerkkikatu 1\n00100 HELSINKI' : '',
        traderName: '---', traderStreet: '---', traderPostalCode: '---', traderCity: '---', traderCompanyType: '---',
      },
    };
  }
  return null;
}

/** The lines of the sample extract, for a company and its three invented signatories. */
export function sampleExtractLines(company = { name: 'Esimerkki Oy', businessId: '1234567-1' }): string[] {
  return [
    'KAUPPAREKISTERIOTE (hiekkalaatikon esimerkki, keksityt tiedot)',
    `Toiminimi: ${company.name}`,
    `Y-tunnus: ${company.businessId}`,
    'Otteen paiva: 12.11.2026',
    'Toimitusjohtaja: Alice Esimerkki',
    'Hallituksen puheenjohtaja: Bob Esimerkki',
    'Hallituksen jasen: Carol Esimerkki',
    'Toiminimen kirjoittaminen: Toimitusjohtaja yksin. Hallituksen jasenet kaksi yhdessa.',
  ];
}

/** A one-page PDF with the lines as plain text, in an uncompressed content stream. */
export function sampleExtractPdf(lines: string[] = sampleExtractLines()): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const stream = ['BT', '/F1 12 Tf', '50 780 Td', '16 TL', ...lines.map(l => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => { offsets.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

/** The opening words of the extract prompt (src/services/company-verification/signatories.ts extractPrompt). */
const EXTRACT_MARK = 'You read a trade register extract';

/** The text lines of the first PDF found anywhere in the request, or [] when there is none. */
function pdfLines(request: unknown): string[] {
  const raw = JSON.stringify(request);
  for (const m of raw.matchAll(/[A-Za-z0-9+/]{200,}={0,2}/g)) {
    const bytes = Buffer.from(m[0], 'base64');
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') continue;
    return [...bytes.toString('latin1').matchAll(/\(((?:[^()\\]|\\.)*)\)\s*Tj/g)].map(x => (x[1] as string).replace(/\\([()\\])/g, '$1'));
  }
  return [];
}

/**
 * The stand-in's reading of an extract: the JSON the prompt asks for, or null when the prompt is
 * not the extract prompt. No understanding: the labelled lines of the sample layout, by pattern.
 */
export function extractChatAnswer(prompt: string, request: unknown): string | null {
  if (!prompt.startsWith(EXTRACT_MARK)) return null;
  const lines = pdfLines(request);
  const valueOf = (label: string): string | null => {
    const line = lines.find(l => l.toLowerCase().startsWith(`${label.toLowerCase()}:`));
    return line ? line.slice(label.length + 1).trim() : null;
  };
  const ruleText = valueOf('Toiminimen kirjoittaminen');
  const rule = (ruleText ?? '').toLowerCase();
  const date = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(valueOf('Otteen paiva') ?? '');
  const roles: [string, string, 'alone' | 'together' | null][] = [
    ['Toimitusjohtaja', 'toimitusjohtaja yksin', rule.includes('toimitusjohtaja yksin') ? 'alone' : null],
    ['Hallituksen puheenjohtaja', 'puheenjohtaja yksin', rule.includes('puheenjohtaja yksin') ? 'alone' : rule.includes('kaksi yhdessa') ? 'together' : null],
    ['Hallituksen jasen', '', rule.includes('kaksi yhdessa') ? 'together' : null],
  ];
  const signatories = roles
    .map(([label, , how]) => ({ name: valueOf(label), role: label.replace('jasen', 'jäsen'), rule: how }))
    .filter(s => s.name && s.rule);
  return JSON.stringify({
    company_name: valueOf('Toiminimi'), business_id: valueOf('Y-tunnus'),
    extract_date: date ? `${date[3]}-${(date[2] as string).padStart(2, '0')}-${(date[1] as string).padStart(2, '0')}` : null,
    rule_text: ruleText, signatories,
    notes: signatories.length ? '' : 'The sandbox stand-in reads only the sample extract layout, and this file does not have it.',
  });
}
