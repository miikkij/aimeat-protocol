/**
 * @file src/config/pacing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The releases that removed the old morsel-price fields. Ruling
 *   decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa (2026-10-11): an offer has an
 *   optional money price and a separate pacing amount in morsels per use, and a morsel is never a
 *   price. A write that sends an old morsel price field (`price.morsels`, `price_morsels`,
 *   `base_morsels`, `payMorsels`, `priceMorsels`) is refused with 400 MORSEL_PRICE_REMOVED, and no
 *   response carries one. The refusal texts share MORSEL_PRICE_FIELDS_REMOVED_IN. A record stored
 *   with an old field is still read as the pacing amount.
 *
 *   Two more names were found after 3.27.0 had announced the removals: a knowledge package's
 *   `sharing.morsel_price` and a capability's `cost.morsels`. The name is `toll_morsels`; the 4.x
 *   releases took the old name with the Deprecation headers, and it is refused since
 *   MORSEL_PRICE_NAMES_REMOVED_IN with the same code (ruling
 *   decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll;
 *   services/morsel/toll-morsels-names.ts).
 * @structure MORSEL_PRICE_FIELDS_REMOVED_IN · MORSEL_PRICE_NAMES_REMOVED_IN · PACING_NAMES_REMOVED_IN
 * @usage message: `price.morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}: ...`
 * @version-history
 *   v1.4.0 — 2027-01-02 — PACING_NAMES_REMOVED_IN, for the board and renegotiation names (Core PACE-11).
 *   v1.3.0 — 2026-12-28 — Node 5.0.0: both old names are refused; the refusal text names the release.
 *   v1.2.0 — 2026-12-25 — legacyMorselFieldsLive and MORSEL_PRICE_DEPRECATION are gone: every 4.x node
 *     refuses the old fields and sends no mirror of them.
 *   v1.1.0 — 2026-10-13 — MORSEL_PRICE_NAMES_REMOVED_IN, the next major release, for `sharing.morsel_price`
 *     and `cost.morsels`.
 *   v1.0.1 — 2026-10-12 — versionAtLeast comes from utils/version.ts; the private copy is gone.
 *   v1.0.0 — 2026-10-11 — Initial (wish-tarjouksella-rahahinta-ja-tahdistus-morselhinnat-tahdistukse).
 */

/** The release that removed the old morsel-price fields. The refusal texts name it. */
export const MORSEL_PRICE_FIELDS_REMOVED_IN = '4.0.0';

/**
 * The release that stopped taking a knowledge package's `sharing.morsel_price` and a capability's
 * `cost.morsels`. 4.0.0 announced it. The refusal text names it.
 */
export const MORSEL_PRICE_NAMES_REMOVED_IN = '5.0.0';

/**
 * The release that stops taking the last names that called a pacing amount a cost or a price: a board's
 * `post_cost` and `max_cost`, and `new_price_per_call` for a contract on pacing
 * (services/morsel/pacing-names.ts). The release before it takes them with the Deprecation headers.
 */
export const PACING_NAMES_REMOVED_IN = '5.2.0';
