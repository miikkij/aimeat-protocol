/**
 * @file speech/index.js
 * @description Pilot migration of the aimeat-speech library (SDK-libs migration Phase 0). Exposes
 *   `AIMEAT.speech` — text-to-speech, speech-to-text, voice-command matching, and a pluggable
 *   provider architecture for cloud TTS/STT (ElevenLabs, Whisper, …). This is the real, JSDoc-typed
 *   ESM source that esbuild bundles to the classic IIFE served, unchanged, at /v1/libs/aimeat-speech.js.
 *   The public API retains browser-native speech and custom provider slots. Cloud playback shares
 *   the voice library's cancellable player and finishes when the audio has actually played.
 * @structure emit() · capability detection · TTS (native + cloud) · STT (native + cloud) · voice
 *   command matching · the `speech` public API · attach('speech', …).
 * @usage <script src="/v1/libs/aimeat-speech.js"></script>
 *   AIMEAT.speech.say('Hello'); await AIMEAT.speech.listen();
 * @version-history
 *   v1.1.2 - 2026-12-25 - The microphone is on only between listen() and stopListening() (security
 *     review portion 57): a stop while the permission question is open, a second listen() and a
 *     recorder the browser cannot make each close it, and continuous listening does not ask a refused
 *     microphone again and waits longer before each restart after an error.
 *   v1.1.1 - 2026-12-11 - The voice list listener uses onvoiceschanged where speechSynthesis has no
 *     addEventListener (Safari 15), instead of throwing when the library loads.
 *   v1.1.0 - 2026-09-19 - Wait for cloud audio playback and cancel both playback and provider work.
 *   v1.0.0 — 2026-07-19 — Migrated verbatim from src/routes/lib-speech.ts (SDK-libs migration Phase 0).
 */
import { attach } from '../_core/namespace.js';
import { createPlayer } from '../voice/player.js';
import { configure } from '../voice/config.js';
import { abortable } from '../voice/segments.js';

// ══════════════════════════════════════════════════════
// Event system
// ══════════════════════════════════════════════════════

/** @type {Record<string, Array<(data: any) => void>>} */
const _listeners = {};
function emit(event, data) { (_listeners[event] || []).forEach(function (fn) { fn(data); }); }

// ══════════════════════════════════════════════════════
// Capability detection
// ══════════════════════════════════════════════════════

const _supported = {
  get tts() { return typeof window !== 'undefined' && 'speechSynthesis' in window; },
  get stt() { return typeof window !== 'undefined' && ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window); },
};

// ══════════════════════════════════════════════════════
// Provider slots
// ══════════════════════════════════════════════════════

/** @type {any} */
let _ttsProvider = null;
/** @type {any} */
let _sttProvider = null;

// ══════════════════════════════════════════════════════
// TTS state
// ══════════════════════════════════════════════════════

let _speaking = false;
let _cloudController = null;
/** @type {Array<{ text: string, opts: any }>} */
let _ttsQueue = [];

// ══════════════════════════════════════════════════════
// STT state
// ══════════════════════════════════════════════════════

let _listening = false;
/** @type {any} The browser recognition of the listen() that is current; null when none is. */
let _recognition = null;
/**
 * The listen() through a provider that is current, from the permission question to the end of the
 * recording; null when none is. `ended` is set by stopListening() and by the next listen().
 * @type {{ ended: boolean, recorder: MediaRecorder | null } | null}
 */
let _recording = null;

/** Recognition errors that asking again cannot change: the person or the browser refused, or there is no microphone. */
const FINAL_ERRORS = ['not-allowed', 'service-not-allowed', 'audio-capture'];
/** The wait before the first restart after an error, in ms; each further one doubles it. */
const RESTART_MS = 500;
/** The longest wait before a restart, in ms. */
const RESTART_MAX_MS = 10000;

// ══════════════════════════════════════════════════════
// Voices
// ══════════════════════════════════════════════════════

let _voicesLoaded = false;
/** @type {Array<{ name: string, lang: string }>} */
let _voicesList = [];

function loadVoices() {
  if (!_supported.tts) return [];
  _voicesList = speechSynthesis.getVoices().map(function (v) {
    return { name: v.name, lang: v.lang };
  });
  _voicesLoaded = _voicesList.length > 0;
  return _voicesList;
}
if (typeof window !== 'undefined' && _supported.tts) {
  // Safari before 16 has speechSynthesis without EventTarget (no addEventListener).
  if (typeof speechSynthesis.addEventListener === 'function') speechSynthesis.addEventListener('voiceschanged', loadVoices);
  else speechSynthesis.onvoiceschanged = loadVoices;
  loadVoices();
}

// ══════════════════════════════════════════════════════
// TTS: Native implementation
// ══════════════════════════════════════════════════════

