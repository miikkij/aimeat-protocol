/**
 * @file src/routes/admin/setup-html-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The words of the admin sign-in and setup pages (setup-html.ts) in English, Finnish and
 *   Spanish, and the function that puts them into the page. No account exists when these pages are
 *   drawn, so the language comes from the request (resolveLocale in src/i18n.ts).
 *
 *   A page holds three kinds of place: `{{w.<key>}}` in its HTML, written escaped; `{{WORDS}}`, the
 *   whole table as one object for the page's script, with the refusals the page can get (`refused`, by
 *   code); and `{{LANG}}` for the html element.
 * @structure SETUP_WORDS · REFUSAL_CODES · setupPageInLanguage(html, lang)
 * @usage setupPageInLanguage(ADMIN_LOGIN_HTML, resolveLocale(lang, cookie, acceptLanguage))
 * @version-history
 *   2027-01-02 — A wrong admin password has a code (INVALID_ADMIN_PASSWORD) and its words here.
 *   v1.0.0 — 2026-12-23 — Initial: the pages were in English for every reader.
 */
import { createT, type Locale } from '../../i18n.js';
import { escapeHtml } from '../../utils/html-escape.js';

const en = {
  title: 'AIMEAT Admin',
  // The admin password page
  adminLead: 'Enter the admin password to continue',
  adminPassword: 'Admin password',
  adminContinue: 'Continue',
  adminHint: 'Password is printed when the server starts, or set via AIMEAT_ADMIN_PASSWORD',
  checking: 'Authenticating...',
  wrongAdminPassword: 'Invalid password',
  networkError: 'Network error',
  // The wizard: both tabs
  server: 'Server',
  login: 'Login',
  register: 'Register',
  username: 'Username',
  usernameExample: 'e.g. myname',
  password: 'Password',
  authenticated: 'Authenticated',
  openDashboard: 'Open Dashboard',
  jwt: 'JWT Token (for API use)',
  roles: 'Roles',
  roleOwner: 'owner',
  roleOperator: 'operator',
  signingIn: 'Signing in...',
  loginFailed: 'Login failed',
  wrongLogin: 'Invalid username or password',
  // The Login tab
  loginLead: 'Sign in with your username and password.',
  yourPassword: 'Your password',
  loginNeeds: 'Username and password are required',
  // The Register tab
  registerLead: 'Create a new owner account. The first owner gets the',
  registerLeadRole: 'operator',
  registerLeadEnd: ' role.',
  ownerName: 'Owner Name',
  displayName: 'Display Name (optional)',
  displayNameExample: 'e.g. Server Operator',
  setPassword: 'Set a login password',
  passwordHint: 'You sign in with your username and this password.',
  setupCode: 'Setup code',
  setupCodeHint: 'The one-time code in the server\'s start log, on the line that starts with "Setup code". Not needed when you open this page on the server\'s own machine at a localhost address.',
  createAccount: 'Create Account',
  registerNeeds: 'Owner name and password are required',
  registerFailed: 'Registration failed',
  created: 'Account created!',
  passwordOn: 'Password login enabled. You can login with your username and password.',
  yourKeys: 'YOUR KEYS',
  saveKey: 'Save your private key NOW. It cannot be recovered!',
  privateKey: 'Private Key',
  publicKey: 'Public Key',
  continueHead: 'CONTINUE',
  loginAndOpen: 'Login & Open Dashboard',
  registerFirst: 'Register first',
  nameTaken: 'This username is already in use. Choose another one.',
  badName: 'Use 3 to 64 characters in the username: lowercase letters a to z, numbers and hyphens. Some names are reserved.',
};
export type SetupWords = typeof en;

