/**
 * @file src/storage/types/app-gates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The rows of the two reads that say who an app does not open for: closed to everyone but its
 *   owner and an operator (findClosedApps), and open for some people only (findGatedApps).
 * @structure ClosedApp · GatedApp
 * @version-history
 *   2026-12-26 — Initial: ClosedApp extracted from types/apps.ts (max-file-lines), and GatedApp.
 */

/** An app closed to everyone but its owner and an operator (findClosedApps), and why. */
export interface ClosedApp { ownerName: string; filename: string; operatorHidden: boolean; ownerOnly: boolean }

/** An app that not everybody may open (findGatedApps): its own `access` setting, and whether it has an access code. */
export interface GatedApp { ownerName: string; ownerGaii: string; filename: string; access: string | null; coded: boolean }
