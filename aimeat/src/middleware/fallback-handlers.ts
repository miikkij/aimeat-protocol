/**
 * @file src/middleware/fallback-handlers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two handlers mounted after every route: the JSON 404 for an address no route
 *   answers, and the global error handler for whatever a route or a body parser throws.
 *
 *   Both built their JSON by hand until 2026-10-15, so neither carried a request id or the support
 *   next step every other error carries (feature-list audit #194), and the 404 put the method and the
 *   path in its sentence. They go through the shared error() envelope now (middleware/envelope.ts),
 *   with the identifiers in `details`. The error codes are unchanged: NOT_FOUND, QUOTA_EXCEEDED,
 *   INTERNAL_ERROR and REQUEST_ERROR, which callers and suites already read.
 *
 *   A 500 still passes through hideInternalErrorText (internal-error-text.ts) and the fault reporter
 *   (system-fault.ts), which read the envelope's code; nothing here changes what they see.
 * @structure notFoundHandler(config) · errorHandler(nodeId)
 * @usage app.use(notFoundHandler(config)); app.use(errorHandler(config.nodeId));
 * @version-history
 *   2026-12-30 — A route that fails on a value openapi.yaml does not describe answers 400 with the field
 *     (letThroughMismatch, middleware/openapi-body-guard.ts), not 500 (security review portion 98).
 *   2026-12-23 — A thrown refusal that names its own `answerCode` is answered with that code (a statement
 *     about content without its scope: services/ai-provenance/provenance-rights.ts; security review portion 38).
 *   2026-11-09 — The 404 answers a browser's navigation with the not-found page (middleware/not-found-page.ts); it takes the config for the base URL and the node's language.
 *   2026-10-15 — A 4xx error a route threw keeps its own sentence as the message; only a body the parser could not read gets the generic sentence (the Design Book adopt refusal, e2e-designbook).
 *   2026-10-15 — Moved out of server.ts and built with error() (feature-list audit #194).
 */
import type { Request, Response, NextFunction } from 'express';
import type { AimeatConfig } from '../config.js';
import { error } from './envelope.js';
import { sendNotFound } from './not-found-page.js';
import { letThroughMismatch } from './openapi-body-guard.js';
import { logger } from '../utils/logger.js';

/**
 * The 404 for an address no route answers. A browser's navigation gets the not-found page
 * (middleware/not-found-page.ts); every other caller gets this JSON. Express's own answer would be
 * its bare HTML page for everyone.
 */
export function notFoundHandler(config: AimeatConfig) {
  return (req: Request, res: Response): void => {
    sendNotFound(req, res, config, error(config.nodeId, 'NOT_FOUND',
      'Nothing on this node answers that address. Check the address and the method in the API reference.',
      404, { method: req.method, path: req.path },
      [{ description: 'Read the API reference', method: 'GET', url: '/v1/docs' }]));
  };
}

/**
 * An error a value of the wrong type or size causes: JavaScript's own (a method that is not there, a
 * number out of range), a PostgreSQL error of class 22 (a value the column does not take), 42883 or
 * 42804 (a list or an object compared with a text column) or SQLite's for a value of the wrong type or size. A lost connection or a full disk is none of these.
 */
function causedByAValue(err: Error & { code?: unknown }): boolean {
  return err instanceof TypeError || err instanceof RangeError
    || (typeof err.code === 'string' && (/^(22[0-9A-Z]{3}|42883|42804)$/.test(err.code) || err.code === 'SQLITE_TOOBIG' || err.code === 'SQLITE_MISMATCH'));
}

/** The global error handler: a thrown error, a body over the size limit, a body that does not parse. */
export function errorHandler(nodeId: string) {
  return (err: Error & { status?: number; type?: string; answerCode?: string }, req: Request, res: Response, _next: NextFunction): void => {
    const status = err.status ?? 500;
    const isPayloadError = err.type === 'entity.too.large' || status === 413;
    if (err.status === undefined && causedByAValue(err)) {
      const mismatch = letThroughMismatch(nodeId, req);
      if (mismatch) {
        logger.warn('a route failed on a body openapi.yaml does not describe; answered 400', { error: err.message, stack: err.stack });
        res.status(400).json(mismatch);
        return;
      }
    }
    if (status >= 500) {
      logger.error('Unhandled error', { error: err.message, stack: err.stack });
    }
    if (isPayloadError) {
      res.status(status).json(error(nodeId, 'QUOTA_EXCEEDED',
        'The request body is larger than this node accepts. Send a smaller body, or split it into several requests.',
        status, { reason: 'entity.too.large' }));
      return;
    }
    if (status >= 500) {
      res.status(status).json(error(nodeId, 'INTERNAL_ERROR',
        'Something went wrong on this node. Try again in a moment.', status, undefined,
        [{ description: 'Try again, or check whether the node is up', method: 'GET', url: '/' }]));
      return;
    }
    // A body the parser could not read (it sets `type`): the thrown text is the parser's view of it,
    // so it goes in details, not in the sentence.
    if (err.type) {
      res.status(status).json(error(nodeId, 'REQUEST_ERROR',
        'The request could not be read. Check that the body is well formed and matches its Content-Type, then send it again.',
        status, { reason: err.message, type: err.type }));
      return;
    }
    // A caller's error a route threw with its own status: its sentence is written for the caller
    // (the Design Book's adopt refusal names the numbers in it), and it was answered as it is
    // before the envelope moved here, so it stays the message.
    res.status(status).json(error(nodeId, err.answerCode ?? 'REQUEST_ERROR', err.message, status));
  };
}
