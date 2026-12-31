import { readFileSync } from 'node:fs';

import { Browser, Download, Locator, Page } from '@playwright/test';

import { test, expect } from '../../fixtures/test-base';
import { ADMIN_STATE, CfRole } from '../../auth.constants';
import { browserLogin, detectAuthType } from '../../helpers/auth.helper';
import { EndpointManagementHelper } from '../../helpers/endpoint-management.helper';
import { RequestHelper } from '../../helpers/request.helper';
import { SecretsHelper } from '../../helpers/secrets-helpers';
import { ApplicationPageSummary } from '../../pages/application/application.page';
import { SideNavigation, SideNavMenuItem } from '../../pages/side-nav.page';

/**
 * Vulnerability pages.
 *
 * The first test needs no scanner and runs everywhere. The others each
 * register a scanner, so they need
 *   E2E_VULNSCAN_URL      the scanner's https URL (skipped when unset)
 *   E2E_VULNSCAN_CA_FILE  optional path to the PEM CA that signed it
 * and they unregister it again, pass or fail. That scanner must have found
 * vulnerabilities in apps of the Cloud Foundry, some of them in apps that
 * the profile's non-admin user cannot see. It must be v0.1.0-alpha.5
 * or later, which counts the apps of a vulnerability; the test of the programs
 * is skipped when it could read them all. The test of an org auditor needs
 * their user in the profile and a console that signs in with the UAA, as in
 * auth.roles.setup.ts. All run in one browser only: the
 * endpoints are shared, so the first test of one browser would see the
 * scanner that a test of another registers.
 */
const SCANNER_NAME = 'e2e-vulnscan';
const SCANNER_URL = process.env.E2E_VULNSCAN_URL;
const SCANNER_CA_FILE = process.env.E2E_VULNSCAN_CA_FILE;

interface ListedEndpoint {
  guid: string;
  name: string;
  cnsi_type: string;
}

/** The session that the setup saved: the console limits how often one address signs in. */
async function adminSession(baseURL: string): Promise<RequestHelper> {
  const request = new RequestHelper(baseURL);
  await request.initFromStorageState(ADMIN_STATE);
  return request;
}

async function scanners(request: RequestHelper): Promise<ListedEndpoint[]> {
  const endpoints: ListedEndpoint[] = (await request.get('/api/v1/endpoints')) || [];
  return endpoints.filter(e => e.cnsi_type === 'vulnscan');
}

const AFFECTED = /\d+ droplets? affected, in \d+ (of \d+ )?apps?/;
const ALL_DROPLETS = 'droplets=running&droplets=deployable&droplets=failed';

/** Opens the page with these filters and waits for its totals. */
async function openVulnerabilities(page: Page, query = ''): Promise<void> {
  await page.goto(`/vulnscan${query && `?${query}`}`);
  await expect(page.locator('[data-test="affected-total"]')).toContainText(AFFECTED, { timeout: 60000 });
}

/** The numbers of one column of a list, from the top. */
async function numbers(list: Locator, header: string): Promise<number[]> {
  const headers = await list.locator('thead th').allInnerTexts();
  const at = headers.findIndex(text => text.trim().startsWith(header));
  expect(at, `no column ${header}`).toBeGreaterThanOrEqual(0);
  const cells = await list.locator('[data-test="row"]').locator(`td:nth-child(${at + 1})`).allInnerTexts();
  return cells.map(Number);
}

/** The ID in a row of vulnerabilities. The text of its cell has that of the copy button too. */
async function vulnId(row: Locator): Promise<string> {
  const label = await row.locator('[data-test="copy-value"]').getByRole('button').getAttribute('aria-label');
  expect(label).toMatch(/^Copy \S+-\S+$/);
  return label!.replace('Copy ', '');
}

/** Clicks an export button, and gives the file that the browser saves. */
async function exported(page: Page, button: Locator): Promise<{ name: string; text: string }> {
  const saved: Promise<Download> = page.waitForEvent('download', { timeout: 60000 });
  await button.click();
  const file = await saved;
  return { name: file.suggestedFilename(), text: readFileSync(await file.path(), 'utf8') };
}

