/**
 * User-Agent parsing and bot detection.
 *
 * Runs in the **worker**, never on the redirect path. Parsing a UA string is
 * cheap but not free, and the hot path's job is to enqueue and respond — every
 * millisecond of analysis belongs on the other side of the queue.
 */

import { UAParser } from 'ua-parser-js';

export interface ParsedUserAgent {
  deviceType: string;
  browser: string;
  os: string;
  isBot: boolean;
}

/**
 * Substrings that identify automated traffic.
 *
 * ## Why bot filtering matters more than it sounds
 *
 * Post a link in Slack and Slackbot fetches it to build a preview. So does
 * Twitter, Discord, WhatsApp, LinkedIn and every security scanner in between.
 * Without filtering, a link shared in one busy channel shows a burst of "clicks"
 * that no human ever made — and the owner draws conclusions from it.
 *
 * Bot clicks are still *recorded* (`isBot: true`), never discarded. Suppressing
 * them entirely would hide real information — traffic from a preview crawler is
 * evidence the link is being shared. They are simply excluded from headline
 * figures by default, and `?includeBots=true` brings them back.
 *
 * This list is a heuristic and will never be complete. A determined scraper can
 * spoof any UA string it likes; the goal is accurate numbers for honest traffic,
 * not adversarial detection.
 */
const BOT_SIGNATURES = [
  'bot',
  'crawler',
  'spider',
  'scraper',
  'curl',
  'wget',
  'python-requests',
  'go-http-client',
  'axios',
  'node-fetch',
  'okhttp',
  'headlesschrome',
  'phantomjs',
  'slackbot',
  'discordbot',
  'twitterbot',
  'facebookexternalhit',
  'linkedinbot',
  'whatsapp',
  'telegrambot',
  'googlebot',
  'bingbot',
  'yandexbot',
  'duckduckbot',
  'applebot',
  'ahrefsbot',
  'semrushbot',
  'mj12bot',
  'dotbot',
  'petalbot',
  'preview',
  'monitoring',
  'uptime',
  'pingdom',
  'lighthouse',
] as const;

/** Case-insensitive substring match against the signature list. */
export function isBotUserAgent(userAgent: string | null | undefined): boolean {
  // A missing User-Agent is almost never a real browser — every mainstream one
  // sends it. Scripts and scanners are what omit it.
  if (!userAgent) return true;

  const normalized = userAgent.toLowerCase();
  return BOT_SIGNATURES.some((signature) => normalized.includes(signature));
}

/**
 * Extracts device, browser and OS from a User-Agent string.
 *
 * Every field falls back to 'Unknown' rather than null. Analytics groups by
 * these values, and a null would produce an unlabelled slice in every chart —
 * "Unknown" is both honest and renderable.
 */
export function parseUserAgent(userAgent: string | null | undefined): ParsedUserAgent {
  if (!userAgent) {
    return { deviceType: 'Unknown', browser: 'Unknown', os: 'Unknown', isBot: true };
  }

  const result = UAParser(userAgent);

  return {
    // ua-parser-js leaves `device.type` undefined for desktops, since it only
    // labels the exceptions (mobile, tablet, console, wearable).
    deviceType: result.device.type ?? 'desktop',
    browser: result.browser.name ?? 'Unknown',
    os: result.os.name ?? 'Unknown',
    isBot: isBotUserAgent(userAgent),
  };
}

/**
 * Reduces a referrer URL to its hostname.
 *
 * Two reasons to store only the host. The useful question is "which *site* sends
 * me traffic", not which exact page — and a full referrer URL often carries
 * query parameters containing session tokens or search terms, which is data we
 * have no business keeping.
 */
export function normalizeReferrer(referrer: string | null | undefined): string | null {
  if (!referrer) return null;

  const parsed = URL.parse(referrer);
  if (!parsed) return null;

  return parsed.hostname || null;
}
