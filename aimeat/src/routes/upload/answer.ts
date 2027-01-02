/**
 * @file src/routes/upload/answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two answers of the presigned upload endpoints (PUT /v1/upload/{token} and
 *   POST /v1/upload/{token}/complete), for every kind of upload. Both are the response envelope
 *   (middleware/envelope.ts; Core 2027-01, HTTP-01 and HTTP-02): what was stored is in `data`, a
 *   refusal is in `error` with its code, its message and its details.
 *
 *   Until 2027-01-02 these endpoints answered a flat object of their own, `{ success: true, type, key, … }`
 *   and `{ success: false, error: '<CODE>', message }`. A client that uploads on its own reads those
 *   fields, so they stay beside the envelope for one release (middleware/flat-answer.ts). Two of them could not stay, because the
 *   envelope uses the same name: `error` is an object where it was the code, and `version` is the
 *   envelope's `v1` where it was the version of the uploaded extension or cortex (`data.version` has it).
 * @structure uploadDone(res, nodeId, status, data) · uploadRefused(res, nodeId, status, code, message, more?)
 * @usage
 *   uploadDone(res, config.nodeId, 200, { type: 'storage', key, size });
 *   uploadRefused(res, config.nodeId, 409, 'TOKEN_USED', err.message);
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial: the upload answers carry the response envelope.
 */
import type { Response } from 'express';
import { success, error } from '../../middleware/envelope.js';
import { besideEnvelope } from '../../middleware/flat-answer.js';
import { keepErrorMessage } from '../../middleware/internal-error-text.js';

/** The upload was taken: 200, or 202 when a part of what was asked waits for somebody's approval. */
export function uploadDone(res: Response, nodeId: string, status: number, data: Record<string, unknown>): void {
    res.status(status).json({ ...besideEnvelope(res, { success: true, ...data }), ...success(nodeId, data) });
}

/**
 * The upload was refused. `details` is what the envelope's error carries; `flat` is a field this refusal
 * had at the top level before the envelope, kept there as it was.
 */
export function uploadRefused(
    res: Response, nodeId: string, status: number, code: string, message: string,
    more: { details?: unknown; flat?: Record<string, unknown> } = {},
): void {
    const envelope = error(nodeId, code, message, status, more.details);
    const details = envelope.error?.details;
    // The sentence of every refusal here is written for the caller, a 500's too, so it is not replaced.
    res.status(status).json(keepErrorMessage({
        ...besideEnvelope(res, { success: false, message, ...(details !== undefined ? { details } : {}), ...more.flat }),
        ...envelope,
    }));
}
