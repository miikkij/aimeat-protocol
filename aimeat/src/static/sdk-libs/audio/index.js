/**
 * @file audio/index.js
 * @description Entry for the aimeat-audio library (SDK-libs migration Phase 2). Assembles the public
 *   AIMEAT.audio surface from the shared core (core.js: context/notes/master/active + registries) and
 *   the built-in instruments (instruments.js, imported for its registration side-effect), and adds the
 *   soundboard (audio-file playback), the sample loader (upgrade to recorded sounds under /lib/samples),
 *   the custom synth builder (oscillators + envelope + filter + effects chain), and the realtime bridge
 *   for networked jam sessions via AimeatRealtime. esbuild bundles this + its imports into the IIFE
 *   served, unchanged, at /v1/libs/aimeat-audio.js. Merges the former lib-audio.ts + audio-lib-part2.ts;
 *   NODE_URL now comes from _core/config.
 * @structure imports core + './record.js' + './instruments.js' + NODE_URL/attach; soundboard; loadSamples/hasSamples/
 *   findNearestSample/playSample; createCustomSynth; realtime bridge; the `audio` API; attach('audio', …).
 * @usage <script src="/v1/libs/aimeat-audio.js"></script>  AIMEAT.audio.play('piano', 'C4');
 * @version-history
 *   v1.3.1 - 2026-12-26 - connectRealtime() builds the play options from a peer's message inside fixed
 *     limits (length, loudness, start time, a bus the app made) instead of passing the message on
 *     (security review portion 84). The app's own play() calls have no such limits, as before.
 *   v1.3.0 - 2026-12-11 - output() gives the node that carries the final mix (after the master volume,
 *     mute and the limiter), and record({ mime, timeslice }) records it into a Blob with MediaRecorder
 *     ({ mime, stop(), cancel() }). An app no longer patches AudioNode.prototype.connect to find it.
 *   v1.2.0 — 2026-10-22 — Scheduled play: play(instrument, note, { when, destination }) starts a note at
 *     an exact AudioContext time (now(), timeAt(epochMs) give that clock) and into any node or a named
 *     bus (bus(name)); samples, custom synths and the soundboard take the same options. The master
 *     has a limiter (master.limiter). For apps that place notes ahead on a shared clock (SharedClock
 *     in /lib/realtime.js), the way Band Jam does.
 *   v1.1.0 — 2026-09-13 — A sample-only instrument (strings, organ, epiano, trumpet, guitar-steel,
 *     guitar-el) played before its bank has loaded sounds through the nearest built-in voice, with
 *     one console note naming loadSamples, instead of "Unknown instrument" and silence (appdev
 *     pitfall aimeat-audio-sample-only-instruments-silent-until-loaded). A loaded bank still wins.
 *   v1.0.0 — 2026-07-19 — Migrated + merged from lib-audio.ts + audio-lib-part2.ts (SDK-libs migration Phase 2).
 */
import { NODE_URL } from '../_core/config.js';
import { attach } from '../_core/namespace.js';
import { ctx, noteToFreq, master, bus, hasBus, outputNode, startTime, destOf, registerActive, rekeyActive, stopActive, instruments, sampleBuffers, customSynths } from './core.js';
import { record } from './record.js';
import './instruments.js'; // side-effect: registers the 6 built-in instruments onto the shared registry

// ══════════════════════════════════════════════════════
// Soundboard: load and play audio files
// ══════════════════════════════════════════════════════

var _soundboardBuffers = {};
var _soundboardSources = {};

var soundboard = {
  load: function (name, url) {
    return fetch(url).then(function (resp) {
      if (!resp.ok) throw new Error('Failed to load sound: ' + url);
      return resp.arrayBuffer();
    }).then(function (arrayBuf) {
      return ctx().decodeAudioData(arrayBuf);
    }).then(function (decoded) {
      _soundboardBuffers[name] = decoded;
    });
  },

  loadAll: function (map) {
    var entries = Object.keys(map);
    return Promise.all(entries.map(function (k) { return soundboard.load(k, map[k]); }));
  },

  play: function (name, opts) {
    var buf = _soundboardBuffers[name];
    if (!buf) { console.warn('[aimeat-audio] Sound not loaded:', name); return; }
    var source = ctx().createBufferSource();
    source.buffer = buf;
    source.loop = (opts && opts.loop) || false;
    var gain = ctx().createGain();
    gain.gain.value = (opts && opts.volume !== undefined) ? opts.volume : 1;
    source.connect(gain); gain.connect(destOf(opts));
    source.start(startTime(opts));
    _soundboardSources[name] = source;
    source.onended = function () { if (_soundboardSources[name] === source) delete _soundboardSources[name]; };
  },

  stop: function (name) {
    if (_soundboardSources[name]) {
      try { _soundboardSources[name].stop(); } catch { /* already stopped */ }
      delete _soundboardSources[name];
    }
  },
};

