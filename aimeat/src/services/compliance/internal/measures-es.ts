/**
 * @file src/services/compliance/internal/measures-es.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The server's safeguards in Spanish, for a balancing test written in Spanish. The data
 *   processing agreement is written in Finnish or English only, so measuresFromConfig()
 *   (agreements-generate.ts) has those two languages. measuresInLanguage() gives the third: it takes
 *   the measures measuresFromConfig() decided on and writes each one here in Spanish from the same
 *   settings, so which measures a server has is decided in one place.
 *
 *   A sentence changed or a setting added in measuresFromConfig() changes here in the same commit;
 *   test/unit/compliance-measures-es.test.ts compares the two for each setting.
 * @structure measuresInLanguage()
 * @usage const safeguards = measuresInLanguage(config, 'es');
 * @version-history
 *   2026-12-26 — The registration mode `provisioned` in words (consumer accounts phase 4).
 *   v1.0.0 — 2026-12-23 — Initial: a Spanish balancing test printed the English sentences.
 */
import type { AimeatConfig } from '../../../config.js';
import type { LiaLang } from '../../../data/compliance-lia.js';
import { measuresFromConfig } from './agreements-generate.js';

type Measure = ReturnType<typeof measuresFromConfig>[number];

const REGISTRATION: Record<AimeatConfig['registrationMode'], string> = {
  open: 'abierto a cualquiera',
  oauth: 'solo mediante un proveedor de identidad o por invitación',
  invite: 'solo por invitación',
  provisioned: 'solo las crea el sistema de la administración o una tienda',
  closed: 'cerrado a cuentas nuevas',
};
const FEDERATION: Record<AimeatConfig['federationAuthPolicy'], string> = {
  disabled: 'desactivada',
  all_peers: 'todos los servidores activos',
  specific_peers: 'solo servidores concretos',
};

/** One measure in Spanish. An area without a sentence here keeps the English one. */
function spanish(config: AimeatConfig, m: Measure): string {
  switch (m.area) {
    case 'transmission':
      return /^https:\/\//i.test(config.baseUrl ?? '')
        ? 'Todo el tráfico va por HTTPS, y el servidor envía un encabezado HSTS (max-age de un año, subdominios incluidos).'
        : 'La dirección del servidor no es HTTPS. El cifrado en tránsito depende del proxy que tiene delante.';
    case 'encryption':
      return 'Los secretos (claves de API, claves de las conexiones) se guardan cifrados con AES-256-GCM.';
    case 'identification':
      return [
        'Las contraseñas se guardan solo como hashes scrypt.',
        config.totpEnabled ? 'La verificación en dos pasos (TOTP) está disponible.' : '',
        config.passkeyEnabled ? 'El inicio de sesión con llave de acceso (passkey) está disponible.' : '',
        config.signInLockout === 'on' && config.passwordLockoutAttempts
          ? `Una cuenta se bloquea durante ${config.passwordLockoutMinutes} minutos tras ${config.passwordLockoutAttempts} contraseñas incorrectas.` : '',
        'Los agentes y las aplicaciones reciben solo los permisos que el usuario les concede, y el usuario puede retirarlos.',
      ].filter(Boolean).join(' ');
    case 'logging':
      return 'Los inicios de sesión y las comprobaciones de permisos rechazados se anotan en un registro. Los consentimientos y su retirada se anotan en el registro de consentimientos.';
    case 'minimisation':
      return 'La clasificación de datos está activada: una clasificación limita quién ve los datos, adónde pueden ir y si un modelo de IA externo puede leerlos.';
    case 'configuration':
      return `Registro de cuentas: ${REGISTRATION[config.registrationMode] ?? config.registrationMode}. Federación con otros servidores AIMEAT: ${FEDERATION[config.federationAuthPolicy] ?? config.federationAuthPolicy}. Los datos nuevos son privados de forma predeterminada.`;
    case 'retention':
      return `El registro de consentimientos se conserva ${config.consentAuditRetentionDays} días. Los demás plazos de conservación están en el registro de las actividades de tratamiento.`;
    case 'portability':
      return 'Un usuario puede exportar todos sus datos en un formato de lectura mecánica y eliminar su cuenta por sí mismo. Cada eliminación se anota como una solicitud del interesado.';
    case 'accountability':
      return 'El servidor mantiene un registro de las actividades de tratamiento, un registro de casos de uso de IA y registros de procedencia del contenido generado por IA.';
    default:
      return m.text;
  }
}

/** The server's safeguards in the language of a balancing test. */
export function measuresInLanguage(config: AimeatConfig, lang: LiaLang): Measure[] {
  if (lang !== 'es') return measuresFromConfig(config, lang);
  return measuresFromConfig(config, 'en').map(m => ({ area: m.area, text: spanish(config, m) }));
}
