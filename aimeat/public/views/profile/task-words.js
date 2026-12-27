/**
 * @file public/views/profile/task-words.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A task the server makes itself, said in the reader's language. The onboarding test
 *   task (services/agent-tasks/onboarding-test-task.ts) is stored with English words, because agents find it by
 *   its English title ("Onboarding verification": the Hello Integration prompt and the capability
 *   test name it), so the stored words cannot change. A page that shows a task's title, its
 *   description or its expected outcome passes it through these, and the onboarding task reads in
 *   Finnish or Spanish; any other task's words come back as they are. The same pattern as an
 *   organism's own board (profile/boards/frame.js boardName).
 * @structure taskTitle · taskDescription · taskExpects · taskEventLine
 * @usage import { taskTitle, taskExpects } from '../task-words.js';
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial: the onboarding test task's title, description and expected outcome.
 */
import { t } from '/js/i18n.js';

/** The stored English of the onboarding test task, as services/agent-tasks/onboarding-test-task.ts writes it. */
const ONBOARDING = {
  title: 'Onboarding verification',
  description: 'This is a test task created during Hello Integration. Propose todos, get approval, execute, and complete.',
  expects: 'Agent completes the onboarding test task successfully',
};

/** A task's title in the reader's language; any title but the onboarding task's as it is. */
export function taskTitle(title) {
  return title === ONBOARDING.title ? t('profile.systemTask.onboarding.title') : title;
}

/** A task's description in the reader's language; any description but the onboarding task's as it is. */
export function taskDescription(description) {
  return description === ONBOARDING.description ? t('profile.systemTask.onboarding.description') : description;
}

/** A task's expected outcome in the reader's language; any other as it is. */
export function taskExpects(expects) {
  return expects === ONBOARDING.expects ? t('profile.systemTask.onboarding.expects') : expects;
}

/**
 * The line of a task event the server wrote itself, in the reader's language, or null for any
 * other event. The onboarding start (services/agent-tasks/onboarding-test-task.ts) and the stall detector
 * (services/task/stall-detector.ts) store English messages.
 */
export function taskEventLine(ev) {
  const msg = String(ev?.message || '');
  if (ev?.type === 'started' && msg.startsWith('Onboarding test task auto-started')) return t('profile.systemTask.event.onboardingStarted');
  const stalled = ev?.type === 'failed' ? /^Task stalled: no events for (\d+) minutes$/.exec(msg) : null;
  if (stalled) return t('profile.systemTask.event.stalled', { n: stalled[1] });
  return null;
}
