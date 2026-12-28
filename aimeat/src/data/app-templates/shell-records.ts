/**
 * @file app-templates/shell-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The starting point of every app that keeps records: a whole working app whose head holds the
 *   data model and whose code is one call, AIMEAT.atelier.modelApp(). A builder copies it, replaces the
 *   kinds with the owner's and has the pages, forms, steps, sign-in, shared workspace and app tools before
 *   writing a line.
 *
 *   WHY. Three builds in a row (2026-12-27) read the rule "the data model first" and then copied a shell
 *   with an empty main, so they wrote the pages, the saving and a server part by hand. The page that is
 *   copied now has the model in it.
 *
 *   test/unit/shell-records-template.test.ts holds the block to the node's own reader and to the publish
 *   rules, so the example cannot drift from what the node accepts.
 * @structure SHELL_RECORDS
 * @usage aimeat_app_draft_seed { filename: "tool-shed.html", template: "shell-records" }
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */

export const SHELL_RECORDS = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />
  <meta name="aimeat-app" content="REPLACE-WITH-YOUR-FILENAME.html" />
  <meta name="aimeat-track" content="atelier" />
  <!-- proto, plain or fine. Only fine needs the register line under it: custom:<name of this app's own look>. -->
  <meta name="aimeat-level" content="fine" />
  <meta name="aimeat-register" content="REPLACE-ME: custom:<name of this app's own look>" />
  <meta name="aimeat-light" content="follows" />
  <meta name="aimeat-locales" content="en fi" />
  <!-- Records of a group need the organism words; an app where each person keeps their own needs memory:* alone. -->
  <meta name="aimeat-scopes" content="memory:read memory:write memory:delete organism:read organism:write organism:invite" />
  <meta name="description" content="{{one line on what the app does}}" />
  <title>{{App Title}}</title>
  <link href="/lib/aimeat-atelier.css" rel="stylesheet" type="text/css" />
  <script src="/lib/aimeat-boot.js"></script>

  <!-- THE APP IS THIS BLOCK. Replace the two kinds with the owner's: the pages, the forms, the buttons,
       the board, the figures, the checks and the AI's tools are all made from it. -->
  <script type="application/json" id="aimeat-model">
{ "app": "tool-shed",
  "what": "Things a group shares, who has each of them now, and what is broken",
  "usedFor": "Everybody sees what is free and who has the rest",
  "kinds": {
    "thing": {
      "label": { "en": "Thing", "fi": "Tavara" }, "plural": { "en": "Things", "fi": "Tavarat" },
      "store": "team", "title": "name", "personal": true, "domains": [],
      "why": { "en": "The group shares one list, so that two people do not plan on the same thing", "fi": "Ryhmällä on yksi yhteinen lista, jotta kaksi ihmistä ei varaudu samaan tavaraan" },
      "tools": ["list", "save", "move"],
      "conditions": { "late": { "label": { "en": "Late", "fi": "Myöhässä" }, "tone": "err", "when": { "state": "out", "due": { "before": "today" } } } },
      "fields": {
        "name": { "type": "text", "label": { "en": "Name", "fi": "Nimi" }, "required": true },
        "about": { "type": "longtext", "label": { "en": "Good to know", "fi": "Hyvä tietää" } },
        "holder": { "type": "person", "label": { "en": "Who has it", "fi": "Kenellä" }, "readonly": true },
        "due": { "type": "date", "label": { "en": "Back by", "fi": "Palautus viimeistään" }, "readonly": true },
        "state": { "type": "choice", "label": { "en": "State", "fi": "Tila" }, "readonly": true, "default": "free",
          "options": {
            "free": { "label": { "en": "Free", "fi": "Vapaa" }, "tone": "ok" },
            "out": { "label": { "en": "In use", "fi": "Käytössä" }, "tone": "accent" } },
          "moves": [
            { "id": "take", "label": { "en": "Take", "fi": "Ota käyttöön" }, "from": "free", "to": "out", "ask": ["due"], "set": { "holder": "me" } },
            { "id": "give_back", "label": { "en": "Give back", "fi": "Palauta" }, "from": "out", "to": "free", "set": { "holder": null, "due": null }, "when": { "holder": "me" } } ] }
      } },
    "fault": {
      "label": { "en": "Fault", "fi": "Vika" }, "plural": { "en": "Faults", "fi": "Viat" },
      "store": "team", "title": "what", "personal": false,
      "why": { "en": "The next person knows what is broken before they take the thing", "fi": "Seuraava tietää vian ennen kuin ottaa tavaran" },
      "tools": ["list", "save", "move"],
      "conditions": { "open": { "label": { "en": "Not fixed", "fi": "Korjaamatta" }, "tone": "warn", "when": { "state": "open" } } },
      "fields": {
        "what": { "type": "text", "label": { "en": "What is wrong", "fi": "Mikä on vialla" }, "required": true },
        "thing": { "type": "ref", "to": "thing", "label": { "en": "Thing", "fi": "Tavara" }, "required": true },
        "fix": { "type": "longtext", "label": { "en": "What was done", "fi": "Mitä tehtiin" }, "readonly": true },
        "state": { "type": "choice", "label": { "en": "State", "fi": "Tila" }, "readonly": true, "default": "open",
          "options": {
            "open": { "label": { "en": "Not fixed", "fi": "Korjaamatta" }, "tone": "warn" },
            "fixed": { "label": { "en": "Fixed", "fi": "Korjattu" }, "tone": "ok" } },
          "moves": [
            { "id": "fix", "label": { "en": "Fixed", "fi": "Korjattu" }, "from": "open", "to": "fixed", "ask": ["fix"] } ] }
      } }
  } }
  </script>
</head>
<body>
  <script src="/v1/libs/aimeat-auth.js"></script>
  <script src="/v1/libs/aimeat-data.js"></script>
  <script src="/v1/libs/aimeat-live.js"></script>
  <script src="/v1/libs/aimeat-organism.js"></script>
  <script src="/v1/libs/aimeat-atelier.js"></script>
  <script>
    // The whole app. Open it before you write anything more, and add code only for what is still missing:
    // \`pages\` changes one page or adds one (the specification's part \`model\` shows how).
    AIMEAT.atelier.modelApp({
      title: '{{App Title}}',
      motto: { en: '{{what it is for, in a few words}}', fi: '{{sama suomeksi}}' },
      mark: 'box',
      signInWhy: { en: '{{why the app needs an account}}', fi: '{{miksi sovellus tarvitsee kirjautumisen}}' },
    });
  </script>
</body>
</html>`;
