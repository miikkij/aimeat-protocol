/**
 * @file test/unit/workspace-doc-copy-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which keys are a workspace document's current copies (services/place/shared-profile-key.ts
 *   workspaceDocCopyOfKey), and whose content risk rules apply to them (services/content-record/risk-store.ts
 *   homeOf, subjectIdOf). The `.latest`, `.draft` and bare key of one document are the workspace's;
 *   a history row, a part the node keeps for itself, a key outside a workspace and a person's own key
 *   are not. workspaceDocOfKey still answers the published copy alone, for the fingerprint and the
 *   publish signal.
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (wish-content-risk-settings-of-bare-and-draft-document-keys-the-ar).
 */
import { describe, expect, it } from 'vitest';
import { workspaceDocCopyOfKey, workspaceDocOfKey } from '../../src/services/place/shared-profile-key.js';
import { homeOf, subjectIdOf } from '../../src/services/content-record/risk-store.js';

const ROOT = 'organism.org1.w.ws-a';
const WORKSPACE = { kind: 'workspace', org: 'org1', ws: 'ws-a' };

describe('workspaceDocCopyOfKey', () => {
  it('reads the published, draft and bare copy of one document as the same document', () => {
    for (const [suffix, copy] of [['.latest', 'latest'], ['.draft', 'draft'], ['', 'bare']] as const) {
      expect(workspaceDocCopyOfKey(`${ROOT}.shared.notes.doc-1${suffix}`)).toEqual({ organismId: 'org1', ws: 'ws-a', rest: 'shared.notes.doc-1', copy });
    }
  });

  it('gives null for a history row, a node part, a one-part rest, an organism root key and a person key', () => {
    for (const key of [
      `${ROOT}.shared.notes.doc-1.version.3`,
      `${ROOT}.meta.manifest`, `${ROOT}.meta.goals.g1.draft`, `${ROOT}.meta.comments.x`,
      `${ROOT}.access.request.bob`, `${ROOT}.skills.guide.manifest`, `${ROOT}.skills.guide.draft`,
      `${ROOT}.notes`, `${ROOT}.notes.draft`,
      'organism.org1.shared.notes.doc-1', 'organism.org1.shared.notes.doc-1.latest',
      'notes.mine', 'inbox.report.draft',
    ]) expect(workspaceDocCopyOfKey(key), key).toBeNull();
  });

  it('agrees with workspaceDocOfKey on every `.latest` key, and workspaceDocOfKey still answers only that copy', () => {
    for (const key of [`${ROOT}.shared.notes.doc-1.latest`, `${ROOT}.meta.goals.g1.latest`, `${ROOT}.x.latest`]) {
      expect(!!workspaceDocCopyOfKey(key), key).toBe(!!workspaceDocOfKey(key));
    }
    expect(workspaceDocOfKey(`${ROOT}.shared.notes.doc-1.draft`)).toBeNull();
    expect(workspaceDocOfKey(`${ROOT}.shared.notes.doc-1`)).toBeNull();
  });
});

describe('homeOf and subjectIdOf for a memory subject', () => {
  it('puts every copy of a workspace document in the workspace, each under its own key', () => {
    for (const suffix of ['.latest', '.draft', '']) {
      const key = `${ROOT}.shared.notes.doc-1${suffix}`;
      const subject = { kind: 'memory' as const, owner: 'carol@node', key };
      expect(homeOf(subject)).toEqual(WORKSPACE);
      expect(subjectIdOf(subject)).toBe(`memory:${key}`);
    }
  });

  it('keeps a history row and a person\'s own record with the person', () => {
    for (const key of [`${ROOT}.shared.notes.doc-1.version.2`, 'notes.mine']) {
      const subject = { kind: 'memory' as const, owner: 'carol@node', key };
      expect(homeOf(subject)).toEqual({ kind: 'person', owner: 'carol@node' });
      expect(subjectIdOf(subject)).toBe(`memory:carol@node:${key}`);
    }
  });
});
