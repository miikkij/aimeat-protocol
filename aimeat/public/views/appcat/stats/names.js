/**
 * @file public/views/appcat/stats/names.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names the makers of the AIs, the social networks and the search engines use, for the
 *   keys the node counts them by. A key that is not here is shown as it is: a link's author may write
 *   any word as its source, and that word is what they look for on the page.
 * @structure AI_NAMES · sourceName(key) · placeName(where)
 * @usage sourceName('linkedin') // LinkedIn
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial; the AIs' names moved from shares.js.
 */
export const AI_NAMES = {
  chatgpt: 'ChatGPT', claude: 'Claude', gemini: 'Gemini', copilot: 'Copilot', perplexity: 'Perplexity', 'meta-ai': 'Meta AI',
  mistral: 'Mistral', bytedance: 'ByteDance', amazon: 'Amazon', 'apple-ai': 'Apple', commoncrawl: 'Common Crawl', duckassist: 'DuckAssist',
  you: 'You.com', cohere: 'Cohere', ai2: 'Ai2', diffbot: 'Diffbot', firecrawl: 'Firecrawl', timpi: 'Timpi', grok: 'Grok', deepseek: 'DeepSeek',
};

const OTHER_NAMES = {
  linkedin: 'LinkedIn', facebook: 'Facebook', instagram: 'Instagram', x: 'X', twitter: 'X', threads: 'Threads', reddit: 'Reddit',
  youtube: 'YouTube', tiktok: 'TikTok', pinterest: 'Pinterest', bluesky: 'Bluesky', mastodon: 'Mastodon', snapchat: 'Snapchat',
  whatsapp: 'WhatsApp', telegram: 'Telegram', discord: 'Discord', hackernews: 'Hacker News', vk: 'VK',
  google: 'Google', bing: 'Bing', duckduckgo: 'DuckDuckGo', yahoo: 'Yahoo', brave: 'Brave', ecosia: 'Ecosia', yandex: 'Yandex', baidu: 'Baidu', startpage: 'Startpage', qwant: 'Qwant',
};

export const sourceName = (key) => AI_NAMES[key] || OTHER_NAMES[key] || key;

/** A post's place, "linkedin: Alice Ahola", with the service named as it names itself. */
export function placeName(where) {
  const cut = where.indexOf(': ');
  return cut > 0 ? `${sourceName(where.slice(0, cut))}: ${where.slice(cut + 2)}` : where;
}
