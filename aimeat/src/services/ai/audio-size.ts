/**
 * @file src/services/ai/audio-size.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The size limit of a recording, in a file of its own whose only import is the typed AI
 *   error. transcription.ts asks it about the bytes it was given, and call-files.ts about a stored
 *   recording before its bytes are loaded. call-files.ts reads stored files under the content risk
 *   hold, and the hold's own code reaches the transcription, so a transcription that imported
 *   call-files.ts for this one check closed an import cycle.
 * @structure assertAudioSize
 * @usage assertAudioSize(config, bytes.length);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved unchanged from call-files.ts.
 */
import { AiCompletionError } from '../ai-record/errors.js';

/** Refuse a recording over the node's limit (AIMEAT_STT_MAX_MB), with the one sentence for it. */
export function assertAudioSize(config: { sttMaxMb: number }, bytes: number): void {
  if (bytes <= config.sttMaxMb * 1024 * 1024) return;
  throw new AiCompletionError('AUDIO_TOO_LARGE', 400,
    `Audio is ${(bytes / 1048576).toFixed(1)} MB; this node accepts up to ${config.sttMaxMb} MB for transcription.`);
}
