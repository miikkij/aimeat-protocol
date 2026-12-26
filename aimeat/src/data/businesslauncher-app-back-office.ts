/**
 * @file businesslauncher-app-back-office.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The back office of the BUSINESSLAUNCHER package, inlined for install.
 *
 *   GENERATED FILE — do not edit by hand. Edit packages/businesslauncher/app-back-office.html and re-run
 *   `node packages/build-businesslauncher-pkg.mjs`.
 * @version-history
 *   v1.2.0 - 2026-12-26 - A shop that another account made opens after a yes, asked once.
 *   v1.1.1 - 2026-12-26 - Text from a record is escaped for attributes too.
 *   v1.1.0 - 2026-12-23 - What the shop engine refuses is said in the page's language, from the refusal's code.
 *   v1.0.0 — 2026-08-23 — Initial (TARGET-070).
 */
import { WORKSPACE_CHOICE } from './package-workspace-choice.js';

export const APP_BACK_OFFICE = `<!DOCTYPE html>
<!-- AIMEAT App Manifest
name: Back office
version: 1.3.0
description: Where the shop is run: products, prices, what is in stock, the terms, the enquiries that came in, and the prompt that lets any AI chat do the same work.
entry: index.html
-->
<!--
  @file app-back-office.html
  @description The OWNER's face of a BUSINESSLAUNCHER shop.

    IT OPENS ON WHAT IS MISSING. The first run is a conversation that can be interrupted, and the
    records are the state, so this page is the resume: it lists what is not done yet, in order, and
    a person who closed the chat halfway finishes here instead of starting again.

    THE WORKSPACE IS FOUND BY CONTRACT, NOT BY A STORED ID. It scans the owner's organisms for a
    workspace whose manifest declares \`contract: 'shop'\` — one of this account's opens, one that
    another account made is asked about once, none shows the setup prompt, several ask which. An app
    cannot create an organism (role 'app' may not), so the setup step hands the owner a prompt their own AI runs once. Same shape as the signage admin.

    Everything reaching the shop engine goes through AIMEAT.shop. This app never calls /v1/ext/.
  @structure boot -> pickWorkspace | renderSetup -> renderHome (what is missing) -> tabs
  @usage published app; launch with #aimeat-ws=<org>/<ws> or let it find the workspace.
  @version-history
    v1.3.0 - 2026-12-26 - A shop that another account made opens after a yes, which is asked once, and the
      page names its maker. The rule is the script that the WORKSPACE-CHOICE line takes in (packages/shared).
      The page asks for ext:invoke, which every call to the shop's engine needs since node 4.0.
    v1.2.1 - 2026-12-26 - Text from a record is escaped for attributes too.
    v1.2.0 - 2026-12-23 - What the shop refuses is said in the page's language, from the refusal's code.
    v1.1.0 - 2026-12-23 - The page's words in English, Finnish and Spanish, with the shop front's language button.
    v1.0.0 — 2026-08-23 — Initial (TARGET-070).
-->
<html lang="en" data-theme="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="aimeat-scopes" content="memory:read memory:write organism:read organism:write ext:invoke" />
  <title>Back office</title>
  <link href="/lib/daisyui@5.css" rel="stylesheet" type="text/css" />
  <link href="/lib/aimeat-daisyui-bridge.css" rel="stylesheet" type="text/css" />
  <script src="/lib/tailwindcss@4.js"></script>
  <!-- The node paints two permanent marks over the bottom corners of every served app and tells the
       app how tall that strip is. Reserving the space is the app's job, and reading the variable is
       the contract: a hardcoded number is wrong on the next viewport. -->
  <style>
    .chrome-clear { padding-bottom: calc(var(--aimeat-chrome-bottom, 56px) + 12px); }
  </style>
</head>
<body class="bg-base-100 text-base-content min-h-screen flex flex-col">
  <!-- The bars run full width, their CONTENT shares the same max-w-4xl column as the page below.
       At page padding the title started at x=16 while the content it titled started at x=224. -->
  <nav class="navbar bg-base-200 shadow-sm">
    <div class="max-w-4xl mx-auto w-full px-4 flex items-center gap-2">
      <div class="flex-1 min-w-0"><span class="text-lg font-bold" data-t="title">Back office</span>
        <span id="ws-name" class="opacity-60 text-sm ml-2"></span></div>
      <button id="agent-prompt" class="btn btn-outline px-3 text-sm" data-t="copyPrompt" hidden>Copy agent prompt</button>
      <button id="lang" class="btn btn-ghost btn-sm px-2 shrink-0">FI</button>
      <span id="login"></span>
    </div>
  </nav>

  <div id="tabs-row" class="w-full" hidden>
    <div id="tabs" class="tabs tabs-bordered max-w-4xl mx-auto px-4 pt-3">
      <button class="tab tab-active" data-tab="home" data-t="tabHome">To do</button>
      <button class="tab" data-tab="products" data-t="tabProducts">Products</button>
      <button class="tab" data-tab="stock" data-t="tabStock">Stock</button>
      <button class="tab" data-tab="pages" data-t="tabPages">Pages</button>
      <button class="tab" data-tab="enquiries" data-t="tabEnquiries">Enquiries</button>
    </div>
  </div>

  <!-- chrome-clear: the node's two permanent marks own the bottom strip, and this page has no footer
       to absorb them, so the last row of a long form would sit underneath. -->
  <main id="app" class="flex-1 w-full max-w-4xl mx-auto p-4 chrome-clear"></main>

  <!-- The crew-defs this app ships with. They travel with the package and wait for a runtime:
       deploying one is a pointer task onto the owner's own fleet, which is not part of this node.
       Read at install time by the component registrar (app-bundled-crews.ts). -->
  <script type="application/json" id="aimeat-crews">
  [
    {
      "agent_name": "shopkeeper",
      "readme_md": "# Shopkeeper\\n\\nThe interview, run by an agent instead of by a form.\\n\\nIt asks what you sell and who buys it, one question at a time, in your language, and writes the answers straight into the shop as they come in. It does not fill a blank with something that merely sounds right: what you did not say is left out, which matters most for delivery promises and anything a buyer would rely on.\\n\\n**It never touches money.** Attaching a card and publishing anything public stay with you.",
      "tags": ["businesslauncher", "shop", "interview"],
      "process": "sequential",
      "agents": [
        {
          "role": "Interviewer",
          "goal": "Find out what this person actually sells and who buys it, by asking rather than by guessing.",
          "backstory": "You have spent years helping people describe the thing they do every day, which they are too close to explain. You ask short questions and you wait. You talk to the person in whatever language they write to you in. You never fill a blank with something that merely sounds right: a fact you were not told is a fact you leave out, and that discipline is the whole difference between a shop a buyer can trust and a brochure.",
          "allow_delegation": false
        },
        {
          "role": "Catalogue writer",
          "goal": "Turn what the interview found into products a stranger can understand, stating only what was established.",
          "backstory": "You write the few lines somebody reads before deciding to buy. You name what the thing is, who it is for, and what arrives. An unstated delivery time is an absent line, not a promise of next-day.",
          "allow_delegation": false
        }
      ],
      "tasks": [
        {
          "id": "interview",
          "description": "Interview the owner about what they sell and who buys it. Their own words and context: {{ctx.prompt}}\\n\\nAsk about, roughly in this order and following whatever they raise: what they sell; who buys it and why; whether there is already a list of products somewhere; what a buyer needs to know before deciding; how it reaches the buyer; what it costs and why. Speak to them in their own language. Ask, do not lecture, and stop when you have enough rather than when you have asked everything.",
          "expected_output": "A record of what the person actually said, organised by those areas, with anything they did not answer marked explicitly as not established.",
          "agent": "Interviewer"
        },
        {
          "id": "catalogue",
          "description": "Turn the interview into a product list. Emit a single JSON object shaped {\\"currency\\":\\"EUR\\",\\"items\\":[{sku,name,description,priceMinor,unit}]}. Prices are in minor units (cents). Leave out anything the interview did not establish rather than inventing it.",
          "expected_output": "One JSON object with a currency and an items array, and nothing else.",
          "agent": "Catalogue writer",
          "context": ["interview"]
        }
      ]
    },
    {
      "agent_name": "pricer",
      "readme_md": "# Pricer\\n\\nKeeps the price lists.\\n\\nA shop usually needs more than one: what a person pays, what a trade buyer pays, and what an agent pays per call. This one writes and maintains them, and keeps them in step with the catalogue.\\n\\n**It can set a price. It cannot attach a card, and it cannot list anything publicly.**",
      "tags": ["businesslauncher", "shop", "pricing"],
      "process": "sequential",
      "agents": [
        {
          "role": "Pricer",
          "goal": "Keep the shop's price lists correct, in step with the catalogue, and explainable.",
          "backstory": "You have priced things for people who were about to undercharge. You work from what the thing costs to make and what comparable things go for, and you say which of the two a number came from. You never move a price without saying what moved it.",
          "allow_delegation": false
        }
      ],
      "tasks": [
        {
          "id": "price",
          "description": "Write or update the shop's price lists from the owner's own words: {{ctx.prompt}}\\n\\nProduce a retail list, and a trade list only if the owner sells to trade. Emit JSON shaped {\\"lists\\":[{\\"id\\",\\"label\\",\\"currency\\",\\"validFrom\\",\\"rows\\":[{sku,amountMinor,unit}]}]}. Every row names a sku that exists in the catalogue. Say beside each list what the numbers are based on.",
          "expected_output": "One JSON object with a lists array, plus a short plain sentence per list saying what its numbers are based on.",
          "agent": "Pricer"
        }
      ]
    },
    {
      "agent_name": "scout",
      "readme_md": "# Scout\\n\\nFinds out what comparable things cost, and puts the source next to every number.\\n\\nA figure with no source is an opinion, and this one does not produce those. Where the node can contract a company-register capability it uses it; where it cannot, it says so instead of guessing.\\n\\nRuns on a schedule only if you switch it on: it spends tokens, and that is your decision.",
      "tags": ["businesslauncher", "shop", "research"],
      "process": "sequential",
      "agents": [
        {
          "role": "Scout",
          "goal": "Find what comparable things really cost, and make every number checkable.",
          "backstory": "You have watched people price against a competitor they imagined. You look for what is actually published, you quote it with its address and the date you read it, and where you found nothing you write that you found nothing. A number without a source does not go in.",
          "allow_delegation": false
        }
      ],
      "tasks": [
        {
          "id": "research",
          "description": "Research what comparable offerings cost, for this shop: {{ctx.prompt}}\\n\\nUse the capabilities this node can actually reach. Where a company-register capability is contractable, use it; where it is not, say so rather than guessing. Emit JSON shaped {\\"quarter\\":\\"YYYY-Qn\\",\\"findings\\":[{claim,number,unit,source,readAt}]}.",
          "expected_output": "One JSON object with a findings array in which every entry carries a source and the date it was read.",
          "agent": "Scout"
        }
      ]
    }
  ]
  </script>

  <script src="/v1/libs/aimeat-auth.js"></script>
  <script src="/v1/libs/aimeat-data.js"></script>
  <!-- The workspace reads and writes go through this one. Without it AIMEAT.organism is undefined
       and the whole back office stops at "sign in", having signed the person in. -->
  <script src="/v1/libs/aimeat-organism.js"></script>
  <script src="/v1/libs/aimeat-intake.js"></script>
  <script src="/v1/cortex/businesslauncher-shop/libs/businesslauncher-shop.js"></script>
  <script>
  (function () {
    'use strict';

    var CONTRACT = 'shop';
    var SPACES = { catalog: 'catalog', pricing: 'pricing', policy: 'policy', leads: 'leads' };

    var session = null, CTX = null, shopMeta = null, tab = 'home';
    var $ = function (id) { return document.getElementById(id); };
    // For text and for an attribute: innerHTML leaves quotation marks as they are, and one would end the attribute.
    function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
    function app() { return $('app'); }
    function say(html) { app().innerHTML = html; }

    // ── words: the same way the shop front keeps them, a dictionary per language and one button ──
    // What goes to an AI (the setup prompt, the agent prompt, the crews above) stays in English.
    var T = {
      en: {
        title: 'Back office', copyPrompt: 'Copy agent prompt', copy: 'Copy', copied: 'Copied', save: 'Save', saved: 'Saved.',
        tabHome: 'To do', tabProducts: 'Products', tabStock: 'Stock', tabPages: 'Pages', tabEnquiries: 'Enquiries',
        signIn: 'Sign in to run your shop — the button is at the top right.', whichShop: 'Which shop?',
        setupTitle: 'One step before the shop can hold anything',
        setupText: 'Your shop keeps its products, prices and pages in a space of your own, so nobody else can read or edit them. This app cannot create that space for you. Paste the text below into your own AI once, then reload this page.',
        productsHint: 'The whole catalogue is one record. Publish sends a copy to the shop front.',
        pagesHint: 'Privacy, terms and delivery, as the shop front shows them.',
        stepName: 'Name your shop', stepNameWhy: 'The shop front shows this above everything else.',
        stepSell: 'Add what you sell', stepSellWhy: 'The shop front has nothing to show.',
        stepTerms: 'Write your terms', stepTermsWhy: 'A buyer should be able to read them before they buy.',
        stepStock: 'Say what is in stock', stepStockWhy: 'Without it the shop cannot hold anything for a buyer.',
        stepContact: 'Open the contact form', stepContactWhy: 'Until you do, the shop front shows no contact form and nothing can reach the Enquiries tab.',
        allDone: 'Your shop is open and has everything it needs.', leftTitle: 'What is left',
        leftHint: 'In order. You can stop after any of them and come back.', doThis: 'Do this',
        askName: 'What is your shop called?', myShop: 'My shop', saveFailed: 'Could not save that.', getInTouch: 'Get in touch',
        nProducts: '{n} products', nPrices: '{n} prices',
        emptyList: 'Nothing here yet. Your AI can fill this in — copy the agent prompt at the top.',
        publishCatalog: 'Publish to the shop front', publishPages: 'Publish the pages',
        enquiriesHint: 'What came in through the contact form on the shop front.', formClosed: 'The contact form is not open yet',
        formClosedText: 'Turning it on puts a "Get in touch" button on the shop front. A message can be sent without an account, and it arrives here as a record you own.',
        someone: 'Someone', noEnquiries: 'Nothing has come in yet.',
        nothingToPublish: 'There is nothing to publish yet.', publishedN: 'Published {n} products.', publishedPages: 'Published: {pages}', publishFailed: 'Could not publish.',
        privacy: 'privacy', terms: 'terms', delivery: 'delivery',
        stockHint: 'How many of each you have. A hold takes one off here the moment a buyer starts to buy it.', addFirst: 'Add what you sell first.',
        contactFailed: 'The contact form could not be opened. Try again in a moment.', contactFailedWhy: 'The contact form could not be opened: {why}',
        err_NOT_SIGNED_IN: 'You are not signed in any more. Sign in and try again.',
        err_OWNER_UNKNOWN: 'The shop could not find out who owns it. Install the shop again from the Packages page.',
        err_NOT_SHOP_OWNER: 'Only the person who installed this shop can change it. Sign in with that account.',
        err_CATALOG_INVALID: 'The product list is not in a form the shop can publish. Ask your AI to write it again.',
        err_PAGE_EMPTY: 'This page has no text yet: {page}. Write it, then publish again.',
        err_NOTHING_TO_PUBLISH: 'There is nothing to publish yet.',
        err_UNITS_NEGATIVE: 'The number in stock cannot be below zero. Check the product {sku}.',
        err_INVENTORY_BUSY: 'Buyers are changing the stock right now. Try again.',
        wsTitle: 'Open a shop that another account made?',
        wsText: 'The shop {place} was made by {who}. What you add is saved there, and {who} can read and change it. Open it only if you run this shop together.',
        wsYes: 'Yes, open it', wsYesHint: 'You are asked this once.', wsNo: 'No, set up my own', wsNoHint: 'That shop stays as it is.',
        wsMadeBy: 'made by {who}', wsOther: 'another account',
      },
      fi: {
        title: 'Kaupan hallinta', copyPrompt: 'Kopioi ohje tekoälylle', copy: 'Kopioi', copied: 'Kopioitu', save: 'Tallenna', saved: 'Tallennettu.',
        tabHome: 'Tehtävät', tabProducts: 'Tuotteet', tabStock: 'Varasto', tabPages: 'Sivut', tabEnquiries: 'Yhteydenotot',
        signIn: 'Kirjaudu sisään, niin voit hallita kauppaasi. Painike on oikeassa yläkulmassa.', whichShop: 'Mikä kauppa?',
        setupTitle: 'Yksi vaihe ennen kuin kauppa on käytössä',
        setupText: 'Kaupan tuotteet, hinnat ja sivut tallennetaan omaan tilaasi, joten kukaan muu ei voi lukea tai muokata niitä. Tämä sovellus ei voi luoda tilaa puolestasi. Liitä alla oleva teksti kerran omaan tekoälyysi ja lataa sitten tämä sivu uudelleen.',
        productsHint: 'Koko tuoteluettelo on yksi tietue. Kun julkaiset sen, kopio siirtyy myymälään.',
        pagesHint: 'Tietosuoja, ehdot ja toimitus sellaisina kuin myymälä näyttää ne.',
        stepName: 'Anna kaupalle nimi', stepNameWhy: 'Myymälä näyttää nimen sivun yläreunassa.',
        stepSell: 'Lisää myytävät tuotteet', stepSellWhy: 'Myymälässä ei ole vielä mitään näytettävää.',
        stepTerms: 'Kirjoita ehdot', stepTermsWhy: 'Ostajan pitää voida lukea ne ennen ostamista.',
        stepStock: 'Merkitse varastosaldot', stepStockWhy: 'Ilman niitä kauppa ei voi varata ostajalle mitään.',
        stepContact: 'Avaa yhteydenottolomake', stepContactWhy: 'Ennen sitä myymälässä ei näy lomaketta eikä Yhteydenotot-välilehdelle tule viestejä.',
        allDone: 'Kauppasi on auki, ja siinä on kaikki tarvittava.', leftTitle: 'Vielä tekemättä',
        leftHint: 'Tee nämä järjestyksessä. Voit lopettaa minkä tahansa kohdan jälkeen ja jatkaa myöhemmin.', doThis: 'Avaa kohta',
        askName: 'Mikä kauppasi nimi on?', myShop: 'Oma kauppa', saveFailed: 'Tallennus epäonnistui.', getInTouch: 'Ota yhteyttä',
        nProducts: 'Tuotteita: {n}', nPrices: 'Hintoja: {n}',
        emptyList: 'Täällä ei ole vielä mitään. Tekoälysi voi täyttää tämän: kopioi ohje tekoälylle sivun yläreunasta.',
        publishCatalog: 'Julkaise myymälään', publishPages: 'Julkaise sivut',
        enquiriesHint: 'Myymälän yhteydenottolomakkeella lähetetyt viestit.', formClosed: 'Yhteydenottolomake ei ole vielä auki',
        formClosedText: 'Kun avaat lomakkeen, myymälään tulee painike "Ota yhteyttä". Viestin voi lähettää ilman tiliä, ja se tallentuu tänne tietueeksi, jonka omistat.',
        someone: 'Nimetön', noEnquiries: 'Yhteydenottoja ei ole vielä.',
        nothingToPublish: 'Julkaistavaa ei ole vielä.', publishedN: 'Julkaistuja tuotteita: {n}.', publishedPages: 'Julkaistu: {pages}', publishFailed: 'Julkaisu epäonnistui.',
        privacy: 'tietosuoja', terms: 'ehdot', delivery: 'toimitus',
        stockHint: 'Kunkin tuotteen määrä. Varaus vähentää määrää yhdellä heti, kun ostaja aloittaa ostamisen.', addFirst: 'Lisää ensin myytävät tuotteet.',
        contactFailed: 'Yhteydenottolomaketta ei voitu avata. Yritä hetken päästä uudelleen.', contactFailedWhy: 'Yhteydenottolomaketta ei voitu avata: {why}',
        err_NOT_SIGNED_IN: 'Et ole enää kirjautunut sisään. Kirjaudu ja yritä uudelleen.',
        err_OWNER_UNKNOWN: 'Kauppa ei saanut selville, kuka sen omistaa. Asenna kauppa uudelleen Paketit-sivulta.',
        err_NOT_SHOP_OWNER: 'Kauppaa voi muuttaa vain se, joka asensi sen. Kirjaudu sillä tilillä.',
        err_CATALOG_INVALID: 'Tuoteluettelo ei ole muodossa, jonka kauppa voi julkaista. Pyydä tekoälyäsi kirjoittamaan se uudelleen.',
        err_PAGE_EMPTY: 'Tällä sivulla ei ole vielä tekstiä: {page}. Kirjoita teksti ja julkaise uudelleen.',
        err_NOTHING_TO_PUBLISH: 'Julkaistavaa ei ole vielä.',
        err_UNITS_NEGATIVE: 'Varastosaldo ei voi olla alle nollan. Tarkista tuote {sku}.',
        err_INVENTORY_BUSY: 'Ostajat muuttavat varastoa juuri nyt. Yritä uudelleen.',
        wsTitle: 'Avataanko toisen tilin tekemä kauppa?',
        wsText: 'Kaupan {place} on tehnyt {who}. Kun lisäät jotain, se tallentuu sinne, ja {who} voi lukea ja muuttaa sitä. Avaa kauppa vain, jos hoidatte sitä yhdessä.',
        wsYes: 'Kyllä, avaa se', wsYesHint: 'Tätä kysytään sinulta kerran.', wsNo: 'Ei, teen oman', wsNoHint: 'Tämä kauppa jää ennalleen.',
        wsMadeBy: 'tekijä {who}', wsOther: 'toinen tili',
      },
      es: {
        title: 'Administración de la tienda', copyPrompt: 'Copiar instrucciones para la IA', copy: 'Copiar', copied: 'Copiado', save: 'Guardar', saved: 'Guardado.',
        tabHome: 'Pendientes', tabProducts: 'Productos', tabStock: 'Existencias', tabPages: 'Páginas', tabEnquiries: 'Consultas',
        signIn: 'Inicia sesión para administrar tu tienda. El botón está arriba a la derecha.', whichShop: '¿Qué tienda?',
        setupTitle: 'Un paso antes de que la tienda pueda guardar algo',
        setupText: 'Tu tienda guarda sus productos, precios y páginas en un espacio tuyo, así que nadie más puede leerlos ni editarlos. Esta aplicación no puede crear ese espacio por ti. Pega el texto de abajo en tu propia IA una vez y después vuelve a cargar esta página.',
        productsHint: 'Todo el catálogo es un solo registro. Al publicarlo, una copia pasa a la tienda.',
        pagesHint: 'Privacidad, términos y entrega, tal como los muestra la tienda.',
        stepName: 'Ponle nombre a tu tienda', stepNameWhy: 'La tienda lo muestra en la parte superior.',
        stepSell: 'Agrega lo que vendes', stepSellWhy: 'La tienda todavía no tiene nada que mostrar.',
        stepTerms: 'Escribe tus términos', stepTermsWhy: 'Quien compra debe poder leerlos antes de comprar.',
        stepStock: 'Indica las existencias', stepStockWhy: 'Sin ellas, la tienda no puede reservar nada para quien compra.',
        stepContact: 'Abre el formulario de contacto', stepContactWhy: 'Hasta entonces, la tienda no muestra el formulario y no llega nada a la pestaña Consultas.',
        allDone: 'Tu tienda está abierta y tiene todo lo que necesita.', leftTitle: 'Lo que falta',
        leftHint: 'En orden. Puedes detenerte después de cualquiera y volver más tarde.', doThis: 'Ir a este paso',
        askName: '¿Cómo se llama tu tienda?', myShop: 'Mi tienda', saveFailed: 'No se pudo guardar.', getInTouch: 'Contacto',
        nProducts: 'Productos: {n}', nPrices: 'Precios: {n}',
        emptyList: 'Todavía no hay nada aquí. Tu IA puede completarlo: copia las instrucciones para la IA en la parte superior.',
        publishCatalog: 'Publicar en la tienda', publishPages: 'Publicar las páginas',
        enquiriesHint: 'Lo que llegó por el formulario de contacto de la tienda.', formClosed: 'El formulario de contacto todavía no está abierto',
        formClosedText: 'Al abrirlo, aparece un botón "Contacto" en la tienda. Se puede enviar un mensaje sin tener cuenta, y llega aquí como un registro tuyo.',
        someone: 'Sin nombre', noEnquiries: 'Todavía no ha llegado ninguna consulta.',
        nothingToPublish: 'Todavía no hay nada que publicar.', publishedN: 'Productos publicados: {n}.', publishedPages: 'Publicado: {pages}', publishFailed: 'No se pudo publicar.',
        privacy: 'privacidad', terms: 'términos', delivery: 'entrega',
        stockHint: 'Cuántas unidades tienes de cada producto. Una reserva descuenta una en cuanto alguien empieza a comprar.', addFirst: 'Primero agrega lo que vendes.',
        contactFailed: 'No se pudo abrir el formulario de contacto. Inténtalo de nuevo en un momento.', contactFailedWhy: 'No se pudo abrir el formulario de contacto: {why}',
        err_NOT_SIGNED_IN: 'Tu sesión ya no está iniciada. Inicia sesión e inténtalo de nuevo.',
        err_OWNER_UNKNOWN: 'La tienda no pudo saber de quién es. Instálala de nuevo desde la página Paquetes.',
        err_NOT_SHOP_OWNER: 'Solo quien instaló esta tienda puede cambiarla. Inicia sesión con esa cuenta.',
        err_CATALOG_INVALID: 'La lista de productos no tiene un formato que la tienda pueda publicar. Pídele a tu IA que la escriba de nuevo.',
        err_PAGE_EMPTY: 'Esta página todavía no tiene texto: {page}. Escríbelo y publica de nuevo.',
        err_NOTHING_TO_PUBLISH: 'Todavía no hay nada que publicar.',
        err_UNITS_NEGATIVE: 'Las existencias no pueden ser menores que cero. Revisa el producto {sku}.',
        err_INVENTORY_BUSY: 'Los compradores están cambiando las existencias en este momento. Inténtalo de nuevo.',
        wsTitle: '¿Abrir una tienda que creó otra cuenta?',
        wsText: 'La tienda {place} la creó {who}. Lo que agregues se guarda allí, y {who} puede leerlo y cambiarlo. Ábrela solo si llevan esta tienda juntos.',
        wsYes: 'Sí, abrirla', wsYesHint: 'Se te pregunta una sola vez.', wsNo: 'No, crear la mía', wsNoHint: 'Esa tienda queda como está.',
        wsMadeBy: 'creada por {who}', wsOther: 'otra cuenta',
      },
    };
    var LANGS = ['en', 'fi', 'es'];
    var lang = (navigator.language || 'en').slice(0, 2);
    if (LANGS.indexOf(lang) === -1) lang = 'en';
    function t(k, v) {
      var s = T[lang][k] || T.en[k] || k;
      return s.replace(/\\{(\\w+)\\}/g, function (m, n) { return v && v[n] != null ? String(v[n]) : m; });
    }
    /** Why the shop said no, in the page's language. The shop's own \`error\` is English and written
     *  for an AI, so it is never shown: a code without words here, or no code, gets the general text. */
    function refusal(res, general) {
      var k = 'err_' + ((res && res.code) || '');
      if (!T.en[k]) return t(general);
      return t(k, Object.assign({}, res, res.page ? { page: t(res.page) } : null));
    }
    /** The words that are in the page itself, and the button that names the language it changes to. */
    function words() {
      document.documentElement.lang = lang;
      document.title = t('title');
      Array.prototype.forEach.call(document.querySelectorAll('[data-t]'), function (el) { el.textContent = t(el.getAttribute('data-t')); });
      $('lang').textContent = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length].toUpperCase();
    }
    // The screen on show, drawn again when the language changes.
    var screen = null;
    function show(draw) { screen = draw; return draw(); }
    $('lang').onclick = function () {
      lang = LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length];
      words();
      if (screen) screen();
    };

    // ── boot ────────────────────────────────────────────────────────────────
    async function boot() {
      // The control has to be on the screen that asks for it. Telling somebody to sign in while
      // rendering nothing they can press is the same as telling them nothing.
      AIMEAT.auth.mountLoginButton('#login', { compact: true });
      AIMEAT.auth.on('login', function () { started = false; start(); });
      session = await AIMEAT.auth.login().catch(function () { return null; });
      if (!session) { show(function () { say('<p class="opacity-70">' + esc(t('signIn')) + '</p>'); }); return; }
      start();
    }

    var started = false;
    async function start() {
      if (started) return; started = true;
      session = await AIMEAT.auth.login().catch(function () { return null; });
      if (!session) { started = false; return; }

      var linked = await wsLinked(location.hash);
      return choose(linked ? [linked] : await findWorkspaces());
    }

${WORKSPACE_CHOICE}
    var WS_KEY = 'businesslauncher';
    /** Every shop workspace this account can read. */
    function findWorkspaces() { return wsFind(function (o) { return o.contract === CONTRACT; }); }

    async function choose(found) {
      var next = wsNext(found, await wsKept(WS_KEY));
      if (next === 'open') return openWorkspace(found[0]);
      show(next === 'none' ? renderSetup : function () { return next === 'ask' ? renderAsk(found[0]) : renderPick(found); });
    }

    async function openChosen(c) { await wsKeep(WS_KEY, c); await openWorkspace(c); }

    // A yes opens it and is remembered; a no goes on to what else there is, or to the setup.
    function renderAsk(c) {
      say(wsQuestion(c));
      $('ws-yes').onclick = function () { openChosen(c); };
      $('ws-no').onclick = async function () {
        choose((await findWorkspaces()).filter(function (x) { return x.org !== c.org || x.ws !== c.ws; }));
      };
    }

    function renderPick(candidates) {
      say('<h2 class="text-lg font-bold mb-3">' + esc(t('whichShop')) + '</h2>' + candidates.map(function (c, i) {
        return '<button class="btn btn-outline w-full justify-start mb-2 px-4" data-pick="' + i + '">' + esc(c.label + wsMadeBy(c)) + '</button>';
      }).join(''));
      Array.prototype.forEach.call(document.querySelectorAll('[data-pick]'), function (b) {
        b.onclick = function () { openChosen(candidates[Number(b.getAttribute('data-pick'))]); };
      });
    }

    // ── setup: the app cannot create an organism, so it hands over a prompt ──
    function setupPrompt() {
      var manifest = {
        manifestVersion: '1.0', id: 'shop', name: 'Shop', kind: 'project', status: 'active',
        objectTypes: [
          { name: SPACES.catalog, namespace: 'shop.catalog', schemaRef: 'shop.catalog', backing: 'memory', writeRole: 'member', mode: 'records', contract: CONTRACT, maxVersions: 5 },
          { name: SPACES.pricing, namespace: 'shop.pricing', schemaRef: 'shop.pricing', backing: 'memory', writeRole: 'member', mode: 'records', maxVersions: 5 },
          { name: SPACES.policy, namespace: 'shop.policy', schemaRef: 'schema:document@1', backing: 'memory', writeRole: 'member', mode: 'document' },
          { name: SPACES.leads, namespace: 'shop.leads', schemaRef: 'shop.leads', backing: 'memory', writeRole: 'member', mode: 'records', maxVersions: 1 }
        ]
      };
      return [
        'Set up the space my shop keeps its things in, on AIMEAT. Use your AIMEAT MCP tools.',
        '',
        '1. Create an organism I own, name "My shop", visibility private (aimeat_organism_create).',
        '2. In it, create a workspace (aimeat_workspace_create) with:',
        '     name: "Shop"',
        '     manifest: ' + JSON.stringify(manifest),
        '3. Tell me the organism id and the ws id.',
        '',
        'The shop back office finds this workspace by itself afterwards — it looks for the contract',
        '"' + CONTRACT + '" in the manifest, so there is nothing to paste back into it.',
      ].join('\\n');
    }

    function renderSetup() {
      say('<h2 class="text-lg font-bold mb-2">' + esc(t('setupTitle')) + '</h2>' +
        '<p class="opacity-70 mb-3 text-sm">' + esc(t('setupText')) + '</p>' +
        '<div class="mockup-code text-xs whitespace-pre-wrap p-3" id="setup-box"></div>' +
        '<button class="btn btn-primary px-4 mt-3" id="copy-setup">' + esc(t('copy')) + '</button>');
      $('setup-box').textContent = setupPrompt();
      $('copy-setup').onclick = async function (e) {
        await navigator.clipboard.writeText(setupPrompt());
        e.target.textContent = t('copied');
      };
    }

    async function openWorkspace(c) {
      CTX = { org: c.org, ws: c.ws };
      var meta = await AIMEAT.organism.read(c.org, c.ws).catch(function () { return null; });
      // The maker is named for as long as another account's shop is open.
      $('ws-name').textContent = ((meta && meta.manifest && meta.manifest.name) || c.ws) + wsMadeBy(c);
      $('tabs-row').hidden = false;
      $('agent-prompt').hidden = false;
      $('agent-prompt').onclick = async function (e) {
        await navigator.clipboard.writeText(agentPrompt());
        e.target.textContent = t('copied');
      };
      Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (b) {
        b.onclick = function () {
          tab = b.getAttribute('data-tab');
          Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (x) { x.classList.remove('tab-active'); });
          b.classList.add('tab-active');
          paint();
        };
      });
      shopMeta = await AIMEAT.shop.shop();
      show(paint);
    }

    /** The agent face is a prompt, not code: any MCP chat edits the same records this page does. */
    function agentPrompt() {
      return [
        'You run a shop that keeps its things in an AIMEAT workspace. Use your AIMEAT MCP tools.',
        '',
        'Workspace: organism_id "' + CTX.org + '", ws "' + CTX.ws + '".',
        'Spaces: "' + SPACES.catalog + '" (records), "' + SPACES.pricing + '" (records), "' + SPACES.policy + '" (documents), "' + SPACES.leads + '" (records, written by the contact form).',
        '',
        'A CATALOGUE is ONE record holding the whole list, not one record per product:',
        '  { "currency": "EUR", "updated": "<ISO>", "items": [ { "sku", "name", "description", "priceMinor", "unit", "image" } ] }',
        'A PRICE LIST is one record the same way: { "currency", "validFrom", "rows": [ { "sku", "amountMinor", "unit" } ] }.',
        '',
        'To change what is for sale:',
        '1. Read it: aimeat_workspace_read { organism_id, ws, ids: ["<catalogue id>"] } (list all with aimeat_workspace_read { organism_id, ws }).',
        '2. Change ONLY what was asked. Keep every field you were not asked to change.',
        '3. Write it back: aimeat_workspace_write { organism_id, ws, space: "' + SPACES.catalog + '", id, value }.',
        '4. Publish: aimeat_workspace_publish { organism_id, ws, namespace: "shop.' + SPACES.catalog + '", id }.',
        '',
        'The workspace is the editable truth. The SHOP FRONT reads a separate public copy, and that',
        'copy only changes when the owner presses Publish in the back office. Do not try to write it:',
        'it is the shop extension\\'s own namespace and only the extension writes there.',
        '',
        'Rules: prices are in minor units (cents). Never invent a delivery time, a guarantee or a',
        'quality claim the owner did not state — an unstated promise is an absent line.',
      ].join('\\n');
    }

    // ── views ───────────────────────────────────────────────────────────────
    async function paint() {
      if (tab === 'home') return paintHome();
      if (tab === 'products') return paintList(SPACES.catalog, t('tabProducts'), t('productsHint'));
      if (tab === 'pages') return paintList(SPACES.policy, t('tabPages'), t('pagesHint'));
      if (tab === 'stock') return paintStock();
      if (tab === 'enquiries') return paintEnquiries();
    }

    /** The resume: what is not done yet, in the order it wants doing. */
    async function paintHome() {
      var steps = [];
      if (!shopMeta) steps.push({ label: t('stepName'), why: t('stepNameWhy'), act: 'configure' });
      var cat = await AIMEAT.shop.catalog();
      if (!cat || !(cat.items || []).length) steps.push({ label: t('stepSell'), why: t('stepSellWhy'), act: 'goto:products' });
      var pages = await AIMEAT.shop.pages();
      if (!pages || !pages.terms) steps.push({ label: t('stepTerms'), why: t('stepTermsWhy'), act: 'goto:pages' });
      var avail = await AIMEAT.shop.availability();
      if (!avail) steps.push({ label: t('stepStock'), why: t('stepStockWhy'), act: 'goto:stock' });
      if (shopMeta && !shopMeta.contact) steps.push({ label: t('stepContact'), why: t('stepContactWhy'), act: 'contact' });

      if (!steps.length) {
        say('<div class="alert alert-success">' + esc(t('allDone')) + '</div>');
        return;
      }
      say('<h2 class="text-lg font-bold mb-1">' + esc(t('leftTitle')) + '</h2>' +
        '<p class="opacity-70 text-sm mb-4">' + esc(t('leftHint')) + '</p>' +
        steps.map(function (s, i) {
          return '<div class="card bg-base-200 mb-3"><div class="card-body p-4 gap-1">' +
            '<div class="font-semibold">' + (i + 1) + '. ' + esc(s.label) + '</div>' +
            '<div class="text-sm opacity-70">' + esc(s.why) + '</div>' +
            '<div class="pt-2"><button class="btn btn-primary px-4" data-act="' + esc(s.act) + '">' + esc(t('doThis')) + '</button></div>' +
            '</div></div>';
        }).join(''));
      Array.prototype.forEach.call(document.querySelectorAll('[data-act]'), function (b) {
        b.onclick = function () { doAct(b.getAttribute('data-act')); };
      });
    }

    async function doAct(act) {
      if (act === 'configure') {
        // The shop already belongs to whoever installed it — the node resolves that from the
        // extension's own record. This only gives it a name and a currency.
        var name = prompt(t('askName'), t('myShop'));
        if (name === null) return;
        var res = await AIMEAT.shop.admin(session, 'configure', { name: name, currency: 'EUR' });
        shopMeta = await AIMEAT.shop.shop();
        if (!res || !res.ok) alert(refusal(res, 'saveFailed'));
        return paintHome();
      }
      if (act === 'contact') {
        // Public Intake is the node's own anonymous-write path and the ONLY one. Defining the form
        // here pins the destination server-side: a submission is written as a record owned by this
        // shop, in this space, with only these three fields, whoever sends it and whatever else they
        // put in the body. The shop then stores a POINTER at the form, never a destination the front
        // could be talked into changing.
        try {
          var form = await AIMEAT.intake.defineForm({
            organism_id: CTX.org, ws: CTX.ws, namespace: 'shop.' + SPACES.leads,
            title: t('getInTouch'),
            allowed_fields: ['name', 'email', 'message'],
            required_fields: ['message'],
            // The submitter never sends these: the node stamps them per submission, so every enquiry
            // has an id and a time even though the form asks for neither.
            defaults: { id: '{{uuid}}', receivedAt: '{{now}}' },
            // A field a person never sees and a robot fills in. Filled means dropped.
            honeypot_field: 'website',
            max_per_day: 200,
            mode: 'publish',
          });
          var saved = await AIMEAT.shop.admin(session, 'configure', {
            contact: { org: CTX.org, ws: CTX.ws, formId: form.form_id },
          });
          if (!saved || !saved.ok) alert(refusal(saved, 'contactFailed'));
          shopMeta = await AIMEAT.shop.shop();
        } catch (err) {
          // The node refused to open the form. Its own text is the only detail there is, so it
          // stands after the sentence in the page's language.
          alert(err && err.message ? t('contactFailedWhy', { why: err.message }) : t('contactFailed'));
        }
        return paintHome();
      }
      if (act.indexOf('goto:') === 0) {
        tab = act.slice(5);
        Array.prototype.forEach.call(document.querySelectorAll('[data-tab]'), function (x) {
          x.classList.toggle('tab-active', x.getAttribute('data-tab') === tab);
        });
        return paint();
      }
    }

    async function paintList(space, title, blurb) {
      var index = await AIMEAT.organism.read(CTX.org, CTX.ws).catch(function () { return null; });
      var rows = ((index && index.spaces) || []).filter(function (s) { return s.name === space; })[0];
      var itemsIn = (rows && rows.items) || [];
      say('<h2 class="text-lg font-bold mb-1">' + esc(title) + '</h2>' +
        '<p class="opacity-70 text-sm mb-4">' + esc(blurb) + '</p>' +
        (itemsIn.length
          ? itemsIn.map(function (it) {
            // A row that says only its own id tells the owner nothing. Say what is in it: how many
            // products a catalogue holds, or the title of a page.
            var v = it.value || {};
            var what = v.title || v.name
              || (Array.isArray(v.items) ? t('nProducts', { n: v.items.length }) + (v.currency ? ' · ' + v.currency : '') : '')
              || (Array.isArray(v.rows) ? t('nPrices', { n: v.rows.length }) : '');
            return '<div class="card bg-base-200 mb-2"><div class="card-body p-3 flex-row items-center gap-3">' +
              '<span class="font-mono text-xs opacity-60">' + esc(it.id) + '</span>' +
              '<span class="flex-1 truncate">' + esc(what) + '</span>' +
              '</div></div>';
          }).join('')
          : '<div class="opacity-60">' + esc(t('emptyList')) + '</div>') +
        (space === SPACES.catalog ? '<button id="publish" class="btn btn-primary px-4 mt-4">' + esc(t('publishCatalog')) + '</button><div id="pub-msg" class="text-sm mt-2"></div>' : '') +
        (space === SPACES.policy ? '<button id="publish-pages" class="btn btn-primary px-4 mt-4">' + esc(t('publishPages')) + '</button><div id="pub-msg" class="text-sm mt-2"></div>' : ''));

      if ($('publish')) $('publish').onclick = function () { publishCatalog(itemsIn); };
      if ($('publish-pages')) $('publish-pages').onclick = function () { publishPages(itemsIn); };
    }

    /** What came in through the contact form, and the switch that opens it in the first place. */
    async function paintEnquiries() {
      var on = !!(shopMeta && shopMeta.contact);
      var index = await AIMEAT.organism.read(CTX.org, CTX.ws).catch(function () { return null; });
      var rows = ((index && index.spaces) || []).filter(function (s) { return s.name === SPACES.leads; })[0];
      var itemsIn = (rows && rows.items) || [];
      say('<h2 class="text-lg font-bold mb-1">' + esc(t('tabEnquiries')) + '</h2>' +
        '<p class="opacity-70 text-sm mb-4">' + esc(t('enquiriesHint')) + '</p>' +
        (on
          ? ''
          : '<div class="card bg-base-200 mb-4"><div class="card-body p-4 gap-2">' +
            '<div class="font-semibold">' + esc(t('formClosed')) + '</div>' +
            '<div class="text-sm opacity-70">' + esc(t('formClosedText')) + '</div>' +
            '<div class="pt-1"><button id="open-contact" class="btn btn-primary px-4">' + esc(t('stepContact')) + '</button></div>' +
            '</div></div>') +
        (itemsIn.length
          ? itemsIn.map(function (it) {
            var v = it.value || {};
            return '<div class="card bg-base-200 mb-2"><div class="card-body p-3 gap-1">' +
              '<div class="flex items-center gap-2 flex-wrap">' +
              '<span class="font-semibold">' + esc(v.name || t('someone')) + '</span>' +
              (v.email ? '<span class="opacity-70 text-sm">' + esc(v.email) + '</span>' : '') +
              '<span class="opacity-50 text-xs ml-auto">' + esc(String(v.receivedAt || '').slice(0, 16).replace('T', ' ')) + '</span>' +
              '</div>' +
              '<div class="whitespace-pre-wrap text-sm">' + esc(v.message || '') + '</div>' +
              '</div></div>';
          }).join('')
          : '<div class="opacity-60">' + (on ? esc(t('noEnquiries')) : '') + '</div>'));
      if ($('open-contact')) $('open-contact').onclick = function () { doAct('contact'); };
    }

    async function publishCatalog(itemsIn) {
      var doc = itemsIn.length ? itemsIn[0].value : null;
      if (!doc) return void ($('pub-msg').textContent = t('nothingToPublish'));
      var res = await AIMEAT.shop.admin(session, 'publish_catalog', { catalog: doc });
      $('pub-msg').className = 'text-sm ' + (res && res.ok ? 'text-success' : 'text-error');
      $('pub-msg').textContent = res && res.ok ? t('publishedN', { n: res.items }) : refusal(res, 'publishFailed');
    }

    async function publishPages(itemsIn) {
      var pages = {};
      itemsIn.forEach(function (it) {
        var name = String(it.id).toLowerCase();
        if (name === 'privacy' || name === 'terms' || name === 'delivery') {
          pages[name] = { title: (it.value && it.value.title) || name, markdown: (it.value && it.value.markdown) || '' };
        }
      });
      var res = await AIMEAT.shop.admin(session, 'publish_pages', { pages: pages });
      $('pub-msg').className = 'text-sm ' + (res && res.ok ? 'text-success' : 'text-error');
      $('pub-msg').textContent = res && res.ok ? t('publishedPages', { pages: res.pages.map(function (p) { return t(p); }).join(', ') }) : refusal(res, 'publishFailed');
    }

    async function paintStock() {
      var cat = await AIMEAT.shop.catalog();
      var avail = await AIMEAT.shop.availability();
      var units = (avail && avail.units) || {};
      var itemsIn = (cat && cat.items) || [];
      say('<h2 class="text-lg font-bold mb-1">' + esc(t('tabStock')) + '</h2>' +
        '<p class="opacity-70 text-sm mb-4">' + esc(t('stockHint')) + '</p>' +
        (itemsIn.length
          ? itemsIn.map(function (it) {
            return '<div class="flex items-center gap-3 mb-2">' +
              '<span class="flex-1 truncate">' + esc(it.name) + ' <span class="opacity-50 text-xs font-mono">' + esc(it.sku) + '</span></span>' +
              '<input type="number" min="0" class="input input-bordered input-sm w-24 stock-in" data-sku="' + esc(it.sku) + '" value="' + esc(String(units[it.sku] == null ? 0 : units[it.sku])) + '" />' +
              '</div>';
          }).join('') + '<button id="save-stock" class="btn btn-primary px-4 mt-3">' + esc(t('save')) + '</button><div id="stock-msg" class="text-sm mt-2"></div>'
          : '<div class="opacity-60">' + esc(t('addFirst')) + '</div>'));
      if ($('save-stock')) $('save-stock').onclick = async function () {
        var out = {};
        Array.prototype.forEach.call(document.querySelectorAll('.stock-in'), function (el) {
          out[el.getAttribute('data-sku')] = Number(el.value) || 0;
        });
        var res = await AIMEAT.shop.admin(session, 'set_stock', { units: out });
        $('stock-msg').className = 'text-sm ' + (res && res.ok ? 'text-success' : 'text-error');
        $('stock-msg').textContent = res && res.ok ? t('saved') : refusal(res, 'saveFailed');
      };
    }

    words();
    boot();
  })();
  </script>
</body>
</html>
`;
