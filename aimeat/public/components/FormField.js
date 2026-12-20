/**
 * @file public/components/FormField.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Preact + HTM presentational component that wraps a labeled form
 *   input group (label + child control + optional hint text) using the shared
 *   .form-group/.form-label/.form-hint CSS classes. With `error`, the refusal is
 *   shown under the control in the Field family's message look, and a single
 *   child control is marked aria-invalid and described by it.
 *
 * @structure
 *   - FormField({ label, hint, error, children, className }): renders the labeled group
 *
 * @version-history
 *   v1.1.2 — 2026-12-20 — A single child control without an id gets one, so the label names it too.
 *   v1.1.1 — 2026-12-20 — The label names its control (`for`) when the single child control has an
 *     id: a field drawn this way had a label a screen reader did not tie to it (WCAG 1.3.1, 4.1.2).
 *   v1.1.0 — 2026-10-27 — `error`: the field's refusal under the control (Note kind message, error),
 *     with aria-invalid and aria-describedby on a single child control (wish
 *     wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { h, cloneElement, isValidElement } from 'preact';
import { useId } from 'preact/hooks';
import htm from 'htm';
import { Note } from '/components/Note.js';
const html = htm.bind(h);

/**
 * FormField — labeled form group with optional hint text and error.
 * @param {{ label: string, hint?: string, error?: string, children: any, className?: string }} props
 */
export function FormField({ label, hint, error, children, className = '' }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const msgId = `fe${uid}`;
  // A single child control is named by the label: it keeps its own id or gets one, and the label
  // points at it, so a screen reader reads the label when the field takes the focus.
  const single = isValidElement(children);
  const controlId = single ? (/** @type {any} */ (children).props.id || `ff${uid}`) : undefined;
  const control = single
    ? cloneElement(children, { id: controlId, ...(error ? { 'aria-invalid': 'true', 'aria-describedby': msgId } : {}) })
    : children;
  return html`
    <div class="form-group ${className}">
      <label class="form-label" for=${controlId}>${label}</label>
      ${control}
      ${hint && html`<span class="form-hint">${hint}</span>`}
      ${error ? html`<${Note} kind="message" id=${msgId} error>${error}<//>` : null}
    </div>`;
}
