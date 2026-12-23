// Front-door interactions. Local profiles and notices survive a language change.
(function () {
  const model = window.DesktopFrontdoor;
  const invoke = window.__TAURI__?.core?.invoke;
  const $ = (id) => document.getElementById(id);
  const strings = {
    en: {
      title: 'Your AI tools', lead: 'Add your AIMEAT to the AI tools on this computer. Then sign in in each tool and try the first read below.',
      environment: 'AIMEAT environment', personal: 'Personal', work: 'Work', localKind: 'On this computer', custom: 'Another AIMEAT', name: 'Name', address: 'Address',
      addressHint: 'For example aimeat.io or http://localhost:41050. You can also paste the full MCP address.',
      environmentHint: 'Names and addresses are saved on this computer. Changing this selection does not change any AI tool.',
      check: 'Check address and tools', newEnvironment: 'Add an environment', access: 'Manage AI access', listTitle: 'On this computer',
      firstTitle: 'Try the first read', firstHint: 'After signing in, paste this prompt into the tool you added. It asks the AI to read what your AIMEAT can do.',
      firstPrivacy: 'This app cannot see the tool’s sign-in or its answer. Removing a local setting leaves its account permissions unchanged. Use Manage AI access to withdraw them.',
      copyPrompt: 'Copy the prompt', language: 'Language',
      absent: 'not found on this computer', added: '✓ address added', off: 'not added', cloud: 'in its own settings', unreadable: 'settings could not be read',
      add: 'Add', addSeparate: 'Add as a separate connection', remove: 'Remove this setting', replace: 'Replace this connection', confirmReplace: 'Confirm replacement', cancel: 'Cancel',
      addAll: 'Add to all available tools', addedAll: 'Added to {count} of {total} tools. Existing connections were kept. Restart the tools you added and sign in.', partialAll: 'Added to {count} of {total} tools. These tools need attention: {tools}. The other additions remain in place.',
      replaceHint: 'Replace {name} at {old} with {next}? Other connections stay as they are.',
      removing: 'Removing the selected setting…', checking: 'Checking the address…', adding: 'Checking the address and adding the connection…', replacing: 'Checking the address and replacing the selected connection…',
      addedNotice: '{tool} now has the address. Restart the tool, sign in, then try the prompt below.', removedNotice: 'The selected setting was removed. Restart {tool}. Its account permissions remain until you withdraw them in Manage AI access.',
      checked: 'This address answers as AIMEAT. The list below shows the settings on this computer.', copied: 'Copied.', copyFailed: 'The clipboard was not available. Select and copy the visible text.',
      copyAddress: 'Copy the address', cloudHint: 'In Claude Desktop, open Settings, Connectors, then Add custom connector. Paste this address and sign in. This app cannot read those account settings.',
      cloudLocal: 'Claude Desktop’s ordinary chat connects from the internet, so it cannot reach this computer directly. You can do one of these:',
      cloudCode: 'Use the Code tab in Claude Desktop. It has the same settings as Claude Code, so add the address to Claude Code.',
      cloudCommand: 'If you know the command line, connect the ordinary chat with the commands below. The computer needs Node.js, version 24.22.3 or newer. Restart Claude Desktop afterwards.',
      cloudOnline: 'Use aimeat.io in the ordinary chat, if that content does not have to stay on this computer.', copyCommands: 'Copy the commands',
      signin: 'Restart {tool}, open its MCP server settings and sign in to {name}. Then try the prompt below.',
      'signin.claude-code': 'Start a new Claude Code session. Enter /mcp, select {name}, then Authenticate. Sign in in the browser, then try the prompt below.',
      'signin.cursor': 'Restart Cursor. Open its MCP settings, find {name} and complete its sign-in. Then try the prompt below.',
      'signin.vscode': 'In VS Code, run MCP: List Servers, choose {name}, and start it. Complete its sign-in, then try the prompt below.',
      'signin.codex': 'On the command line, run codex mcp login {name}. In the ChatGPT desktop app, open Settings, MCP servers, and choose Authenticate. Then try the prompt below.',
      noBackend: 'This page is open in a browser. Open the desktop app to read or change this computer’s tool settings.', empty: 'Enter this environment’s address, then check it.', failed: 'The action did not complete.', technical: 'Technical details',
      ADDRESS_INVALID: 'Enter a valid web address without a query, fragment or account details.', ADDRESS_INSECURE: 'Use HTTPS for an internet address. HTTP is allowed for a local address.',
      ADDRESS_UNREACHABLE: 'The address did not answer. Check the address and network. For a local AIMEAT, start it first.', ADDRESS_NOT_AIMEAT: 'The address did not identify itself as AIMEAT. Check that you used the right address.',
      ADDRESS_OTHER_NAME: 'An AIMEAT answers here, but it uses another address for itself, so AI tools cannot sign in at this one. The address it uses is in the technical details. Type that one instead. If that is a localhost address, the AIMEAT works only with AI tools on its own computer.',
      CONFIG_INVALID: 'The settings file could not be read in its expected format. It was left unchanged.', CONFIG_READ: 'The settings file could not be read. It was left unchanged.', CONFIG_WRITE: 'The settings could not be saved.',
      CONFIG_CHANGED: 'The settings changed while this action was running. Check the tools again and retry.', CONNECTION_CHANGED: 'This connection changed. Check the tools again before changing it.', CONNECTION_EXISTS: 'That name already belongs to another connection. Add a separate connection or choose one to replace.',
      CONNECTION_MISSING: 'The selected connection is no longer in the settings.', TOOL_UNSUPPORTED: 'This tool is configured in its own settings.',
    },
    fi: {
      title: 'Tekoälysi', lead: 'Lisää oma AIMEATisi tämän koneen tekoälyohjelmiin. Kirjaudu sitten kussakin ohjelmassa ja kokeile alla olevaa kehotetta.',
      environment: 'AIMEAT-ympäristö', personal: 'Oma', work: 'Työ', localKind: 'Tällä koneella', custom: 'Muu AIMEAT', name: 'Nimi', address: 'Osoite',
      addressHint: 'Esimerkiksi aimeat.io tai http://localhost:41050. Voit myös liittää koko MCP-osoitteen.',
      environmentHint: 'Nimet ja osoitteet tallentuvat tälle koneelle. Valinnan vaihtaminen ei muuta tekoälyohjelmien asetuksia.',
      check: 'Tarkista osoite ja ohjelmat', newEnvironment: 'Lisää ympäristö', access: 'Hallitse tekoälyn oikeuksia', listTitle: 'Tällä koneella',
      firstTitle: 'Kokeile yhteyttä', firstHint: 'Kun olet kirjautunut, liitä tämä kehote lisäämääsi ohjelmaan. Se pyytää tekoälyä lukemaan, mitä AIMEATissasi voi tehdä.',
      firstPrivacy: 'Tämä sovellus ei näe ohjelman kirjautumista eikä sen vastausta. Paikallisen asetuksen poistaminen ei peru tilillä annettuja oikeuksia. Voit perua ne kohdasta Hallitse tekoälyn oikeuksia.',
      copyPrompt: 'Kopioi kehote', language: 'Kieli',
      absent: 'ei löytynyt tältä koneelta', added: '✓ osoite lisätty', off: 'ei lisätty', cloud: 'omissa asetuksissaan', unreadable: 'asetuksia ei voitu lukea',
      add: 'Lisää', addSeparate: 'Lisää erillinen yhteys', remove: 'Poista tämä asetus', replace: 'Korvaa tämä yhteys', confirmReplace: 'Vahvista korvaaminen', cancel: 'Peruuta',
      addAll: 'Lisää kaikkiin käytettävissä oleviin ohjelmiin', addedAll: 'Lisätty {count} ohjelmaan. Ohjelmia oli {total}. Aiemmat yhteydet säilyivät. Käynnistä ohjelmat, joihin lisäsit yhteyden, uudelleen ja kirjaudu.', partialAll: 'Lisätty {count} ohjelmaan. Ohjelmia oli {total}. Näiden ohjelmien lisäys ei onnistunut: {tools}. Muut lisäykset säilyvät.',
      replaceHint: 'Korvataanko yhteyden {name} osoite {old} osoitteella {next}? Muut yhteydet säilyvät.',
      removing: 'Poistan valitun asetuksen…', checking: 'Tarkistan osoitetta…', adding: 'Tarkistan osoitteen ja lisään yhteyden…', replacing: 'Tarkistan osoitteen ja korvaan valitun yhteyden…',
      addedNotice: '{tool} tuntee nyt osoitteen. Käynnistä ohjelma uudelleen, kirjaudu ja kokeile alla olevaa kehotetta.', removedNotice: 'Valittu asetus on poistettu. Käynnistä {tool} uudelleen. Tilillä annetut oikeudet säilyvät, kunnes perut ne kohdasta Hallitse tekoälyn oikeuksia.',
      checked: 'Osoitteessa vastaa AIMEAT. Alla näkyvät tämän koneen ohjelmien asetukset.', copied: 'Kopioitu.', copyFailed: 'Leikepöytä ei ollut käytettävissä. Valitse näkyvä teksti ja kopioi se.',
      copyAddress: 'Kopioi osoite', cloudHint: 'Avaa Claude Desktopin asetukset, sitten Liittimet ja Lisää oma liitin. Liitä osoite ja kirjaudu. Tämä sovellus ei voi lukea Claude-tilisi asetuksia.',
      cloudLocal: 'Claude Desktopin tavallisen keskustelun yhteys tulee internetistä, joten se ei pääse suoraan tälle koneelle. Voit tehdä jonkin näistä:',
      cloudCode: 'Käytä Claude Desktopin Code-välilehteä. Siinä on samat asetukset kuin Claude Codessa, joten lisää osoite Claude Codeen.',
      cloudCommand: 'Jos osaat käyttää komentoriviä, yhdistä tavallinen keskustelu alla olevilla komennoilla. Koneella pitää olla Node.js, versio 24.22.3 tai uudempi. Käynnistä Claude Desktop sen jälkeen uudelleen.',
      cloudOnline: 'Käytä tavallisessa keskustelussa palvelua aimeat.io, jos sen sisällön ei tarvitse pysyä tällä koneella.', copyCommands: 'Kopioi komennot',
      signin: 'Käynnistä {tool} uudelleen, avaa sen MCP-palvelinten asetukset ja kirjaudu yhteyteen {name}. Kokeile sitten alla olevaa kehotetta.',
      'signin.claude-code': 'Aloita uusi Claude Code -istunto. Kirjoita /mcp, valitse {name} ja sitten Authenticate. Kirjaudu selaimessa ja kokeile alla olevaa kehotetta.',
      'signin.cursor': 'Käynnistä Cursor uudelleen. Avaa sen MCP-asetukset, etsi {name} ja kirjaudu. Kokeile sitten alla olevaa kehotetta.',
      'signin.vscode': 'Suorita VS Codessa MCP: List Servers, valitse {name} ja käynnistä se. Kirjaudu ja kokeile sitten alla olevaa kehotetta.',
      'signin.codex': 'Suorita komentorivillä codex mcp login {name}. ChatGPT:n työpöytäsovelluksessa avaa Settings, sitten MCP servers, ja valitse Authenticate. Kokeile sitten alla olevaa kehotetta.',
      noBackend: 'Tämä sivu on auki selaimessa. Avaa työpöytäsovellus, jotta voit lukea tai muuttaa tämän koneen ohjelmien asetuksia.', empty: 'Anna tämän ympäristön osoite ja tarkista se.', failed: 'Toiminto ei onnistunut.', technical: 'Tekniset tiedot',
      ADDRESS_INVALID: 'Anna kelvollinen verkko-osoite ilman kyselyä, sivuviitettä tai tilin tietoja.', ADDRESS_INSECURE: 'Käytä internet-osoitteessa HTTPS-yhteyttä. HTTP sopii paikalliseen osoitteeseen.',
      ADDRESS_UNREACHABLE: 'Osoite ei vastannut. Tarkista osoite ja verkkoyhteys. Käynnistä paikallinen AIMEAT ensin.', ADDRESS_NOT_AIMEAT: 'Osoite ei vastannut AIMEATina. Tarkista, että osoite on oikea.',
      ADDRESS_OTHER_NAME: 'Osoitteessa vastaa AIMEAT, mutta sen oma osoite on toinen. Siksi tekoälyohjelmat eivät voi kirjautua tämän osoitteen kautta. Oikea osoite on teknisissä tiedoissa. Kirjoita se tämän tilalle. Jos siinä lukee localhost, AIMEAT toimii vain oman koneensa tekoälyohjelmissa.',
      CONFIG_INVALID: 'Asetustiedostoa ei voitu lukea odotetussa muodossa. Tiedosto säilyi ennallaan.', CONFIG_READ: 'Asetustiedostoa ei voitu lukea. Tiedosto säilyi ennallaan.', CONFIG_WRITE: 'Asetuksia ei voitu tallentaa.',
      CONFIG_CHANGED: 'Asetukset muuttuivat toiminnon aikana. Tarkista ohjelmat uudelleen ja yritä sitten uudestaan.', CONNECTION_CHANGED: 'Tämä yhteys on muuttunut. Tarkista ohjelmat uudelleen ennen sen muuttamista.', CONNECTION_EXISTS: 'Nimi on jo toisen yhteyden käytössä. Lisää erillinen yhteys tai valitse korvattava yhteys.',
      CONNECTION_MISSING: 'Valittua yhteyttä ei enää ole asetuksissa.', TOOL_UNSUPPORTED: 'Tämä ohjelma liitetään sen omista asetuksista.',
    },
    es: {
      title: 'Tus herramientas de IA', lead: 'Agrega tu AIMEAT a las herramientas de IA de esta computadora. Después inicia sesión en cada herramienta y prueba el prompt de abajo.',
      environment: 'Entorno de AIMEAT', personal: 'Personal', work: 'Trabajo', localKind: 'En esta computadora', custom: 'Otro AIMEAT', name: 'Nombre', address: 'Dirección',
      addressHint: 'Por ejemplo, aimeat.io o http://localhost:41050. También puedes pegar la dirección MCP completa.',
      environmentHint: 'Los nombres y las direcciones se guardan en esta computadora. Cambiar esta selección no cambia ninguna herramienta de IA.',
      check: 'Comprobar la dirección y las herramientas', newEnvironment: 'Agregar un entorno', access: 'Gestionar el acceso de la IA', listTitle: 'En esta computadora',
      firstTitle: 'Prueba la conexión', firstHint: 'Cuando hayas iniciado sesión, pega este prompt en la herramienta que agregaste. Le pide a la IA que lea lo que puedes hacer en tu AIMEAT.',
      firstPrivacy: 'Esta app no ve el inicio de sesión de la herramienta ni su respuesta. Quitar un ajuste local no retira los permisos que diste en tu cuenta. Para retirarlos, usa Gestionar el acceso de la IA.',
      copyPrompt: 'Copiar el prompt', language: 'Idioma',
      absent: 'no está en esta computadora', added: '✓ dirección agregada', off: 'sin agregar', cloud: 'en su propia configuración', unreadable: 'no se pudo leer la configuración',
      add: 'Agregar', addSeparate: 'Agregar como conexión aparte', remove: 'Quitar este ajuste', replace: 'Reemplazar esta conexión', confirmReplace: 'Confirmar el reemplazo', cancel: 'Cancelar',
      addAll: 'Agregar a todas las herramientas disponibles', addedAll: 'Se agregó a {count} de {total} herramientas. Las conexiones que ya había se conservaron. Reinicia las herramientas en las que agregaste la conexión e inicia sesión.', partialAll: 'Se agregó a {count} de {total} herramientas. Estas herramientas necesitan revisión: {tools}. Las demás conexiones agregadas se mantienen.',
      replaceHint: '¿Reemplazar {old} por {next} en la conexión {name}? Las demás conexiones no cambian.',
      removing: 'Quitando el ajuste seleccionado…', checking: 'Comprobando la dirección…', adding: 'Comprobando la dirección y agregando la conexión…', replacing: 'Comprobando la dirección y reemplazando la conexión seleccionada…',
      addedNotice: '{tool} ya tiene la dirección. Reinicia la herramienta, inicia sesión y prueba el prompt de abajo.', removedNotice: 'Se quitó el ajuste seleccionado. Reinicia {tool}. Los permisos de tu cuenta siguen vigentes hasta que los retires en Gestionar el acceso de la IA.',
      checked: 'En esta dirección responde un AIMEAT. La lista de abajo muestra la configuración de las herramientas de esta computadora.', copied: 'Copiado.', copyFailed: 'El portapapeles no estaba disponible. Selecciona el texto visible y cópialo.',
      copyAddress: 'Copiar la dirección', cloudHint: 'En Claude Desktop, abre Configuración, luego Conectores y Agregar conector personalizado. Pega esta dirección e inicia sesión. Esta app no puede leer la configuración de esa cuenta.',
      cloudLocal: 'El chat normal de Claude Desktop se conecta desde internet, así que no llega directamente a esta computadora. Puedes hacer una de estas cosas:',
      cloudCode: 'Usa la pestaña Code de Claude Desktop. Tiene la misma configuración que Claude Code, así que agrega la dirección a Claude Code.',
      cloudCommand: 'Si sabes usar la línea de comandos, conecta el chat normal con los comandos de abajo. La computadora necesita Node.js, versión 24.22.3 o posterior. Después reinicia Claude Desktop.',
      cloudOnline: 'Usa aimeat.io en el chat normal, si ese contenido no tiene que quedarse en esta computadora.', copyCommands: 'Copiar los comandos',
      signin: 'Reinicia {tool}, abre la configuración de sus servidores MCP e inicia sesión en {name}. Después prueba el prompt de abajo.',
      'signin.claude-code': 'Empieza una nueva sesión de Claude Code. Escribe /mcp, selecciona {name} y luego Authenticate. Inicia sesión en el navegador y prueba el prompt de abajo.',
      'signin.cursor': 'Reinicia Cursor. Abre su configuración de MCP, busca {name} e inicia sesión. Después prueba el prompt de abajo.',
      'signin.vscode': 'En VS Code, ejecuta MCP: List Servers, elige {name} y ponlo en marcha. Completa el inicio de sesión y después prueba el prompt de abajo.',
      'signin.codex': 'En la línea de comandos, ejecuta codex mcp login {name}. En la app de escritorio de ChatGPT, abre Settings, luego MCP servers, y elige Authenticate. Después prueba el prompt de abajo.',
      noBackend: 'Esta página está abierta en un navegador. Abre la app de escritorio para leer o cambiar la configuración de las herramientas de esta computadora.', empty: 'Escribe la dirección de este entorno y compruébala.', failed: 'La acción no se completó.', technical: 'Detalles técnicos',
      ADDRESS_INVALID: 'Escribe una dirección web válida, sin consulta, fragmento ni datos de cuenta.', ADDRESS_INSECURE: 'Usa HTTPS para una dirección de internet. HTTP se admite para una dirección local.',
      ADDRESS_UNREACHABLE: 'La dirección no respondió. Revisa la dirección y la red. Si es un AIMEAT local, inícialo primero.', ADDRESS_NOT_AIMEAT: 'La dirección no se identificó como AIMEAT. Revisa que sea la dirección correcta.',
      ADDRESS_OTHER_NAME: 'Aquí responde un AIMEAT, pero usa otra dirección para sí mismo, así que las herramientas de IA no pueden iniciar sesión con esta. La dirección que usa está en los detalles técnicos. Escribe esa en su lugar. Si es una dirección localhost, ese AIMEAT solo funciona con las herramientas de IA de su propia computadora.',
      CONFIG_INVALID: 'No se pudo leer el archivo de configuración en el formato esperado. El archivo no cambió.', CONFIG_READ: 'No se pudo leer el archivo de configuración. El archivo no cambió.', CONFIG_WRITE: 'No se pudo guardar la configuración.',
      CONFIG_CHANGED: 'La configuración cambió mientras se hacía esta acción. Vuelve a comprobar las herramientas e inténtalo de nuevo.', CONNECTION_CHANGED: 'Esta conexión cambió. Vuelve a comprobar las herramientas antes de cambiarla.', CONNECTION_EXISTS: 'Ese nombre ya lo usa otra conexión. Agrega una conexión aparte o elige la conexión que quieres reemplazar.',
      CONNECTION_MISSING: 'La conexión seleccionada ya no está en la configuración.', TOOL_UNSUPPORTED: 'Esta herramienta se conecta desde su propia configuración.',
    },
  };
  function stored(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
  let lang = stored('aimeat.lang') || (navigator.language || 'en').slice(0, 2);
  if (!strings[lang]) lang = 'en';
  const profiles = model.initial(stored(model.STORAGE_KEY), stored('aimeat.address'), new URLSearchParams(location.search).get('local'));
  let connectors = [], busy = false, notice = null, replacement = null;
  const snippets = new Map();
  function t(key, vars = {}) { let text = strings[lang][key] || strings.en[key] || key; for (const [k, v] of Object.entries(vars)) text = text.replaceAll('{' + k + '}', v); return text; }
  function node(tag, className, text) { const el = document.createElement(tag); if (className) el.className = className; if (text !== undefined) el.textContent = text; return el; }
  function title(profile) { return profile.name || t(profile.kind === 'local' ? 'localKind' : profile.kind); }
  function persist() { try { localStorage.setItem(model.STORAGE_KEY, JSON.stringify(profiles)); localStorage.setItem('aimeat.address', model.current(profiles).address); } catch (_) { /* Storage can be unavailable. */ } }
  function draft() { model.saveDraft(profiles, $('environmentName').value, $('addr').value); persist(); }
  function fillProfile() { const p = model.current(profiles); $('environmentName').value = p.name; $('environmentName').placeholder = title(p); $('addr').value = p.address; }
  function address() { return $('addr').value.trim(); }
  function say(key, vars = {}, error = '') { notice = { key, vars, error }; renderNotice(); }
  function renderNotice() {
    const box = $('notice'); box.replaceChildren(); if (!notice) return;
    const aside = node('div', 'poster-aside' + (notice.error ? ' notice-error' : ''), t(notice.key, notice.vars));
    if (notice.error) { const details = node('details', 'technical'); details.append(node('summary', '', t('technical')), node('p', '', notice.error)); aside.append(details); }
    box.append(aside);
  }
  function report(error) { const code = model.errorCode(error); say(strings.en[code] ? code : 'failed', {}, String(error)); }
  function button(key, action) { const b = node('button', 'poster-action', t(key)); b.disabled = busy; b.addEventListener('click', action); return b; }
  function paintBusy() {
    // Updates own their own busy state. A connector refresh must not unlock an installer button.
    for (const el of document.querySelectorAll('.environment button, .environment input, .environment select, #list button, #copyPrompt, #connectAll')) el.disabled = busy;
    if (!invoke) { $('recheck').disabled = true; $('access').disabled = true; }
    $('list').setAttribute('aria-busy', String(busy));
  }
  async function run(key, operation) { if (busy) return; busy = true; say(key); paintBusy(); try { await operation(); } catch (e) { report(e); } finally { busy = false; render(); } }
  /** Asks the address, and takes the form AI tools can sign in at (127.0.0.1 becomes localhost). */
  async function confirmAddress() { const result = await invoke('check_connector_address', { nodeUrl: address() }); $('addr').value = result.base_url; draft(); return result.base_url; }
  async function readTools() { connectors = await invoke('detect_connectors', { nodeUrl: address() }); }
  async function refresh(check = false) {
    draft(); replacement = null;
    if (!invoke) { say('noBackend'); return; }
    if (!address()) { connectors = []; say('empty'); render(); return; }
    await run('checking', async () => {
      if (check) await confirmAddress();
      await readTools(); if (check) say('checked'); else notice = null;
    });
  }
  async function add(c, entry) {
    draft();
    await run(entry ? 'replacing' : 'adding', async () => {
      const p = model.current(profiles); await confirmAddress();
      await invoke('connect_connector', { id: c.id, nodeUrl: address(), name: 'aimeat-' + (p.name || p.id), replaceName: entry?.name || null, replaceUrl: entry?.url || null });
      replacement = null; await readTools(); say('addedNotice', { tool: c.name });
    });
  }
  async function remove(c, entry) {
    await run('removing', async () => {
      await invoke('disconnect_connector', { id: c.id, nodeUrl: address(), name: entry.name });
      await readTools(); say('removedNotice', { tool: c.name });
    });
  }
  function pendingTools() { return connectors.filter((c) => c.installed && c.method === 'file' && !c.connected && !c.config_error); }
  async function addAll() {
    draft(); const pending = pendingTools();
    await run('adding', async () => {
      const errors = []; let count = 0; const p = model.current(profiles); await confirmAddress();
      for (const c of pending) {
        try { await invoke('connect_connector', { id: c.id, nodeUrl: address(), name: 'aimeat-' + (p.name || p.id), replaceName: null, replaceUrl: null }); count++; }
        catch (e) { errors.push({ tool: c.name, error: String(e) }); }
      }
      await readTools();
      say(errors.length ? 'partialAll' : 'addedAll', { count, total: pending.length, tools: errors.map((e) => e.tool).join(', ') }, errors.map((e) => e.tool + ': ' + e.error).join('\n'));
    });
  }
  async function copy(text) { try { await navigator.clipboard.writeText(text); say('copied'); } catch (_) { say('copyFailed'); } }
  function renderRows() {
    const list = $('list'); list.replaceChildren();
    for (const c of connectors) {
      const row = node('div', 'poster-row'), line = node('div', 'tool');
      line.append(node('div', 'name', c.name));
      const key = !c.installed ? 'absent' : c.config_error ? 'unreadable' : c.method === 'cloud' ? 'cloud' : c.connected ? 'added' : 'off';
      const state = node('div', 'state'); state.append(node('span', 'poster-chip' + (c.connected ? ' poster-chip--on' : ''), t(key))); line.append(state); row.append(line);
      if (!c.installed) { list.append(row); continue; }
      if (c.config_error) row.append(node('p', 'why', t(model.errorCode(c.config_error))));
      if (c.method === 'cloud') {
        row.append(node('p', 'why', t(c.address_is_local ? 'cloudLocal' : 'cloudHint')));
        if (c.address_is_local) {
          const ways = node('ul', 'why ways'); ways.append(...['cloudCode', 'cloudCommand', 'cloudOnline'].map((key) => node('li', '', t(key)))); row.append(ways);
        }
        row.append(button(c.address_is_local ? 'copyCommands' : 'copyAddress', async () => {
          try { const p = model.current(profiles), text = await invoke('connector_snippet', { id: c.id, nodeUrl: await confirmAddress(), name: 'aimeat-' + (p.name || p.id) }); snippets.set(c.id, text); render(); await copy(text); } catch (e) { report(e); }
        }));
        if (snippets.has(c.id)) row.append(node('pre', 'snippet', snippets.get(c.id)));
      } else {
        const entries = c.entries || [];
        if (!c.connected && !c.config_error) row.append(button(entries.length ? 'addSeparate' : 'add', () => add(c)));
        for (const entry of entries) {
          const part = node('div', 'connection'); part.append(node('div', 'connection-name', entry.name), node('div', 'path', entry.url));
          const actions = node('div', 'acts');
          if (entry.matches_selected) {
            actions.append(button('remove', () => remove(c, entry)));
            part.append(node('p', 'why', t('signin.' + c.id, { tool: c.name, name: entry.name })));
          } else if (!c.config_error) actions.append(button('replace', () => { replacement = { tool: c.id, entry }; render(); }));
          part.append(actions);
          if (replacement?.tool === c.id && replacement.entry.name === entry.name) {
            const ask = node('div', 'poster-aside', t('replaceHint', { name: entry.name, old: entry.url, next: address() }));
            const choices = node('div', 'acts below'); choices.append(button('confirmReplace', () => add(c, entry)), button('cancel', () => { replacement = null; render(); })); ask.append(choices); part.append(ask);
          }
          row.append(part);
        }
      }
      if (c.config_path) row.append(node('div', 'path', c.config_path));
      list.append(row);
    }
    $('connectAll').hidden = pendingTools().length < 2;
  }
  function render() {
    document.documentElement.lang = lang; $('lang').value = lang; $('lang').setAttribute('aria-label', t('language'));
    for (const el of document.querySelectorAll('[data-text]')) el.textContent = t(el.dataset.text);
    $('environment').replaceChildren(...profiles.items.map((p) => { const option = node('option', '', title(p)); option.value = p.id; return option; }));
    $('environment').value = profiles.selected; $('environmentName').placeholder = title(model.current(profiles));
    $('crumb').textContent = title(model.current(profiles)); $('firstPrompt').textContent = model.FIRST_PROMPTS[lang];
    renderRows(); renderNotice(); paintBusy();
  }
  $('environment').addEventListener('change', async (event) => { const next = event.target.value; draft(); profiles.selected = next; persist(); fillProfile(); snippets.clear(); await refresh(); });
  $('environmentName').addEventListener('input', () => { draft(); $('crumb').textContent = title(model.current(profiles)); });
  $('environmentName').addEventListener('change', render);
  $('addr').addEventListener('change', () => { snippets.clear(); refresh(); });
  $('recheck').addEventListener('click', () => refresh(true));
  $('newEnvironment').addEventListener('click', () => { draft(); const id = 'custom-' + Date.now() + '-' + profiles.items.length; profiles.items.push({ id, kind: 'custom', name: '', address: '' }); profiles.selected = id; persist(); connectors = []; replacement = null; fillProfile(); say('empty'); render(); $('environmentName').focus(); });
  $('copyPrompt').addEventListener('click', () => copy(model.FIRST_PROMPTS[lang]));
  $('connectAll').addEventListener('click', addAll);
  $('access').addEventListener('click', () => run('checking', async () => { const result = await invoke('check_connector_address', { nodeUrl: address() }); await invoke('open_external', { url: result.base_url + '/v1/profile?tab=mcp' }); notice = null; }));
  $('lang').addEventListener('change', (event) => { lang = event.target.value; try { localStorage.setItem('aimeat.lang', lang); } catch (_) {} render(); document.dispatchEvent(new CustomEvent('desktop-language-change')); });
  fillProfile(); persist(); render(); refresh();
  if (window.__TAURI__?.app?.getVersion) window.__TAURI__.app.getVersion().then((v) => { $('version').textContent = 'v' + v; }).catch(() => {});
})();
