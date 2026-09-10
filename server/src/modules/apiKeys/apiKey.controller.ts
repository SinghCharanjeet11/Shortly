/**
 * HTTP adapter for API keys.
 */

import type { Request, Response } from 'express';
import type { CreateApiKeyInput } from '@shortly/shared';
import { getValidated } from '../../middleware/validate.js';
import { sendCreated, sendSuccess } from '../../common/apiResponse.js';
import { UnauthenticatedError } from '../../common/errors.js';
import { apiKeyService } from './apiKey.service.js';

function requireUserId(req: Request): string {
  if (!req.user) throw new UnauthenticatedError();
  return req.user.id;
}

export const apiKeyController = {
  /**
   * POST /api/v1/keys
   *
   * The only response that ever contains the plaintext key.
   */
  create: async (req: Request, res: Response): Promise<void> => {
    const { name } = getValidated<CreateApiKeyInput>(req, 'body');
    const created = await apiKeyService.create(requireUserId(req), name);

    /**
     * Explicitly non-cacheable. A response body containing a live credential
     * must never be stored by an intermediary proxy or the browser's disk cache.
     */
    res.setHeader('Cache-Control', 'no-store');
    sendCreated(res, created);
  },

  /** GET /api/v1/keys */
  list: async (req: Request, res: Response): Promise<void> => {
    sendSuccess(res, await apiKeyService.list(requireUserId(req)));
  },

  /** DELETE /api/v1/keys/:id */
  revoke: async (req: Request, res: Response): Promise<void> => {
    const raw: unknown = req.params['id'];
    if (typeof raw !== 'string') throw new UnauthenticatedError();

    await apiKeyService.revoke(requireUserId(req), raw);
    res.status(204).end();
  },
};
