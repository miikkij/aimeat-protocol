/**
 * @file src/config/pacing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The releases that removed, or will remove, the old morsel-price fields. Ruling
 *   decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa (2026-10-11): an offer has an
 *   optional money price and a separate pacing amount in morsels per use, and a morsel is never a
 *   price. A write that sends an old morsel price field (`price.morsels`, `price_morsels`,
 *   `base_morsels`, `payMorsels`, `priceMorsels`) is refused with 400 MORSEL_PRICE_REMOVED, and no
 *   response carries one. The refusal texts share MORSEL_PRICE_FIELDS_REMOVED_IN. A record stored
 *   with an old field is still read as the pacing amount.
 *
 *   Two more names were found after 3.27.0 had announced the removals: a knowledge package's
 *   `sharing.morsel_price` and a capability's `cost.morsels`. The name is `toll_morsels`; the old name
 *   is still accepted with the Deprecation headers and counted, and MORSEL_PRICE_NAMES_REMOVED_IN
 *   refuses it (ruling decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll;
 *   services/morsel/toll-morsels-names.ts).
 * @structure MORSEL_PRICE_FIELDS_REMOVED_IN · MORSEL_PRICE_NAMES_REMOVED_IN
 * @usage message: `price.morsels was removed in ${MORSEL_PRICE_FIELDS_REMOVED_IN}: ...`
 * @version-history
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
 * The release that stops taking a knowledge package's `sharing.morsel_price` and a capability's
 * `cost.morsels`: the next major release after 4.x, because 4.0.0 is the first to announce them.
 */
export const MORSEL_PRICE_NAMES_REMOVED_IN = '5.0.0';
