/**
 * OpenAPI specification, generated from the Zod schemas.
 *
 * ## Why generate rather than hand-write
 *
 * A hand-maintained spec is wrong the moment someone changes a schema and
 * forgets the YAML — and nothing catches it, because the docs are not compiled,
 * tested, or executed. Deriving the spec from `@shortly/shared` means the
 * documentation cannot drift: it is the *same* object the server validates
 * against, so a field that appears here exists, and one that changes shape
 * changes here too.
 */

import { createDocument } from 'zod-openapi';
import { z } from 'zod';
import {
  accountExportSchema,
  adminListUrlsQuerySchema,
  analyticsQuerySchema,
  authResponseSchema,
  banUrlSchema,
  changePasswordSchema,
  createApiKeySchema,
  createUrlSchema,
  deleteAccountSchema,
  listUrlsQuerySchema,
  loginSchema,
  publicUserSchema,
  registerSchema,
  updateUrlSchema,
  urlAnalyticsSchema,
  urlResponseSchema,
} from '@shortly/shared';
import { env } from '../config/env.js';

/** The uniform error envelope, described once and referenced everywhere. */
const errorResponseSchema = z.object({
  success: z.literal(false),
  error: z.object({
    code: z.string().meta({ example: 'URL_NOT_FOUND' }),
    message: z.string(),
    details: z
      .array(z.object({ field: z.string(), message: z.string() }))
      .optional()
      .meta({ description: 'Present on validation failures, one entry per invalid field.' }),
  }),
  requestId: z.string().meta({ description: 'Correlates this response with the server logs.' }),
});

/** Wraps a payload in the success envelope. */
function ok<T extends z.ZodType>(data: T) {
  return z.object({ success: z.literal(true), data });
}

/** Wraps a list payload, which also carries pagination metadata. */
function okList<T extends z.ZodType>(item: T) {
  return z.object({
    success: z.literal(true),
    data: z.array(item),
    meta: z.object({
      page: z.number(),
      pageSize: z.number(),
      total: z.number(),
      totalPages: z.number(),
      hasNext: z.boolean(),
      hasPrev: z.boolean(),
    }),
  });
}

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: errorResponseSchema } },
});

/**
 * Typed as a plain object, deliberately.
 *
 * An explicit annotation is *required* here: `composite: true` emits
 * declarations, and TypeScript cannot name zod-openapi's inferred return type
 * through its bundled module path (TS2883).
 *
 * The obvious annotation — `oas31.OpenAPIObject` — does not fit either. Under
 * `exactOptionalPropertyTypes`, zod-openapi's internal parameter type admits a
 * `"querystring"` location that the published `ParameterLocation` union does
 * not, so the two are structurally incompatible through no fault of ours.
 *
 * Both consumers (`res.json` and `swaggerUi.setup`) want nothing more than a
 * JSON object, so that is what this declares. The schema-level type safety that
 * matters lives in the Zod schemas this document is generated *from*.
 */
