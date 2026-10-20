/**
 * SSRF-safe page fetching, for link previews.
 *
 * ## The gap this closes
 *
 * `urlValidator.ts` checks a destination when the link is *created*: it resolves
 * the hostname and refuses private addresses. That is not enough the moment we
 * fetch the page ourselves, because DNS can change between the check and the
 * fetch. An attacker passes validation with a public A record, flips it to
 * 127.0.0.1 a second later, and our fetch — which resolves the name again —
 * walks straight into the private network. This is DNS rebinding, and it is the
 * limitation DESIGN.md said must be solved *with* the first fetching feature.
 *
 * ## How
 *
 * The check moves to the only moment that matters: connect time. Every socket
 * is opened through `pinnedLookup`, which resolves the name and rejects the
 * connection if any returned address is private. The address that passed the
 * check is the address the socket connects to — there is no second resolution
 * for an attacker to race. Redirects get the same treatment on every hop,
 * because a public page answering `302 Location: http://169.254.169.254/` is
 * the other classic way through.
 *
 * Literal-IP hosts skip DNS entirely (Node does not call `lookup` for them), so
 * each hop also goes through `validateDestinationUrl`, which rejects private IP
 * literals and non-HTTP schemes before any socket exists.
 *
 * ## Bounded in every dimension
 *
 * A preview fetch is untrusted input arriving at our server, so it is capped on
 * time, size, redirects and content type. Responses are decompressed *before*
 * the size cap is applied, so a gzip bomb hits the limit rather than memory.
 */

import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { LookupFunction } from 'node:net';
import type { Readable } from 'node:stream';
import { TextDecoder } from 'node:util';
import zlib from 'node:zlib';
import { isBlockedIpAddress, validateDestinationUrl } from './urlValidator.js';
import { env } from '../config/env.js';

/** Identifies us honestly. Site owners can see who is fetching and why. */
const USER_AGENT = 'ShortlyBot/1.0 (link preview; +https://github.com/SinghCharanjeet11/Shortly)';

export interface SafeFetchOptions {
  /** Total budget for every hop together, not per request. */
  timeoutMs?: number;
  /** Cap on the *decompressed* body. A title lives in the first few KB. */
  maxBytes?: number;
  maxRedirects?: number;
}

export interface FetchedPage {
  /** Where the page actually came from, after redirects. */
  url: string;
  html: string;
}

/** A destination refused at connect time. Distinct so callers can log it as such. */
export class UnsafeDestinationError extends Error {
  constructor(hostname: string, address: string) {
    super(`refused to connect to ${hostname}: resolves to private address ${address}`);
    this.name = 'UnsafeDestinationError';
  }
}

/**
 * A `lookup` that refuses to hand back a private address.
 *
 * Node calls this from `net.connect`, so whatever it returns is exactly what the
 * socket dials. Rejecting *any* private record (not just the first) matters: a
 * host with one public and one private A record would otherwise let the
 * happy-eyeballs logic pick the private one.
 */
export const pinnedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) {
      callback(error, '', 0);
      return;
    }

    if (!env.SSRF_ALLOW_PRIVATE_HOSTS) {
      const blocked = addresses.find(({ address }) => isBlockedIpAddress(address));
      if (blocked) {
        callback(new UnsafeDestinationError(hostname, blocked.address), '', 0);
        return;
      }
    }

    const [first] = addresses;
    if (!first) {
      callback(
        Object.assign(new Error(`no addresses for ${hostname}`), { code: 'ENOTFOUND' }),
        '',
        0,
      );
      return;
    }

    // `net` asks for every address when happy-eyeballs is on, one otherwise.
    // The overloads cannot be expressed through the callback's union type.
    if (options.all)
      (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    else callback(null, first.address, first.family);
  });
};

/** True for content types worth parsing for a title. */
function isHtml(contentType: string | undefined): boolean {
  const type = contentType?.split(';')[0]?.trim().toLowerCase();
  return type === 'text/html' || type === 'application/xhtml+xml';
}

/** The charset from a Content-Type header, if the runtime knows it. */
function decoderFor(contentType: string | undefined): TextDecoder {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
  try {
    return new TextDecoder(charset ?? 'utf-8');
  } catch {
    // An unknown label is the server's mistake; UTF-8 is the right guess.
    return new TextDecoder('utf-8');
  }
}

/** Undoes Content-Encoding, so the byte cap measures what we actually hold. */
function decompressed(res: http.IncomingMessage): Readable {
  switch (res.headers['content-encoding']?.trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return res.pipe(zlib.createGunzip());
    case 'deflate':
      return res.pipe(zlib.createInflate());
    case 'br':
      return res.pipe(zlib.createBrotliDecompress());
    default:
      return res;
  }
}

type HopResult = { kind: 'redirect'; location: URL } | { kind: 'page'; html: string } | null;

/** One request. Never follows redirects itself — the caller re-validates each hop. */
function requestOnce(target: URL, signal: AbortSignal, maxBytes: number): Promise<HopResult> {
  return new Promise((resolve, reject) => {
    const client = target.protocol === 'https:' ? https : http;

    const req = client.get(
      target,
      {
        lookup: pinnedLookup,
        signal,
        // No pooled sockets. A kept-alive connection validated for one hop must
        // never be silently reused for a request it was not checked against.
        agent: false,
        headers: {
          'user-agent': USER_AGENT,
          accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
          'accept-encoding': 'gzip, deflate, br',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;

        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          const location = URL.parse(res.headers.location, target.href);
          resolve(location ? { kind: 'redirect', location } : null);
          return;
        }

        if (status < 200 || status >= 300 || !isHtml(res.headers['content-type'])) {
          res.destroy();
          resolve(null);
          return;
        }

        const body = decompressed(res);
        const decoder = decoderFor(res.headers['content-type']);
        let html = '';
        let bytes = 0;
        let settled = false;

        const finish = () => {
          if (settled) return;
          settled = true;
          html += decoder.decode();
          res.destroy();
          resolve({ kind: 'page', html });
        };

        body.on('data', (chunk: Buffer) => {
          if (settled) return;
          const room = maxBytes - bytes;
          const slice = chunk.length > room ? chunk.subarray(0, room) : chunk;
          bytes += slice.length;
          html += decoder.decode(slice, { stream: true });

          // Everything a preview needs is in <head>; stop as soon as it closes.
          if (bytes >= maxBytes || /<\/head\s*>/i.test(html)) finish();
        });
        body.on('end', finish);
        body.on('error', (error) => {
          if (!settled) {
            settled = true;
            reject(error);
          }
        });
      },
    );

    req.on('error', reject);
  });
}

/**
 * Fetches an HTML page from an untrusted URL.
 *
 * @returns The page, or `null` when there is nothing usable (non-HTML, an error
 *   status, too many redirects). Network failures and refused destinations throw.
 */
export async function fetchHtml(
  rawUrl: string,
  { timeoutMs = 5000, maxBytes = 256 * 1024, maxRedirects = 3 }: SafeFetchOptions = {},
): Promise<FetchedPage | null> {
  const signal = AbortSignal.timeout(timeoutMs);
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    // Re-validated on every hop: scheme, credentials, private literals.
    const { normalizedUrl } = await validateDestinationUrl(current);
    const result = await requestOnce(new URL(normalizedUrl), signal, maxBytes);

    if (!result) return null;
    if (result.kind === 'page') return { url: normalizedUrl, html: result.html };
    current = result.location.toString();
  }

  return null;
}
