/**
 * @file organism/may-write.js
 * @description AIMEAT.organism.mayWrite(): whether the signed-in person may save records in a space of a
 *   workspace, asked before they press anything. It is the publish of a record with `dry_run`, so the node
 *   answers by the same rules as for a real save and stores nothing.
 * @structure mayWrite(h) → { mayWrite(orgId, wsId, namespace) }
 * @usage if (!await AIMEAT.organism.mayWrite(orgId, wsId, 'calendar.events')) hideTheAddButton();
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */

/** The node's codes that mean "not this person" or "not in this way"; any other refusal is an error to show. */
var NO = ['ACCESS_DENIED', 'CONSENT_REQUIRED', 'FORBIDDEN', 'SCOPE_DENIED', 'INSUFFICIENT_SCOPE', 'INSUFFICIENT_ROLE', 'NOT_A_MEMBER', 'NOT_ORGANISM_MEMBER',
  'NAMESPACE_DENIED', 'POLICY_DENIED', 'EXTENSION_ONLY', 'GATE_ENABLED'];

/** @param {import('./first-run.js').OrgHttp} h */
export function mayWrite(h) {
  return {
    /**
     * Whether this person may save a record in the space. The record asked about is empty, and what is wrong
     * with it is not the question: only a refusal of the person answers false. A person the node does not know
     * and a lost connection are thrown.
     * @param {string} orgId @param {string} wsId @param {string} namespace  the space's namespace
     * @returns {Promise<boolean>}
     */
    async mayWrite(orgId, wsId, namespace) {
      var id = 'may-write-' + Date.now().toString(36);
      var res = await h.authFetch('/v1/organisms/' + encodeURIComponent(orgId) + '/workspace/records/publish', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ws: wsId || undefined, namespace: namespace, records: [{ id: id, value: { id: id } }], dry_run: true }),
      });
      if (res && res.ok === false) {
        var e = /** @type {Error & { code?: string }} */ (h.fail(res, 'Failed to ask whether you may write here'));
        if (NO.indexOf(String(e.code)) >= 0) return false;
        // The empty record was refused as a whole: the person got as far as the check of its content.
        if (/^(SCHEMA|INVALID_RECORD|VALIDATION)/.test(String(e.code))) return true;
        throw e;
      }
      var d = (res && res.data) || res || {};
      var row = (d.results || [])[0];
      return !(row && row.ok === false && NO.indexOf(String(row.code)) >= 0);
    },
  };
}
