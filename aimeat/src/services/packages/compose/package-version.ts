/**
 * @file package-version.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version string of a package. The node makes every one itself: a minute-stamped
 *   wall-clock string (`v2026-09-15-1010`). Storage answers the latest version with `ORDER BY version
 *   DESC` on the text, so a new version must sort after every one the package has. A second publish in
 *   the same minute, or one on a clock behind the stored stamp, takes the stored one with a counter.
 * @structure generateVersion() · nextSeedVersion(candidate, taken)
 * @usage const version = nextSeedVersion(generateVersion(), taken);
 * @version-history
 *   v1.0.0 — 2026-12-25 — generateVersion moved from package-create.ts and nextSeedVersion from
 *     package-seeder.ts, unchanged, so both writers use the one rule (security review portion 61b, D6).
 */

/** Generate a date-based version string: v{YYYY}-{MM}-{DD}-{HHmm}. */
export function generateVersion(): string {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `v${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/**
 * A version that sorts after every version in `taken`. The candidate is used as it is when it
 * already does; otherwise a counter goes on the greatest taken version (`v2026-09-15-1010-002`).
 * The counter is zero-padded so that `-010` still sorts after `-009` as a string.
 */
export function nextSeedVersion(candidate: string, taken: string[]): string {
    const greatest = [...taken].sort().at(-1);
    if (greatest === undefined || candidate > greatest) return candidate;
    const m = /^(v\d{4}-\d{2}-\d{2}-\d{4})-(\d{3})$/.exec(greatest);
    const base = m ? m[1] : greatest;
    const counter = m ? Number(m[2]) + 1 : 2;
    return `${base}-${String(counter).padStart(3, '0')}`;
}
