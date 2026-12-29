/**
 * @file src/services/builder/section-covers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The learned appdev pitfalls the build specifications say, gathered for the pitfall
 *   registry (services/appdev/internal/pitfall-covers.ts), which leaves a covered entry out of the
 *   research lists and names the section in its place. A cover is declared beside its text where this
 *   change wrote the text (VERIFY_SECTION_COVERS, GROUP_SECTION_COVERS and the others imported below),
 *   and here, with the line it points at, for a text that was already there.
 *
 *   WHY. A fold into a section did not retire the entries it folded: VERIFY_SECTION was folded on
 *   2026-11-21 from six learned pitfalls, and five of them were still active five weeks later, as were
 *   the entries the icon, the jitless run, the live domain and the extension specification carry.
 * @structure SECTION_COVERS
 * @usage import { SECTION_COVERS } from '../../builder/section-covers.js';
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (pitfall registry round, E2).
 */

import type { PitfallCover } from '../../data/appdev-pitfall-types.js';
import { VERIFY_SECTION_COVERS, DATES_NUMBERS_SECTION_COVERS } from '../../data/builtin-skills.app-builder-common.js';
import { GROUP_SECTION_COVERS } from './app-prompt.js';
import { SERVER_SIDE_COVERS } from './atelier-platform.js';
import { ATELIER_SPEC_COVERS } from './atelier-prompt.js';
import { OUTSIDE_USERS_COVERS } from './internal/app-prompt-content.js';
import { AI_PATH_COVERS } from './internal/atelier-ai-path.js';

/** Every section of the build specifications that says what a learned pitfall says. */
export const SECTION_COVERS: readonly PitfallCover[] = [
  VERIFY_SECTION_COVERS,
  DATES_NUMBERS_SECTION_COVERS,
  GROUP_SECTION_COVERS,
  SERVER_SIDE_COVERS,
  ATELIER_SPEC_COVERS,
  OUTSIDE_USERS_COVERS,
  AI_PATH_COVERS,
  // internal/events-first.ts EVENTS_FIRST_DOMAINS: "Data other accounts write: workspace:<org>/<ws>
  // (organism:read), never memory", in the Atelier specification's live updates.
  { at: 'build-app-atelier', pitfalls: ['realtime/memory-live-domain-never-reaches-another-account'] },
  // data/builtin-skills.app-builder-atelier-steps.ts INTERVIEW_STEP_SECTION: a look of its own moves its
  // colours to the theme's --ak-* tokens, so the kit's parts follow it.
  { at: 'build-app-atelier-2/interview', pitfalls: ['design/signature-look-goes-through-tokens'] },
  // extension-prompt.ts, the ctx table (a schedule gets only appendRows, readRows and readRow) and
  // "Rows on a schedule" (the space's writeRole applies to the installer).
  {
    at: 'build-extension',
    pitfalls: [
      'ext/scheduled-run-cannot-read-workspace-records',
      'ext/schedule-cannot-read-records-space',
      'ext/row-writerole-checks-extension-installer',
    ],
  },
];
