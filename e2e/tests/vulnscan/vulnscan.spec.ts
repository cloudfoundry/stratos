import { readFileSync } from 'node:fs';

import { test, expect } from '../../fixtures/test-base';
import { ConsoleUserType, RequestHelper } from '../../helpers/request.helper';
import { ApplicationPageSummary } from '../../pages/application/application.page';
import { SideNavigation, SideNavMenuItem } from '../../pages/side-nav.page';

/**
 * Vulnerability pages.
 *
 * The first test needs no scanner and runs everywhere. The second one
 * registers a scanner, so it needs
 *   E2E_VULNSCAN_URL      the scanner's https URL (skipped when unset)
 *   E2E_VULNSCAN_CA_FILE  optional path to the PEM CA that signed it
 * and it unregisters the scanner again, pass or fail. Both run in one
 * browser only: the endpoints are shared, so the first test of one browser
 * would see the scanner that the second test of another registers.
 */
const SCANNER_NAME = 'e2e-vulnscan';
const SCANNER_URL = process.env.E2E_VULNSCAN_URL;
const SCANNER_CA_FILE = process.env.E2E_VULNSCAN_CA_FILE;

interface ListedEndpoint {
  guid: string;
  name: string;
  cnsi_type: string;
}

async function adminSession(baseURL: string): Promise<RequestHelper> {
  const request = new RequestHelper(baseURL);
  await request.init();
  await request.createSession(ConsoleUserType.admin);
  return request;
}

async function scanners(request: RequestHelper): Promise<ListedEndpoint[]> {
  const endpoints: ListedEndpoint[] = (await request.get('/api/v1/endpoints')) || [];
  return endpoints.filter(e => e.cnsi_type === 'vulnscan');
}

