/**
 * @file src/services/app/internal/data-centre-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which of the towns a visit came from are known for their data centres. A program that
 *   does not say what it is counts as a person, and it often runs on a rented server. A visit from a
 *   town whose address space belongs almost wholly to server halls is therefore more likely a
 *   program than a person, and the statistics name such visits apart.
 *
 *   IT IS A GUESS, AND THE ANSWER SAYS SO. No address is kept, so the town is all there is to judge
 *   by. People live in these towns too. That is why the count is stated beside the people and never
 *   subtracted without a word, and why every town that was read this way is listed in the answer.
 *
 *   WHAT IS ON THE LIST. Towns where a large cloud or hosting company has a region and where few
 *   other people live. A big city with server halls (Amsterdam, London, Frankfurt, Dublin,
 *   Singapore) is NOT on it: most visits from there are people, and the list would call them
 *   programs. Works only for an app that keeps a place at city precision.
 * @structure isDataCentrePlace(place)
 * @usage if (isDataCentrePlace({ country: 'US', region: 'Iowa', city: 'Council Bluffs' })) …
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial, for the statistics of all of an owner's apps.
 */
import type { SignalPlace } from '../../../models/signal-schemas.js';

/** `CC|city`, or `CC|city|region` where the country has another town of the same name. Lower case, no accents. */
const TOWNS = new Set([
  // Google Cloud
  'us|council bluffs', 'us|the dalles', 'us|moncks corner', 'us|north charleston', 'us|lenoir', 'us|papillion',
  'nl|groningen', 'nl|eemshaven', 'be|saint-ghislain', 'fi|hamina',
  // Amazon Web Services
  'us|ashburn', 'us|boardman|oregon',
  // Microsoft Azure
  'us|boydton', 'us|quincy|washington', 'se|gavle',
  // Meta
  'us|prineville', 'us|forest city|north carolina', 'us|altoona|iowa',
  // Hosting companies: Hetzner, OVH, DigitalOcean, and the halls of Santa Clara
  'de|falkenstein', 'fr|roubaix', 'fr|gravelines', 'ca|beauharnois', 'us|north bergen', 'us|santa clara|california',
]);

const plain = (s: string | null | undefined): string =>
  (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();

export function isDataCentrePlace(place: Pick<SignalPlace, 'country' | 'region' | 'city'>): boolean {
  const city = plain(place.city);
  if (!city) return false;
  const town = `${plain(place.country)}|${city}`;
  return TOWNS.has(town) || TOWNS.has(`${town}|${plain(place.region)}`);
}
