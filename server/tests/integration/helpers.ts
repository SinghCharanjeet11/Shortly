/**
 * Shared helpers for integration tests.
 */

import request from 'supertest';
import type { Express } from 'express';
import { createApp } from '../../src/app.js';

/**
 * One app instance for the whole suite.
 *
 * `createApp()` binds no port — that is exactly why `app.ts` and `server.ts` are
 * separate files. Supertest drives the real middleware stack in-process, with no
 * port allocation and no teardown races.
 */
export const app: Express = createApp();

export interface TestUser {
  email: string;
  password: string;
  name: string;
  accessToken: string;
  userId: string;
  /** Raw `Set-Cookie` values, for the refresh-rotation tests. */
  cookies: string[];
}

let userCounter = 0;

/**
 * Registers a user and returns their credentials.
 *
 * Emails are unique per call, so tests never collide even though several run
 * against the same database within a single truncation window.
 */
export async function createTestUser(overrides: Partial<TestUser> = {}): Promise<TestUser> {
  userCounter += 1;
  const email = overrides.email ?? `user${String(userCounter)}-${String(Date.now())}@test.dev`;
  const password = overrides.password ?? 'TestPassword123';
  const name = overrides.name ?? 'Test User';

  const response = await request(app)
    .post('/api/v1/auth/register')
    .send({ email, password, name })
    .expect(201);

  const body = response.body as { data: { accessToken: string; user: { id: string } } };

  return {
    email,
    password,
    name,
    accessToken: body.data.accessToken,
    userId: body.data.user.id,
    cookies: extractCookies(response),
  };
}

/** Normalises supertest's `set-cookie` header, which may be a string or array. */
export function extractCookies(response: request.Response): string[] {
  const raw = response.headers['set-cookie'] as string[] | string | undefined;
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

/** Extracts one cookie's value by name. */
export function cookieValue(cookies: string[], name: string): string | undefined {
  for (const cookie of cookies) {
    const match = new RegExp(`^${name}=([^;]+)`).exec(cookie);
    if (match) return match[1];
  }
  return undefined;
}

/** Creates a link owned by the given user, returning the API response body. */
export async function createLink(
  user: TestUser,
  body: Record<string, unknown> = {},
): Promise<{ id: string; shortCode: string; shortUrl: string }> {
  const response = await request(app)
    .post('/api/v1/urls')
    .set('Authorization', `Bearer ${user.accessToken}`)
    .send({ originalUrl: 'https://example.com/test', ...body })
    .expect(201);

  return (response.body as { data: { id: string; shortCode: string; shortUrl: string } }).data;
}