test.describe('Vulnerabilities', () => {
  // The second test registers a scanner, which the first test must not see:
  // run this file's tests in order on one worker.
  test.describe.configure({ mode: 'default' });
  test.skip(({ browserName }) => browserName !== 'chromium', 'runs in one browser: the registered endpoints are shared');

  test('no scanner: no Vulnerabilities menu entry and no app tab', async ({ connectedEndpointsAdminPage }) => {
    const { page, cfGuid } = connectedEndpointsAdminPage;
    const sideNav = new SideNavigation(page);

    // A scanner left registered would make this test lie either way.
    const listed = await page.request.get('/api/v1/endpoints');
    const registered = ((await listed.json()) as ListedEndpoint[]).filter(e => e.cnsi_type === 'vulnscan');
    expect(registered, 'a vulnerability scanner is already registered here').toEqual([]);

    // The menu has finished building once the always-present entries show.
    await expect(sideNav.getMenuItem(SideNavMenuItem.Applications)).toBeVisible();
    await expect(sideNav.getMenuItem(SideNavMenuItem.Marketplace)).toBeVisible();
    await expect(sideNav.getMenuItem(SideNavMenuItem.Vulnerabilities)).toHaveCount(0);

    // Opening the page's address anyway shows no scanner, not a broken page.
    await page.goto('/vulnscan');
    await expect(page.getByRole('heading', { name: 'Vulnerabilities' })).toBeVisible();
    await expect(page.locator('[data-test="no-scanner"]')).toBeVisible();

    // No app tab on an app, when this Cloud Foundry has an app to open.
    const apps = await page.request.get('/pp/v1/proxy/v3/apps?per_page=1', {
      headers: { 'x-cap-cnsi-list': cfGuid, 'x-cap-passthrough': 'true' },
    });
    expect(apps.ok()).toBeTruthy();
    const app = ((await apps.json()) as { resources?: { guid: string }[] }).resources?.[0];
    if (app) {
      const summary = new ApplicationPageSummary(page, cfGuid, app.guid);
      await summary.navigateTo();
      await summary.waitForPage();
      await expect(page.locator('app-page-side-nav [data-test="page-tab-Services"]')).toBeVisible();
      await expect(page.locator('app-page-side-nav [data-test="page-tab-Vulnerabilities"]')).toHaveCount(0);
      await expect(page.locator('app-vulnscan-app-card')).toHaveCount(0);
    }
  });

  test.describe('with a scanner', () => {
    test.skip(!SCANNER_URL, 'E2E_VULNSCAN_URL is not set');

    let request: RequestHelper | undefined;
    // The guid of the endpoint this run registered; nothing else is ever deleted.
    let ownGuid: string | undefined;

    test.afterEach(async () => {
      const admin = request;
      const guid = ownGuid;
      request = undefined;
      ownGuid = undefined;
      try {
        // The test signs in before it registers: with a guid there is a session.
        if (guid) {
          await admin!.delete(`/api/v1/endpoints/${guid}`);
        }
      } finally {
        await admin?.dispose();
      }
    });

    test('register the scanner, open Vulnerabilities, see the Cloud Foundry\'s summary, unregister',
      async ({ connectedEndpointsAdminPage, baseURL }) => {
        const { page } = connectedEndpointsAdminPage;
        const sideNav = new SideNavigation(page);
        request = await adminSession(baseURL!);
        const form: Record<string, string> = {
          cnsi_name: SCANNER_NAME,
          api_endpoint: SCANNER_URL!,
          skip_ssl_validation: 'false',
        };
        if (SCANNER_CA_FILE) {
          form['ca_cert'] = readFileSync(SCANNER_CA_FILE, 'utf8');
        }
        // Another scanner may belong to someone else: leave it alone.
        const existing = await scanners(request);
        test.skip(existing.length > 0, 'a vulnerability scanner is already registered here; not registering a second one');

        const created = await request.postForm('/api/v1/endpoints?endpoint_type=vulnscan', form);
        ownGuid = created?.guid;
        expect(ownGuid, 'the registration answered no guid').toBeTruthy();

        // The menu is built at load, so load afresh.
        await page.goto('/');
        const entry = sideNav.getMenuItem(SideNavMenuItem.Vulnerabilities);
        await expect(entry).toBeVisible();
        await entry.click();
        await expect(page).toHaveURL(/\/vulnscan/);
        await expect(page.getByRole('heading', { name: 'Vulnerabilities' })).toBeVisible();

        await expect(page.locator('[data-test="no-scanner"]')).toHaveCount(0);
        const total = page.locator('[data-test="affected-total"]');
        await expect(total).toBeVisible({ timeout: 60000 });
        await expect(total).toContainText(/\d+ droplets? affected, in \d+ apps?/);

        // The filters start at every severity and the running droplets.
        const allSeverities = page.locator('[data-test="severity-all"]');
        // The number of droplets follows the name of each group.
        const running = page.getByRole('checkbox', { name: /^Running/ });
        const deployable = page.getByRole('checkbox', { name: /^Deployable, not running/ });
        const allDroplets = page.locator('[data-test="droplets-all"]');
        await expect(allSeverities).toBeChecked();
        await expect(running).toBeChecked();
        await expect(deployable).not.toBeChecked();

        // No severity: nothing is asked or shown, and the page says why.
        await allSeverities.uncheck();
        await expect(page).toHaveURL(/[?&]severity=none/);
        await expect(page.getByText('Choose at least one severity')).toBeVisible();
        await expect(total).toHaveCount(0);
        // Each Cloud Foundry has its own export buttons when there are several.
        await expect(page.locator('[data-test="export-csv"]').first()).toHaveAttribute('aria-disabled', 'true');
        await expect(page.locator('[data-test="export-why"]')).toHaveText('Nothing to export with these filters');
        await page.getByRole('checkbox', { name: 'CRITICAL', exact: true }).check();
        await expect(page).toHaveURL(/[?&]severity=CRITICAL/);
        await expect(allSeverities).toHaveJSProperty('indeterminate', true);
        await allSeverities.check();
        await expect(page).not.toHaveURL(/[?&]severity=/);
        await expect(total).toContainText(/\d+ droplets? affected, in \d+ apps?/, { timeout: 60000 });

        // Two of the three groups of droplets.
        await deployable.check();
        await expect(page).toHaveURL(/[?&]droplets=deployable/);
        await expect(running).toBeChecked();
        await expect(allDroplets).toHaveJSProperty('indeterminate', true);
        await expect(total).toContainText(/\d+ droplets? affected, in \d+ apps?/, { timeout: 60000 });

        // No group: that outlasts a change of another filter, and focus stays
        // on the box that changed it.
        await page.locator('[data-test="droplets-clear"]').click();
        await expect(page).toHaveURL(/[?&]droplets=none/);
        await expect(page.getByText('Choose at least one group of droplets')).toBeVisible();
        await expect(total).toHaveCount(0);
        const low = page.getByRole('checkbox', { name: 'LOW', exact: true });
        await low.press('Space');
        await expect(page).toHaveURL(/[?&]severity=/);
        await expect(low).not.toBeChecked();
        await expect(low).toBeFocused();
        await expect(running).not.toBeChecked();
        await expect(deployable).not.toBeChecked();

        // The menu entry shows the page as its URL says.
        await entry.click();
        await expect(page).toHaveURL(/\/vulnscan$/);
        await expect(running).toBeChecked();
        await expect(deployable).not.toBeChecked();
        await expect(total).toContainText(/\d+ droplets? affected, in \d+ apps?/, { timeout: 60000 });

        // A field shows its values, all checked; unchecking one leaves it out.
        await page.getByRole('button', { name: /^Cloud Foundry All/ }).click();
        const allFoundations = page.getByRole('checkbox', { name: 'All Cloud Foundries', exact: true });
        await expect(allFoundations).toBeChecked();
        await allFoundations.uncheck();
        await expect(page).toHaveURL(/[?&]cf=none/);
        await expect(total).toHaveCount(0);
        await page.locator('[data-test="reset-filters"]').click();
        await expect(page).toHaveURL(/\/vulnscan$/);
        await expect(total).toBeVisible({ timeout: 60000 });

        // Unregister: the entry goes with the endpoint.
        await request.delete(`/api/v1/endpoints/${ownGuid}`);
        ownGuid = undefined;
        await page.goto('/');
        await expect(sideNav.getMenuItem(SideNavMenuItem.Applications)).toBeVisible();
        await expect(entry).toHaveCount(0);
      });
  });
});
