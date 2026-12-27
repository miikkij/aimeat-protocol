/**
 * @file src/config/types-registration.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who gets an account on this node, under which name, and whether the people of the node
 *   see each other. The same fields as before in config-types.ts; AimeatConfig extends this interface,
 *   so nothing that reads a config changes.
 * @structure RegistrationConfig
 * @usage import type { RegistrationConfig } from './config/types-registration.js';
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of config-types.ts at the 800-line limit; registrationMode takes
 *     `provisioned`, and protectAccountNames is new (consumer accounts phase 4).
 */

export interface RegistrationConfig {
  /**
   * Who may get a NEW account on this node. 'open' (default) keeps every registration door
   * working; 'oauth' refuses the password doors while a first sign-in through a configured
   * identity provider still creates the account (the organisation-node shape: the IdP's own
   * allowlist decides who exists, and nobody arrives with a password they chose themselves);
   * 'invite' refuses the direct doors (API/web registration, OAuth first sign-in, the
   * self-service invite request) while member-minted invitations still create accounts;
   * 'provisioned' refuses those too, so only an administrator's system creates one (SCIM, an install
   * set, a shop); 'closed' refuses account creation everywhere. Existing accounts always sign in. Enforced at the doors
   * AND inside provisionOwner, so a door added later cannot forget it.
   */
  registrationMode: 'open' | 'oauth' | 'invite' | 'provisioned' | 'closed';
  /**
   * A new account cannot take a name that looks like this service's own, nor the name of an account
   * that was deleted while this was on (AIMEAT_PROTECT_ACCOUNT_NAMES, default false).
   * services/account-name/account-name.ts reads it.
   */
  protectAccountNames: boolean;
  /**
   * The organisation-node setting (AIMEAT_MEMBERS_SEE_EACH_OTHER, default false): every person of this
   * node is in every other's address book, the member directory lists everyone without the opt-in, and
   * a first message or group invitation between two people of the node needs no approval. Agents and
   * apps still ask first, and a block still wins. services/contact/colleagues.ts reads it.
   */
  membersSeeEachOther: boolean;
}