/** The credentials of a role's Cloud Foundry user, when the profile has them. */
function roleUser(role: CfRole): { username: string; password: string } | undefined {
  try {
    return SecretsHelper.roleCreds(SecretsHelper.load().cloudFoundry[0].name, role);
  } catch {
    return undefined;
  }
}

/** A page of its own for that user, connected to the Cloud Foundry as in auth.roles.setup.ts. */
async function pageOf(browser: Browser, baseURL: string, user: { username: string; password: string }): Promise<Page> {
  const request = new RequestHelper(baseURL);
  await request.init();
  try {
    await request.createSessionWithCredentials(user.username, user.password);
    await new EndpointManagementHelper(baseURL).connectAllEndpointsWithCredentials(request, user);
  } finally {
    await request.dispose();
  }
  const context = await browser.newContext({ baseURL, ignoreHTTPSErrors: true, storageState: undefined });
  const page = await context.newPage();
  await browserLogin(page, user.username, user.password, 'local');
  return page;
}

/** The apps with findings in any droplet, by the export of what this page's user may see. */
async function appsWithFindings(page: Page): Promise<Set<string>> {
  await openVulnerabilities(page, ALL_DROPLETS);
  const { text } = await exported(page, page.locator('[data-test="export-ndjson"]').first());
  const lines = text.trim().split('\n').map(line => JSON.parse(line) as { app_guid?: string; complete?: boolean });
  expect(lines.pop(), 'the export broke off').toMatchObject({ complete: true });
  return new Set(lines.map(line => line.app_guid!));
}

/** The apps that Cloud Foundry itself shows this page's user. */
async function appsInCloudFoundry(page: Page, cfGuid: string): Promise<Set<string>> {
  const guids = new Set<string>();
  for (let at = 1, pages = 1; at <= pages; at++) {
    const answer = await page.request.get(`/pp/v1/proxy/v3/apps?per_page=5000&page=${at}`, {
      headers: { 'x-cap-cnsi-list': cfGuid, 'x-cap-passthrough': 'true' },
    });
    expect(answer.ok()).toBeTruthy();
    const body = (await answer.json()) as { resources: { guid: string }[]; pagination: { total_pages: number } };
    body.resources.forEach(app => guids.add(app.guid));
    pages = body.pagination.total_pages;
  }
  return guids;
}

