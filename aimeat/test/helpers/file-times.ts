/**
 * @file test/helpers/file-times.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A reader of file times for tests of the connector's once-only adoption
 *   (src/cli/connect/command-trust.ts useFileTimesReader). The adoption reads a file's age as the
 *   latest of its ctime, mtime and birth time, and ctime is the time the file arrived on this
 *   machine. A test can set mtime (utimesSync) and not ctime, so a test that models an existing
 *   install's file, written before the update and never moved, reads the mtime it set as all three.
 * @usage useFileTimesReader(mtimeAsArrival);   // and useFileTimesReader(null) after the test
 * @version-history
 *   v1.0.0 -- 2026-12-26 -- Initial (security review U7, decision item 2; F-df4db3d1d1).
 */
import { statSync } from 'node:fs';

/** The file's mtime as its ctime too, and no birth time: a file that arrived when it was written. */
export function mtimeAsArrival(path: string): { ctimeMs: number; mtimeMs: number; birthtimeMs: number } {
  const { mtimeMs } = statSync(path);
  return { ctimeMs: mtimeMs, mtimeMs, birthtimeMs: 0 };
}
