/**
 * Authentication contract: registration, login, and the shape of a user as the
 * API exposes it.
 */

import { z } from 'zod';
import {
  MAX_EMAIL_LENGTH,
  MAX_NAME_LENGTH,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  USER_ROLES,
} from '../constants.js';

/**
 * Normalised at the edge: trimmed and lowercased so `A@b.com` and ` a@b.com `
 * resolve to one account rather than three.
 *
 * The `.pipe()` is load-bearing and not stylistic. A format schema like
 * `z.email()` runs its check at the schema level, *before* any transform chained
 * onto it — so `z.email().trim()` rejects " a@b.com " outright instead of
 * trimming it first. Piping runs the normalisation as its own step and only then
 * validates, which is what users pasting an email with a trailing space expect.
 */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address' }).max(MAX_EMAIL_LENGTH));

/**
 * Password policy.
 *
 * Length is weighted more heavily than exotic character classes — a longer
 * passphrase beats `P@ss1` on real-world entropy. We require a minimum of 8 with
 * mixed character classes as a floor, and cap at 128 because argon2 hashing cost
 * scales with input and an unbounded field is a cheap denial-of-service vector.
 */
export const passwordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, {
    error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters`,
  })
  .max(MAX_PASSWORD_LENGTH, { error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters` })
  .regex(/[a-z]/, { error: 'Password must contain a lowercase letter' })
  .regex(/[A-Z]/, { error: 'Password must contain an uppercase letter' })
  .regex(/[0-9]/, { error: 'Password must contain a number' });

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
  name: z.string().trim().min(1, { error: 'Name is required' }).max(MAX_NAME_LENGTH),
});

/**
 * Login intentionally does NOT reuse `passwordSchema`.
 *
 * Applying the complexity rules here would leak policy information and, worse,
 * would reject legitimate users whose password predates a policy change. A login
 * attempt only needs a non-empty string; correctness is decided by the hash check.
 */
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, { error: 'Password is required' }),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: passwordSchema,
});

export const userRoleSchema = z.enum(USER_ROLES);

/**
 * The public shape of a user.
 *
 * `passwordHash` is absent by construction, not by filtering — the type itself
 * makes leaking it in a response a compile error rather than a code-review catch.
 */
export const publicUserSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  name: z.string(),
  role: userRoleSchema,
  emailVerified: z.boolean(),
  createdAt: z.iso.datetime(),
});

/**
 * What a successful login returns.
 *
 * The refresh token is deliberately NOT in this body — it is set as an
 * httpOnly, SameSite=Strict cookie so that JavaScript (and therefore any XSS
 * payload) cannot read it. The short-lived access token lives in memory on the
 * client and is sent as an `Authorization` header.
 */
export const authResponseSchema = z.object({
  user: publicUserSchema,
  accessToken: z.string(),
  /** Seconds until `accessToken` expires, so the client can refresh pre-emptively. */
  expiresIn: z.number().int().positive(),
});

export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type UserRole = z.infer<typeof userRoleSchema>;
export type PublicUser = z.infer<typeof publicUserSchema>;
export type AuthResponse = z.infer<typeof authResponseSchema>;