test.describe('Vulnerabilities', () => {
  // The other tests register a scanner, which the first test must not see:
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

    test.beforeEach(async ({ baseURL }) => {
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
    });

    test.afterEach(async () => {
      const admin = request;
      const guid = ownGuid;
      request = undefined;
      ownGuid = undefined;
      try {
        // It has a session before it registers a scanner.
        if (guid) {
          await admin!.delete(`/api/v1/endpoints/${guid}`);
        }
      } finally {
        await admin?.dispose();
      }
    });

    test('open Vulnerabilities, see the Cloud Foundry\'s summary, filter it, unregister the scanner',
      async ({ connectedEndpointsAdminPage }) => {
        const { page } = connectedEndpointsAdminPage;
        const sideNav = new SideNavigation(page);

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
        await expect(total).toContainText(AFFECTED);
        // A dash in place of the number: the scanner did not say.
        await expect(page.locator('[data-test="unread-runtimes"]')).toHaveText(/^Running droplets with an unreadable program: \d+ /);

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
        await expect(total).toContainText(AFFECTED, { timeout: 60000 });

        // Two of the three groups of droplets.
        await deployable.check();
        await expect(page).toHaveURL(/[?&]droplets=deployable/);
        await expect(running).toBeChecked();
        await expect(allDroplets).toHaveJSProperty('indeterminate', true);
        await expect(total).toContainText(AFFECTED, { timeout: 60000 });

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
        await expect(total).toContainText(AFFECTED, { timeout: 60000 });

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
        await request!.delete(`/api/v1/endpoints/${ownGuid}`);
        ownGuid = undefined;
        await page.goto('/');
        await expect(sideNav.getMenuItem(SideNavMenuItem.Applications)).toBeVisible();
        await expect(entry).toHaveCount(0);
      });

    test('each view lists rows, and sorts them by a column', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);

      for (const [view, column] of [['app', 'Fixed in'], ['package', 'Installed'], ['buildpack', 'Stack'], ['cve', 'Fix']]) {
        await page.locator(`[data-test="view-${view}"]`).click();
        const list = page.locator(`app-vulnscan-by-${view}-view`);
        await expect(list.locator('[data-test="row"]').first()).toBeVisible({ timeout: 60000 });
        await expect(list.getByRole('columnheader', { name: column })).toBeVisible();
        await expect(list.locator('[data-test="page-range"]')).toHaveText(/^1 – \d+ of [1-9]\d*$/);
        await expect(list.locator('[data-test="errors"]')).toHaveCount(0);
      }

      // The view by CVE is the last one opened. It starts with two sorts, and Single leaves one.
      await expect(page).toHaveURL(/[?&]view=cve/);
      const cves = page.locator('app-vulnscan-by-cve-view');
      await cves.getByRole('button', { name: 'Single', exact: true }).click();
      const droplets = cves.getByRole('columnheader', { name: 'Droplets' });
      for (const [direction, sign] of [['ascending', 1], ['descending', -1]] as const) {
        await droplets.getByRole('button').click();
        await expect(droplets).toHaveAttribute('aria-sort', direction);
        const shown = await numbers(cves, 'Droplets');
        expect(shown.length).toBeGreaterThan(0);
        expect(shown).toEqual([...shown].sort((a, b) => sign * (a - b)));
      }
    });

    test('Statistics counts the findings, and links to an app', async ({ connectedEndpointsAdminPage }) => {
      const { page, cfGuid } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);
      await page.locator('[data-test="show-statistics"]').click();
      await expect(page).toHaveURL(/[?&]show=statistics/);

      // This card has the scanner's own counts per app.
      const card = page.locator('[data-test="card"][data-card="top-apps"]');
      const app = card.getByRole('link').first();
      await expect(app).toBeVisible({ timeout: 60000 });
      await expect(card.getByRole('listitem').first()).toContainText(/\d+ critical/);
      await expect(page.locator('[data-test="card"]').getByText('Counting…')).toHaveCount(0, { timeout: 60000 });

      const name = await app.locator('.underline').innerText();
      await app.click();
      await expect(page).toHaveURL(new RegExp(`/applications/${cfGuid}/[0-9a-f-]{36}/summary`));
      await expect(page.locator('app-show-page-header')).toContainText(name);
    });

    test('the page of the orgs opens the vulnerabilities of an org, and the orgs of a vulnerability', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);
      await page.locator('[data-test="switch-orgs"]').click();
      await expect(page).toHaveURL(/\/vulnscan\/orgs$/);
      await expect(page.locator('[data-test="orgs-line"]')).toContainText(/\d+ of \d+\sorgs? affected: \d+ of \d+\sapps?/, { timeout: 60000 });
      await expect(page.locator('[data-test="vulns-line"]')).toContainText(/^[1-9]\d* vulnerabilit(y|ies), \d+ with a fix: /);
      await expect(page.locator('[data-test="age"]').first()).toContainText(/apps as of .*; scan results from .* to /i);

      // The worst org is first: it has vulnerabilities.
      const list = page.locator('app-signal-list');
      const [most] = await numbers(list, 'Vulnerabilities');
      expect(most).toBeGreaterThan(0);
      const org = list.locator('[data-test="row"]').first().locator('[data-test="cell-open"]');
      const name = await org.innerText();
      await org.click();
      await expect(page).toHaveURL(/[?&]org=.*view=cve/);
      await expect(page.getByRole('button', { name: 'By CVE', exact: true })).toBeFocused();
      await expect(list.locator('[data-test="page-range"]')).toHaveText(new RegExp(` of ${most}$`));

      // Its first vulnerability leads to the orgs that have it, this one among them.
      const vuln = list.locator('[data-test="row"]').first();
      const id = await vulnId(vuln);
      // Its apps: their names, or how many.
      await expect(list.locator('thead th[data-key="apps"]')).toBeVisible();
      await expect(vuln.locator('td').nth(4)).toContainText(/\S/);
      await expect(vuln.locator('td').nth(4)).not.toContainText('not known');
      // It names up to three of them: "a, b, c +2 more".
      const named = /^(.+?)(?: \+(\d+) more)?$/.exec(await vuln.locator('[data-test="cell-open"]').innerText())!;
      const orgs = named[1].split(', ').length + Number(named[2] ?? 0);
      await vuln.locator('[data-test="cell-open"]').click();
      await expect(page.locator('[data-test="orgs-shown"]')).toHaveText(`Only the orgs with ${id}`);
      await expect(list.locator('[data-test="page-range"]')).toHaveText(new RegExp(` of ${orgs}$`));
      await expect(list.getByRole('button', { name, exact: true })).toBeVisible();

      // From there to every org, then to those with a vulnerability.
      const shown = page.locator('[data-test="orgs-shown"]');
      const every = page.locator('[data-test="every-org"]');
      const range = async () => Number(/ of (\d+)$/.exec(await list.locator('[data-test="page-range"]').innerText())![1]);
      await every.click();
      await expect(shown).toHaveText(/^All orgs, with the \d+ that ha(s|ve) no vulnerability of these severities$/);
      const without = Number(/\d+/.exec(await shown.innerText())![0]);
      const total = await range();
      await expect(every).toHaveText('Hide those orgs');
      await every.click();
      await expect(shown).toHaveText(new RegExp(`^${without}\\sorgs? ha(s|ve) no vulnerability of these severities$`));
      await expect(every).toHaveText('Show all orgs');
      await expect(every).toBeFocused();
      await expect.poll(range).toBe(total - without);

      // Severity stays by the list when the filters and the totals are hidden.
      await page.locator('[data-test="fold-filters"]').click();
      await page.locator('[data-test="fold-totals"]').click();
      await expect(page.locator('[data-test="orgs-line"]')).toHaveCount(0);
      await expect(page.locator('[data-test="severity-all"]')).toBeVisible();
      await page.locator('[data-test="fold-totals"]').click();
      await expect(page.locator('[data-test="orgs-line"]')).toBeVisible();
      await page.locator('[data-test="fold-filters"]').click();

      await page.locator('[data-test="show-statistics"]').click();
      await expect(page).toHaveURL(/[?&]show=statistics/);
      // The cards count what the totals do.
      const [vulns, fixable] = (await page.locator('[data-test="vulns-line"]').innerText()).match(/\d+/g)!.map(Number);
      await expect(page.locator('[data-card="fix"]').getByRole('listitem')).toHaveText([new RegExp(`Fix available\\s*${fixable}$`), new RegExp(`No fix known\\s*${vulns - fixable}$`)]);
      await expect(page.locator('[data-card="top-orgs"]').getByRole('listitem').first()).toContainText(/\d+ critical/);
      await expect(page.locator('[data-card="top-vulns"]').getByRole('listitem').first()).toContainText(/^\s*\S+-\d/);
      await expect(page.locator('[data-card="apps-now"]').getByRole('listitem').filter({ hasText: 'Running' })).toBeVisible();
    });

    test('the programs that could not be read are listed, each with a link to its app', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);
      const count = page.locator('[data-test="unread-runtimes"]');
      await expect(count).toHaveText(/: \d+ /);
      const droplets = Number(/: (\d+) /.exec(await count.innerText())![1]);
      test.skip(droplets === 0, 'the scanner could read every program');
      await page.locator('[data-test="show-programs"]').click();
      await expect(page).toHaveURL(/\/vulnscan\/unread$/);
      await expect(page.getByRole('heading', { name: 'Programs that could not be read' })).toBeVisible();
      const rows = page.locator('app-signal-list [data-test="row"]');
      await expect(rows.first()).toBeVisible({ timeout: 60000 });
      expect(await rows.count()).toBeGreaterThanOrEqual(Math.min(droplets, 25));
      await expect(page.locator('[data-test="coverage-alert"]')).toHaveCount(0);
      const app = rows.first().locator('a').first();
      const name = await app.innerText();
      await app.click();
      await expect(page).toHaveURL(/\/applications\/[^/]+\/[0-9a-f-]{36}/);
      await expect(page.locator('app-show-page-header')).toContainText(name);
    });

    test('a vulnerability is looked up by its ID, with the droplets that By CVE counts', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await openVulnerabilities(page, 'view=cve');
      const cves = page.locator('app-vulnscan-by-cve-view');
      await expect(cves.locator('[data-test="row"]').first()).toBeVisible({ timeout: 60000 });
      const [droplets] = await numbers(cves, 'Droplets');
      const id = (await cves.locator('[data-test="row"]').first().innerText()).match(/\b(CVE-\d{4}-\d{4,}|GHSA(-[a-z0-9]{4}){3}|GO-\d{4}-\d{4,})\b/)?.[0];
      expect(id, 'the first row has no ID').toBeTruthy();

      await page.getByRole('link', { name: 'Look up a CVE' }).click();
      const field = page.getByRole('combobox', { name: 'Vulnerability IDs' });
      const lookUp = page.locator('[data-test="look-up"]');
      const answer = page.locator('[data-test="answer"]');
      await field.fill('no such thing');
      await field.press('Enter');
      await expect(page.locator('#vulnscan-vuln-error')).toBeVisible();
      await expect(field).toBeFocused();

      // It is in the list, or can be added while that is still read: Enter chooses it in either case.
      await field.fill(id!.toLowerCase());
      await field.press('Enter');
      const remove = page.getByRole('button', { name: `Remove ${id}` });
      await expect(remove).toBeVisible();
      await lookUp.click();
      await expect(page).toHaveURL(new RegExp(`/vulnscan/cve\\?id=${id}$`));
      await expect(answer).toHaveText(new RegExp(`^${id}: ${droplets}\\sdroplets? affected, in \\d+ of \\d+\\sapps?`), { timeout: 60000 });
      await expect(page.locator('[data-test="row"]').first()).toContainText(id!);

      // An ID that no scanner has: never a number, and the page says which of the two it is.
      await remove.click();
      await expect(page).toHaveURL(/\/vulnscan\/cve$/);
      await expect(field).toBeFocused();
      await field.fill('CVE-1999-0001');
      await field.press('Enter');
      await expect(page.getByRole('button', { name: 'Remove CVE-1999-0001' })).toBeVisible();
      await lookUp.click();
      await expect(answer).toHaveText(/^(No app you can see is affected by CVE-1999-0001|CVE-1999-0001 was not found in what could be checked)$/, { timeout: 60000 });
      await expect(page.locator('[data-test="row"]')).toHaveCount(0);
    });

    test('vulnerabilities are chosen from the list by keyboard, and each is answered over one list of findings', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await page.goto('/vulnscan/cve');
      const field = page.getByRole('combobox', { name: 'Vulnerability IDs' });
      await field.focus({ timeout: 60000 });
      await field.press('ArrowDown');
      const options = page.getByRole('listbox', { name: 'Vulnerabilities' }).locator('[data-test="option"]');
      await expect(options.nth(1), 'the scanner has fewer than two vulnerabilities').toBeVisible({ timeout: 60000 });
      const chosen = options.and(page.locator('[aria-selected="true"]'));
      await field.press('Enter');
      await expect(chosen).toHaveCount(1);
      await field.press('ArrowDown');
      await field.press('Enter');
      await expect(chosen).toHaveCount(2);

      // Not every scanner gives titles, and not every vulnerability has one.
      const titles = await chosen.evaluateAll(all => all.flatMap(o => document.getElementById(o.getAttribute('aria-describedby') ?? '')?.textContent ?? []));
      await expect(page.locator('[data-test="chosen-title"]')).toHaveText(titles);
      const titled = page.getByRole('list', { name: 'Chosen vulnerabilities' }).getByRole('listitem').filter({ has: page.locator('[data-test="chosen-title"]') });
      if (await titled.count() > 0) {
        const id = await titled.first().locator('[data-test="chosen-id"]').innerText();
        const words = (await titled.first().locator('[data-test="chosen-title"]').innerText()).split(/\s+/);
        await field.fill(words.reduce((longest, word) => (word.length > longest.length ? word : longest)));
        const found = options.getByText(id, { exact: true });
        await expect(found).toBeVisible();
        // Taken away and chosen anew with the word, which is left in the field.
        const again = chosen.getByText(id, { exact: true });
        await found.click();
        await expect(again).toHaveCount(0);
        await found.click();
        await expect(again).toBeVisible();
        await expect(field).not.toHaveValue('');
      }
      const ids = await page.locator('[data-test="chosen-id"]').allInnerTexts();
      expect(ids).toHaveLength(2);

      // Closed, the list leaves Enter to the form.
      await field.press('Escape');
      await expect(field).toHaveAttribute('aria-expanded', 'false');
      await field.press('Enter');
      await expect(page).toHaveURL(new RegExp(`/vulnscan/cve\\?id=${ids[0]}&id=${ids[1]}$`));
      await expect(page.locator('#vulnscan-vuln-error')).toBeEmpty();
      await expect(field).toHaveValue('');
      const answers = page.locator('[data-test="id-answer"]');
      await expect(answers).toHaveCount(2, { timeout: 60000 });
      for (const [i, id] of ids.entries()) {
        await expect(answers.nth(i)).toContainText(new RegExp(`${id}: \\d+ droplets? affected`));
      }
      await expect(page.locator('app-vulnscan-by-app-view')).toHaveCount(1);
      await expect(page.locator('app-vulnscan-by-app-view [data-test="row"]').first()).toBeVisible({ timeout: 60000 });
    });

    test('the scanner status shows an admin the engines, their databases and what is scanned', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);
      await page.getByRole('link', { name: 'Scanner status' }).click();
      await expect(page).toHaveURL(/\/vulnscan\/status$/);
      await expect(page.locator('[data-test="engine"]').filter({ hasText: '(primary)' })).toHaveCount(1, { timeout: 60000 });
      await expect(page.locator('[data-test="database"]').first()).toContainText(/up to date|out of date/);
      await expect(page.locator('[data-test="last-check"]')).toContainText(/Last complete check for apps:\s+\w/);
      await expect(page.getByRole('heading', { name: /^Apps \(\d+\)$/ })).toBeVisible();
      await expect(page.getByText(/^\d+ scanned$/).first()).toBeVisible();
    });

    test('an org auditor, who sees no app, gets the page of their orgs', async ({ browser, baseURL }) => {
      const user = roleUser('orgAuditor');
      test.skip(!user, 'the profile has no org auditor');
      test.skip((process.env.AUTH_ENDPOINT_TYPE ?? '') !== 'remote' || (await detectAuthType(baseURL!)) !== 'local', 'the console does not sign in Cloud Foundry users with a password');
      const page = await pageOf(browser, baseURL!, user!);
      try {
        await page.goto('/vulnscan');
        await expect(page).toHaveURL(/\/vulnscan\/orgs$/, { timeout: 60000 });
        await expect(page.locator('[data-test="orgs-line"]')).toContainText(/^\d+ of [1-9]\d*\sorgs? affected/, { timeout: 60000 });
        // There is no page of apps for them to switch to.
        await expect(page.locator('[data-test="switch-apps"]')).toHaveCount(0);

        // Only orgs that Cloud Foundry says they audit, those without a vulnerability too.
        await page.goto('/vulnscan/orgs?orgs=all');
        await expect(page.locator('app-signal-list [data-test="row"]').first()).toBeVisible({ timeout: 60000 });
        const orgs = await page.locator('app-signal-list [data-test="row"] [data-test="cell-open"]').allInnerTexts();
        const listed = await page.request.get('/api/v1/endpoints');
        const cf = ((await listed.json()) as ListedEndpoint[]).find(e => e.cnsi_type === 'cf')!;
        const visible = await page.request.get('/pp/v1/proxy/v3/organizations?per_page=5000', {
          headers: { 'x-cap-cnsi-list': cf.guid, 'x-cap-passthrough': 'true' },
        });
        const names = ((await visible.json()) as { resources: { name: string }[] }).resources.map(o => o.name);
        expect(orgs.length).toBeGreaterThan(0);
        expect(orgs.filter(name => !names.includes(name)), 'orgs that Cloud Foundry does not show them').toEqual([]);
      } finally {
        await page.context().close();
      }
    });

    test('the CSV export saves all of the findings', async ({ connectedEndpointsAdminPage }) => {
      const { page } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);
      const { name, text } = await exported(page, page.locator('[data-test="export-csv"]').first());

      // An export that broke off has "-incomplete" in its name.
      expect(name).toMatch(/^vulnscan-.+-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(name).not.toContain('incomplete');
      await expect(page.locator('[data-test="export-result"]')).toHaveText(`Saved ${name}`);

      const lines = text.trim().split(/\r?\n/);
      expect(lines[0]).toMatch(/^cf,app_guid,app_name,org_name,space_name,droplet_guid,vuln_id,severity,/);
      // The last line says how many findings there are; a finding can take several lines.
      const rows = Number(/^#complete,(\d+),/.exec(lines.at(-1)!)?.[1]);
      expect(rows).toBeGreaterThan(0);
      expect(lines.length - 2).toBeGreaterThanOrEqual(rows);
    });

    test('an app has its findings on its Summary and its Vulnerabilities tab', async ({ connectedEndpointsAdminPage }) => {
      const { page, cfGuid } = connectedEndpointsAdminPage;
      await openVulnerabilities(page);
      const first = page.locator('app-vulnscan-by-app-view [data-test="row"]').first();
      await expect(first).toBeVisible({ timeout: 60000 });
      await first.getByRole('link').first().click();
      await expect(page).toHaveURL(new RegExp(`/applications/${cfGuid}/[0-9a-f-]{36}/summary`));

      const card = page.locator('app-vulnscan-app-card');
      const onCard = card.locator('[data-test="counts"]');
      await expect(onCard).toHaveText(/^Findings by severity: .*[1-9]/, { timeout: 60000 });
      const counts = await onCard.innerText();
      await expect(page.locator('app-page-side-nav [data-test="page-tab-Vulnerabilities"]')).toBeVisible();

      await card.locator('[data-test="tab-link"]').click();
      await expect(page).toHaveURL(/\/vulnerabilities$/);
      const tab = page.locator('app-vulnscan-app-tab');
      // More follows on the tab when the droplet is not fully scanned.
      await expect(tab.locator('[data-test="counts"]')).toContainText(counts, { timeout: 60000 });
      await expect(tab.locator('[data-test="last-scan"]')).toContainText(/\d{4}/);
      await expect(tab.locator('[data-test="running"]').getByRole('listitem').first()).toBeVisible();
      await expect(tab.locator('[data-test="history"]').getByRole('listitem').first()).toBeVisible({ timeout: 60000 });
      // Its list has a row with an ID.
      await expect(tab.locator('app-vulnscan-by-app-view [data-test="row"]').first()).toContainText(/\b[A-Z]+-\w+-\w/, { timeout: 60000 });
    });

    test('a user sees the findings of their own apps only', async ({ connectedEndpointsAdminPage, connectedEndpointsUserPage }) => {
      const { page: adminPage, cfGuid } = connectedEndpointsAdminPage;
      const { page } = connectedEndpointsUserPage;
      const all = await appsWithFindings(adminPage);
      const own = await appsInCloudFoundry(page, cfGuid);
      const hidden = [...all].find(guid => !own.has(guid));
      expect(hidden, 'the non-admin user must not see every app with findings').toBeTruthy();

      const seen = await appsWithFindings(page);
      expect(seen.size, 'the non-admin user must see an app with findings').toBeGreaterThan(0);
      expect([...seen].filter(guid => !own.has(guid)), 'apps of others in the export').toEqual([]);

      // Asked for by its GUID, the scanner does not give it away either.
      const listed = await adminPage.request.get('/pp/v1/vulnscan/foundations');
      const { foundations } = (await listed.json()) as { foundations: { id: string; api_url: string }[] };
      const api = foundations.find(f => f.id === cfGuid)!.api_url;
      const path = `/pp/v1/vulnscan/${cfGuid}/v1/apps/${hidden}?cf=${encodeURIComponent(api)}`;
      expect((await adminPage.request.get(path)).status()).toBe(200);
      expect((await page.request.get(path)).status()).toBe(404);
    });
  });
});
