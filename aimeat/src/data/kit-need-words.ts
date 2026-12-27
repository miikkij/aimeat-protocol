/**
 * @file src/data/kit-need-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words a person says when an app needs what a component of the Atelier kit does, in
 *   English, Finnish and Spanish. The need search (services/appdev/internal/part-need.ts) compares them with the
 *   request, as it compares a library's `interviewTriggers`.
 *
 *   A component is here when an app is composed of it. Motion, effects and helper functions are not:
 *   the look step chooses the first two, and a helper is found in the section `kit`.
 *   One word matches as a word of the need or as its beginning; a phrase is looked for whole. A word
 *   too many needs share (list, show, add) is left out or said as a phrase.
 *   Words cannot name every subject an app has (a vaccination, a beehive, a rota). KIT_DOES says in a few
 *   words what each component of the data model does, and the asking AI chooses from it when no word matched.
 * @structure KIT_NEED_WORDS — component → { words, model } · KIT_DOES — component of the data model → what it does
 * @usage KIT_NEED_WORDS.kanban.words // ['kanban', 'board', …]
 * @version-history
 *   v1.0.2 — 2026-12-27 — introduction and helpMenu.
 *   v1.0.1 — 2026-12-26 — sheetGrid. table() takes rows and no collection of the data model, so it is not marked as one
 *     that does and is not offered for a need of the model: records() with a table layout is.
 *   v1.0.0 — 2026-12-25 — Initial (wish-atelier-taso-2-perusta-koosteille).
 */

export interface KitNeed {
  /** What a person says: one word, or a phrase looked for whole. */
  words: string[];
  /** It takes `from: model.<kind>`: it reads, follows and stores the app's data model by itself. */
  model?: true;
}

/** What each component that takes the data model does, whatever the records are about. */
export const KIT_DOES: Record<string, string> = {
  records: 'any list of things with their buttons, as rows, cards, a timeline or a table; adding, changing, deleting',
  detail: 'one record with every field and its actions',
  listDetail: 'the list beside the opened record',
  form: 'filling in or changing a record',
  formDialog: 'a few questions before something is done',
  filters: 'search, narrowing by a field, order',
  checklist: 'things ticked off one by one',
  kanban: 'work moved from state to state, a column for each',
  queue: 'what waits for the person: due, late, to be handled',
  notices: 'a notification for each record that meets a condition',
  steps: 'how far one record has come, and its next step',
  calendar: 'the days of a month that have something',
  schedule: 'a week by the hour, or a row for each room, person or channel',
  plan: 'who or what is taken from which day to which, on a time axis',
  map: 'records that have a place',
  graph: 'what belongs to what, who is linked to whom',
  statRow: 'counts and sums, with the change since the last month',
  chart: 'sums or counts by a field or over time',
  meter: 'how much of a limit or a goal is used',
  statusBand: 'one sentence that says how things stand',
  callout: 'a warning that stands while something is wrong',
  facts: 'names and values of one record',
  badge: 'a state in one word',
  actionBar: 'the buttons of one record',
  importer: 'records in from a spreadsheet, a file or contact cards, checked before they are stored',
  savedFilters: 'a filter with several conditions that a person builds and keeps',
  composer: 'writing a message to one or many people, from a template',
  lineItems: 'the rows inside one record with their sums, such as a quote or an invoice',
  sheetGrid: 'many rows that a person edits as in a spreadsheet, with paste from Excel, such as a budget or a price list',
  proposals: 'what an AI or an agent read or suggests, for a person to accept, correct or reject',
};

