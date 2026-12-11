/**
 * @file audio/record.js
 * @description Records the final mix of aimeat-audio (what the speakers get) into a Blob: a
 *   MediaStreamAudioDestinationNode connected to outputNode() and a MediaRecorder on its stream.
 *   Before this an app found the node that fed ctx.destination by patching AudioNode.prototype.connect
 *   before the library loaded.
 * @structure MIME_CANDIDATES · pickMime() · record().
 * @usage import { record } from './record.js';  var r = record(); ... r.stop().then(function (blob) {});
 * @version-history
 *   v1.0.0 - 2026-12-11 - Initial: record({ mime, timeslice }) answers { mime, stop(), cancel() }.
 */
import { ctx, outputNode } from './core.js';

/** Tried in this order when the caller names no type: the first one MediaRecorder accepts is used. */
export var MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];

function recorderClass() {
  if (typeof MediaRecorder === 'function') return MediaRecorder;
  if (typeof window !== 'undefined' && typeof window.MediaRecorder === 'function') return window.MediaRecorder;
  return null;
}

/**
 * The type to record in. A named type must be supported; with none named, the first supported
 * candidate, or '' (the browser's own default) when the browser cannot be asked.
 * @param {any} MR  The MediaRecorder class.
 * @param {string} [wanted]
 * @returns {string}
 */
export function pickMime(MR, wanted) {
  var canAsk = typeof MR.isTypeSupported === 'function';
  if (wanted) {
    if (canAsk && !MR.isTypeSupported(wanted)) {
      throw new Error('[aimeat-audio] record(): this browser cannot record ' + wanted
        + '. Leave mime out to get the first of ' + MIME_CANDIDATES.join(', ') + ' it supports.');
    }
    return wanted;
  }
  if (!canAsk) return '';
  for (var i = 0; i < MIME_CANDIDATES.length; i++) {
    if (MR.isTypeSupported(MIME_CANDIDATES[i])) return MIME_CANDIDATES[i];
  }
  return '';
}

/**
 * Record the final mix from now until stop().
 * @param {{ mime?: string, timeslice?: number }} [opts]  mime: the container and codec (a type
 *   MediaRecorder accepts); timeslice: milliseconds between the recorder's data chunks.
 * @returns {{ mime: string, stop: () => Promise<Blob>, cancel: () => void }}
 */
export function record(opts) {
  var MR = recorderClass();
  if (!MR) throw new Error('[aimeat-audio] record() needs MediaRecorder, and this browser does not have it.');
  var mime = pickMime(MR, opts && opts.mime);
  var c = ctx();
  if (typeof c.createMediaStreamDestination !== 'function') {
    throw new Error('[aimeat-audio] record() needs AudioContext.createMediaStreamDestination, and this browser does not have it.');
  }
  if (c.state === 'suspended' && typeof c.resume === 'function') c.resume();

  var out = outputNode();
  var tap = c.createMediaStreamDestination();
  out.connect(tap);
  var rec;
  try {
    rec = mime ? new MR(tap.stream, { mimeType: mime }) : new MR(tap.stream);
  } catch (e) {
    out.disconnect(tap);
    throw e;
  }
  var chunks = [];
  var done = null;
  var finished = false;
  var cancelled = false;

  // Runs once (finished), so the tap is still connected here and disconnect(tap) cannot throw.
  function release() {
    if (finished) return;
    finished = true;
    out.disconnect(tap);
    var tracks = tap.stream && typeof tap.stream.getTracks === 'function' ? tap.stream.getTracks() : [];
    tracks.forEach(function (t) { t.stop(); });
  }

  rec.ondataavailable = function (e) {
    if (!cancelled && e && e.data && e.data.size > 0) chunks.push(e.data);
  };
  var ts = opts && typeof opts.timeslice === 'number' && opts.timeslice > 0 ? opts.timeslice : undefined;
  if (ts) rec.start(ts); else rec.start();

  var type = rec.mimeType || mime;
  return {
    mime: type,
    stop: function () {
      if (done) return done;
      if (cancelled) return Promise.reject(new Error('[aimeat-audio] this recording was cancelled.'));
      done = new Promise(function (resolve, reject) {
        rec.onstop = function () {
          release();
          resolve(new Blob(chunks, type ? { type: type } : undefined));
        };
        rec.onerror = function (e) {
          release();
          reject((e && e.error) || new Error('[aimeat-audio] the recorder failed.'));
        };
        if (rec.state === 'inactive') rec.onstop();
        else rec.stop();
      });
      return done;
    },
    cancel: function () {
      if (done || cancelled) return;
      cancelled = true;
      chunks = [];
      rec.onstop = null;
      if (rec.state !== 'inactive') rec.stop();
      release();
    },
  };
}
