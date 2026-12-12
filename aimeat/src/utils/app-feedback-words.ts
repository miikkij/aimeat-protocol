/**
 * @file src/utils/app-feedback-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two word lists of app feedback: what kind an item is and where its handling
 *   stands. A leaf with no imports, so the tool catalog (a bottom layer that imports nothing above
 *   utils/) and the feedback record (services/app/feedback.ts) read one list.
 * @structure FEEDBACK_KINDS · FeedbackKind · FEEDBACK_STATUSES · FeedbackStatus
 * @usage import { FEEDBACK_KINDS, FEEDBACK_STATUSES } from '../utils/app-feedback-words.js';
 * @version-history
 *   v1.0.0 — 2026-12-13 — Moved out of services/app/feedback.ts unchanged, so the tool catalog
 *     no longer imports a service (dependency-cruiser rule tool-catalog-is-a-bottom-layer).
 */

export const FEEDBACK_KINDS = ['bug', 'wish', 'question', 'praise'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_STATUSES = ['new', 'read', 'working', 'fixed', 'declined', 'duplicate'] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
