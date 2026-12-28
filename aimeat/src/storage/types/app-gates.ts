/**
 * @file src/storage/types/app-gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of the two reads that say who an app does not open for: closed to everyone but its
 *   owner and an operator (findClosedApps), and open for some people only (findGatedApps).
 * @structure ClosedApp · GatedApp
 * @version-history
 *   2026-12-28 — ClosedApp.keptFor (security review portion 85, C-4).
 *   2026-12-26 — Initial: ClosedApp extracted from types/apps.ts (max-file-lines), and GatedApp.
 */

/**
 * An app closed to everyone but its owner and an operator (findClosedApps), and why. With `keptFor`
 * (`organism:<id>`) only its owner's closed account closes it, and that organism's active members keep it
 * (withheld-state.ts appKeptFor).
 */
export interface ClosedApp { ownerName: string; filename: string; operatorHidden: boolean; ownerOnly: boolean; keptFor?: string }

/** An app that not everybody may open (findGatedApps): its own `access` setting, and whether it has an access code. */
export interface GatedApp { ownerName: string; ownerGaii: string; filename: string; access: string | null; coded: boolean }
