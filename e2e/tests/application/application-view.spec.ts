import { Locator, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/test-base';
import { ApplicationsPage } from '../../pages/application/applications-list.page';
import { ApplicationPageSummary } from '../../pages/application/application.page';
import { ListTableComponent } from '../../components/list.component';
import { CFApiHelper } from '../../helpers/cf-api.helper';
import { TestApp } from '../../helpers/application-test.helper';
import { ApplicationPageRoutesTab } from '../../pages/application/tabs/routes.page';
import { RouteMapDialogPage } from '../../pages/application/route-map-dialog.page';
import { createCustomName } from '../../helpers/test-utils';

/**
 * Seed a bound user-provided service instance, run the assertion against its
 * card in the services list, and always clean up the binding and instance.
 */
async function withBoundService(
  page: Page,
  testApp: TestApp,
  cfApi: CFApiHelper,
  namePrefix: string,
  assertion: (card: Locator, serviceName: string) => Promise<void>,
): Promise<void> {
  const serviceName = createCustomName(namePrefix);
  const serviceGuid = await cfApi.createUserProvidedService(testApp.spaceGuid, serviceName);
  let bindingGuid: string | undefined;
  try {
    bindingGuid = await cfApi.bindService(testApp.app.guid, serviceGuid);

    const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
    await appSummary.navigateTo();
    await appSummary.goToServicesTab();

    // The services list defaults to card view; a just-created binding can lag
    // the polled list, so give the card a generous wait.
    const card = page.locator('app-services-tab app-signal-list [data-test="card"]')
      .filter({ hasText: serviceName }).first();
    await card.waitFor({ state: 'visible', timeout: 30000 });
    await assertion(card, serviceName);
  } finally {
    if (bindingGuid) {
      await cfApi.unbindService(bindingGuid).catch(() => {});
    }
    await cfApi.deleteServiceInstance(serviceGuid).catch(() => {});
  }
}

/**
 * Application View E2E Tests
 * Migrated from src/test-e2e/application/application-view-e2e.spec.ts
 *
 * Tests individual application view pages (summary, instances, routes, etc.)
 *
 * CF Helpers Integration:
 * - ✅ Uses withTestApp fixture for automatic app creation/cleanup
 * - ✅ ApplicationTestHelper for navigation
 * - ✅ ApplicationPageSummary page object for tab navigation
 */

test.describe('Application View', () => {

  test.describe('With Test Application', () => {
    // Uses withTestApp fixture for automatic app creation and cleanup

    test.describe('Breadcrumbs', () => {
      test('should show applications breadcrumb on fresh load', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        const breadcrumbs = await appSummary.breadcrumbs.getBreadcrumbsData();
        expect(breadcrumbs.length).toBeGreaterThanOrEqual(1);

        const appsBreadcrumb = breadcrumbs.find(bc => bc.label === 'Applications');
        expect(appsBreadcrumb).toBeDefined();
      });

      test('should show applications breadcrumb from app wall', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        // Navigate from app wall to app summary
        const appWall = new ApplicationsPage(page);
        await appWall.navigateTo();
        await appWall.waitForPage();

        // Navigate to app summary
        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Verify breadcrumb
        const breadcrumbs = await appSummary.breadcrumbs.getBreadcrumbsData();
        expect(breadcrumbs.length).toBeGreaterThanOrEqual(1);

        const appsBreadcrumb = breadcrumbs.find(bc => bc.label === 'Applications');
        expect(appsBreadcrumb).toBeDefined();
      });

      test('should show the CF-scoped trail (endpoint › Applications) from the per-CF applications wall', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        // The per-CF applications wall row link passes ?breadcrumbs=cf; deep-link
        // it to exercise the CF-scoped back-nav trail (endpoint > Applications).
        await page.goto(`/applications/${testApp.cfGuid}/${testApp.app.guid}/summary?breadcrumbs=cf`);
        await appSummary.waitForPage();

        // Poll timeout must exceed getBreadcrumbsData's internal 25s waitFor,
        // otherwise the first (blocking) predicate call outlives the poll deadline
        // and it can never retry.
        await expect.poll(
          async () => (await appSummary.breadcrumbs.getBreadcrumbsData()).length,
          { timeout: 30000 }
        ).toBe(2);
        const breadcrumbs = await appSummary.breadcrumbs.getBreadcrumbsData();

        // First crumb: the CF endpoint, linking back to its summary.
        expect(breadcrumbs[0].href).toContain(`/cloud-foundry/${testApp.cfGuid}/summary`);
        // Second crumb: the CF-scoped Applications wall, not the global /applications.
        expect(breadcrumbs[1].label).toBe('Applications');
        expect(breadcrumbs[1].href).toContain(`/cloud-foundry/${testApp.cfGuid}/applications`);
      });
    });

    test.describe('Tabs', () => {
      test('should walk through all tabs', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Walk through the always-present tabs. Instances is no longer a tab
        // (it's an accordion on Summary); Variables is hidden when the app has
        // no env vars (the test app has none), so neither is walked here.
        await appSummary.expandInstancesAccordion();
        await page.waitForTimeout(500);

        await appSummary.goToRoutesTab();
        await page.waitForTimeout(500);

        await appSummary.goToLogStreamTab();
        await page.waitForTimeout(500);

        await appSummary.goToServicesTab();
        await page.waitForTimeout(500);

        await appSummary.goToEventsTab();
        await page.waitForTimeout(500);

        // Return to summary tab
        await appSummary.goToSummaryTab();
        await page.waitForTimeout(500);
      });
    });

    test.describe('Summary Tab', () => {
      test('should display application name', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Verify app name is displayed
        const heading = page.locator('h1, h2, .app-name').filter({ hasText: testApp.app.name });
        await expect(heading).toBeVisible();
      });

      test('should show application status', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // App should show status (STOPPED for new apps)
        const statusIndicator = page.locator('.app-status, [class*="status"], mat-chip').first();
        await expect(statusIndicator).toBeVisible();
      });

      test('should display instance count', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Look for instance count display (typically shows X/Y instances)
        const instanceInfo = page.getByText(/instances?/i).first();
        const isVisible = await instanceInfo.isVisible().catch(() => false);

        // Instance count should be visible somewhere in the summary
        expect(isVisible).toBeTruthy();
      });

      test('should show memory allocation', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Look for memory info (MB, GB, etc.)
        const memoryInfo = page.getByText(/memory/i).first();
        const isVisible = await memoryInfo.isVisible().catch(() => false);

        // Memory allocation should be displayed
        expect(isVisible).toBeTruthy();
      });

      test('should display disk allocation', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Look for disk info
        const diskInfo = page.getByText(/disk/i).first();
        const isVisible = await diskInfo.isVisible().catch(() => false);

        // Disk allocation should be displayed (may be in summary cards)
        expect(isVisible).toBeTruthy();
      });

      test('should show buildpack information', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Look for buildpack info
        const buildpackInfo = page.getByText(/buildpack/i).first();
        const isVisible = await buildpackInfo.isVisible().catch(() => false);

        // Buildpack info should be displayed (shows "none" or actual buildpack)
        expect(isVisible).toBeTruthy();
      });

      test('should display stack information', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Look for stack info (cflinuxfs3, etc.)
        const stackInfo = page.getByText(/stack/i).first();
        const isVisible = await stackInfo.isVisible().catch(() => false);

        // Stack info should be displayed
        expect(isVisible).toBeTruthy();
      });

      test('should show CF space and org', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        // Look for space and org info
        const spaceInfo = page.locator('text=/space/i').first();
        const orgInfo = page.locator('text=/organization|org/i').first();

        const spaceVisible = await spaceInfo.isVisible().catch(() => false);
        const orgVisible = await orgInfo.isVisible().catch(() => false);

        // Either space or org info should be visible
        expect(spaceVisible || orgVisible).toBeTruthy();
      });
    });

    // The Instances view moved from a dedicated tab to a collapsible accordion
    // (app-instances-accordion) on the Summary tab. Per-running-instance detail
    // (live metrics, SSH, per-instance logs) needs an actually-running instance;
    // the API-created test app has no bits and stays STOPPED, so those are
    // skipped with a reason rather than asserted hollowly.
    test.describe('Instances (Summary accordion)', () => {
      test('should show instances accordion', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        const accordion = await appSummary.expandInstancesAccordion();
        await expect(accordion).toBeVisible();
      });

      test('should show instance state (running / desired)', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.waitForPage();

        const accordion = await appSummary.expandInstancesAccordion();
        // The header always shows the running/desired summary, e.g. "0 / 1 running".
        await expect(accordion.getByText(/\d+\s*\/\s*\d+\s*running/i)).toBeVisible();
      });

      test('should display instance metrics', async () => {
        test.skip(true, 'Live instance metrics require a running instance; the API-created test app has no bits and stays STOPPED.');
      });

      test('should allow SSH to instance (if enabled)', async () => {
        test.skip(true, 'SSH requires a running instance; the API-created test app has no bits and stays STOPPED.');
      });

      test('should show instance logs', async () => {
        test.skip(true, 'Per-instance logs require a running instance; app-level logs are covered by the Log Stream tab.');
      });
    });

    test.describe('Routes Tab', () => {
      test('should list all routes', async ({ withTestApp }) => {
        const { page, testApp, helper } = withTestApp;

        const host = `view-test-${Date.now()}`;
        const routeGuid = await helper.createAndMapRoute(testApp, host);
        expect(routeGuid).toBeTruthy();

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToRoutesTab();

        // Modern routes tab renders app-signal-list (not the legacy app-list/table);
        // assert the mapped route actually shows up as a row.
        const list = new ListTableComponent(page, page.locator('app-routes-tab app-signal-list'));
        const row = await list.findRowByCellContent(host);
        await expect(row).toBeVisible();
      });

      test('should allow adding new route', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToRoutesTab();

        // The Add Route entry point opens the create/map stepper.
        await expect(page.getByRole('button', { name: /add route/i })).toBeVisible({ timeout: 10000 });
      });

      test('should allow unmapping route', async ({ withTestApp }) => {
        const { page, testApp, helper } = withTestApp;

        const host = `unmap-view-${Date.now()}`;
        const routeGuid = await helper.createAndMapRoute(testApp, host);
        expect(routeGuid).toBeTruthy();

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToRoutesTab();

        // Unmap is a per-row action behind the signal-list row-actions kebab.
        const list = new ListTableComponent(page, page.locator('app-routes-tab app-signal-list'));
        const row = await list.findRowByCellContent(host);
        const menu = await list.openRowActionMenuByRow(row);
        await expect(menu.getItem('Unmap')).toBeVisible();
      });

      test('should allow mapping existing route', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // Seed an unmapped route in the space so the stepper has one to offer.
        const domains = await cfApi.getDomains(testApp.spaceGuid);
        expect(domains.length).toBeGreaterThan(0);
        const route = await cfApi.createRoute({
          domainGuid: domains[0].guid,
          spaceGuid: testApp.spaceGuid,
          host: `map-view-${Date.now()}`,
        });
        expect(route.guid).toBeTruthy();

        const routesTab = new ApplicationPageRoutesTab(page, testApp.cfGuid, testApp.app.guid);
        await routesTab.navigateTo();
        await routesTab.waitForPage();
        // Mapping an existing route lives inside the Add Route stepper's
        // available-routes list.
        await routesTab.clickMapRoute();

        const dialog = new RouteMapDialogPage(page);
        await dialog.waitForDialog();
        await expect(dialog.getRouteList()).toBeVisible({ timeout: 10000 });
        await dialog.clickCancel();

        await cfApi.deleteRoute(route.guid);
      });
    });

    test.describe('Log Stream Tab', () => {
      test('should display recent logs', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToLogStreamTab();
        await page.waitForTimeout(1000);

        // Look for log stream component or container
        const logStream = page.locator('app-log-stream, .log-stream, [class*="log"]').first();
        const isVisible = await logStream.isVisible().catch(() => false);

        // Log stream area should exist (may be empty for stopped app)
        expect(isVisible).toBeTruthy();
      });

      test('should auto-scroll with new logs', async () => {
        // The modern log viewer auto-scrolls by default (a "Scroll to Bottom"
        // escape button appears only once the user scrolls up through content).
        test.skip(true, 'Verifying auto-scroll needs flowing logs, which requires a running app; the API-created test app has no bits and stays STOPPED.');
      });

      test('should allow filtering by log level', async () => {
        test.skip(true, 'The modern log viewer (app-log-viewer) has no log-level filter UI; the legacy Material filter was not carried over.');
      });

      test('should support log download', async () => {
        test.skip(true, 'The modern log viewer (app-log-viewer) has no download control; the legacy download feature was not carried over.');
      });
    });

    test.describe('Services Tab', () => {
      test('should list bound services', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToServicesTab();
        await page.waitForTimeout(1500);

        // Look for services list
        const servicesList = page.locator('app-services-tab').first();
        await expect(servicesList).toBeVisible({ timeout: 10000 });
      });

      test('should allow binding new service', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToServicesTab();

        // Wait for the tab to actually render before hunting the button — a flat
        // sleep races the slow CF data path and flakes under 2-worker contention.
        await expect(page.locator('app-services-tab').first()).toBeVisible({ timeout: 15000 });

        // Look for bind service button (25s covers the 2-worker shared-CF ceiling).
        const bindButton = page.locator('button').filter({ hasText: /bind.*service|add.*service/i }).first();
        await expect(bindButton).toBeVisible({ timeout: 25000 });
      });

      test('should allow unbinding service', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // Seed a real binding: user-provided service instances need no broker.
        const serviceName = createCustomName('e2e-view-unbind');
        const serviceGuid = await cfApi.createUserProvidedService(testApp.spaceGuid, serviceName);
        let bindingGuid: string | undefined;
        try {
          bindingGuid = await cfApi.bindService(testApp.app.guid, serviceGuid);

          const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
          await appSummary.navigateTo();
          await appSummary.goToServicesTab();

          // The services list defaults to card view; each card carries the
          // same row-actions kebab as a table row. Unbind lives behind it.
          const card = page.locator('app-services-tab app-signal-list [data-test="card"]')
            .filter({ hasText: serviceName }).first();
          await card.waitFor({ state: 'visible', timeout: 30000 });
          const list = new ListTableComponent(page, page.locator('app-services-tab app-signal-list'));
          const menu = await list.openRowActionMenuByRow(card);
          await expect(menu.getItem('Unbind')).toBeVisible();
        } finally {
          if (bindingGuid) {
            await cfApi.unbindService(bindingGuid).catch(() => {});
          }
          await cfApi.deleteServiceInstance(serviceGuid).catch(() => {});
        }
      });

      test('should show service details', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // Seed a real binding so the list has a row to show details for.
        const serviceName = createCustomName('e2e-view-details');
        const serviceGuid = await cfApi.createUserProvidedService(testApp.spaceGuid, serviceName);
        let bindingGuid: string | undefined;
        try {
          bindingGuid = await cfApi.bindService(testApp.app.guid, serviceGuid);

          const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
          await appSummary.navigateTo();
          await appSummary.goToServicesTab();

          // The services card IS the details surface: it must show the bound
          // instance by name and its service type.
          const card = page.locator('app-services-tab app-signal-list [data-test="card"]')
            .filter({ hasText: serviceName }).first();
          await card.waitFor({ state: 'visible', timeout: 30000 });
          await expect(card.getByText('User Provided')).toBeVisible();
        } finally {
          if (bindingGuid) {
            await cfApi.unbindService(bindingGuid).catch(() => {});
          }
          await cfApi.deleteServiceInstance(serviceGuid).catch(() => {});
        }
      });
    });

    test.describe('Variables Tab', () => {
      test('should list environment variables', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // The tab is permission-gated, not env-var-gated — as admin it renders
        // even with no vars, but seed one so the list shows real content.
        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_VIEW_VAR: 'hello' });

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        // Modern variables tab renders app-signal-list (not the legacy app-list/mat-table).
        const list = new ListTableComponent(page, page.locator('app-variables-tab app-signal-list'));
        const row = await list.findRowByCellContent('E2E_VIEW_VAR');
        await expect(row).toBeVisible();
      });

      test('should allow adding variable', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        // Add Variable opens the shared editor dialog.
        await expect(page.getByRole('button', { name: /add variable/i })).toBeVisible({ timeout: 10000 });
      });

      test('should allow editing variable', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // Seed a variable so the list has a row with actions.
        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_EDIT_VAR: 'before' });

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        // Edit is a per-row action behind the signal-list row-actions kebab.
        const list = new ListTableComponent(page, page.locator('app-variables-tab app-signal-list'));
        const row = await list.findRowByCellContent('E2E_EDIT_VAR');
        const menu = await list.openRowActionMenuByRow(row);
        await expect(menu.getItem('Edit')).toBeVisible();
      });

      test('should allow deleting variable', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // Seed a variable so the list has a row with actions.
        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_DELETE_VAR: 'gone' });

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        // Delete is a per-row action behind the signal-list row-actions kebab.
        const list = new ListTableComponent(page, page.locator('app-variables-tab app-signal-list'));
        const row = await list.findRowByCellContent('E2E_DELETE_VAR');
        const menu = await list.openRowActionMenuByRow(row);
        await expect(menu.getItem('Delete')).toBeVisible();
      });

      test('should mask sensitive variable values until revealed', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        // Seed a secret-shaped variable (dummy value, not a real credential).
        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_SECRET_TOKEN: 'hunter2' });

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        const list = new ListTableComponent(page, page.locator('app-variables-tab app-signal-list'));
        const row = await list.findRowByCellContent('E2E_SECRET_TOKEN');

        // Masked by default: dots visible, value absent from the DOM text.
        await expect(row).toContainText('••••••••');
        await expect(row).not.toContainText('hunter2');

        // Explicit request reveals; toggling back re-masks.
        await row.getByRole('button', { name: 'Show' }).click();
        await expect(row).toContainText('hunter2');
        await row.getByRole('button', { name: 'Hide' }).click();
        await expect(row).not.toContainText('hunter2');
      });

      test('should copy a hidden value, and hide a shown one once it changed', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        const copied = () => page.evaluate(() => navigator.clipboard.readText());
        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_SECRET_TOKEN: 'hunter2', E2E_LONG_VAR: 'long value '.repeat(50) });

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        const tab = page.locator('app-variables-tab');
        const copy = page.getByRole('button', { name: 'Copy value for E2E_SECRET_TOKEN' });
        const row = tab.locator('tr[data-test="row"]').filter({ has: copy });
        await copy.click({ timeout: 30000 });
        await expect.poll(copied).toBe('hunter2');
        await expect(row).not.toContainText('hunter2');

        // A long value does not push the buttons out of view.
        await expect(tab.getByRole('button', { name: 'Copy value for E2E_LONG_VAR' })).toBeInViewport({ ratio: 1 });

        // The block's button copies what the block shows, before and after Show secrets.
        await tab.getByRole('button', { name: 'Copy all variables, secrets hidden' }).click();
        await expect.poll(copied).toContain('E2E_SECRET_TOKEN=');
        expect(await copied()).not.toContain('hunter2');
        await tab.getByRole('button', { name: 'Show secrets' }).click();
        await tab.getByRole('button', { name: 'Copy all variables, secrets included' }).click();
        await expect.poll(copied).toContain('hunter2');
        await tab.getByRole('button', { name: 'Hide secrets' }).click();
        await tab.getByRole('button', { name: 'Copy all variables, secrets hidden' }).click();
        await expect.poll(copied).not.toContain('hunter2');

        await row.getByRole('button', { name: 'Show' }).click();
        await expect(row).toContainText('hunter2');
        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_SECRET_TOKEN: 'hunter3' });
        await tab.getByRole('button', { name: 'Refresh' }).click();
        await expect(row).not.toContainText('hunter2');
        await expect(row).not.toContainText('hunter3');
        await expect(row).toContainText('••••••••');
      });

      test('should mask secrets in the All Variables block until Show secrets', async ({ withTestApp }) => {
        const { page, testApp, cfApi } = withTestApp;

        await cfApi.updateAppEnvironment(testApp.app.guid, { E2E_SECRET_TOKEN: 'hunter2' });

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToVariablesTab();

        const card = page.locator('.card', { hasText: 'All Variables' });
        await expect(card).toContainText('E2E_SECRET_TOKEN');
        await expect(card).not.toContainText('hunter2');

        await card.getByRole('button', { name: 'Show secrets' }).click();
        await expect(card).toContainText('hunter2');
        await card.getByRole('button', { name: 'Hide secrets' }).click();
        await expect(card).not.toContainText('hunter2');
      });
    });

    test.describe('Events Tab', () => {
      test('should display application events', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToEventsTab();

        const eventsList = page.locator('app-events-tab app-cloud-foundry-events-list');
        await expect(eventsList).toBeVisible({ timeout: 10000 });
        // A freshly-created app already has audit events (create, map-route, ...).
        await expect(eventsList.locator('tbody tr[data-test="row"]').first()).toBeVisible({ timeout: 15000 });
      });

      test('should show event timestamps', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToEventsTab();

        // The Time column renders a relative/absolute timestamp per event row.
        const eventsList = page.locator('app-events-tab app-cloud-foundry-events-list');
        await expect(eventsList).toContainText(/\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}|ago/i, { timeout: 15000 });
      });

      test('should display event types', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToEventsTab();

        // Event type links render as audit.app.* (create, map-route, process.create).
        await expect(
          page.locator('app-events-tab').getByText(/audit\.app\./i).first()
        ).toBeVisible({ timeout: 15000 });
      });

      test('should support event filtering', async ({ withTestApp }) => {
        const { page, testApp } = withTestApp;

        const appSummary = new ApplicationPageSummary(page, testApp.cfGuid, testApp.app.guid);
        await appSummary.navigateTo();
        await appSummary.goToEventsTab();

        // The events signal-list exposes a name filter input.
        await expect(page.locator('app-events-tab [data-test="name-filter"]')).toBeVisible({ timeout: 10000 });
      });
    });

    // Cleanup handled automatically by withTestApp fixture
  });
});
