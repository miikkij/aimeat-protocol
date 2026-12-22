/**
 * @file src/services/metered/coordinate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose product a metered coordinate names. A coordinate is the (ext, action) pair a
 *   contract, a call and an EXCHANGE offering share. Four forms name their seller in `ext`:
 *   `apptool:{owner}/{appId}`, `agentwork:{owner}/{agent}`, `aifn:{owner}/{name}` and
 *   `datapkg:{owner}/{name}`. Any other `ext` is the stored name of an extension, whose seller is the
 *   account that installed it (the extension's record says who).
 *
 *   The metered decision (./access.ts), the offering reads (services/exchange/market.ts) and the check
 *   at start (services/exchange/offering-source-check.ts) all ask here, so a contract, a listing and a
 *   call cannot disagree about who the seller is.
 * @structure COORDINATE_KINDS · coordinateOf(ext) · providerOwnerOfCoordinate(ext) ·
 *   sameSeller(a, b) · sellerIsProvider(providerGhii, ext, providerOwner?)
 * @usage providerOwnerOfCoordinate('apptool:bob/shop.html')   // 'bob'; null for an extension name
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of ./access.ts, with `datapkg:` added, which that list lacked: an
 *     owner's own package read was not free by the coordinate, and a contract of another seller on a
 *     package was not seen (security review portion 36, F-7e38adabc2, F-f25a68e802).
 */
import { localAccountName } from '../../utils/gaii.js';

/** The coordinate prefix of each sellable surface that names its seller. */
export const COORDINATE_KINDS = {
  'app-tool': 'apptool:',
  'agent-work': 'agentwork:',
  'ai-function': 'aifn:',
  datapackage: 'datapkg:',
} as const;

export type CoordinateKind = keyof typeof COORDINATE_KINDS;

/** The surface kind and the seller an `ext` names, or null when it is an extension's stored name. */
export function coordinateOf(coordExt: string): { kind: CoordinateKind; owner: string } | null {
  for (const [kind, prefix] of Object.entries(COORDINATE_KINDS) as Array<[CoordinateKind, string]>) {
    if (!coordExt.startsWith(prefix)) continue;
    const rest = coordExt.slice(prefix.length);
    const slash = rest.indexOf('/');
    return { kind, owner: slash > 0 ? rest.slice(0, slash) : rest };
  }
  return null;
}

/**
 * The owner selling at a coordinate, when the coordinate says so; null for a bare extension name, whose
 * code path passes `ext.installedBy` instead.
 */
export function providerOwnerOfCoordinate(coordExt: string): string | null {
  return coordinateOf(coordExt)?.owner || null;
}

/**
 * The account of a seller, from the forms it is stored in: an account name, a GHII, an agent's GAII, and
 * the installer of an extension the node itself brought (`system@node`, which a contract stores with the
 * node added once more).
 */
const accountOf = (identity: string): string => localAccountName(localAccountName(identity));

/** Do two stored providers name one seller? The owner's own listing and one made by their agent do. */
export function sameSeller(a: string, b: string): boolean {
  return accountOf(a) === accountOf(b);
}

/**
 * Is `providerGhii`, the provider a contract names, the account that sells at this coordinate? The
 * seller is the one the coordinate names, else `providerOwner` (who installed the extension). True when
 * neither says, because then nothing contradicts the contract.
 */
export function sellerIsProvider(providerGhii: string, coordExt: string, providerOwner?: string | null): boolean {
  const seller = providerOwnerOfCoordinate(coordExt) ?? providerOwner;
  return !seller || accountOf(seller) === accountOf(providerGhii);
}
