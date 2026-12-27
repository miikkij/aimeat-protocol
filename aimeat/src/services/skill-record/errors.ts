/**
 * @file errors.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The errors a skill read or write is refused with.
 * @structure SkillAccessError
 * @usage import { SkillAccessError } from '../skill-record/errors.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from skill/types.ts unchanged (folder boundaries, phase 4).
 */

export class SkillAccessError extends Error {
  constructor(public readonly code: 'CHANGED' | 'NOT_FOUND' | 'FILE_NOT_FOUND' | 'FORBIDDEN' | 'BAD_REF' | 'BAD_VISIBILITY' | 'NOT_ORGANISM_MEMBER' | 'FEATURE_OFF', message: string) {
    super(message);
    this.name = 'SkillAccessError';
  }
}

export class SkillValidationError extends Error {
  constructor(public readonly code: SkillValidationCode, message: string) {
    super(message);
    this.name = 'SkillValidationError';
  }
}

export type SkillValidationCode =
  | 'NO_FRONTMATTER' | 'BAD_YAML' | 'BAD_NAME' | 'BAD_DESCRIPTION'
  | 'BAD_FIELD' | 'BODY_TOO_LARGE' | 'NAME_MISMATCH' | 'MISSING_SKILL_MD' | 'BAD_FILE_PATH'
  | 'BAD_ENCODING' | 'NOT_STANDARD' | 'STORE_FULL' | 'QUOTA_EXCEEDED';