// ══════════════════════════════════════════════════════
// Sample Loader
// ══════════════════════════════════════════════════════

var SAMPLE_NOTES = {
  piano: ['A2', 'C3', 'Ds3', 'A3', 'C4', 'Ds4', 'A4', 'C5', 'Ds5', 'C6', 'C7'],
  guitar: ['E2', 'A2', 'D3', 'G3', 'B3', 'E4', 'A4', 'E5'],
  'guitar-steel': ['E2', 'A2', 'D3', 'G3', 'B3', 'E4', 'A4', 'E5'],
  'guitar-el': ['E2', 'A2', 'D3', 'G3', 'B3', 'E4', 'A4', 'E5'],
  bass: ['E1', 'A1', 'D2', 'G2', 'B2', 'E3'],
  flute: ['C4', 'E4', 'A4', 'C5', 'E5', 'A5', 'C6'],
  strings: ['C2', 'G2', 'C3', 'G3', 'C4', 'G4', 'C5', 'G5', 'C6'],
  organ: ['C2', 'G2', 'C3', 'G3', 'C4', 'G4', 'C5', 'G5', 'C6'],
  epiano: ['C2', 'G2', 'C3', 'G3', 'C4', 'G4', 'C5', 'G5', 'C6'],
  trumpet: ['E3', 'A3', 'C4', 'E4', 'A4', 'C5', 'E5', 'A5'],
  drums: ['kick', 'snare', 'hihat', 'hihat-open', 'crash', 'ride', 'tom-high', 'tom-mid', 'tom-low', 'clap', 'cowbell'],
};

function loadSamples(instrument, opts) {
  var source = (opts && opts.source) || (NODE_URL + '/lib/samples/' + instrument + '/');
  var notes = SAMPLE_NOTES[instrument];
  if (!notes) { console.warn('[aimeat-audio] No sample map for:', instrument); return Promise.resolve(); }
  if (!sampleBuffers[instrument]) sampleBuffers[instrument] = {};

  return Promise.all(notes.map(function (note) {
    var url = source + note + '.mp3';
    return fetch(url).then(function (resp) {
      if (!resp.ok) return null;
      return resp.arrayBuffer();
    }).then(function (buf) {
      if (!buf) return;
      return ctx().decodeAudioData(buf);
    }).then(function (decoded) {
      if (decoded) sampleBuffers[instrument][note] = decoded;
    }).catch(function () {
      console.warn('[aimeat-audio] Failed to load sample:', url);
    });
  }));
}

function hasSamples(instrument) {
  return !!sampleBuffers[instrument] && Object.keys(sampleBuffers[instrument]).length > 0;
}

function findNearestSample(instrument, note) {
  var samples = sampleBuffers[instrument];
  if (!samples) return null;
  if (instrument === 'drums') return samples[note] ? { buffer: samples[note], rate: 1 } : null;
  var targetFreq = noteToFreq(note);
  if (!targetFreq) return null;
  var nearest = null;
  var nearestDist = Infinity;
  Object.keys(samples).forEach(function (sn) {
    var sf = noteToFreq(sn);
    if (!sf) return;
    var dist = Math.abs(Math.log2(targetFreq / sf));
    if (dist < nearestDist) { nearestDist = dist; nearest = { buffer: samples[sn], rate: targetFreq / sf }; }
  });
  return nearest;
}

function playSample(instrument, note, opts) {
  var s = findNearestSample(instrument, note);
  if (!s) return false;
  var vel = (opts && opts.velocity !== undefined) ? opts.velocity : 0.7;
  var source = ctx().createBufferSource();
  source.buffer = s.buffer;
  source.playbackRate.value = s.rate;
  var gain = ctx().createGain(); gain.gain.value = vel;
  source.connect(gain); gain.connect(destOf(opts));
  var t = startTime(opts);
  source.start(t);
  registerActive(instrument, note, [source], function () {
    try { source.stop(); } catch { /* already stopped */ }
  }, t);
  return true;
}

// ══════════════════════════════════════════════════════
// Custom Synth Builder
// ══════════════════════════════════════════════════════

