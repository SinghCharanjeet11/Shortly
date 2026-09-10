/**
 * API key routes.
 *
 * These require a **session**, not an API key. Letting a key mint further keys
 * would make a single leaked credential self-perpetuating: revoking it would
 * accomplish nothing if it had already issued replacements. Key management is
 * therefore reserved for an interactive login.
 */

import { Router } from 'express';
import { createApiKeySchema, idParamSchema } from '@shortly/shared';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import { apiKeyController } from './apiKey.controller.js';

export const apiKeyRoutes = Router();

// `sessionOnly` rejects a request authenticated by an API key — see above.
apiKeyRoutes.post(
  '/',
  authenticate({ sessionOnly: true }),
  validate(createApiKeySchema, 'body'),
  apiKeyController.create,
);

apiKeyRoutes.get('/', authenticate({ sessionOnly: true }), apiKeyController.list);

apiKeyRoutes.delete(
  '/:id',
  authenticate({ sessionOnly: true }),
  validate(idParamSchema, 'params'),
  apiKeyController.revoke,
);
