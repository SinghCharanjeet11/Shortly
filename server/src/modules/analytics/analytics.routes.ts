/**
 * Analytics routes.
 *
 * Every route requires authentication: analytics are private to the link owner.
 * Ownership itself is enforced in the service, which is the only layer that can
 * see the row.
 */

import { Router } from 'express';
import { analyticsQuerySchema, idParamSchema } from '@shortly/shared';
import { validate } from '../../middleware/validate.js';
import { authenticate } from '../../middleware/authenticate.js';
import { analyticsController } from './analytics.controller.js';

export const analyticsRoutes = Router();

analyticsRoutes.get(
  '/overview',
  authenticate(),
  validate(analyticsQuerySchema, 'query'),
  analyticsController.overview,
);

analyticsRoutes.get(
  '/urls/:id',
  authenticate(),
  validate(idParamSchema, 'params'),
  validate(analyticsQuerySchema, 'query'),
  analyticsController.urlAnalytics,
);

analyticsRoutes.get(
  '/urls/:id/export',
  authenticate(),
  validate(idParamSchema, 'params'),
  validate(analyticsQuerySchema, 'query'),
  analyticsController.exportCsv,
);