export const KIT_NEED_WORDS: Record<string, KitNeed> = {
  accessState: { words: ['members only', 'members-only', 'vain jäsenille', 'solo miembros'] },
  actionBar: { words: ['buttons of one record', 'approve', 'hyväksyn', 'hyväksyä', 'cancel booking', 'hyväksyntä', 'toimintopainikkeet', 'aprobar'], model: true },
  agentActivity: { words: ['agent activity', 'what the agents did', 'agenttien toiminta', 'actividad de los agentes'] },
  aiChat: { words: ['chat with ai', 'follow-up question', 'ask the ai', 'keskustelu tekoälyn kanssa', 'jatkokysymys', 'chat con la ia'] },
  aiTask: { words: ['summarize', 'summarise', 'summary with ai', 'ai answer', 'generate text', 'tiivistelmä', 'tiivistä', 'tekoälyn vastaus', 'resumir', 'resumen'] },
  auditTrail: { words: ['audit trail', 'who changed what', 'change history', 'muutoshistoria', 'tapahtumaloki', 'historial de cambios'] },
  badge: { words: ['status label', 'badge', 'tilamerkki', 'etiqueta de estado'], model: true },
  bottomNav: { words: ['bottom navigation', 'mobile navigation', 'alapalkki', 'navegación inferior'] },
  calendar: { words: ['on which day', 'events', 'anniversaries', 'month', 'tapahtumat', 'tapahtumien', 'minä päivänä', 'eventos', 'calendar', 'dates', 'birthdays', 'päivämäärät', 'syntymäpäivät', 'fechas', 'cumpleaños', 'month view', 'kalenteri', 'kalenterinäkymä', 'kuukausinäkymä', 'calendario'], model: true },
  callout: { words: ['warning', 'notice on the page', 'varoitus', 'huomautus', 'advertencia'], model: true },
  cardGrid: { words: ['with pictures', 'with photos', 'pictures of', 'photos of', 'kuvineen', 'kuvien kanssa', 'valokuvat', 'con fotos', 'card grid', 'cards', 'gallery', 'kortit', 'galleria', 'tarjetas'] },
  carousel: { words: ['carousel', 'image strip', 'karuselli', 'kuvanauha', 'carrusel'] },
  cart: { words: ['shopping cart', 'cart', 'basket', 'ostoskori', 'carrito'] },
  chart: { words: ['over time', 'measurements', 'development of', 'by month', 'by category', 'where the money goes', 'compare months', 'progress over', 'graphs of', 'kuvaaja', 'mittaukset', 'mittaustulokset', 'kehitys', 'kehittyy', 'kehittynyt', 'mihin raha', 'kuukausien', 'lajeittain', 'evolución', 'mediciones', 'por mes', 'chart', 'charts', 'diagram', 'trend', 'per month', 'statistics', 'kaavio', 'kaaviot', 'tilasto', 'kuukausittain', 'gráfico', 'estadísticas'], model: true },
  checkGrid: { words: ['readiness', 'what is missing', 'mitä puuttuu', 'valmiusaste', 'qué falta'] },
  checklist: { words: ['shopping', 'groceries', 'chore', 'kauppalista', 'muistilista', 'askareet', 'kotityö', 'lista de compras', 'lista de la compra', 'checklist', 'tick off', 'to-do', 'todo', 'chores', 'shopping list', 'packing list', 'tarkistuslista', 'tehtävälista', 'kotityöt', 'ostoslista', 'pakkauslista', 'lista de tareas'], model: true },
  checkout: { words: ['checkout', 'kassa', 'finalizar compra'] },
  choiceCards: { words: ['choose between', 'plan choice', 'vaihtoehdot', 'valitse yksi', 'elegir entre'] },
  composer: { words: ['write a message', 'message template', 'email template', 'newsletter', 'mail merge', 'viestipohja', 'sähköpostipohja', 'uutiskirje', 'kirjoittaa viestin', 'plantilla de correo', 'boletín'], model: true },
  compare: { words: ['before and after', 'compare two images', 'ennen ja jälkeen', 'antes y después'] },
  connections: { words: ['connected accounts', 'connect my account', 'yhdistetyt tilit', 'cuentas conectadas'] },
  delegate: { words: ['let the ai do it', 'let the agent', 'anna agentin tehdä', 'deja que la ia'] },
  detail: { words: ['record page', 'one record', 'details of', 'tietosivu', 'yhden tietueen', 'ficha'], model: true },
  dialog: { words: ['dialog', 'popup', 'modal', 'ponnahdusikkuna', 'valintaikkuna', 'ventana emergente'] },
  doc: { words: ['article', 'document view', 'markdown', 'artikkeli', 'asiakirja', 'artículo'] },
  drawer: { words: ['side menu', 'drawer', 'sivuvalikko', 'menú lateral'] },
  dropzone: { words: ['drag a file', 'drop a file', 'upload', 'raahaa tiedosto', 'lataa tiedosto', 'subir archivo'] },
  facts: { words: ['names and values', 'summary of a record', 'perustiedot', 'datos básicos'], model: true },
  feedbackForm: { words: ['feedback', 'palaute', 'palautelomake', 'comentarios'] },
  figure: { words: ['one big number', 'yksi iso luku', 'un número grande'] },
  filters: { words: ['filter', 'filters', 'search and sort', 'suodatin', 'suodata', 'suodattaa', 'lajittelu', 'rajaa', 'filtrar', 'filtros'], model: true },
  form: { words: ['add a new', 'enter the', 'write down', 'lisätä uuden', 'syötä', 'syöttää', 'täyttää', 'form', 'fill in', 'input fields', 'lomake', 'syöttölomake', 'formulario'], model: true },
  formDialog: { words: ['ask first', 'asks for a reason', 'kysy ensin', 'kysyy syyn', 'pedir motivo'], model: true },
  graph: { words: ['relations', 'network of', 'mind map', 'family tree', 'dependencies', 'suhteet', 'miellekartta', 'sukupuu', 'riippuvuudet', 'relaciones', 'mapa mental'], model: true },
  handbook: { words: ['handbook', 'help pages', 'user guide', 'käsikirja', 'ohjesivut', 'käyttöohje', 'manual'] },
  handoff: { words: ['copy a prompt', 'own ai chat', 'paste the answer', 'kopioi prompti', 'copiar el prompt'] },
  app: { words: ['app bar', 'top bar', 'header', 'app name', 'app mark', 'yläpalkki', 'sovelluksen nimi', 'sovelluksen merkki', 'barra superior', 'nombre de la aplicación'] },
  helpMenu: { words: ['help button', 'help menu', 'what is new', 'ohje-nappi', 'ohjevalikko', 'mitä uutta', 'botón de ayuda', 'novedades'] },
  health: { words: ['service status', 'system health', 'palvelujen tila', 'estado del sistema'] },
  importer: { words: ['import', 'from excel', 'from a spreadsheet', 'csv', 'bring in my', 'tuoda', 'tuonti', 'excelistä', 'taulukosta', 'importar', 'desde excel'], model: true },
  intakeForm: { words: ['sign up', 'signs up', 'rsvp', 'ilmoittautua', 'ilmoittautuvat', 'ilmoittaudu', 'inscribirse', 'inscriben', 'public form', 'sign-up form', 'registration form', 'julkinen lomake', 'ilmoittautumislomake', 'ilmoittautuminen', 'formulario público', 'inscripción'] },
  introduction: { words: ['introduction', 'first visit', 'what this app is', 'who it is for', 'esittely', 'ensimmäinen käynti', 'kenelle se on', 'presentación de la aplicación', 'primera visita'] },
  joinRequest: { words: ['ask for access', 'join the team', 'pyydä pääsyä', 'liittyä tiimiin', 'solicitar acceso'] },
  kanban: { words: ['columns', 'in progress', 'task board', 'pipeline', 'move from state', 'sarakkeissa', 'sarakkeet', 'sarakkeesta', 'tilasta toiseen', 'columnas', 'kanban', 'board', 'drag cards', 'columns by state', 'taulu', 'työtaulu', 'tablero'], model: true },
  lightbox: { words: ['full size picture', 'full-screen picture', 'kuva suurena', 'kuva koko näytöllä', 'imagen a pantalla completa'] },
  lineItems: { words: ['quote', 'quotation', 'invoice lines', 'order lines', 'line items', 'tarjous', 'tarjouksen rivit', 'laskurivit', 'tilausrivit', 'cotización', 'presupuesto con líneas'], model: true },
  listDetail: { words: ['side by side', 'list and details', 'master detail', 'vierekkäin', 'lista ja tiedot', 'lista y detalle'], model: true },
  map: { words: ['where are', 'nearby', 'near me', 'on a map', 'route', 'lähellä', 'lähistöllä', 'missä on', 'reitti', 'cerca de', 'map', 'location', 'locations', 'places on', 'kartta', 'kartalla', 'sijainti', 'sijainnit', 'mapa', 'ubicación'], model: true },
  matrix: { words: ['matrix', 'risk matrix', 'matriisi', 'riskimatriisi', 'matriz'] },
  members: { words: ['member roles', 'manage members', 'user roles', 'jäsenten roolit', 'jäsenhallinta', 'roles de miembros'] },
  meter: { words: ['money left', 'how full', 'used up', 'target', 'goal', 'jäljellä', 'tavoite', 'täynnä', 'meta mensual', 'budget', 'limit', 'quota', 'capacity', 'places taken', 'budjetti', 'raja', 'kiintiö', 'kapasiteetti', 'presupuesto', 'límite'], model: true },
  notices: { words: ['notifications', 'notification centre', 'ilmoitukset', 'ilmoituskeskus', 'notificaciones'], model: true },
  palette: { words: ['command palette', 'keyboard shortcuts', 'komentopaletti', 'pikanäppäimet', 'atajos de teclado'] },
  personPicker: { words: ['choose a person', 'pick a person', 'assign to', 'valitse henkilö', 'elegir persona'] },
  plan: { words: ['on holiday', 'on leave', 'who is away', 'absences', 'vacations', 'holidays', 'who has what and when', 'lomalla', 'lomat', 'lomien', 'poissa', 'poissaolot', 'milloinkin', 'vacaciones', 'ausencias', 'gantt', 'project plan', 'timeline of projects', 'schedule of phases', 'aikajana', 'projektisuunnitelma', 'gantt-kaavio', 'cronograma'], model: true },
  poll: { words: ['which day suits', 'votes', 'äänestää', 'äänestetään', 'votar', 'poll', 'vote', 'voting', 'äänestys', 'kysely', 'votación', 'encuesta'] },
  priceTable: { words: ['price table', 'pricing', 'hinnasto', 'hintataulukko', 'tabla de precios'] },
  progressFigure: { words: ['progress of a batch', 'how many are done', 'edistyminen', 'progreso'] },
  propose: { words: ['one suggestion', 'yksi ehdotus', 'una sugerencia'] },
  proposals: { words: ['ai suggests', 'agent suggests', 'agent proposes', 'agentti ehdottaa', 'agentin ehdotukset', 'el agente propone', 'ai proposes', 'suggestions', 'review what the ai', 'reads a receipt', 'extract from', 'approve what', 'import from a file', 'proposals', 'tekoäly ehdottaa', 'ehdotus', 'ehdotukset', 'lukee kuitin', 'poimii', 'kuittikuva', 'propuestas', 'sugerencias', 'la ia propone'], model: true },
  queue: { words: ['fall due', 'due soon', 'expires', 'expiring', 'expiry', 'pending', 'erääntyvä', 'vanhenee', 'vanhenevat', 'vanhentuvat', 'umpeutuu', 'vencen', 'caducan', 'what waits', 'approve', 'requests', 'hakemukset', 'pyynnöt', 'solicitudes', 'due today', 'overdue', 'remind', 'reminder', 'needs doing', 'muistuta', 'muistutus', 'erääntyvät', 'erääntyvistä', 'myöhässä', 'tänään', 'vencidos', 'recordar', 'recordatorio', 'work queue', 'inbox', 'waiting for approval', 'odottaa hyväksyntää', 'työjono', 'odottavat', 'bandeja', 'pendientes'], model: true },
  rating: { words: ['star rating', 'stars', 'arvosana', 'tähdet', 'arvostelu', 'calificación'] },
  records: { words: ['borrowed', 'lent', 'customers', 'contacts', 'recipes', 'tools', 'equipment', 'devices', 'maintenance', 'tasks', 'projects', 'plants', 'pets', 'books', 'invoices', 'expenses', 'purchases', 'receipts', 'list', 'keep a', 'tracking', 'track', 'seuranta', 'seuraa', 'reseptit', 'laitteiden', 'laitteet', 'työkalut', 'huollot', 'huoltojen', 'asiakkaat', 'asiakkaiden', 'yhteystiedot', 'tehtävät', 'projektit', 'kasvit', 'kasvien', 'lemmikit', 'kirjat', 'laskut', 'laskujen', 'menot', 'kulut', 'ostokset', 'kuitit', 'listaa', 'merkitä', 'kirjaan', 'clientes', 'contactos', 'recetas', 'herramientas', 'equipos', 'mantenimiento', 'tareas', 'facturas', 'gastos', 'compras', 'seguimiento', 'records', 'bookings', 'loans', 'orders', 'register', 'keep track of', 'inventory', 'track my', 'a list of', 'shared list', 'who has', 'who took', 'log of', 'collection', 'varaukset', 'lainat', 'lainassa', 'tilaukset', 'rekisteri', 'luettelo', 'inventaario', 'varasto', 'kokoelma', 'kirjanpito', 'pitää kirjaa', 'kuka vei', 'kenellä on', 'lista', 'inventario', 'lista de', 'quién tiene', 'reservas', 'préstamos', 'pedidos', 'registro'], model: true },
  requestPanel: { words: ['request for approval', 'hyväksyntäpyyntö', 'solicitud de aprobación'] },
  savedFilters: { words: ['saved search', 'saved filter', 'own filter', 'tallennettu haku', 'oma suodatin', 'filtro guardado'], model: true },
  schedule: { words: ['reservations', 'time slots', 'appointments', 'opening hours', 'lesson', 'lessons', 'ajanvaraus', 'ajat', 'aukioloajat', 'harjoitukset', 'treenit', 'citas', 'week view', 'this week', 'next week', 'by the hour', 'room', 'viikolla', 'viikolle', 'huone', 'tunneittain', 'esta semana', 'sala de reuniones', 'for an hour', 'book a room', 'tunniksi', 'por una hora', 'weekly schedule', 'timetable', 'shifts', 'room booking', 'viikkonäkymä', 'viikkokalenteri', 'lukujärjestys', 'työvuorot', 'vuorolista', 'huonevaraus', 'horario', 'turnos'], model: true },
  searchBar: { words: ['search field', 'search box', 'hakukenttä', 'campo de búsqueda'] },
  settingsGroup: { words: ['settings', 'preferences', 'asetukset', 'ajustes', 'configuración'] },
  sheetGrid: { words: ['spreadsheet', 'editable table', 'edit many rows', 'paste from excel', 'budget rows', 'price list', 'taulukkolaskenta', 'muokattava taulukko', 'liitä excelistä', 'excelistä', 'budjetin rivit', 'hinnasto', 'hoja de cálculo', 'tabla editable', 'pegar desde excel', 'lista de precios'], model: true },
  shelf: { words: ['catalogue', 'catalog', 'katalogi', 'catálogo'] },
  sideNav: { words: ['side navigation', 'sidebar', 'sivupalkki', 'barra lateral'] },
  sortable: { words: ['reorder', 'drag to order', 'järjestä raahaamalla', 'vaihda järjestystä', 'reordenar'] },
  statRow: { words: ['how much', 'how many', 'left this month', 'remaining', 'altogether', 'count of', 'paljonko', 'kuinka paljon', 'kuinka monta', 'montako', 'jäljellä', 'cuánto', 'cuántos', 'key figures', 'dashboard', 'totals', 'total of', 'kpi', 'tunnusluvut', 'yhteensä', 'mittaristo', 'indicadores', 'totales'], model: true },
  statusBand: { words: ['where things stand', 'situation in a sentence', 'tilannekuva', 'resumen de situación'], model: true },
  steps: { words: ['stages', 'order status', 'where it is on its way', 'progress steps', 'vaiheet', 'tilauksen tila', 'etapas'], model: true },
  swipeStack: { words: ['swipe', 'swipe cards', 'pyyhkäise', 'deslizar'] },
  table: { words: ['table', 'spreadsheet', 'compare rows', 'taulukko', 'tabla'] },
  tabs: { words: ['tabs', 'välilehdet', 'pestañas'] },
  thread: { words: ['comment on', 'talk about', 'kommentoida', 'keskustella', 'keskustelu', 'comments', 'discussion', 'conversation thread', 'kommentit', 'keskusteluketju', 'comentar', 'discusión'] },
  timeline: { words: ['timeline', 'history of events', 'tapahtumahistoria', 'línea de tiempo'] },
  tour: { words: ['guided tour', 'walkthrough', 'esittelykierros', 'opastus', 'recorrido guiado'] },
  workflowInput: { words: ['workflow waits', 'työnkulku odottaa', 'flujo espera'] },
  workspacePicker: { words: ['shared workspace', 'team app', 'shared with the team', 'jaettu työtila', 'tiimin yhteinen', 'espacio compartido'] },
  workspaceTeam: { words: ['invite people', 'invitations', 'kutsu jäseniä', 'kutsut', 'invitar'] },
};
