/**
 * @file scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scope word a caller needs to install a package that brings code.
 * @structure INSTALL_CODE_SCOPE
 * @usage import { INSTALL_CODE_SCOPE } from '../managed-install/scope.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from packages/install/package-approvals.ts unchanged (folder boundaries, phase 4).
 */

/** The word an agent or an app needs to install code without asking the owner each time. */
export const INSTALL_CODE_SCOPE = 'packages:install-code';
