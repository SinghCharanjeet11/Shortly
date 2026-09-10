/**
 * @shortly/shared — the single source of truth for the Shortly API contract.
 *
 * Both sides of the stack consume this package:
 *   • the server validates incoming requests with these Zod schemas;
 *   • the client infers its TypeScript types from the very same schemas.
 *
 * The consequence is the point: renaming a field in a schema turns into a
 * compile error in the frontend, instead of a 400 discovered by a user in
 * production. There is exactly one place to change the contract.
 */

// Constants — limits, alphabets and reserved words both sides must agree on.
export * from './constants.js';

// Response envelope and error codes.
export * from './types/api.js';

// Request/response schemas, grouped by feature module.
export * from './schemas/common.schema.js';
export * from './schemas/auth.schema.js';
export * from './schemas/url.schema.js';
export * from './schemas/analytics.schema.js';
export * from './schemas/apiKey.schema.js';
export * from './schemas/qr.schema.js';
export * from './schemas/admin.schema.js';
