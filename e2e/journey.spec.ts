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

    // The page's one <h1> says what the product is.
    await expect(
      page.getByRole('heading', { level: 1, name: 'Short links with honest analytics.' }),
    ).toBeVisible();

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
    // Scoped to the list: the same code can also appear under "Most opened".
    const list = page.getByRole('region', { name: 'Your links' });
    await expect(list.getByRole('link', { name: /^\/e2e-/ })).toBeVisible();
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

    await page.getByRole('link', { name: 'Details' }).first().click();

    await expect(page.getByRole('heading', { name: 'Clicks over time' })).toBeVisible();
    // The chart bundle is lazily loaded; this proves the Suspense boundary resolves.
    await expect(page.getByText('Unique visitors')).toBeVisible();
  });
});

test.describe('link features in the browser', () => {
  test('renders the QR code', async ({ page }) => {
    await register(page, uniqueEmail());

    await page.getByLabel('Destination URL').fill('https://example.com/e2e-qr');
    await page.getByRole('button', { name: 'Create link' }).click();
    await page.getByRole('link', { name: 'Details' }).first().click();
    await page.getByRole('button', { name: 'QR code' }).click();

    /**
     * Asserts the image actually *decoded*, not just that an <img> exists.
     *
     * The QR endpoint needs the bearer token, which an `<img src>` cannot send.
     * The original markup rendered a perfectly visible broken-image icon — so a
     * visibility check would have passed against the very bug this guards.
     */
    const qr = page.getByRole('img', { name: /QR code for/ });
    await expect(qr).toBeVisible();
    await expect
      .poll(() => qr.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
  });

  test('sends a visitor to the unlock page for a protected link', async ({ page, browser }) => {
    await register(page, uniqueEmail());
    const alias = `e2e-lock-${String(Date.now()).slice(-6)}`;

    await page.getByLabel('Destination URL').fill('https://example.com/e2e-protected');
    await page.getByLabel('Custom alias').fill(alias);
    await page.getByText('More options').click();
    await page.getByLabel('Password', { exact: true }).fill('LinkSecret123');
    await page.getByRole('button', { name: 'Create link' }).click();
    // Exact: the confirmation note also links to the new short URL, and its
    // text ("localhost:4000/<alias>") contains this one as a substring.
    await expect(page.getByRole('link', { name: `/${alias}`, exact: true })).toBeVisible();

    // A fresh visitor in their own browser context: no session, no cookies,
    // opening the short link directly as someone it was shared with would.
    const visitor = await (await browser.newContext()).newPage();
    // The destination is external; answer it locally so the test needs no network.
    await visitor.route('https://example.com/**', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Arrived</title>' }),
    );
    await visitor.goto(`http://localhost:4000/${alias}`);

    await expect(visitor).toHaveURL(new RegExp(`/unlock/${alias}$`));
    await visitor.getByLabel('Password').fill('LinkSecret123');
    await visitor.getByRole('button', { name: 'Continue' }).click();
    await expect(visitor).toHaveURL('https://example.com/e2e-protected');
  });
});

test.describe('account settings', () => {
  test('deletes the account, after which the credentials stop working', async ({ page }) => {
    const email = uniqueEmail();
    await register(page, email);

    await page.goto('/settings');
    await page.getByLabel('Your password').fill('TestPassword123');
    await page.getByLabel('Type "DELETE" to confirm').fill('DELETE');
    await page.getByRole('button', { name: 'Delete my account' }).click();
    await expect(page).toHaveURL('/');

    await page.goto('/login');
    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill('TestPassword123');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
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
