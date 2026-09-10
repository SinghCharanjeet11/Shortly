/**
 * HTTP adapter for the admin module.
 *
 * Translation only, as everywhere else. The authorisation decision is not made
 * here — it is declared on the routes via `authorize('ADMIN')`, so the guarantee
 * is visible in the route table rather than buried in a handler where a reviewer
 * has to go looking for it.
 */

import type { Request, Response } from 'express';
import type { AdminListUrlsQuery, BanUrlInput } from '@shortly/shared';
import { getValidated } from '../../middleware/validate.js';
import { sendPaginated, sendSuccess } from '../../common/apiResponse.js';
import { UnauthenticatedError } from '../../common/errors.js';
import { adminService } from './admin.service.js';

/**
 * The acting admin's id, recorded on every moderation action.
 *
 * `authenticate()` guarantees `req.user`, so the throw is unreachable in
 * practice. It exists so that a route mounted without the middleware fails
 * closed — an audit log with an undefined actor is worse than no audit log,
 * because it looks complete.
 */
function requireActorId(req: Request): string {
  if (!req.user) throw new UnauthenticatedError();
  return req.user.id;
}

function requireIdParam(req: Request): string {
  const raw: unknown = req.params['id'];
  if (typeof raw !== 'string') throw new UnauthenticatedError();
  return raw;
}

export const adminController = {
  /** GET /api/v1/admin/stats */
  stats: async (_req: Request, res: Response): Promise<void> => {
    sendSuccess(res, await adminService.stats());
  },

  /** GET /api/v1/admin/urls — every link on the platform. */
  listUrls: async (req: Request, res: Response): Promise<void> => {
    const query = getValidated<AdminListUrlsQuery>(req, 'query');
    const result = await adminService.listUrls(query);

    sendPaginated(res, result.items, {
      page: result.page,
      pageSize: result.pageSize,
      total: result.total,
    });
  },

  /**
   * POST /api/v1/admin/urls/:id/ban
   *
   * POST rather than DELETE: the link is not removed. Banning is reversible and
   * preserves the row — and its analytics — which is what makes an appeal or a
   * mistaken ban recoverable.
   */
  ban: async (req: Request, res: Response): Promise<void> => {
    const { reason } = getValidated<BanUrlInput>(req, 'body');
    sendSuccess(
      res,
      await adminService.setBanned(requireIdParam(req), true, requireActorId(req), reason),
    );
  },

  /** POST /api/v1/admin/urls/:id/unban */
  unban: async (req: Request, res: Response): Promise<void> => {
    const { reason } = getValidated<BanUrlInput>(req, 'body');
    sendSuccess(
      res,
      await adminService.setBanned(requireIdParam(req), false, requireActorId(req), reason),
    );
  },
};
