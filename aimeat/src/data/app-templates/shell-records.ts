/**
 * @file app-templates/shell-records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The starting point of a new app that keeps records, on Atelier 2: a whole working app whose head
 *   holds the data model and whose code is one call, AIMEAT.atelier.modelApp(). A builder copies it, replaces the
 *   kinds with the owner's and has the pages, forms, steps, sign-in, sharing, the start of an AI and app tools
 *   before writing a line.
 *
 *   THE EXAMPLE IS A GROUP'S PROJECTS, because that is the app builders wrote by hand most often: many projects,
 *   people and AIs in the same one, a task only one can take, a step only a person may do, rules and decisions.
 *   An app without projects leaves out `projects` and the kind it names.
 *
 *   test/unit/shell-records-template.test.ts holds the block to the node's own reader and to the publish
 *   rules, so the example cannot drift from what the node accepts.
 * @structure SHELL_RECORDS
 * @usage aimeat_app_draft_seed { filename: "shared-projects.html", template: "shell-records" }
 * @version-history
 *   v2.1.0 — 2026-12-28 — What a person approved or decided only a person opens again, and the earlier decision stays on
 *     the record. A question may name whom it is asked of. A decided question is a finished one.
 *   v2.0.0 — 2026-12-28 — Atelier 2, and the example is a group's projects.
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
  <link href="/lib/aimeat-atelier-2.css" rel="stylesheet" type="text/css" />
  <script src="/lib/aimeat-boot.js"></script>

  <!-- THE APP IS THIS BLOCK. Replace the kinds with the owner's: the pages, the forms, the buttons, the board,
       the figures, the checks, the introduction, the tour and the AI's tools are all made from it. -->
  <script type="application/json" id="aimeat-model">
{ "app": "shared-projects",
  "what": "The projects of a group: who does what, the rules everybody follows, questions and decisions",
  "usedFor": "Everybody sees where a project stands, and the next one goes on from where the last one stopped",
  "kinds": {
    "task": {
      "label": { "en": "Task", "fi": "Tehtävä" }, "plural": { "en": "Tasks", "fi": "Tehtävät" },
      "store": "team", "title": "title", "personal": true, "domains": [],
      "why": { "en": "The members of the project share one list, so that two do not do the same work", "fi": "Projektin jäsenillä on yksi yhteinen lista, jotta kaksi ei tee samaa työtä" },
      "writers": ["person", "ai", "agent"], "tools": ["list", "save", "move"],
      "conditions": {
        "quiet": { "label": { "en": "Gone quiet", "fi": "Tekijä hiljentynyt" }, "tone": "err", "when": { "state": "doing", "next": { "before": "now" } } },
        "late": { "label": { "en": "Late", "fi": "Myöhässä" }, "tone": "err", "when": { "state": ["open", "doing"], "due": { "before": "today" } } } },
      "fields": {
        "title": { "type": "text", "label": { "en": "Task", "fi": "Tehtävä" }, "required": true },
        "about": { "type": "longtext", "label": { "en": "What is wanted", "fi": "Mitä halutaan" } },
        "due": { "type": "date", "label": { "en": "Ready by", "fi": "Valmis viimeistään" } },
        "maker": { "type": "person", "label": { "en": "Who does it", "fi": "Kuka tekee" }, "readonly": true },
        "next": { "type": "datetime", "label": { "en": "You hear from me by", "fi": "Kuulette minusta viimeistään" }, "required": true, "readonly": true, "when": { "state": "doing" } },
        "done": { "type": "longtext", "label": { "en": "What is done", "fi": "Mitä on tehty" }, "readonly": true },
        "left": { "type": "longtext", "label": { "en": "What remains", "fi": "Mitä on jäljellä" }, "readonly": true },
        "result": { "type": "markdown", "label": { "en": "What came of it", "fi": "Mitä syntyi" }, "readonly": true },
        "note": { "type": "longtext", "label": { "en": "What to change", "fi": "Mitä pitää muuttaa" }, "readonly": true },
        "approver": { "type": "person", "label": { "en": "Who approved it", "fi": "Kuka hyväksyi" }, "readonly": true },
        "approved": { "type": "date", "label": { "en": "Approved on", "fi": "Hyväksytty" }, "readonly": true },
        "earlier": { "type": "lines", "label": { "en": "Approved earlier", "fi": "Aiemmin hyväksytty" }, "readonly": true, "keeps": "approver",
          "fields": { "result": { "type": "longtext", "label": { "en": "What came of it", "fi": "Mitä syntyi" } }, "approver": { "type": "person", "label": { "en": "Who approved it", "fi": "Kuka hyväksyi" } }, "approved": { "type": "date", "label": { "en": "Approved on", "fi": "Hyväksytty" } } } },
        "state": { "type": "choice", "label": { "en": "State", "fi": "Vaihe" }, "readonly": true, "default": "open",
          "options": {
            "open": { "label": { "en": "Free to take", "fi": "Vapaana" }, "tone": "accent" },
            "doing": { "label": { "en": "Being done", "fi": "Työn alla" }, "tone": "ok" },
            "review": { "label": { "en": "Waits for approval", "fi": "Odottaa hyväksyntää" }, "tone": "warn" },
            "ready": { "label": { "en": "Done", "fi": "Valmis" }, "tone": "quiet" },
            "dropped": { "label": { "en": "Not needed", "fi": "Ei tarvita" }, "tone": "quiet", "off": true } },
          "moves": [
            { "id": "take", "label": { "en": "Take", "fi": "Ota tehtävä" }, "from": "open", "to": "doing", "ask": ["next"], "set": { "maker": "me" } },
            { "id": "finish", "label": { "en": "Send for approval", "fi": "Lähetä hyväksyttäväksi" }, "from": "doing", "to": "review", "ask": ["result"], "set": { "left": null, "note": null }, "when": { "maker": "me" } },
            { "id": "approve", "label": { "en": "Approve", "fi": "Hyväksy" }, "by": "person", "from": "review", "to": "ready", "set": { "approver": "me", "approved": "today" } },
            { "id": "return", "label": { "en": "Send back", "fi": "Palauta tekijälle" }, "by": "person", "from": "review", "to": "doing", "ask": ["note"], "tone": "quiet" },
            { "id": "progress", "label": { "en": "Tell how it goes", "fi": "Kerro etenemisestä" }, "from": "doing", "to": "doing", "ask": ["done", "left", "next"], "when": { "maker": "me" }, "tone": "quiet" },
            { "id": "leave", "label": { "en": "Leave it to the next one", "fi": "Jätä seuraavalle" }, "from": "doing", "to": "open", "ask": ["done", "left"], "set": { "maker": null, "next": null }, "when": { "maker": "me" }, "tone": "quiet" },
            { "id": "continue", "label": { "en": "Continue this", "fi": "Jatka tätä" }, "from": "doing", "to": "doing", "ask": ["next"], "set": { "maker": "me" }, "when": { "next": { "before": "now" } } },
            { "id": "drop", "label": { "en": "Not needed", "fi": "Ei tarvita" }, "by": "person", "from": "open", "to": "dropped", "tone": "quiet" },
            { "id": "reopen", "label": { "en": "Open again", "fi": "Avaa uudelleen" }, "by": "person", "from": ["ready", "dropped"], "to": "open", "ask": ["left"], "set": { "maker": null, "approver": null, "approved": null }, "tone": "quiet" } ] }
      } },
    "question": {
      "label": { "en": "Question", "fi": "Kysymys" }, "plural": { "en": "Questions and decisions", "fi": "Kysymykset ja päätökset" },
      "store": "team", "title": "title", "personal": true, "domains": [],
      "why": { "en": "A question stays with its answer, so that a decision is found later and nobody asks it again", "fi": "Kysymys ja vastaus ovat yhdessä, jotta päätös löytyy myöhemmin eikä samaa kysytä uudelleen" },
      "writers": ["person", "ai", "agent"], "tools": ["list", "save"],
      "fields": {
        "title": { "type": "text", "label": { "en": "What is asked", "fi": "Mitä kysytään" }, "required": true },
        "about": { "type": "longtext", "label": { "en": "Why it matters", "fi": "Miksi se on tärkeä" } },
        "asked": { "type": "person", "label": { "en": "Who is asked", "fi": "Keneltä kysytään" }, "hint": { "en": "The account name of a member. Left empty, it is asked of everybody.", "fi": "Jäsenen tunnus. Jos tämä on tyhjä, kysymys on kaikille." } },
        "task": { "type": "ref", "to": "task", "label": { "en": "Task", "fi": "Tehtävä" } },
        "answer": { "type": "longtext", "label": { "en": "What was decided", "fi": "Mitä päätettiin" }, "readonly": true },
        "decider": { "type": "person", "label": { "en": "Who decided", "fi": "Kuka päätti" }, "readonly": true },
        "decided": { "type": "date", "label": { "en": "Decided on", "fi": "Päätetty" }, "readonly": true },
        "earlier": { "type": "lines", "label": { "en": "Decided earlier", "fi": "Aiempi päätös" }, "readonly": true, "keeps": ["answer", "decider", "decided"],
          "fields": { "answer": { "type": "longtext", "label": { "en": "What was decided", "fi": "Mitä päätettiin" } }, "decider": { "type": "person", "label": { "en": "Who decided", "fi": "Kuka päätti" } }, "decided": { "type": "date", "label": { "en": "Decided on", "fi": "Päätetty" } } } },
        "state": { "type": "choice", "label": { "en": "State", "fi": "Vaihe" }, "readonly": true, "default": "open",
          "options": { "open": { "label": { "en": "Open", "fi": "Avoin" }, "tone": "warn" }, "decided": { "label": { "en": "Decided", "fi": "Päätetty" }, "tone": "quiet" } },
          "moves": [
            { "id": "decide", "label": { "en": "Decide", "fi": "Päätä" }, "by": "person", "for": "asked", "from": "open", "to": "decided", "ask": [{ "name": "answer", "required": true }], "set": { "decider": "me", "decided": "today" } },
            { "id": "ask_again", "label": { "en": "Ask again", "fi": "Kysy uudelleen" }, "by": "person", "from": "decided", "to": "open", "ask": ["about"], "tone": "quiet" } ] }
      } },
    "rule": {
      "label": { "en": "Rule", "fi": "Ohje" }, "plural": { "en": "Rules", "fi": "Ohjeet" },
      "store": "team", "title": "title", "personal": false,
      "why": { "en": "People and AIs read the same rules from one place", "fi": "Ihmiset ja tekoälyt lukevat samat ohjeet yhdestä paikasta" },
      "writers": ["person", "ai", "agent"], "tools": ["list", "propose"],
      "fields": {
        "title": { "type": "text", "label": { "en": "Rule", "fi": "Ohje" }, "required": true },
        "text": { "type": "markdown", "label": { "en": "What it says", "fi": "Mitä se sanoo" }, "required": true },
        "sort": { "type": "choice", "label": { "en": "Who it is for", "fi": "Ketä se koskee" }, "required": true, "default": "all",
          "options": {
            "all": { "label": { "en": "Everybody follows this", "fi": "Kaikki noudattavat" }, "tone": "accent" },
            "may": { "label": { "en": "An AI may do this by itself", "fi": "Tekoäly saa tehdä itse" }, "tone": "ok" },
            "ask": { "label": { "en": "Waits for a person", "fi": "Odottaa ihmistä" }, "tone": "quiet" } } },
        "reason": { "type": "text", "label": { "en": "Why it is so", "fi": "Miksi näin" }, "required": true }
      } },
    "project": {
      "label": { "en": "Project", "fi": "Projekti" }, "plural": { "en": "Projects", "fi": "Projektit" },
      "store": "team", "title": "name", "personal": false,
      "why": { "en": "What the project is about and where it stands, the same for everybody in it", "fi": "Mistä projektissa on kyse ja missä mennään, sama kaikille sen jäsenille" },
      "writers": ["person", "ai", "agent"], "tools": ["list", "save"],
      "fields": {
        "name": { "type": "text", "label": { "en": "Name", "fi": "Nimi" }, "required": true },
        "goal": { "type": "longtext", "label": { "en": "Goal", "fi": "Tavoite" }, "required": true },
        "now": { "type": "longtext", "label": { "en": "Where it stands now", "fi": "Missä nyt mennään" } }
      } }
  } }
  </script>
</head>
<body>
  <script src="/v1/libs/aimeat-auth.js"></script>
  <script src="/v1/libs/aimeat-data.js"></script>
  <script src="/v1/libs/aimeat-live.js"></script>
  <script src="/v1/libs/aimeat-organism.js"></script>
  <script src="/v1/libs/aimeat-atelier-2.js"></script>
  <script>
    // The whole app. Open it before you write anything more, and add code only for what is still missing:
    // \`pages\` changes one page or adds one (the specification's part \`model\` shows how).
    AIMEAT.atelier.modelApp({
      title: '{{App Title}}',
      motto: { en: '{{what it is for, in a few words}}', fi: '{{sama suomeksi}}' },
      mark: 'people',
      signInWhy: { en: '{{why the app needs an account}}', fi: '{{miksi sovellus tarvitsee kirjautumisen}}' },
      // One project is one group of people with its own records. An app with a single shared list leaves this out.
      projects: 'project',
    });
  </script>
</body>
</html>`;
