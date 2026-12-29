/**
 * @file src/services/reuse/internal/watch-pace.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How often one saved search tells about the shared folders of one person. New material is
 *   told at once; what is limited is how often, and the rest is gathered into the next notice.
 *
 *   A folder that somebody works in gets new and renamed files all the time, and each name is new. So one
 *   folder is told once a day; another folder of the same person is told at once, up to FOLDERS_A_DAY of
 *   them. The rest is counted per folder. The next hit of that folder on a later day tells the number, or
 *   the daily round does (../watches.ts runReuseDaily), so nothing waits longer than to that round.
 *   Another person's folder has a pace of its own.
 *
 *   NO NAMES ARE KEPT: the person and the folder are marks (./match-news.ts markOf), so the record of one
 *   account holds nothing of what another account named.
 * @structure Pace · Paces · paced(paces, maker, material, n, now) · heldIn(paces) · released(paces, maker, looked, told, now)
 * @usage const { paces, tell } = paced(w.paces, markOf(owner), markOf(material), 3, Date.now()); // tell: 0 = later
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review, portion 90).
 */

export interface Pace {
    /** The day began here: the first notice of it. */
    since: string;
    /** The folders told in it. */
    told: string[];
    /** Per folder, the hits that wait for the next notice. */
    held: Record<string, number>;
}
export type Paces = Record<string, Pace>;

const DAY = 86_400_000;
const FOLDERS_A_DAY = 5;
/** Folders of one person that wait, and persons one search remembers. */
const HELD_FOLDERS = 20;
const MAKERS = 100;
const COUNT_MAX = 1_000_000;

const ended = (p: Pace, now: number): boolean => !(now - Date.parse(p.since) < DAY);

/** Without the persons that have nothing waiting and no day running, and no more than MAKERS of them. */
function kept(paces: Paces, now: number): Paces {
    const all = Object.entries(paces).filter(([, p]) => !ended(p, now) || Object.keys(p.held).length > 0);
    return Object.fromEntries(all.sort((a, b) => (a[1].since < b[1].since ? 1 : -1)).slice(0, MAKERS));
}

/** `n` hits in a folder of `maker`: how many to tell now, those that waited included, or 0 to tell them later. */
export function paced(paces: Paces | undefined, maker: string, material: string, n: number, now: number): { paces: Paces; tell: number } {
    const was = paces?.[maker];
    const day = was && !ended(was, now) ? was : { since: new Date(now).toISOString(), told: [], held: was?.held ?? {} };
    const { [material]: waited = 0, ...others } = day.held;
    if (!day.told.includes(material) && day.told.length < FOLDERS_A_DAY) {
        return { paces: kept({ ...paces, [maker]: { ...day, told: [...day.told, material], held: others } }, now), tell: waited + n };
    }
    const held = waited || Object.keys(others).length < HELD_FOLDERS ? { ...others, [material]: Math.min(waited + n, COUNT_MAX) } : day.held;
    return { paces: kept({ ...paces, [maker]: { ...day, held } }, now), tell: 0 };
}

/** What waits, person by person; the folder of the newest hit is the last one. */
export const heldIn = (paces: Paces | undefined): Array<{ maker: string; held: Array<[material: string, n: number]> }> =>
    Object.entries(paces ?? {}).map(([maker, p]) => ({ maker, held: Object.entries(p.held) })).filter(p => p.held.length > 0);

/**
 * The folders of `maker` a round `looked` at wait no more; one whose hit came after the round read what waits
 * stays for the next. When some are told, a new day begins, with the folders `told` in it.
 */
export function released(paces: Paces | undefined, maker: string, looked: string[], told: string[], now: number): Paces {
    const was = paces?.[maker];
    if (!was) return paces ?? {};
    const held = Object.fromEntries(Object.entries(was.held).filter(([material]) => !looked.includes(material)));
    return kept({ ...paces, [maker]: told.length ? { since: new Date(now).toISOString(), told, held } : { ...was, held } }, now);
}