export const openApiDocument = createDocument({
  openapi: '3.1.0',
  info: {
    title: 'Shortly API',
    version: '1.0.0',
    description: [
      'A URL shortener with click analytics.',
      '',
      '## Authentication',
      '',
      'Two mechanisms, for two audiences:',
      '',
      '- **Bearer token** — a short-lived (15 min) JWT for interactive sessions.',
      '  Obtain one from `/auth/login`; refresh it via `/auth/refresh`, which',
      '  uses an httpOnly cookie the browser sends automatically.',
      '- **API key** — a long-lived credential for scripts and services, sent as',
      '  `X-API-Key`. Keys cannot manage other keys: if a leaked key could mint',
      '  replacements, revoking it would accomplish nothing.',
      '',
      '## Errors',
      '',
      'Every response uses the same envelope. Failures carry a machine-readable',
      '`code` to branch on, a human `message`, and a `requestId` that ties the',
      'response to the server logs.',
    ].join('\n'),
    license: { name: 'MIT' },
  },
  servers: [{ url: `${env.BASE_URL}/api/v1`, description: 'API root' }],

  components: {
    securitySchemes: {
      bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      apiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' },
    },
  },

  paths: {
    // --- Auth -------------------------------------------------------------
    '/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Create an account',
        description:
          'Returns an access token in the body and sets an httpOnly refresh cookie. ' +
          'Rate limited to 5 per 15 minutes per IP.',
        requestBody: { content: { 'application/json': { schema: registerSchema } } },
        responses: {
          '201': {
            description: 'Account created',
            content: { 'application/json': { schema: ok(authResponseSchema) } },
          },
          '409': errorResponse('Email already registered'),
          '422': errorResponse('Validation failed'),
          '429': errorResponse('Rate limited'),
        },
      },
    },

    '/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Sign in',
        description:
          'Wrong password and unknown email return identical responses, and take ' +
          'comparable time, so the endpoint cannot be used to discover which ' +
          'addresses have accounts.',
        requestBody: { content: { 'application/json': { schema: loginSchema } } },
        responses: {
          '200': {
            description: 'Signed in',
            content: { 'application/json': { schema: ok(authResponseSchema) } },
          },
          '401': errorResponse('Incorrect email or password'),
          '429': errorResponse('Rate limited'),
        },
      },
    },

    '/auth/refresh': {
      post: {
        tags: ['Auth'],
        summary: 'Rotate the session',
        description:
          'Consumes the refresh cookie and issues a replacement. Presenting an ' +
          'already-consumed token is treated as evidence of theft and revokes ' +
          'every session for that account.',
        responses: {
          '200': {
            description: 'Rotated',
            content: { 'application/json': { schema: ok(authResponseSchema) } },
          },
          '401': errorResponse('Missing, invalid, expired, or replayed refresh token'),
        },
      },
    },

    '/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Revoke the current session',
        description: 'Idempotent — safe to call with a stale or absent cookie.',
        responses: { '200': { description: 'Logged out' } },
      },
    },

    '/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'The authenticated user',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'Current user',
            content: { 'application/json': { schema: ok(publicUserSchema) } },
          },
          '401': errorResponse('Not authenticated'),
        },
      },
      delete: {
        tags: ['Auth'],
        summary: 'Permanently delete the account',
        description:
          'Requires the current password, even with a valid session. Hard-deletes ' +
          'the account with every link, click, API key and session it owns, and ' +
          'stops its links redirecting immediately. Session only — API keys are rejected.',
        security: [{ bearerAuth: [] }],
        requestBody: { content: { 'application/json': { schema: deleteAccountSchema } } },
        responses: {
          '204': { description: 'Deleted' },
          '400': errorResponse('Missing or incorrect password'),
          '401': errorResponse('Not authenticated'),
          '429': errorResponse('Rate limited'),
        },
      },
    },

    '/auth/me/password': {
      post: {
        tags: ['Auth'],
        summary: 'Change the password',
        description:
          'Revokes every existing session and starts a fresh one for the caller, so ' +
          'other devices are signed out. Session only.',
        security: [{ bearerAuth: [] }],
        requestBody: { content: { 'application/json': { schema: changePasswordSchema } } },
        responses: {
          '200': {
            description: 'Changed; new session issued',
            content: { 'application/json': { schema: ok(authResponseSchema) } },
          },
          '400': errorResponse('Incorrect current password, or new password fails the policy'),
          '401': errorResponse('Not authenticated'),
          '429': errorResponse('Rate limited'),
        },
      },
    },

    '/auth/me/export': {
      get: {
        tags: ['Auth'],
        summary: 'Download a copy of your data',
        description:
          'Returns a JSON attachment with the account, its links (including deleted ' +
          'ones), sessions and API key metadata. Never contains credentials. Session only.',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': {
            description: 'The export file',
            content: { 'application/json': { schema: accountExportSchema } },
          },
          '401': errorResponse('Not authenticated'),
        },
      },
    },

    // --- Links ------------------------------------------------------------
    '/urls': {
      post: {
        tags: ['Links'],
        summary: 'Create a short link',
        description:
          'Works with or without authentication. An authenticated link is owned ' +
          'by the caller; an anonymous one has no owner and cannot be managed ' +
          'later. Destinations are validated against SSRF — private, loopback ' +
          'and cloud-metadata addresses are rejected, including via DNS.\n\n' +
          '**Idempotency.** Send an `Idempotency-Key` header to make a retry safe: ' +
          'a repeat of the same key with the same body replays the original ' +
          'response (marked `Idempotent-Replay: true`) instead of creating a ' +
          'second link. Records last 24 hours and are scoped to the caller. ' +
          'Reusing a key with a *different* body is a 422 — replaying would ' +
          'return a link for the wrong destination. Failed attempts are not ' +
          'stored, so a corrected retry succeeds.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, {}],
        requestParams: {
          header: z.object({
            'idempotency-key': z
              .string()
              .min(8)
              .max(255)
              .optional()
              .describe('Client-generated key that makes a retry of this request safe'),
          }),
        },
        requestBody: { content: { 'application/json': { schema: createUrlSchema } } },
        responses: {
          '201': {
            description: 'Link created',
            content: { 'application/json': { schema: ok(urlResponseSchema) } },
          },
          '400': errorResponse(
            'Invalid or blocked destination URL, or a malformed idempotency key',
          ),
          '409': errorResponse('Alias taken or reserved, or the same key is still in flight'),
          '422': errorResponse('Idempotency key reused with a different body'),
          '429': errorResponse('Rate limited — 10/hour anonymous, 100/hour authenticated'),
        },
      },
      get: {
        tags: ['Links'],
        summary: 'List your links',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { query: listUrlsQuerySchema },
        responses: {
          '200': {
            description: 'Paginated links',
            content: { 'application/json': { schema: okList(urlResponseSchema) } },
          },
          '401': errorResponse('Not authenticated'),
        },
      },
    },

    '/urls/{id}': {
      get: {
        tags: ['Links'],
        summary: 'Get one link',
        description:
          'Returns 404 — not 403 — for a link owned by someone else, so the ' +
          'endpoint never confirms that a resource exists to a caller who cannot ' +
          'access it.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }) },
        responses: {
          '200': {
            description: 'Link',
            content: { 'application/json': { schema: ok(urlResponseSchema) } },
          },
          '404': errorResponse('No such link, or not yours'),
        },
      },
      patch: {
        tags: ['Links'],
        summary: 'Update a link',
        description:
          'The destination is deliberately NOT updatable: a short link is a ' +
          'promise about where it goes, and allowing it to be repointed after ' +
          'distribution would make every shared link a bait-and-switch vector. ' +
          'An explicit `null` clears a field; omitting a key leaves it unchanged.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }) },
        requestBody: { content: { 'application/json': { schema: updateUrlSchema } } },
        responses: {
          '200': {
            description: 'Updated',
            content: { 'application/json': { schema: ok(urlResponseSchema) } },
          },
          '404': errorResponse('No such link, or not yours'),
          '409': errorResponse('Alias taken or reserved'),
        },
      },
      delete: {
        tags: ['Links'],
        summary: 'Delete a link',
        description:
          'A soft delete. The click history is preserved, and the short code is ' +
          'never reissued to anyone else.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }) },
        responses: {
          '204': { description: 'Deleted' },
          '404': errorResponse('No such link, or not yours'),
        },
      },
    },

    '/urls/{id}/qr': {
      get: {
        tags: ['Links'],
        summary: 'QR code for a link',
        description: 'Returns the image itself, for direct use in `<img src>` or a download link.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: {
          path: z.object({ id: z.uuid() }),
          query: z.object({
            format: z.enum(['png', 'svg']).optional(),
            size: z.coerce.number().min(64).max(1024).optional(),
            errorCorrection: z.enum(['L', 'M', 'Q', 'H']).optional(),
          }),
        },
        responses: {
          '200': {
            description: 'QR image',
            content: { 'image/png': {}, 'image/svg+xml': {} },
          },
          '404': errorResponse('No such link, or not yours'),
        },
      },
    },

    '/urls/bulk': {
      post: {
        tags: ['Links'],
        summary: 'Create up to 100 links',
        description:
          'Returns a per-item result rather than failing the whole batch on the ' +
          'first bad entry, so one typo does not discard 99 valid links.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }, {}],
        requestBody: {
          content: {
            'application/json': { schema: z.object({ urls: z.array(createUrlSchema).max(100) }) },
          },
        },
        responses: {
          '200': { description: 'Per-item results, including partial failures' },
          '429': errorResponse('Rate limited'),
        },
      },
    },

    // --- Analytics --------------------------------------------------------
    '/analytics/overview': {
      get: {
        tags: ['Analytics'],
        summary: 'Account-wide totals',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { query: analyticsQuerySchema },
        responses: {
          '200': { description: 'Overview' },
          '401': errorResponse('Not authenticated'),
        },
      },
    },

    '/analytics/urls/{id}': {
      get: {
        tags: ['Analytics'],
        summary: 'Analytics for one link',
        description:
          'Aggregates only — individual click rows are never returned, because a ' +
          'raw click log is re-identifying even without an IP address. Bot traffic ' +
          'is recorded but excluded by default.',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }), query: analyticsQuerySchema },
        responses: {
          '200': {
            description: 'Analytics',
            content: { 'application/json': { schema: ok(urlAnalyticsSchema) } },
          },
          '404': errorResponse('No such link, or not yours'),
        },
      },
    },

    '/analytics/urls/{id}/export': {
      get: {
        tags: ['Analytics'],
        summary: 'Export analytics as CSV',
        security: [{ bearerAuth: [] }, { apiKeyAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }), query: analyticsQuerySchema },
        responses: {
          '200': { description: 'CSV file', content: { 'text/csv': {} } },
          '404': errorResponse('No such link, or not yours'),
        },
      },
    },

    // --- API keys ---------------------------------------------------------
    '/keys': {
      post: {
        tags: ['API keys'],
        summary: 'Create an API key',
        description:
          'The plaintext key is returned exactly once — only its hash is stored, ' +
          'so it cannot be recovered afterwards. Requires a session: an API key ' +
          'cannot create further API keys.',
        security: [{ bearerAuth: [] }],
        requestBody: { content: { 'application/json': { schema: createApiKeySchema } } },
        responses: {
          '201': { description: 'Key created — copy it now' },
          '401': errorResponse('Requires a session, not an API key'),
        },
      },
      get: {
        tags: ['API keys'],
        summary: 'List your API keys',
        description: 'Returns key prefixes for identification. The secrets are not recoverable.',
        security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Keys' } },
      },
    },

    '/keys/{id}': {
      delete: {
        tags: ['API keys'],
        summary: 'Revoke an API key',
        description: 'Takes effect immediately. The record is kept for the audit trail.',
        security: [{ bearerAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }) },
        responses: {
          '204': { description: 'Revoked' },
          '404': errorResponse('No such key, or not yours'),
        },
      },
    },

    // --- Admin ------------------------------------------------------------
    '/admin/stats': {
      get: {
        tags: ['Admin'],
        summary: 'System-wide counters',
        description:
          'Requires the ADMIN role. Rejects API keys: platform moderation should ' +
          'not be reachable by a long-lived credential pasted into a script.',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Counters for users, links and clicks' },
          '401': errorResponse('Requires a session, not an API key'),
          '403': errorResponse('Authenticated, but not an admin'),
        },
      },
    },

    '/admin/urls': {
      get: {
        tags: ['Admin'],
        summary: 'Every link on the platform',
        description:
          'Unscoped by owner, including anonymous links — which is where most abuse ' +
          'lives and which no user dashboard can see. `search` matches the ' +
          'destination as well as the code, because a report names a domain.',
        security: [{ bearerAuth: [] }],
        requestParams: { query: adminListUrlsQuerySchema },
        responses: {
          '200': { description: 'Paginated links, each with its owner' },
          '403': errorResponse('Authenticated, but not an admin'),
        },
      },
    },

    '/admin/urls/{id}/ban': {
      post: {
        tags: ['Admin'],
        summary: 'Disable an abusive link',
        description:
          'Flips the link inactive **and** invalidates its cache entry, so the ' +
          'redirect stops on the next request rather than when the TTL lapses. ' +
          'Reversible, and the row and its analytics are preserved. The reason is ' +
          'required and is written to the audit log with the acting admin.',
        security: [{ bearerAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }) },
        requestBody: { content: { 'application/json': { schema: banUrlSchema } } },
        responses: {
          '200': { description: 'Link banned' },
          '403': errorResponse('Authenticated, but not an admin'),
          '404': errorResponse('No such link'),
        },
      },
    },

    '/admin/urls/{id}/unban': {
      post: {
        tags: ['Admin'],
        summary: 'Restore a banned link',
        security: [{ bearerAuth: [] }],
        requestParams: { path: z.object({ id: z.uuid() }) },
        requestBody: { content: { 'application/json': { schema: banUrlSchema } } },
        responses: {
          '200': { description: 'Link restored' },
          '403': errorResponse('Authenticated, but not an admin'),
          '404': errorResponse('No such link'),
        },
      },
    },
  },
}) as unknown as Record<string, unknown>;

/**
 * The redirect and unlock routes are documented separately in the README.
 *
 * They live at the application root (`GET /:code`), not under `/api/v1`, because
 * every character in a short link is one the user has to share. Mixing a
 * different server base into this document would misrepresent the API root.
 */
export const REDIRECT_DOCS_NOTE =
  'GET /:code and POST /:code/unlock are served from the application root, not /api/v1.';