function createCustomSynth(config) {
  var name = config.name || ('custom-' + Date.now());
  var oscConfigs = config.oscillators || [{ wave: 'sawtooth', detune: 0 }];
  var envConfig = config.envelope || { attack: 0.01, decay: 0.1, sustain: 0.7, release: 0.1 };
  var filterConfig = config.filter || null;
  var pitchEnvConfig = config.pitchEnvelope || null;
  var effectsConfig = config.effects || [];

  function buildEffectChain(input) {
    var current = input;
    effectsConfig.forEach(function (fx) {
      if (fx.type === 'distortion') {
        var ws = ctx().createWaveShaper();
        var amount = fx.amount || 0.5;
        var k = amount * 400;
        var samples = 44100;
        var curve = new Float32Array(samples);
        for (var i = 0; i < samples; i++) {
          var x = i * 2 / samples - 1;
          curve[i] = (3 + k) * x * 20 * (Math.PI / 180) / (Math.PI + k * Math.abs(x));
        }
        ws.curve = curve;
        current.connect(ws); current = ws;
      } else if (fx.type === 'delay') {
        var dryG = ctx().createGain(); dryG.gain.value = 1 - (fx.mix || 0.3);
        var wetG = ctx().createGain(); wetG.gain.value = fx.mix || 0.3;
        var dly = ctx().createDelay(5.0); dly.delayTime.value = fx.time || 0.3;
        var fb = ctx().createGain(); fb.gain.value = fx.feedback || 0.4;
        current.connect(dryG); current.connect(dly);
        dly.connect(fb); fb.connect(dly); dly.connect(wetG);
        var merge = ctx().createGain();
        dryG.connect(merge); wetG.connect(merge);
        current = merge;
      } else if (fx.type === 'chorus') {
        var cDry = ctx().createGain(); cDry.gain.value = 1 - (fx.mix || 0.5);
        var cWet = ctx().createGain(); cWet.gain.value = fx.mix || 0.5;
        var cDelay = ctx().createDelay(); cDelay.delayTime.value = 0.02;
        var cLfo = ctx().createOscillator(); cLfo.type = 'sine'; cLfo.frequency.value = fx.rate || 1.5;
        var cDepth = ctx().createGain(); cDepth.gain.value = (fx.depth || 0.7) * 0.01;
        cLfo.connect(cDepth); cDepth.connect(cDelay.delayTime); cLfo.start();
        current.connect(cDry); current.connect(cDelay); cDelay.connect(cWet);
        var cMerge = ctx().createGain();
        cDry.connect(cMerge); cWet.connect(cMerge);
        current = cMerge;
      } else if (fx.type === 'tremolo') {
        var trem = ctx().createGain();
        var tLfo = ctx().createOscillator(); tLfo.type = 'sine'; tLfo.frequency.value = fx.rate || 4;
        var tDepth = ctx().createGain(); tDepth.gain.value = fx.depth || 0.5;
        tLfo.connect(tDepth); tDepth.connect(trem.gain); tLfo.start();
        trem.gain.value = 1 - (fx.depth || 0.5) / 2;
        current.connect(trem); current = trem;
      } else if (fx.type === 'reverb') {
        var rDry = ctx().createGain(); rDry.gain.value = 1 - (fx.mix || 0.5);
        var rWet = ctx().createGain(); rWet.gain.value = fx.mix || 0.5;
        var d1 = ctx().createDelay(); d1.delayTime.value = 0.037;
        var d2 = ctx().createDelay(); d2.delayTime.value = 0.053;
        var d3 = ctx().createDelay(); d3.delayTime.value = 0.071;
        var rFb = Math.min(0.85, (fx.decay || 2) / 5);
        var fg1 = ctx().createGain(); fg1.gain.value = rFb;
        var fg2 = ctx().createGain(); fg2.gain.value = rFb * 0.9;
        var fg3 = ctx().createGain(); fg3.gain.value = rFb * 0.8;
        d1.connect(fg1); fg1.connect(d1); d2.connect(fg2); fg2.connect(d2); d3.connect(fg3); fg3.connect(d3);
        current.connect(rDry); current.connect(d1); current.connect(d2); current.connect(d3);
        var rMerge = ctx().createGain();
        rDry.connect(rMerge); d1.connect(rWet); d2.connect(rWet); d3.connect(rWet); rWet.connect(rMerge);
        current = rMerge;
      } else if (fx.type === 'filter') {
        var ff = ctx().createBiquadFilter();
        ff.type = fx.filterType || 'lowpass';
        ff.frequency.value = fx.frequency || 1000;
        ff.Q.value = fx.Q || 1;
        current.connect(ff); current = ff;
      }
    });
    return current;
  }

  var synth = {
    name: name,
    play: function (note, opts) {
      var freq = noteToFreq(note);
      if (!freq) return;
      var t = startTime(opts);
      var vel = (opts && opts.velocity !== undefined) ? opts.velocity : 0.7;
      var dur = (opts && opts.duration) || 1.0;
      var allOscs = [];
      var mix = ctx().createGain();
      mix.gain.value = vel * 0.4 / oscConfigs.length;

      oscConfigs.forEach(function (oc) {
        var o = ctx().createOscillator();
        o.type = oc.wave || 'sawtooth';
        o.frequency.value = freq;
        o.detune.value = oc.detune || 0;
        if (oc.gain !== undefined) {
          var og = ctx().createGain(); og.gain.value = oc.gain;
          o.connect(og); og.connect(mix);
        } else {
          o.connect(mix);
        }
        allOscs.push(o);
      });

      var chain = mix;
      if (filterConfig) {
        var cf = ctx().createBiquadFilter();
        cf.type = filterConfig.type || 'lowpass';
        cf.frequency.value = filterConfig.frequency || 1000;
        cf.Q.value = filterConfig.Q || 1;
        mix.connect(cf); chain = cf;
      }

      chain = buildEffectChain(chain);

      var env = ctx().createGain();
      var a = envConfig.attack || 0.01;
      var d = envConfig.decay || 0.1;
      var s = envConfig.sustain !== undefined ? envConfig.sustain : 0.7;
      var r = envConfig.release || 0.1;
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(1, t + a);
      env.gain.linearRampToValueAtTime(s, t + a + d);
      if (dur) {
        env.gain.setValueAtTime(s, t + dur - r);
        env.gain.linearRampToValueAtTime(0, t + dur);
      }

      chain.connect(env); env.connect(destOf(opts));

      if (pitchEnvConfig) {
        allOscs.forEach(function (o) {
          o.frequency.setValueAtTime(pitchEnvConfig.start || freq, t);
          o.frequency.exponentialRampToValueAtTime(pitchEnvConfig.end || freq, t + (pitchEnvConfig.time || 0.1));
        });
      }

      allOscs.forEach(function (o) { o.start(t); if (dur) o.stop(t + dur + 0.1); });

      registerActive(name, note, allOscs, function () {
        try { env.gain.cancelScheduledValues(ctx().currentTime);
          env.gain.linearRampToValueAtTime(0, ctx().currentTime + 0.05);
          allOscs.forEach(function (o) { try { o.stop(ctx().currentTime + 0.1); } catch { /* already stopped */ } }); } catch { /* already stopped */ }
      }, t);
    },
    stop: function (note) { stopActive(name, note); },
  };

  instruments[name] = synth;
  customSynths[name] = synth;
  return synth;
}

