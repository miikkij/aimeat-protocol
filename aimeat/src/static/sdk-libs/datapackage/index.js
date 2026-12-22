/**
 * @file datapackage/index.js
 * @description The aimeat-datapackage library — AIMEAT.datapackage. Build, check, publish and read
 *   a Frictionless Data Package with AIMEAT provenance, without an app parsing CSV, inferring a
 *   type, computing a hash or assembling a provenance block itself.
 *
 *   IT IS A CLIENT, NOT A SECOND IMPLEMENTATION, and that is the whole design. A package's identity
 *   is a content hash: two pieces of code that compute it differently produce two identities for the
 *   same bytes, and every consumer pinned to a hash breaks silently. This node has already paid for
 *   that shape once, which is why `ctx.hash` is published as source (EXT_HASH_REFERENCE_JS) rather
 *   than described. So the inference, the quality gate, the canonical CSV and the hash all happen on
 *   the server, in services/datapackage/, and this library carries the rows there and brings the
 *   answer back. An app, an extension and an agent therefore cannot disagree about what a package is.
 *
 *   WHAT AN APP STILL GETS LOCALLY: the shape of the work. `create()` gives a small builder so a
 *   page can accumulate resources and provenance as the user fills a form, `validate()` shows the
 *   row and the column before anything is stored, and `publish()` is one call at the end.
 *
 *   THE ADDRESS IS NOT THIS LIBRARY. Every answer carries `descriptorUrl` — a permanent, auth-free,
 *   range-readable /v1/pub URL. That is what you give to DuckDB, pandas, frictionless-py, Excel or a
 *   person. Reading a package back through here is a convenience for a UI, not the road.
 * @structure makeSession/authFetch · DataPackageBuilder (create) · publish/validate/inferSchema ·
 *   list/links/open/rows/exportAs · attach('datapackage', …)
 * @usage
 *   <script src="/v1/libs/aimeat-auth.js"></script>
 *   <script src="/v1/libs/aimeat-datapackage.js"></script>
 *   const pkg = AIMEAT.datapackage.create({ name: 'laake-weekly' });
 *   pkg.addResource('rows', rows);                    // schema inferred unless you declare one
 *   const check = await pkg.validate();               // { ok, issues:[{row, field, message}], schemas }
 *   pkg.changes('Added the sentiment column');
 *   const out = await pkg.publish();                  // { packageId, contentHash, descriptorUrl }
 * @version-history
 *   v1.4.0 — 2026-12-23 — rows() searches: from, to, filter and orderby; an unknown option is an Error.
 *     content() says what the rows are.
 *   v1.0.0 — 2026-08-15 — Initial (TARGET-063 vaihe 1, B1).
 *   v1.1.0 — 2026-08-15 — Three session.fetch contract errors fixed against a real browser (see call()),
 *                         and parseTable() added so an app does not rebuild paste handling.
 *   v1.2.0 — 2026-08-16 — versions(): a package's history, each entry with the explanation it was
 *                         published with, so an app can show a chain rather than a hash.
 *   v1.3.0 — 2026-12-22 — links(): which app a data product comes from and who reads it.
 *   2026-12-20 — parseTable's byte-order mark, separator sniff and record reader moved to
 *                _core/csv.js by extraction, shared with aimeat-datafile. Same answers.
 *   2026-12-14 — urlFor()'s comment sends a spreadsheet program to the OData feed, not the CSV
 *                (decision 3 of 2026-12-14). No code change.
 */
import { makeSession } from '../_core/session.js';
const { authFetch } = makeSession('aimeat-datapackage.js');
import { attach } from '../_core/namespace.js';
import { stripBom, sniffSeparator, csvRecords } from '../_core/csv.js';

/**
 * Unwrap the node envelope and turn a refusal into a thrown Error carrying `.code` and `.issues`.
 *
 * THREE THINGS ABOUT `session.fetch` THAT THIS FUNCTION GOT WRONG ON THE FIRST PASS, all of them
 * invisible to a server-side test and all three caught the moment a real browser loaded the page:
 *   - it returns the PARSED envelope, not a `Response`. Calling `.json()` on it throws, and a
 *     swallowed throw here made every call answer `null`.
 *   - it does NOT throw on an error status — it hands back the envelope so a caller can look. So
 *     the refusal has to be read here, from `ok`/`error`, or a 422 reads as success.
 *   - it sets `Content-Type: application/json` itself. Passing our own duplicates the header and
 *     the body arrives empty at the route.
 */
