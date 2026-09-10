/**
 * API router — everything under `/api/v1`.
 *
 * Versioning the prefix from day one is cheap now and impossible to retrofit
 * later: once third parties depend on `/api/urls`, a breaking change has no
 * migration path. With `/api/v1` in place, `/api/v2` can run alongside it.
 */

import { Router } from 'express';
import { urlRoutes } from '../modules/urls/url.routes.js';
import { authRoutes } from '../modules/auth/auth.routes.js';
import { analyticsRoutes } from '../modules/analytics/analytics.routes.js';
import { apiKeyRoutes } from '../modules/apiKeys/apiKey.routes.js';
import { adminRoutes } from '../modules/admin/admin.routes.js';

export const apiRouter = Router();

apiRouter.use('/auth', authRoutes);
apiRouter.use('/urls', urlRoutes);
apiRouter.use('/analytics', analyticsRoutes);
apiRouter.use('/keys', apiKeyRoutes);

/**
 * Platform moderation. Every route inside requires an ADMIN role — see the
 * router-level guards in `admin.routes.ts`.
 */
apiRouter.use('/admin', adminRoutes);
