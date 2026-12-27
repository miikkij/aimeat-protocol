/**
 * @file src/utils/ip-precision.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Cuts a client address down to the network prefix the operator chose before anything
 *   stores or sends it: the refusal log (services/security/auth-audit.ts), the SIEM export
 *   (services/node-admin/siem-export.ts) and the usage watch (services/usage-watch/). One function,
 *   so the three never disagree about what an address on this node is.
 *
 *   WHY A PREFIX AND NOT A HASH. Every kind of use the watch recognises (guessing, scanning, a flood)
 *   works on the network, and an operator reading a line needs an address they can block or report,
 *   which a hash is not. A /24 or a /48 still names the network, and no longer names one household.
 *   The node's decision of 2026-12-17 (decision-valvonnan-ip-osoite-katkaistaan-msc-linjan-mukaan-my-s-lokis)
 *   sets /24 and /48 in the demo profile; the defaults keep the whole address, as before.
 *
 *   An IPv4 address mapped into IPv6 (`::ffff:1.2.3.4`) is an IPv4 address and gets the IPv4 prefix.
 *   Anything that does not parse as an address is returned as it is: an empty string, `unknown`.
 * @structure IpPrecision · truncateIp(ip, precision)
 * @usage truncateIp('198.51.100.7', { v4: 24, v6: 48 }) // '198.51.100.0/24'
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-).
 */
import { isIPv4, isIPv6 } from 'node:net';

/** How many leading bits of an address are kept: 32 and 128 keep it whole. */
export interface IpPrecision { v4: number; v6: number }

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((n, part) => (n * 256) + Number(part), 0);
}

function intToV4(n: number): string {
  return [24, 16, 8, 0].map(shift => Math.floor(n / 2 ** shift) % 256).join('.');
}

/** The eight 16-bit groups of an IPv6 address, `::` expanded. */
function v6Groups(ip: string): number[] {
  const [head, tail = ''] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = ip.includes('::') && tail ? tail.split(':') : [];
  const missing = 8 - h.length - t.length;
  return [...h, ...Array(Math.max(0, missing)).fill('0'), ...t].map(g => parseInt(g || '0', 16));
}

/**
 * The address cut to its prefix, written `<network>/<bits>`; the address itself when the precision
 * keeps every bit, and the input unchanged when it is not an address.
 */
export function truncateIp(ip: string | undefined | null, precision: IpPrecision): string {
  if (!ip) return '';
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  const addr = mapped ? mapped[1] : ip;
  if (isIPv4(addr)) {
    const bits = Math.max(0, Math.min(32, Math.trunc(precision.v4)));
    if (bits >= 32) return addr;
    const keep = bits === 0 ? 0 : v4ToInt(addr) - (v4ToInt(addr) % 2 ** (32 - bits));
    return `${intToV4(keep)}/${bits}`;
  }
  if (isIPv6(addr)) {
    const bits = Math.max(0, Math.min(128, Math.trunc(precision.v6)));
    if (bits >= 128) return addr;
    const groups = v6Groups(addr).map((g, i) => {
      const start = i * 16;
      if (start + 16 <= bits) return g;
      if (start >= bits) return 0;
      const keepBits = bits - start;
      return g - (g % 2 ** (16 - keepBits));
    });
    // Write the network in the short form: trailing zero groups become `::`.
    let last = groups.length;
    while (last > 0 && groups[last - 1] === 0) last--;
    const prefix = groups.slice(0, last).map(g => g.toString(16)).join(':');
    return `${prefix}${last < 8 ? '::' : ''}/${bits}`;
  }
  return ip;
}
