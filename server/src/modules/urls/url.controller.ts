/**
 * HTTP adapter for the links module.
 *
 * A controller's entire job is translation: pull typed input off the request,
 * call the service, hand the result to a response helper. There is no business
 * logic here by design — any rule that appears in a controller is a rule that
 * cannot be unit-tested without spinning up Express.
 */

import type { Request, Response } from 'express';
import type {
  BulkCreateUrlInput,
  CreateUrlInput,
  ListUrlsQuery,
  QrQuery,
  UpdateUrlInput,
} from '@shortly/shared';
import { getValidated } from '../../middleware/validate.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../common/apiResponse.js';
import { UnauthenticatedError } from '../../common/errors.js';
import { urlService } from './url.service.js';
import { generateQrPng, generateQrSvg } from './qr.service.js';

/**
 * Returns the authenticated user's id.
 *
 * `authenticate()` guarantees `req.user` on every route that uses this, so the
 * throw is unreachable in practice. It exists to satisfy the type *and* to fail
 * closed if a route is ever mounted without the middleware — the failure mode
 * of a missing auth check should be "denied", never "undefined owner".
 */
function requireUserId(req: Request): string {
  if (!req.user) throw new UnauthenticatedError();
  return req.user.id;
}

/** Route params arrive as `string | string[]` in Express 5. */
function requireIdParam(req: Request): string {
  const raw: unknown = req.params['id'];
  if (typeof raw !== 'string') throw new UnauthenticatedError();
  return raw;
}

export const urlController = {
  /**
   * POST /api/v1/urls
   *
   * Anonymous creation is allowed, so `userId` may be null.
   */
  create: async (req: Request, res: Response): Promise<void> => {
    const input = getValidated<CreateUrlInput>(req, 'body');

    // `authenticate({ optional: true })` leaves `req.user` undefined for an
    // anonymous request, which the service stores as a null owner.
    const url = await urlService.create(input, req.user?.id ?? null);

    // 201 with a Location header pointing at the created resource, per HTTP
    // semantics — clients (and generated API tooling) rely on it.
    sendCreated(res, url, url.shortUrl);
  },

  /**
   * POST /api/v1/urls/bulk
   *
   * Responds 200, not 201, and not a 4xx when some items fail. The *request*
   * succeeded — it is the individual items that carry outcomes. A client reads
   * `results[]` to see which landed. Returning 4xx would wrongly imply nothing
   * was created when 99 of 100 links may exist.
   */
  createBulk: async (req: Request, res: Response): Promise<void> => {
    const { urls } = getValidated<BulkCreateUrlInput>(req, 'body');
    const results = await urlService.createBulk(urls, req.user?.id ?? null);

    sendSuccess(res, {
      results,
      succeeded: results.filter((r) => r.success).length,
      failed: results.filter((r) => !r.success).length,
    });
  },

  /**
   * GET /api/v1/urls/:id/qr
   *
   * Returns the image itself, not a JSON envelope — the point is to be usable
   * directly in an `<img src>` or a download link.
   */
  qr: async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<QrQuery>(req, 'query');
    const url = await urlService.getById(requireIdParam(req), requireUserId(req));

    // A QR code is deterministic for a given link, so it is genuinely cacheable
    // by the browser — unlike every other response in this API.
    res.setHeader('Cache-Control', 'public, max-age=3600');

    if (query.format === 'svg') {
      res.type('image/svg+xml').send(await generateQrSvg(url.shortUrl, query));
      return;
    }

    res.type('image/png').send(await generateQrPng(url.shortUrl, query));
  },

  /** GET /api/v1/urls — the dashboard listing. */
  list: async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<ListUrlsQuery>(req, 'query');
    const result = await urlService.list(query, requireUserId(req));

    sendPaginated(res, result.items, {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
    });
  },

  /** GET /api/v1/urls/:id */
  get: async (req: Request, res: Response): Promise<void> => {
    sendSuccess(res, await urlService.getById(requireIdParam(req), requireUserId(req)));
  },

  /** PATCH /api/v1/urls/:id */
  update: async (req: Request, res: Response): Promise<void> => {
    const input = getValidated<UpdateUrlInput>(req, 'body');
    sendSuccess(res, await urlService.update(requireIdParam(req), input, requireUserId(req)));
  },

  /**
   * DELETE /api/v1/urls/:id
   *
   * 204 No Content: the resource is gone, so there is nothing meaningful to
   * return, and an empty body is cheaper than echoing a tombstone.
   */
  remove: async (req: Request, res: Response): Promise<void> => {
    await urlService.remove(requireIdParam(req), requireUserId(req));
    res.status(204).end();
  },
};
