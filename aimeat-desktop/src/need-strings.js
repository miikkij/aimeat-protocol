/**
 * @file need-strings.js
 * @description English, Finnish and Spanish words for the first field of the front page: finding data
 *   and content, and sharing a folder of this computer. Each language is composed on its own. What the
 *   question mark beside the title opens is in help-strings.js (the topic `material`).
 * @version-history 2026-12-24: first version.
 */
const NEED_STRINGS = {
  en: {
    title: 'What do you need?',
    example: 'For example: harbour pictures, city prices',
    find: 'Find', share: 'Share a folder',
    hint: 'Find pictures, texts and data that others share. The results open in your browser and tell you what you may do with each one.',
    shareHint: 'A folder you share stays on this computer. Choosing it does not share it yet: you decide on the next page who may find it and with which licence.',
    empty: 'Write what you are looking for first.',
    starting: 'The AIMEAT on this computer is starting. The page opens by itself when it is ready.',
    stopping: 'The AIMEAT on this computer is stopping. It starts again after that, and the page then opens by itself.',
    opened: 'The page is open in your browser.',
    picked: 'The folder is chosen. It is not shared yet: choose the licence and who may find it on the page that opened in your browser.',
    failed: 'The page could not be opened.', failedPick: 'The folder could not be chosen.',
    own: 'Open the page of your own AIMEAT', technical: 'Technical details',
    noBackend: 'This page is open in a browser. Open the desktop app to search and to share a folder.',
  },
  fi: {
    title: 'Mitä tarvitset?',
    example: 'Esimerkiksi satamakuvia, kaupunkien hintoja',
    find: 'Etsi', share: 'Jaa kansio',
    hint: 'Etsi kuvia, tekstejä ja dataa, joita muut jakavat. Tulokset avautuvat selaimeen, ja jokaisesta näet, mitä sillä saa tehdä.',
    shareHint: 'Jaettava kansio pysyy tällä koneella. Valinta ei vielä jaa sitä: päätät seuraavalla sivulla, kuka kansion löytää ja millä lisenssillä.',
    empty: 'Kirjoita ensin, mitä etsit.',
    starting: 'Tämän koneen AIMEAT käynnistyy. Sivu avautuu itsestään, kun se on valmis.',
    stopping: 'Tämän koneen AIMEAT on pysähtymässä. Se käynnistyy sen jälkeen uudelleen, ja sivu avautuu itsestään.',
    opened: 'Sivu on auki selaimessasi.',
    picked: 'Kansio on valittu, mutta sitä ei ole vielä jaettu. Valitse selaimeen avautuneella sivulla lisenssi ja se, kuka kansion löytää.',
    failed: 'Sivua ei voitu avata.', failedPick: 'Kansiota ei voitu valita.',
    own: 'Avaa oman AIMEATisi sivu', technical: 'Tekniset tiedot',
    noBackend: 'Tämä sivu on auki selaimessa. Avaa työpöytäsovellus, kun haluat etsiä tai jakaa kansion.',
  },
  es: {
    title: '¿Qué necesitas?',
    example: 'Por ejemplo: fotos de puertos, precios por ciudad',
    find: 'Buscar', share: 'Compartir una carpeta',
    hint: 'Encuentra imágenes, textos y datos que otras personas comparten. Los resultados se abren en tu navegador y te dicen qué puedes hacer con cada uno.',
    shareHint: 'La carpeta que compartes se queda en esta computadora. Elegirla todavía no la comparte: en la página siguiente decides quién puede encontrarla y con qué licencia.',
    empty: 'Primero escribe qué buscas.',
    starting: 'El AIMEAT de esta computadora se está iniciando. La página se abre sola cuando esté listo.',
    stopping: 'El AIMEAT de esta computadora se está deteniendo. Después se inicia de nuevo y la página se abre sola.',
    opened: 'La página está abierta en tu navegador.',
    picked: 'La carpeta está elegida. Todavía no se comparte: elige la licencia y quién puede encontrarla en la página que se abrió en tu navegador.',
    failed: 'No se pudo abrir la página.', failedPick: 'No se pudo elegir la carpeta.',
    own: 'Abre la página de tu propio AIMEAT', technical: 'Detalles técnicos',
    noBackend: 'Esta página está abierta en un navegador. Abre la aplicación de escritorio para buscar y para compartir una carpeta.',
  },
};
if (typeof module !== 'undefined') module.exports = NEED_STRINGS;