// ══════════════════════════════════════════════════════
// Realtime Bridge
// ══════════════════════════════════════════════════════

var _rtInstance = null;
var _rtHandlerBroadcast = null;
var _rtHandlerPeerData = null;

/** The longest note a peer may ask for, in seconds. A voice fills a buffer of that length on the
 *  page's thread; 30 s is longer than a held note of a jam and is filled in about 12 ms. */
var PEER_NOTE_MAX = 30;
/** How far ahead a peer's note may start, in seconds: a whole bar of four beats at 60 bpm (4 s) and
 *  SharedClock's lookahead in a hidden tab (1.6 s) fit in it. */
var PEER_AHEAD_MAX = 5;
/** The number options a peer may send, with the range each one is held to. 20 to 20000 Hz is what is
 *  heard, and a vibrato of 10 already moves the pitch about three semitones either way. */
var PEER_NUMBERS = { velocity: [0, 1], duration: [0, PEER_NOTE_MAX], filter: [20, 20000], vibrato: [0, 10] };
var PEER_WAVES = ['sine', 'square', 'sawtooth', 'triangle'];

/** The play options out of a peer's message: the known ones, of the right type, inside their range. */
function peerOptions(d) {
  var opts = {};
  Object.keys(PEER_NUMBERS).forEach(function (k) {
    if (typeof d[k] !== 'number' || !isFinite(d[k])) return;
    opts[k] = Math.max(PEER_NUMBERS[k][0], Math.min(PEER_NUMBERS[k][1], d[k]));
  });
  if (typeof d.when === 'number' && isFinite(d.when)) opts.when = Math.min(d.when, ctx().currentTime + PEER_AHEAD_MAX);
  if (PEER_WAVES.indexOf(d.wave) >= 0) opts.wave = d.wave;
  // A bus is kept for as long as the page is open, so a message only names one the app has made.
  if (typeof d.destination === 'string' && hasBus(d.destination)) opts.destination = d.destination;
  return opts;
}

