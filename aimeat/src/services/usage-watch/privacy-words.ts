/**
 * @file src/services/usage-watch/privacy-words.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The privacy notice's words for the usage watch as it runs now (section 10.1 of
 *   public/privacy*.html, filled in by routes/portal.ts): whether it runs and in which mode, how many
 *   days a finding is kept, and how much of an IP address the node keeps. Read from the settings on
 *   every page load, so the notice a person reads before signing up is never behind the switch (G1).
 * @structure usageWatchPrivacyVars
 * @version-history
 *   v1.1.0 — 2026-12-17 — usageWatchModel: whether a model gives a second view (usage_watch.model_assist).
 *   v1.0.0 — 2026-12-17 — Initial (wish-k-yt-n-valvonta-demonodella-hy-kk-v-n-ja-haitallisen-k-yt-n-, G1).
 */
import type { AimeatConfig } from '../../config-types.js';
import type { Locale } from '../../i18n.js';

type Words = Record<Locale, string>;

const STATE: Record<'off' | 'shadow' | 'live', Words> = {
  off: {
    en: 'This server does not run the usage watch now, so nothing in this section is recorded.',
    fi: 'Tämä palvelin ei nyt käytä käytön valvontaa, joten mitään tässä kohdassa kuvattua ei kirjata.',
    es: 'Este servidor no tiene activa la supervisión del uso, así que no se registra nada de lo que describe esta sección.',
  },
  shadow: {
    en: 'This server runs the usage watch now in test mode: it records findings and takes no action on them.',
    fi: 'Tämä palvelin käyttää nyt käytön valvontaa kokeilutilassa: se kirjaa havainnot eikä tee niiden perusteella mitään.',
    es: 'Este servidor tiene activa la supervisión del uso en modo de prueba: registra los hallazgos y no actúa sobre ellos.',
  },
  live: {
    en: 'This server runs the usage watch now: it records findings, and the operator decides what follows.',
    fi: 'Tämä palvelin käyttää nyt käytön valvontaa: se kirjaa havainnot, ja ylläpitäjä päättää, mitä niistä seuraa.',
    es: 'Este servidor tiene activa la supervisión del uso: registra los hallazgos, y el operador decide qué sigue.',
  },
};

/** usageWatchState, usageWatchRetentionDays and usageWatchPrecision for the privacy notice. */
export function usageWatchPrivacyVars(
  config: Pick<AimeatConfig, 'usageWatchMode' | 'usageWatchRetentionDays' | 'ipPrecisionV4' | 'ipPrecisionV6' | 'usageWatchModelAssist'>,
  locale: Locale,
): Record<string, string> {
  const mode = config.usageWatchMode === 'shadow' || config.usageWatchMode === 'live' ? config.usageWatchMode : 'off';
  const v4 = config.ipPrecisionV4, v6 = config.ipPrecisionV6;
  const precision: Words = v4 >= 32 && v6 >= 128
    ? { en: 'An IP address is kept whole.', fi: 'IP-osoite säilytetään kokonaan.', es: 'La dirección IP se guarda entera.' }
    : {
      en: `An IP address is kept only as its network: the first ${v4} bits of an IPv4 address and the first ${v6} bits of an IPv6 address.`,
      fi: `IP-osoitteesta säilytetään vain verkko: IPv4-osoitteen ${v4} ensimmäistä bittiä ja IPv6-osoitteen ${v6} ensimmäistä bittiä.`,
      es: `De una dirección IP solo se guarda la red: los primeros ${v4} bits de una dirección IPv4 y los primeros ${v6} bits de una IPv6.`,
    };
  const model: Words = config.usageWatchModelAssist
    ? {
      en: 'The rules run on this server. An AI model the operator chose also gives a second view of a finding; it reads the rule and the kinds of acts, never your address or your account, and it decides nothing.',
      fi: 'Säännöt toimivat tällä palvelimella. Ylläpitäjän valitsema tekoälymalli antaa lisäksi havainnosta toisen näkemyksen. Malli lukee säännön ja tekojen lajit, mutta ei osoitettasi eikä tiliäsi, eikä se päätä mitään.',
      es: 'Las reglas funcionan en este servidor. Un modelo de IA que eligió el operador da además una segunda opinión sobre un hallazgo; lee la regla y los tipos de actos, nunca tu dirección ni tu cuenta, y no decide nada.',
    }
    : {
      en: 'The rules run on this server, and no AI outside it reads what they read.',
      fi: 'Säännöt toimivat tällä palvelimella, eikä mikään palvelimen ulkopuolinen tekoäly lue niiden aineistoa.',
      es: 'Las reglas funcionan en este servidor, y ninguna IA de fuera lee lo que ellas leen.',
    };
  return {
    usageWatchModel: model[locale],
    usageWatchState: STATE[mode][locale],
    usageWatchRetentionDays: String(config.usageWatchRetentionDays),
    usageWatchPrecision: precision[locale],
  };
}