async function call(path, opts) {
  const body = await authFetch(path, opts);
  if (!body || body.ok === false || body.error) {
    const err = (body && body.error) || { code: 'REQUEST_FAILED', message: 'The request did not answer.' };
    /** @type {Error & { code?: string, issues?: any[] }} */
    const e = new Error(err.message || 'Request failed');
    e.code = err.code;
    // The quality gate's coordinates, so a page can point at the cell rather than say "invalid".
    e.issues = (err.details && err.details.issues) || [];
    throw e;
  }
  return body.data !== undefined ? body.data : body;
}

/**
 * A package under construction. Holds nothing but what you put in it — no rows are sent anywhere
 * until you call validate() or publish().
 */
class DataPackageBuilder {
  constructor(meta) {
    this._meta = meta || {};
    this._resources = [];
    this._changes = '';
    this._provenance = {};
  }

  /**
   * Add one tabular resource.
   *
   * `opts.schema` omitted means INFER, and inference is a PROPOSAL: the published descriptor records
   * `schemaSource: 'inferred'`, so a consumer can see that nobody confirmed the types. Call
   * inferSchema() first, show the result to the person publishing, and pass the corrected schema
   * here to publish as `declared`.
   */
  addResource(name, rows, opts) {
    const o = opts || {};
    this._resources.push({
      name,
      rows: rows || [],
      ...(o.schema ? { schema: o.schema } : {}),
      ...(o.title ? { title: o.title } : {}),
      ...(o.description ? { description: o.description } : {}),
    });
    return this;
  }

  /** REQUIRED before publish: what moved against the previous version and why. */
  changes(text) { this._changes = String(text || ''); return this; }

  /** Origin, legal basis and licence. The owner is responsible for what they publish; this is where
   *  they say where it came from and on what terms. */
  provenance(block) { this._provenance = Object.assign({}, this._provenance, block || {}); return this; }

  /** What the rows are: `{ kind: 'current' | 'time_series' | 'events', time_column? }`. The last two name
   *  the date column that says when each row is from, and a reader then searches by period. */
  content(what) { this._content = what; return this; }

  /** How many old versions to keep, by count or by months. */
  retention(policy) { this._retentionPolicy = policy; return this; }

  /** What the producer was asked for — the window, the keywords. Travels in the descriptor. */
  parameters(params) { this._parameters = params; return this; }

  /** Run the quality gate WITHOUT publishing. Answers `{ ok, issues, schemas }`; `issues` name the
   *  resource, the row and the field, which is what lets a page highlight the cell. */
  validate() {
    return call('/v1/datapackages/validate', {
      method: 'POST',
      body: JSON.stringify({ resources: this._resources }),
    });
  }

  /**
   * Publish one version. THROWS when the gate refuses, with `.code === 'QUALITY_GATE'` and `.issues`
   * carrying the coordinates — nothing was written, and the package stands on its previous version.
   *
   * `unchanged: true` in the answer means these exact bytes were already published: the address
   * already holds them, and no new version was created. Say "no change" rather than "updated".
   */
  publish() {
    return call('/v1/datapackages', {
      method: 'POST',
      body: JSON.stringify(Object.assign({}, this._meta, {
        changes: this._changes,
        resources: this._resources,
        provenance: this._provenance,
        ...(this._parameters ? { parameters: this._parameters } : {}),
        ...(this._content ? { content: this._content } : {}),
        ...(this._retentionPolicy ? { retentionPolicy: this._retentionPolicy } : {}),
      })),
    });
  }
}

/**
 * Turn a pasted table into rows: CSV, TSV, semicolon-separated, or a JSON array of objects.
 *
 * THIS IS INPUT HANDLING, NOT THE CANONICAL READER, and the distinction is the whole reason it can
 * live in the browser. It is deliberately lenient — it sniffs the delimiter, tolerates a BOM, CRLF
 * and a ragged last line — because it is reading whatever a person pasted out of a spreadsheet. The
 * canonical CSV reader is on the server and is deliberately exact, because it reads bytes this node
 * itself wrote and hashed. Two parsers with two jobs; only one of them decides what a package IS.
 *
 * It lives here rather than in each app because otherwise every app rebuilds it, which is the exact
 * duplication this library exists to prevent.
 */
function parseTable(text) {
  const raw = stripBom(String(text || '')).trim();
  if (!raw) return [];
  if (raw[0] === '[' || raw[0] === '{') {
    const parsed = JSON.parse(raw);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    if (!rows.every(r => r && typeof r === 'object' && !Array.isArray(r))) {
      throw new Error('A JSON table must be an array of objects, one per row.');
    }
    return rows;
  }
  // The separator from the HEADER line, and the records, from the one reader two libraries share
  // (_core/csv.js).
  const records = csvRecords(raw, sniffSeparator(raw));
  if (!records.length) return [];

  const header = records[0].map((h, i) => (h.trim() || `column_${i + 1}`));
  return records.slice(1)
    .filter(r => r.length > 1 || (r[0] ?? '') !== '')
    .map(r => {
      const row = {};
      // Values stay STRINGS here. Typing them is the server's job — a browser that eagerly turned
      // "001000" into a number would destroy exactly the identifier the type inference protects.
      for (let c = 0; c < header.length; c++) row[header[c]] = (r[c] ?? '') === '' ? null : r[c];
      return row;
    });
}

