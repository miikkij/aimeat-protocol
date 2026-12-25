/**
 * @file embed/frame.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One framed application on the host page and its handshake (msc-host/1). mount()
 *   checks the src (https, http only for localhost and *.localhost), makes the iframe with the
 *   protocol's sandbox and allow lists, and listens for `ready`. A `ready` counts only when its
 *   event.source is THIS iframe's contentWindow and its event.origin is the origin of the src this
 *   library set; anything else is ignored. The answer is a MessageChannel: port2 goes to the frame
 *   with `connect`, posted to that origin only, and every later answer goes over port1, never to a
 *   window. A new `ready` from the same frame (the application reloaded) gets a new channel, and the
 *   old port is closed. broadcast() sends an event (revoked, signed-out) to open frames.
 * @structure mount(element, opts) → { iframe, origin, destroy } · broadcast(origin|null, event) · openFrames()
 * @usage import { mount, broadcast } from './frame.js';
 * @version-history
 *   v1.1.0 - 2026-12-25 - destroy() takes the frame's open question with it, and the first mount follows
 *     the sign-in (security review portion 57).
 *   v1.0.0 - 2026-12-15 - Initial: the host side of msc-host/1.
 */
import { PROTOCOL, LIMITS, checkSrc, cleanAsk, rateLimiter } from './rules.js';
import { handleRequest, dropFrame, followPerson } from './ops.js';
import { ensureStyle } from './consent.js';

/**
 * @typedef {import('./ops.js').FrameState & { port: MessagePort|null, iframe: HTMLIFrameElement }} OpenFrame
 */

/** The frames mounted on this page. */
/** @type {Set<OpenFrame>} */
const frames = new Set();

/** The iframe's sandbox, as the protocol fixes it. */
export const SANDBOX = 'allow-scripts allow-same-origin allow-pointer-lock allow-forms';

/** The iframe's allow list, as the protocol fixes it. */
export const ALLOW = 'fullscreen; gamepad';

/** @returns {Set<OpenFrame>} the frames mounted now (for tests and broadcast) */
export function openFrames() {
  return frames;
}

/**
 * Send an event to every open frame of `origin` (every open frame when null).
 * @param {string|null} origin
 * @param {{ event: string }} event
 */
export function broadcast(origin, event) {
  for (const f of frames) {
    if (f.port && (origin === null || f.origin === origin)) f.port.postMessage(event);
  }
}

/**
 * Frame an application in `element`.
 * @param {HTMLElement|string} element  the element, or a selector for it
 * @param {{ src: string, title?: string, maker?: string, height?: number|string }} opts
 * @returns {{ iframe: HTMLIFrameElement, origin: string, destroy: () => void }}
 */
export function mount(element, opts) {
  const o = opts || /** @type {any} */ ({});
  const host = typeof element === 'string' ? /** @type {HTMLElement|null} */ (document.querySelector(element)) : element;
  if (!host || typeof host.appendChild !== 'function') throw new Error('AIMEAT.embed.mount: element is not an element on this page.');
  if (!(window.AIMEAT && window.AIMEAT.auth)) throw new Error('AIMEAT.auth is required. Include aimeat-auth.js before aimeat-embed.js');
  const { url, origin, key } = checkSrc(o.src);
  ensureStyle();
  followPerson();

  const iframe = /** @type {HTMLIFrameElement} */ (document.createElement('iframe'));
  iframe.className = 'aimeat-embed-frame';
  iframe.setAttribute('sandbox', SANDBOX);
  iframe.setAttribute('allow', ALLOW);
  iframe.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
  iframe.setAttribute('loading', 'lazy');
  if (o.title) iframe.setAttribute('title', String(o.title));
  if (o.height !== undefined && o.height !== null) iframe.setAttribute('height', String(o.height));
  iframe.setAttribute('src', url.href);

  /** @type {OpenFrame} */
  const frame = {
    origin, key, iframe, port: null, ask: [],
    title: o.title ? String(o.title) : undefined,
    maker: o.maker ? String(o.maker) : undefined,
    limiter: rateLimiter(LIMITS.requests, LIMITS.windowMs),
  };

  /** Close the current channel, if there is one. */
  const closePort = () => {
    if (!frame.port) return;
    frame.port.onmessage = null;
    frame.port.close();
    frame.port = null;
  };

  /** @param {MessageEvent} event */
  const onMessage = (event) => {
    const win = iframe.contentWindow;
    if (!win || event.source !== win) return;
    if (event.origin !== origin) return;
    const d = event.data;
    if (!d || typeof d !== 'object' || d.protocol !== PROTOCOL || d.type !== 'ready') return;
    closePort();
    frame.ask = cleanAsk(d.ask);
    const channel = new MessageChannel();
    const port = channel.port1;
    frame.port = port;
    port.onmessage = (e) => {
      handleRequest(frame, e.data).then((answer) => {
        if (answer && frame.port === port) port.postMessage(answer);
      });
    };
    win.postMessage({ protocol: PROTOCOL, type: 'connect' }, origin, [channel.port2]);
  };

  window.addEventListener('message', onMessage);
  frames.add(frame);
  host.appendChild(iframe);

  return {
    iframe,
    origin,
    destroy() {
      window.removeEventListener('message', onMessage);
      closePort();
      frames.delete(frame);
      dropFrame(frame);
      iframe.remove();
    },
  };
}