function nativeSay(text, opts) {
  return new Promise(function (resolve) {
    const utt = new SpeechSynthesisUtterance(text);
    if (opts && opts.lang) utt.lang = opts.lang;
    if (opts && opts.rate !== undefined) utt.rate = opts.rate;
    if (opts && opts.pitch !== undefined) utt.pitch = opts.pitch;
    if (opts && opts.volume !== undefined) utt.volume = opts.volume;
    if (opts && opts.voice) {
      const voices = speechSynthesis.getVoices();
      const match = voices.find(function (v) {
        return v.name === opts.voice || v.name.indexOf(opts.voice) >= 0;
      });
      if (match) utt.voice = match;
    }
    utt.onstart = function () { emit('start', {}); };
    utt.onend = function () { _speaking = false; processQueue(); emit('end', {}); resolve(undefined); };
    utt.onboundary = function (e) {
      if (e.name === 'word') emit('word', { word: text.substr(e.charIndex, e.charLength || 10).split(/\s/)[0], index: e.charIndex });
    };
    utt.onerror = function (e) { _speaking = false; processQueue(); emit('error', { error: e.error }); resolve(undefined); };
    _speaking = true;
    speechSynthesis.speak(utt);
  });
}

// ══════════════════════════════════════════════════════
// TTS: Cloud provider playback
// ══════════════════════════════════════════════════════

async function cloudSay(text, opts) {
  if (!_ttsProvider || !_ttsProvider.say) return Promise.resolve();
  const controller = new AbortController(); _cloudController = controller;
  const player = createPlayer(configure({ tts: { format: 'mp3' } }), () => {});
  controller.signal.addEventListener('abort', () => player.stop(), { once: true });
  _speaking = true;
  emit('start', {});
  try {
    await player.open();
    const blob = await abortable(Promise.resolve(_ttsProvider.say(text, { ...opts, signal: controller.signal })), controller.signal);
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await player.play((async function* () { yield bytes; })(), controller.signal);
    }
  } catch (e) {
    if (!controller.signal.aborted) emit('error', { error: e.message });
  } finally {
    await player.close();
    if (_cloudController === controller) { _cloudController = null; _speaking = false; processQueue(); emit('end', {}); }
  }
}

function processQueue() {
  if (_ttsQueue.length > 0 && !_speaking) {
    const next = _ttsQueue.shift();
    if (next) doSay(next.text, next.opts);
  }
}

function doSay(text, opts) {
  if (_ttsProvider) return cloudSay(text, opts);
  if (!_supported.tts) { console.warn('[aimeat-speech] TTS not supported in this browser'); return Promise.resolve(); }
  return nativeSay(text, opts);
}

// ══════════════════════════════════════════════════════
// STT: Native implementation
// ══════════════════════════════════════════════════════

function nativeListen(opts) {
  return new Promise(function (resolve, reject) {
    const SpeechRecog = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecog) { reject(new Error('SpeechRecognition not supported')); return; }

    const rec = new SpeechRecog();
    _recognition = rec;
    rec.lang = (opts && opts.lang) || 'en-US';
    rec.continuous = (opts && opts.continuous) || false;
    rec.interimResults = (opts && opts.interimResults) || false;

    const commands = (opts && opts.commands) || null;
    /** Errors since the last result. */
    let failures = 0;
    /** Whether the run that is ending ended with an error a wait may help. */
    let failed = false;
    const restart = function () {
      if (_recognition !== rec) return;
      try { rec.start(); } catch { /* it already runs */ }
    };

    rec.onstart = function () { _listening = true; emit('listening', {}); };
    rec.onresult = function (e) {
      failures = 0;
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i];
        const text = result[0].transcript.trim();
        const final = result.isFinal;
        const confidence = result[0].confidence;
        emit('result', { text: text, final: final, confidence: confidence });
        if (final && commands) matchCommand(text, commands);
        if (final && !rec.continuous) {
          resolve({ text: text, confidence: confidence, lang: rec.lang });
        }
      }
    };
    rec.onerror = function (e) {
      _listening = false;
      if (FINAL_ERRORS.indexOf(e.error) >= 0) {
        if (_recognition === rec) _recognition = null;
      } else if (e.error !== 'no-speech') {
        // Silence is no fault: the browser ends after some seconds of it, and listening goes on at once.
        failed = true;
        failures += 1;
      }
      emit('error', { error: e.error });
      if (!rec.continuous) reject(new Error(e.error));
    };
    rec.onend = function () {
      // An earlier recognition that ends after a new one began says nothing about the new one.
      if (_recognition && _recognition !== rec) return;
      _listening = false;
      emit('stopped', {});
      if (!(opts && opts.continuous) || _recognition !== rec) return;
      if (!failed) { restart(); return; }
      failed = false;
      setTimeout(restart, Math.min(RESTART_MS * Math.pow(2, failures - 1), RESTART_MAX_MS));
    };

    rec.start();
  });
}

// ══════════════════════════════════════════════════════
// STT: Cloud provider (MediaRecorder -> blob -> provider)
// ══════════════════════════════════════════════════════

