/**
 * @file src/services/app/internal/protect-at-publish.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Starts the obfuscation of an app's scripts when a version is published, so the first
 *   visitor of the version finds them made. The obfuscator needs about 15 seconds for a megabyte of
 *   script, and until 2026-12-26 it started with that visitor's request.
 *
 *   THE PUBLISH NEVER WAITS. The caller starts this and goes on. The obfuscation runs in a process of
 *   its own (services/isolation/script-obfuscator.ts), and a failure is logged: the serve obfuscates
 *   what is not made yet, as before, and a visitor who comes meanwhile waits for the same run.
 *
 *   ONE APP AT A TIME, FROM THE STORE. A turn reads the app that stands when the turn comes. Many
 *   publishes in a row therefore hold no uploads in memory, a version replaced meanwhile is not
 *   obfuscated, and at most one of these runs stands before a visitor's own.
 * @structure startAppObfuscation(storage, ownerGaii, filename)
 * @usage void startAppObfuscation(storage, ownerGhii, filename);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 77).
 */
import type { Storage } from '../../../storage/interface.js';
import { obfuscatedAppScripts } from '../../../utils/app-protect.js';
import { logger } from '../../../utils/logger.js';
import { Semaphore } from '../../../utils/semaphore.js';

// process-local: each process prepares what was published through it; another one obfuscates at its first serve.
const turns = new Semaphore(1);

/** Obfuscate the app's current version when its owner chose `obfuscate`. Never throws. */
export async function startAppObfuscation(storage: Storage, ownerGaii: string, filename: string): Promise<void> {
  try {
    await turns.run(async () => {
      const app = await storage.getApp(ownerGaii, filename);
      if (!app?.manifest.protection?.obfuscate || !/html/i.test(app.mimeType)) return;
      await obfuscatedAppScripts(app.ownerName, app.filename, Buffer.from(app.data).toString('utf8'));
    });
  } catch (err) {
    logger.warn('protect-at-publish: the scripts are obfuscated at the first serve instead', { filename, error: String(err) });
  }
}