export const SETUP_WORDS: Record<Locale, SetupWords> = {
  en,
  fi: {
    title: 'AIMEAT-ylläpito',
    adminLead: 'Jatka antamalla ylläpidon salasana',
    adminPassword: 'Ylläpidon salasana',
    adminContinue: 'Jatka',
    adminHint: 'Palvelin tulostaa salasanan, kun se käynnistyy. Voit myös asettaa salasanan itse: AIMEAT_ADMIN_PASSWORD',
    checking: 'Tarkistetaan...',
    wrongAdminPassword: 'Väärä salasana',
    networkError: 'Verkkovirhe',
    server: 'Palvelin',
    login: 'Kirjaudu sisään',
    register: 'Luo tili',
    username: 'Käyttäjätunnus',
    usernameExample: 'esim. alice',
    password: 'Salasana',
    authenticated: 'Olet kirjautunut sisään',
    openDashboard: 'Avaa ylläpito',
    jwt: 'JWT-käyttöavain (rajapintaa varten)',
    roles: 'Roolit',
    roleOwner: 'omistaja',
    roleOperator: 'operaattori',
    signingIn: 'Kirjaudutaan...',
    loginFailed: 'Kirjautuminen epäonnistui',
    wrongLogin: 'Väärä käyttäjätunnus tai salasana',
    loginLead: 'Kirjaudu sisään käyttäjätunnuksella ja salasanalla.',
    yourPassword: 'Salasanasi',
    loginNeeds: 'Anna käyttäjätunnus ja salasana',
    registerLead: 'Luo uusi tili. Ensimmäisen tilin omistaja saa',
    registerLeadRole: 'operaattorin',
    registerLeadEnd: ' roolin.',
    ownerName: 'Käyttäjätunnus',
    displayName: 'Näyttönimi (valinnainen)',
    displayNameExample: 'esim. Alice Virtanen',
    setPassword: 'Valitse salasana',
    passwordHint: 'Kirjaudut sisään käyttäjätunnuksellasi ja tällä salasanalla.',
    setupCode: 'Käyttöönottokoodi',
    setupCodeHint: 'Kertakäyttöinen koodi on palvelimen käynnistyslokissa rivillä, jonka alussa lukee "Setup code". Et tarvitse koodia, jos avaat tämän sivun palvelinkoneella localhost-osoitteessa.',
    createAccount: 'Luo tili',
    registerNeeds: 'Anna käyttäjätunnus ja salasana',
    registerFailed: 'Tilin luominen epäonnistui',
    created: 'Tili on luotu!',
    passwordOn: 'Voit kirjautua sisään käyttäjätunnuksella ja salasanalla.',
    yourKeys: 'AVAIMESI',
    saveKey: 'Tallenna yksityinen avaimesi NYT. Sitä ei voi palauttaa!',
    privateKey: 'Yksityinen avain',
    publicKey: 'Julkinen avain',
    continueHead: 'JATKA',
    loginAndOpen: 'Kirjaudu ja avaa ylläpito',
    registerFirst: 'Luo ensin tili',
    nameTaken: 'Käyttäjätunnus on jo käytössä. Valitse toinen.',
    badName: 'Käyttäjätunnuksessa on 3–64 merkkiä: pieniä kirjaimia a–z, numeroita ja yhdysmerkkejä. Osa nimistä on varattu.',
  },
  es: {
    title: 'Panel de administración de AIMEAT',
    adminLead: 'Escribe la contraseña de administración para continuar',
    adminPassword: 'Contraseña de administración',
    adminContinue: 'Continuar',
    adminHint: 'El servidor muestra la contraseña al arrancar. También puedes definirla con AIMEAT_ADMIN_PASSWORD',
    checking: 'Comprobando...',
    wrongAdminPassword: 'La contraseña no es correcta',
    networkError: 'Error de red',
    server: 'Servidor',
    login: 'Iniciar sesión',
    register: 'Crear una cuenta',
    username: 'Nombre de usuario',
    usernameExample: 'por ejemplo, alice',
    password: 'Contraseña',
    authenticated: 'Iniciaste sesión',
    openDashboard: 'Abrir el panel de administración',
    jwt: 'Token JWT (para usar la API)',
    roles: 'Roles',
    roleOwner: 'propietario',
    roleOperator: 'operador',
    signingIn: 'Iniciando sesión...',
    loginFailed: 'No se pudo iniciar sesión',
    wrongLogin: 'El nombre de usuario o la contraseña no son correctos',
    loginLead: 'Inicia sesión con tu nombre de usuario y tu contraseña.',
    yourPassword: 'Tu contraseña',
    loginNeeds: 'Escribe el nombre de usuario y la contraseña',
    registerLead: 'Crea una cuenta nueva. El propietario de la primera cuenta recibe el rol de',
    registerLeadRole: 'operador',
    registerLeadEnd: '.',
    ownerName: 'Nombre de usuario',
    displayName: 'Nombre visible (opcional)',
    displayNameExample: 'por ejemplo, Alice García',
    setPassword: 'Elige una contraseña',
    passwordHint: 'Inicias sesión con tu nombre de usuario y esta contraseña.',
    setupCode: 'Código de configuración',
    setupCodeHint: 'El código de un solo uso está en el registro de arranque del servidor, en la línea que empieza con "Setup code". No lo necesitas si abres esta página en la propia máquina del servidor con una dirección localhost.',
    createAccount: 'Crear la cuenta',
    registerNeeds: 'Escribe el nombre de usuario y la contraseña',
    registerFailed: 'No se pudo crear la cuenta',
    created: '¡Cuenta creada!',
    passwordOn: 'Puedes iniciar sesión con tu nombre de usuario y tu contraseña.',
    yourKeys: 'TUS CLAVES',
    saveKey: 'Guarda tu clave privada AHORA. ¡No se puede recuperar!',
    privateKey: 'Clave privada',
    publicKey: 'Clave pública',
    continueHead: 'CONTINUAR',
    loginAndOpen: 'Iniciar sesión y abrir el panel',
    registerFirst: 'Primero crea la cuenta',
    nameTaken: 'Este nombre de usuario ya está en uso. Elige otro.',
    badName: 'El nombre de usuario tiene de 3 a 64 caracteres: letras minúsculas de la a a la z, números y guiones. Algunos nombres están reservados.',
  },
};

/** The refusals these pages can get whose words the locale files hold (`refusal.<code>`). */
const REFUSAL_CODES = ['SETUP_CODE_REQUIRED', 'SETUP_CODE_INVALID', 'SETUP_CLOSED', 'RATE_LIMITED', 'ACCOUNT_DISABLED', 'TOTP_REQUIRED', 'WEAK_PASSWORD'] as const;

/** A setup page with its words in `lang`. The table in the script cannot close its script element. */
export function setupPageInLanguage(html: string, lang: Locale): string {
  const words = SETUP_WORDS[lang];
  const t = createT(lang);
  const refused = {
    ...Object.fromEntries(REFUSAL_CODES.map((code) => [code, t(`refusal.${code}`)])),
    // The locale texts of these two speak of a signed-in person's other names; here it is the username.
    NAME_TAKEN: words.nameTaken, INVALID_NAME: words.badName,
    INVALID_ADMIN_PASSWORD: words.wrongAdminPassword,
  };
  return html
    .replace(/\{\{w\.(\w+)\}\}/g, (_all, key: string) => escapeHtml(words[key as keyof SetupWords]))
    .replace(/\{\{LANG\}\}/g, lang)
    .replace(/\{\{WORDS\}\}/g, () => JSON.stringify({ ...words, refused }).replace(/</g, '\\u003c'));
}
