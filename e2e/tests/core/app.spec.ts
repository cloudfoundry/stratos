import { test, expect } from '../../fixtures/test-base';
import { LoginPage } from '../../pages/login.page';

/**
 * Application Entry Point Tests
 * Migrated from src/test-e2e/app.e2e-spec.ts
 *
 * Basic application availability test
 */
test.describe('App', () => {
  test('should reach log in page', async ({ unauthenticatedPage }) => {
    // Navigate to root — unauthenticated users should be redirected to login
    await unauthenticatedPage.goto('/');

    const loginPage = new LoginPage(unauthenticatedPage);
    expect(await loginPage.isLoginPage()).toBeTruthy();
  });

  // Pop-up messages are copied into the CDK live announcer for screen
  // readers. The announcer service does not load the rule that hides it,
  // so the app's global styles must, or the copy shows below the page.
  test('hides text meant only for screen readers', async ({ unauthenticatedPage }) => {
    await unauthenticatedPage.goto('/');

    const hidden = await unauthenticatedPage.evaluate(() => {
      const el = document.createElement('div');
      el.className = 'cdk-visually-hidden';
      el.textContent = 'screen reader only';
      document.body.appendChild(el);
      const { position, width, height } = getComputedStyle(el);
      el.remove();
      return { position, width, height };
    });
    expect(hidden).toEqual({ position: 'absolute', width: '1px', height: '1px' });
  });
});