/** What rows() reads (src/services/datapackage/search.ts has the same list). */
const SEARCH_OPTIONS = ['from', 'to', 'filter', 'orderby', 'select', 'offset', 'limit'];

const datapackage = {
  /** Start a package. `meta` is `{ name, title?, description? }`; the name is an address segment. */
  create(meta) { return new DataPackageBuilder(meta); },

  /** CSV / TSV / semicolon / JSON text → rows. See parseTable above for why it is lenient. */
  parseTable(text) { return parseTable(text); },

  /** The type proposal for a set of rows, without publishing anything. Show it to the publisher. */
  inferSchema(rows) {
    return call('/v1/datapackages/validate', {
      method: 'POST',
      body: JSON.stringify({ resources: [{ name: 'preview', rows: rows || [] }] }),
    }).then(d => d.schemas.preview);
  },

  /** One-shot publish for a caller that has everything already. Same refusal behaviour as the builder. */
  publish(input) {
    return call('/v1/datapackages', {
      method: 'POST', body: JSON.stringify(input || {}),
    });
  },

  /** The caller's own packages, newest version each, with `lastError` when the last run failed. */
  list() { return call('/v1/datapackages', { method: 'GET' }); },

  /**
   * How apps and data products connect: which app a data product's data comes from, and which apps and
   * data products read it. The node works both out from the product definitions and the apps' data maps;
   * an app states nothing for this.
   *
   *   links()                 → { products: [{ name, title, visibility, origins, consumers }] }, the
   *                             signed-in person's whole network
   *   links({ product })      → { product, origins, consumers }, with the table and the columns each reads
   *   links({ app: 'o/name' }) → { app, products, reads, reads_not_public }: what is made from the app
   *                             and what it reads
   *
   * An origin or a consumer is { kind: 'app' | 'product', ref, title? }. The first two need the
   * permission storage:read. The third answers anybody for a public app: public products only, with no
   * `consumers`, unless the caller is the app's owner with storage:read.
   */
  async links(of) {
    const o = of || {};
    if (o.app) {
      const cut = String(o.app).indexOf('/');
      if (cut < 1) throw new Error('links() needs an app as "owner/name"');
      const d = await call('/v1/datamap/apps/' + encodeURIComponent(o.app.slice(0, cut)) + '/' + encodeURIComponent(o.app.slice(cut + 1)), { method: 'GET' });
      return { app: d.app, products: d.data_products || [], reads: (d.data_map && d.data_map.reads) || [], reads_not_public: d.reads_not_public || 0 };
    }
    if (o.product) {
      const d = await call('/v1/dataproducts/' + encodeURIComponent(o.product), { method: 'GET' });
      return { product: o.product, origins: d.origins || [], consumers: d.consumers || [] };
    }
    const d = await call('/v1/dataproducts', { method: 'GET' });
    return { products: (d.products || []).map(p => ({ name: p.name, title: p.title, visibility: p.visibility, origins: p.origins || [], consumers: p.consumer_refs || [] })) };
  },

  /**
   * Every version of one package, newest first:`{ contentHash, at, current, changes, rowCount,
   * bytes, descriptorUrl, supersedes }`.
   *
   * `changes` is why this is worth showing rather than a list of hashes — it is the sentence the
   * producer had to write to publish at all. Pin any of them by passing
   * `pkg:owner/name@<contentHash>` to open() or rows().
   */
  versions(ref) {
    const p = parseRef(ref);
    if (!p) return Promise.reject(new Error('versions() needs a reference like "pkg:owner/name"'));
    return call('/v1/datapackages/' + encodeURIComponent(p.owner) + '/' + encodeURIComponent(p.name) + '/versions',
      { method: 'GET' });
  },

  /** A descriptor. `ref` is `pkg:owner/name`, optionally `@sha256:…` to pin a version. */
  open(ref) {
    const p = parseRef(ref);
    if (!p) return Promise.reject(new Error('open() needs a reference like "pkg:owner/name" or "pkg:owner/name@sha256:…"'));
    const q = p.version ? ('?version=' + encodeURIComponent(p.version)) : '';
    return call('/v1/datapackages/' + encodeURIComponent(p.owner) + '/' + encodeURIComponent(p.name) + q, { method: 'GET' });
  },

  /**
   * The rows that pass a search, one window of them: `{ rows, total, schema }`, total being every row
   * that passes. The options, all of them optional:
   *
   *   from, to    days, 'YYYY-MM-DD', both included. For a package that names a time column: open()
   *               shows it at descriptor.aimeat.content.timeColumn, and the days it covers at
   *               descriptor.resources[].period.
   *   filter      "severity eq 'high' and open gt 10", "contains(tolower(name),'x')"
   *   orderby     'date desc, name'
   *   select      ['date', 'open']
   *   offset, limit   the window (500 rows unless limit says, 5 000 at most)
   *
   * An option it does not know, and a condition the node cannot run, is an Error. For the whole table
   * use the CSV address: it is permanent, needs no session and answers byte ranges.
   */
  rows(ref, resource, opts) {
    const p = parseRef(ref);
    if (!p) return Promise.reject(new Error('rows() needs a reference like "pkg:owner/name"'));
    const o = opts || {};
    // Refused here, because an option that never left the page would answer more rows than were asked for.
    const unknown = Object.keys(o).filter(k => !SEARCH_OPTIONS.includes(k));
    if (unknown.length) return Promise.reject(new Error('rows() does not know the option ' + unknown.join(', ') + '. It reads ' + SEARCH_OPTIONS.join(', ') + '; a condition goes into filter.'));
    const qs = [];
    if (p.version) qs.push('version=' + encodeURIComponent(p.version));
    if (o.offset != null) qs.push('offset=' + encodeURIComponent(o.offset));
    if (o.limit != null) qs.push('limit=' + encodeURIComponent(o.limit));
    if (o.select && o.select.length) qs.push('select=' + encodeURIComponent(o.select.join(',')));
    for (const k of ['from', 'to', 'filter', 'orderby']) if (o[k]) qs.push(k + '=' + encodeURIComponent(o[k]));
    const q = qs.length ? ('?' + qs.join('&')) : '';
    return call('/v1/datapackages/' + encodeURIComponent(p.owner) + '/' + encodeURIComponent(p.name)
      + '/rows/' + encodeURIComponent(resource) + q, { method: 'GET' });
  },

  /**
   * The permanent, session-free address of one resource's CSV — what you hand to DuckDB, pandas or
   * a person with a download button. A spreadsheet program opens the OData feed instead
   * (/v1/odata/{owner}/{name}): the CSV keeps every value as published, so a spreadsheet may run a
   * cell that starts with =, +, - or @ as a formula.
   *
   * Derived from the descriptor rather than assembled from parts, because the descriptor's
   * `resources[].path` is the authority on where a resource lives and a hand-built URL would be a
   * second opinion about it.
   */
  urlFor(descriptorResponse, resource) {
    const d = descriptorResponse && (descriptorResponse.descriptor || descriptorResponse);
    if (!d || !d.resources) return null;
    const r = d.resources.find(x => x.name === resource);
    const base = descriptorResponse && descriptorResponse.descriptor_url;
    if (!r || !base) return null;
    return base.replace(/datapackage\.json$/, '') + r.path.split('/').map(encodeURIComponent).join('/');
  },

  /**
   * Turn a resource into a file the person can keep. CSV is handed over as its permanent URL — no
   * download, no copy, the address IS the file. JSON is derived in the browser from a row read.
   *
   * There is no XLSX here yet, and it is left out rather than half-done: a spreadsheet writer is a
   * vendored dependency this node does not carry, and emitting a CSV named .xlsx would be exactly
   * the covering fallback this whole format exists to avoid.
   */
  async exportAs(ref, resource, format) {
    const fmt = String(format || 'csv').toLowerCase();
    const opened = await this.open(ref);
    if (fmt === 'csv') return { url: this.urlFor(opened, resource), format: 'csv' };
    if (fmt === 'json') {
      const all = [];
      let offset = 0;
      for (;;) {
        const page = await this.rows(ref, resource, { offset, limit: 5000 });
        all.push.apply(all, page.rows);
        offset += page.rows.length;
        if (offset >= page.total || page.rows.length === 0) break;
      }
      const blob = new Blob([JSON.stringify(all, null, 2)], { type: 'application/json' });
      return { url: URL.createObjectURL(blob), format: 'json', rows: all.length };
    }
    throw new Error('exportAs supports "csv" (the permanent URL) and "json". '
      + 'XLSX needs a spreadsheet writer this node does not vendor yet, and a CSV named .xlsx would be a lie.');
  },
};

/** `pkg:owner/name` or `pkg:owner/name@sha256:…`. */
function parseRef(ref) {
  const m = /^pkg:([^/@]+)\/([^@]+)(?:@(sha256:[a-f0-9]{64}))?$/.exec(String(ref || '').trim());
  return m ? { owner: m[1], name: m[2], version: m[3] || null } : null;
}

attach('datapackage', datapackage);
