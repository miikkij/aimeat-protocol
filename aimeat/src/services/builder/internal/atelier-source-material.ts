/**
 * @file src/services/builder/internal/atelier-source-material.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Data and content an app is made of when the person has none of their own: the build
 *   specification's platform section `source-material`. The builder searches with aimeat_reuse, brings a
 *   table into the project or reads it by its address, and the app shows its sources.
 * @structure SOURCE_MATERIAL_SECTION
 * @usage import { SOURCE_MATERIAL_SECTION } from './atelier-source-material.js';  // atelier-platform.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — Look before taking, a part of a large table, and removing what was not used.
 *   v1.0.0 — 2026-12-24 — Initial (content reuse in an app).
 */

/** The platform section `source-material`: read before the builder writes example data or browses for a source. */
export const SOURCE_MATERIAL_SECTION = '## Data and content from others: find it, use it by its terms, show the source\n\n'
  + 'Read this when the app needs facts, tables, pictures, texts or sounds the person does not have: city prices, weather statistics, a map\'s places, a cover picture. '
  + 'Use real material whose terms allow the use, in place of invented example data. When the page shows a figure, it is the figure of a source you can name.\n\n'
  + '1. **Find.** `aimeat_reuse { action: "find", q, uses }`. Write `q` in the person\'s words and in English, separated by a comma. In `uses`, name what the app does with the material: `publish` when other people open the app, `commercial` when it earns money, `modify` when you change the material. Only material that allows all of them comes back, from this node, the person\'s other nodes and the open data catalogues. `importable: true` leaves only what can be brought in as a table, and `country` (two letters) puts the datasets of that country first. A Europe-wide table "by city" or "by NUTS 3 region" holds the figures of one city without naming it.\n'
  + '   Then look before you take: `{ action: "look", id, file }` shows a table\'s rows, columns, values and first rows, and writes nothing. `totals` of a column are values that add up others ("Total", "Yhteensä"): for a sum over one column leave its own out, and in every other column that has them keep only the total.\n'
  + '2. **Take.** Give every item the same `work`: the name of the app.\n'
  + '   - A table (`importable` in the answer) for an app that belongs to a workspace: `{ action: "import", id, organism_id, ws, purpose, work, uses }`. The node fetches the file and keeps the whole table; `package` is its address, and the members of the organism read it. A table with more rows than the node reads, or more than the app shows, is brought in part: `filter: "year eq 2026 and city eq \'Turku\'"` and `columns`, with the names and values `look` gave.\n'
  + '   - Anything else: `{ action: "take", id, purpose, work, uses }`. `read` says how it is read.\n'
  + '   - Something that costs money is bought only inside the limit the person set; past it the answer has the page where they decide.\n'
  + '3. **Read it in the app.** Load `/v1/libs/aimeat-datapackage.js` and call `AIMEAT.datapackage.rows("pkg:owner/name", "<resource>", { select, filter, orderby, limit })`: ask for the columns and rows the screen shows (500 rows unless `limit` says, 5 000 at most), never the whole table. '
  + 'Declare `datapackage:read:<name>` for each package of the app\'s owner. Look at the real rows first (`aimeat_datapackage_export`): a column\'s name and unit are often in the publisher\'s language.\n'
  + '4. **Who opens the app decides where the data is.** An imported table is read by the members of its organism. An app for everybody needs a table everybody may read: use a public package as it is, or ask the person before you make an imported one public, and only when its terms give `publish`.\n'
  + '5. **Show the sources.** `aimeat_reuse { action: "uses", work }` answers `credits`, one line for each source. Put them on the page under a heading such as "Sources", word for word, with the date of the data beside the figures. Say there too when you changed the data (combined it, rounded it): CC BY asks for it. An app without its sources is not finished. Something you took and did not use is removed from the list with `{ action: "untake", receipt }`.\n'
  + '6. **Nothing fits.** Say so to the person and offer two ways: they give the data themselves, or `aimeat_reuse { action: "want", q, uses }` asks for it in public under their name, on their yes. Until then the app says that the data is missing.\n';
