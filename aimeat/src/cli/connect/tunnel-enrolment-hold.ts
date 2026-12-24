/**
 * @file tunnel-enrolment-hold.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the tunnel client waits for while an enrolment runs over its socket.
 *
 *   Between the node's write of a new key and the client's renewCredential, the node refuses the old
 *   credential of the agent it replaced. Acting on that refusal would lose the agent, and with the
 *   socket's own identity the enrolment's answer too. So a refusal waits until the enrolment ends, and
 *   every other enrolment that runs at the same time, and so does the call that met it.
 *
 *   When the node does not take the new credential on the open socket, the client connects again to present
 *   it, and the open socket stands on the old one until then. That wait is held the same way (reopening).
 *
 *   THE ENROLMENT'S OWN CALL NEVER WAITS HERE. It ends the enrolment, so held, the two would wait for
 *   each other: ForwardOptions.enrolment marks it.
 * @structure ENROLMENT_TURN_MAX_MS · EnrolmentHold: during() · reopening() · opened() · running() · until() · inTurn()
 * @usage const hold = new EnrolmentHold(); hold.during(enrolment); await hold.until(renewed, 30_000);
 * @version-history
 *   v1.0.0 -- 2026-12-24 -- Extracted from tunnel-client.ts (800-line limit). New: a call refused while the
 *     enrolment ran waits (until); it was answered 401 before the new credential was there. And the time
 *     until a socket that must connect again for the new credential is up counts as the enrolment's. The
 *     daemon runs its enrolments one at a time (inTurn).
 */

/** How long an enrolment waits for the one before it. The node waits 45 s for the answer to an offer. */
export const ENROLMENT_TURN_MAX_MS = 20_000;

async function atMost(work: Promise<void>, maxMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, maxMs); })]);
  clearTimeout(timer);
}

export class EnrolmentHold {
  private held: Promise<void> | null = null;
  private stale: { credential: string | null; done: () => void } | null = null;

  /** An enrolment runs until `work` settles. */
  during(work: Promise<unknown>): void {
    const done = () => { if (this.held === held) this.held = null; };
    const held: Promise<void> = Promise.allSettled([this.held, work]).then(done);
    this.held = held;
  }

  /** The open socket stands on `credential`, which has been replaced: held until one is up on another. */
  reopening(credential: string | null): void {
    if (this.stale) return;
    this.during(new Promise<void>((done) => { this.stale = { credential, done }; }));
  }

  /** A socket is up on `credential`, or the client has stopped (null). */
  opened(credential: string | null): void {
    if (!this.stale || this.stale.credential === credential) return;
    this.stale.done();
    this.stale = null;
  }

  /** The end of every enrolment that runs now, or null when none does. */
  running(): Promise<void> | null { return this.held; }

  /** Wait while an enrolment runs and `renewed` does not hold, `maxMs` at most. */
  async until(renewed: () => boolean, maxMs: number): Promise<void> {
    const deadline = Date.now() + maxMs;
    // A reconnect that an enrolment asked for is held after it, so each end is asked for the next one.
    for (let left = maxMs; this.held && !renewed() && left > 0; left = deadline - Date.now()) {
      await atMost(this.held, left);
    }
  }

  /**
   * Run `work` after the enrolments that run now, `maxMs` at most. Its own call is refused at once
   * (above), so it must not be sent while another enrolment replaces the credential that carries it.
   */
  inTurn<T>(work: () => Promise<T>, maxMs: number): Promise<T> {
    const turn = this.held ? atMost(this.held, maxMs).then(work) : work();
    this.during(turn);
    return turn;
  }
}