/** Play what a peer sent. The app's own play() calls do not come through here. */
function playPeer(d) {
  if (!d) return;
  var note = d.note || d.hit;
  if (!d.instrument || typeof d.instrument !== 'string' || !note || typeof note !== 'string') return;
  audio.play(d.instrument, note, peerOptions(d));
}

function connectRealtime(rt) {
  if (_rtInstance) disconnectRealtime();
  _rtInstance = rt;

  _rtHandlerBroadcast = function (msg) { playPeer(msg.data || msg.payload || msg); };
  _rtHandlerPeerData = function (msg) { playPeer(msg.data); };

  rt.on('broadcast', _rtHandlerBroadcast);
  rt.on('peer-data', _rtHandlerPeerData);
}

function disconnectRealtime() {
  if (_rtInstance) {
    if (_rtHandlerBroadcast) _rtInstance.off('broadcast', _rtHandlerBroadcast);
    if (_rtHandlerPeerData) _rtInstance.off('peer-data', _rtHandlerPeerData);
    _rtInstance = null;
    _rtHandlerBroadcast = null;
    _rtHandlerPeerData = null;
  }
}

// ══════════════════════════════════════════════════════
// Public API
// ══════════════════════════════════════════════════════

/**
 * The built-in voice a SAMPLE-ONLY instrument plays until its bank has loaded.
 *
 * These six have a sample map (SAMPLE_NOTES) and no synth voice of their own. Before this map,
 * play() on one of them before loadSamples() resolved found nothing, logged "Unknown instrument"
 * and made no sound, both at boot (the bank is still downloading) and in any app that never called
 * loadSamples at all. A near voice is audible and honest about being a stand-in; silence reads as a
 * broken app. The voice is the closest one in character: electric piano and the two guitars to their
 * acoustic cousins, the sustained instruments to the synth.
 */
var STAND_IN = {
  epiano: 'piano',
  'guitar-steel': 'guitar',
  'guitar-el': 'guitar',
  strings: 'synth',
  organ: 'synth',
  trumpet: 'synth',
};
var _standInWarned = {};

var audio = {
  play: function (instrument, note, opts) {
    if (sampleBuffers[instrument] && Object.keys(sampleBuffers[instrument]).length > 0) {
      if (playSample(instrument, note, opts)) return;
    }
    if (customSynths[instrument]) {
      customSynths[instrument].play(note, opts);
      return;
    }
    var inst = instruments[instrument];
    var standIn = !inst && STAND_IN[instrument] ? STAND_IN[instrument] : null;
    if (standIn && instruments[standIn]) {
      if (!_standInWarned[instrument]) {
        _standInWarned[instrument] = true;
        console.warn('[aimeat-audio] ' + instrument + ' samples are not loaded; playing the ' + standIn
          + " voice until AIMEAT.audio.loadSamples('" + instrument + "') resolves.");
      }
      instruments[standIn].play(note, opts);
      rekeyActive(standIn, instrument, note);
      return;
    }
    if (!inst) { console.warn('[aimeat-audio] Unknown instrument:', instrument); return; }
    inst.play(note, opts);
  },

  stop: function (instrument, note) {
    stopActive(instrument, note);
  },

  get instruments() {
    var list = Object.keys(instruments);
    Object.keys(customSynths).forEach(function (k) {
      if (list.indexOf(k) < 0) list.push(k);
    });
    return list;
  },

  loadSamples: loadSamples,
  hasSamples: hasSamples,
  synth: createCustomSynth,
  soundboard: soundboard,
  master: master,
  /** A named bus (a GainNode into the master): pass its name or the node as opts.destination. */
  bus: bus,
  /** The AudioContext clock now, in seconds: what opts.when counts in. */
  now: function () { return ctx().currentTime; },
  /** A wall-clock instant (unix ms, e.g. a shared t0 + n * stepMs) on the AudioContext clock. */
  timeAt: function (epochMs) { return ctx().currentTime + (epochMs - Date.now()) / 1000; },
  get context() { return ctx(); },
  /** The final mix (after master volume, mute and the limiter) as an AudioNode: connect it to your own nodes. */
  output: outputNode,
  /** Record the final mix: record({ mime, timeslice }) gives { mime, stop(): Promise<Blob>, cancel() }. */
  record: record,
  connectRealtime: connectRealtime,
  disconnectRealtime: disconnectRealtime,
};

// ── Expose globally ──
attach('audio', audio);
