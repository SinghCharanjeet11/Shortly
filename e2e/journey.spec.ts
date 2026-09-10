/**
 * The core user journeys, in a real browser.
 *
 * Deliberately few and broad. E2E tests are the slowest and most brittle layer,
 * so they earn their place only by covering paths that cross every boundary at
 * once — the ones unit and integration tests structurally cannot reach.
 */

import { expect, test, type Page } from '@playwright/test';

/** A unique account per test, so runs never collide over a shared database. */
function uniqueEmail(): string {
  return `e2e-${String(Date.now())}-${Math.random().toString(36).slice(2, 8)}@test.dev`;
}

async function register(page: Page, email: string): Promise<void> {
  await page.goto('/register');
  await page.getByLabel('Name').fill('E2E User');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('TestPassword123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
}

test.describe('anonymous visitor', () => {
  test('shortens a link from the landing page', async ({ page }) => {
    await page.goto('/');

    /**
     * Matched loosely on purpose. The `<h1>` is broken up by a coloured span and
     * a `<br>` — "Shorten **links.** / Share anywhere." — so an exact string
     * would depend on how the accessible name joins those fragments, which is a
     * detail of the markup rather than of the product.
     */
    await expect(page.getByRole('heading', { level: 1, name: /Shorten/i })).toBeVisible();

    await page.getByLabel('Destination URL').fill('https://example.com/e2e-anonymous');
    await page.getByRole('button', { name: 'Shorten URL' }).click();

    // The result card appears with a working short link.
    const shortLink = page.locator('a[href*="localhost:4000/"]').first();
    await expect(shortLink).toBeVisible();
    await expect(shortLink).toHaveText(/localhost:4000\/\w+/);

    // An anonymous visitor is prompted to sign up *after* getting value, not before.
    await expect(page.getByText(/Create a free account/i)).toBeVisible();
  });

  test('rejects a blocked destination with a visible error', async ({ page }) => {
    await page.goto('/');

    // The SSRF guard, surfaced through the whole stack to the user.
    await page.getByLabel('Destination URL').fill('http://169.254.169.254/latest/meta-data/');
    await page.getByRole('button', { name: 'Shorten URL' }).click();

    await expect(page.getByRole('alert')).toBeVisible();
  });

  test('cannot reach the dashboard', async ({ page }) => {
    await page.goto('/dashboard');
    // ProtectedRoute redirects, and remembers where the visitor was headed.
    await expect(page).toHaveURL(/\/login/);
  });
});

test.describe('authenticated user', () => {
  test('registers, creates a link, and sees it in the dashboard', async ({ page }) => {
    await register(page, uniqueEmail());

    await page.getByLabel('Destination URL').fill('https://example.com/e2e-owned');
    await page.getByLabel('Custom alias').fill(`e2e-${String(Date.now()).slice(-8)}`);
    await page.getByRole('button', { name: 'Create link' }).click();

    // The list refreshes from the server rather than optimistically inserting.
    await expect(page.getByRole('heading', { name: 'Your links' })).toBeVisible();
    await expect(page.getByRole('link', { name: /^\/e2e-/ })).toBeVisible();
  });

  test('survives a page reload — the session is restored from the cookie', async ({ page }) => {
    const email = uniqueEmail();
    await register(page, email);

    /**
     * The single most valuable assertion in this file.
     *
     * The access token lives only in memory, so a reload destroys it. Staying
     * signed in proves the whole refresh path works in a real browser: the
     * httpOnly cookie was stored, sent back on a `SameSite=Strict` same-origin
     * request, accepted, and exchanged for a new access token — none of which
     * an in-process test can verify.
     */
    await page.reload();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  });

  test('signs out and loses access', async ({ page }) => {
    await register(page, uniqueEmail());

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL('/');

    // The session is genuinely gone, not just visually hidden.
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });

  test('opens a link’s analytics page', async ({ page }) => {
    await register(page, uniqueEmail());

    await page.getByLabel('Destination URL').fill('https://example.com/e2e-analytics');
    await page.getByRole('button', { name: 'Create link' }).click();

    await page.getByRole('button', { name: 'Details' }).first().click();

    await expect(page.getByRole('heading', { name: 'Clicks over time' })).toBeVisible();
    // The chart bundle is lazily loaded; this proves the Suspense boundary resolves.
    await expect(page.getByText('Unique visitors')).toBeVisible();
  });
});

test.describe('accessibility basics', () => {
  test('is keyboard navigable and exposes a skip link', async ({ page }) => {
    /**
     * Tested on /register, not the landing page.
     *
     * The landing page autofocuses its URL input — deliberate, since that input
     * is the entire point of the page — so focus already sits mid-document and
     * the first Tab moves to the Shorten button. That is correct behaviour, not
     * a missing skip link, so the assertion belongs on a page without autofocus.
     */
    await page.goto('/register');

    // The first Tab must reveal the skip link — without it, a keyboard user
    // tabs through the whole nav on every page.
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  });

  test('labels every form field', async ({ page }) => {
    await page.goto('/register');

    // getByLabel only resolves when the label is correctly associated, so these
    // assertions fail if the htmlFor/id wiring breaks.
    await expect(page.getByLabel('Name')).toBeVisible();
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect(page.getByLabel('Password')).toBeVisible();
  });

  test('toggles dark mode and remembers the choice', async ({ page }) => {
    await page.goto('/');

    const toggle = page.getByRole('button', { name: /Switch to (dark|light) theme/ });
    await toggle.click();

    const wasDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));

    await page.reload();

    // Persisted and applied before first paint, so there is no flash of the
    // wrong theme on the next visit.
    const stillDark = await page.evaluate(() =>
      document.documentElement.classList.contains('dark'),
    );
    expect(stillDark).toBe(wasDark);
  });
});