function cloudListen(opts) {
  if (!_sttProvider || !_sttProvider.listen) return Promise.reject(new Error('No STT provider configured'));

  const lang = (opts && opts.lang) || 'en-US';
  /** @type {{ ended: boolean, recorder: MediaRecorder | null }} */
  const mine = { ended: false, recorder: null };
  _recording = mine;

  return navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
    const closeMicrophone = function () { stream.getTracks().forEach(function (t) { t.stop(); }); };
    if (mine.ended) {
      // Stopped while the browser asked for the permission: nothing is recorded and nothing is sent.
      closeMicrophone();
      if (!_recording) emit('stopped', {});
      return { text: '', confidence: 0, lang: lang };
    }
    return new Promise(function (resolve, reject) {
      /** @type {Blob[]} */
      const chunks = [];
      /** @type {MediaRecorder} */
      let recorder;
      try {
        recorder = new MediaRecorder(stream, { mimeType: 'audio/webm' });
        recorder.start();
      } catch (e) {
        closeMicrophone();
        _recording = null;
        emit('error', { error: e.message });
        reject(e);
        return;
      }
      mine.recorder = recorder;
      _listening = true;
      emit('listening', {});

      recorder.ondataavailable = function (e) { if (e.data.size > 0) chunks.push(e.data); };
      recorder.onstop = function () {
        closeMicrophone();
        if (_recording === mine) _recording = null;
        // A newer listen() that records already has its own state; this end is not its end.
        if (!_recording || !_recording.recorder) { _listening = false; emit('stopped', {}); }
        const blob = new Blob(chunks, { type: 'audio/webm' });
        _sttProvider.listen(blob, opts || {}).then(function (result) {
          const text = typeof result === 'string' ? result : (result.text || result.transcript || '');
          const confidence = typeof result === 'object' ? (result.confidence || 1) : 1;
          emit('result', { text: text, final: true, confidence: confidence });
          resolve({ text: text, confidence: confidence, lang: lang });
        }).catch(function (e) {
          emit('error', { error: e.message }); reject(e);
        });
      };

      if (!(opts && opts.continuous)) {
        setTimeout(function () {
          if (recorder.state === 'recording') recorder.stop();
        }, (opts && opts.timeout) || 5000);
      }
    });
  }, function (e) {
    if (_recording === mine) _recording = null;
    throw e;
  });
}

// ══════════════════════════════════════════════════════
// Voice Command matching
// ══════════════════════════════════════════════════════

function matchCommand(text, commands) {
  const lower = text.toLowerCase();
  Object.keys(commands).forEach(function (pattern) {
    const parts = pattern.toLowerCase().split(/\s+/);
    const regex = '^' + parts.map(function (p) {
      if (p.startsWith('*')) return '(.+)';
      return p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }).join('\\s+') + '$';
    const match = lower.match(new RegExp(regex));
    if (match) {
      const captures = match.slice(1);
      commands[pattern].apply(null, captures);
    }
  });
}

// ══════════════════════════════════════════════════════
// Public API
// ══════════════════════════════════════════════════════

const speech = {
  say: function (text, opts) {
    if (_speaking) {
      _ttsQueue.push({ text: text, opts: opts });
      return;
    }
    return doSay(text, opts);
  },

  stop: function () {
    if (_supported.tts) speechSynthesis.cancel();
    if (_cloudController) _cloudController.abort();
    _cloudController = null;
    _speaking = false;
    _ttsQueue = [];
  },

  get speaking() { return _speaking; },

  voices: function (opts) {
    if (!_voicesLoaded) loadVoices();
    if (opts && opts.lang) {
      const lang = opts.lang.toLowerCase();
      return _voicesList.filter(function (v) { return v.lang.toLowerCase().startsWith(lang); });
    }
    return _voicesList;
  },

  listen: function (opts) {
    // One listen() at a time: an earlier one ends here, so its microphone cannot stay open unseen.
    speech.stopListening();
    if (_sttProvider) return cloudListen(opts);
    return nativeListen(opts);
  },

  stopListening: function () {
    if (_recognition) { _recognition.continuous = false; try { _recognition.stop(); } catch { /* already stopped */ } _recognition = null; }
    if (_recording) {
      _recording.ended = true;
      if (_recording.recorder && _recording.recorder.state === 'recording') _recording.recorder.stop();
      _recording = null;
    }
    _listening = false;
  },

  get listening() { return _listening; },

  get supported() { return _supported; },

  use: function (type, provider) {
    if (type === 'tts') _ttsProvider = provider;
    else if (type === 'stt') _sttProvider = provider;
    else console.warn('[aimeat-speech] Unknown provider type:', type);
  },

  on: function (event, fn) {
    if (!_listeners[event]) _listeners[event] = [];
    _listeners[event].push(fn);
  },

  off: function (event, fn) {
    if (!_listeners[event]) return;
    _listeners[event] = _listeners[event].filter(function (f) { return f !== fn; });
  },
};

// ── Expose globally ──
attach('speech', speech);
