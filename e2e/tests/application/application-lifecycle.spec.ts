import { Page, Response } from '@playwright/test';
import { test, expect } from '../../fixtures/test-base';
import { CFApiHelper } from '../../helpers/cf-api.helper';
import { isolatedAdmin } from '../../helpers/fake-job.helper';
import { createCustomName } from '../../helpers/test-utils';

/**
 * Start, scale, restart, restage and stop a real, running app from its page,
 * checked against what CF then holds. CF answers start, stop, restart and
 * scale with the app or the process and starts no job, so each is complete
 * at once.
 */

/** A zip with an empty Staticfile and an index.html. */
const APP_BITS = 'UEsDBBQAAAAAAAAAIVwAAAAAAAAAAAAAAAAKAAAAU3RhdGljZmlsZVBLAwQUAAAAAAAAACFcfxH1YQMAAAADAAAACgAAAGluZGV4Lmh0bWxlMmVQSwECFAMUAAAAAAAAACFcAAAAAAAAAAAAAAAACgAAAAAAAAAAAAAAgAEAAAAAU3RhdGljZmlsZVBLAQIUAxQAAAAAAAAAIVx/EfVhAwAAAAMAAAAKAAAAAAAAAAAAAACAASgAAABpbmRleC5odG1sUEsFBgAAAAACAAIAcAAAAFMAAAAAAA==';

/** Uploads and stages APP_BITS, and makes the result the app's droplet. */
async function stageApp(cfApi: CFApiHelper, appGuid: string): Promise<void> {
  const api = '/pp/v1/proxy/v3';
  const request = cfApi['request'];
  const headers = cfApi['proxyHeaders'];
  const pkg = await request.post(`${api}/packages`, { type: 'bits', relationships: { app: { data: { guid: appGuid } } } }, headers);

  const boundary = 'e2e-app-bits';
  const upload = await request['context']!.post(`${api}/packages/${pkg.guid}/upload`, {
    headers: { ...headers, 'x-xsrf-token': request['xsrfToken'] ?? '', 'Content-Type': `multipart/form-data; boundary=${boundary}` },
    data: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="bits"; filename="app.zip"\r\nContent-Type: application/zip\r\n\r\n`),
      Buffer.from(APP_BITS, 'base64'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(upload.ok(), `package upload: ${upload.status()}`).toBe(true);
  await expect.poll(async () => (await request.get(`${api}/packages/${pkg.guid}`, headers)).state, { timeout: 60000 }).toBe('READY');

  const build = await request.post(`${api}/builds`, { package: { guid: pkg.guid } }, headers);
  await expect.poll(async () => (await request.get(`${api}/builds/${build.guid}`, headers)).state, { timeout: 180000 }).toBe('STAGED');
  const { droplet } = await request.get(`${api}/builds/${build.guid}`, headers);
  await request.patch(`${api}/apps/${appGuid}/relationships/current_droplet`, { data: { guid: droplet.guid } }, headers);
}

test.describe('application page: lifecycle of a running app', () => {
  test('starts, scales, restarts, restages and stops it', async ({ browser, applicationHelper, cfApi }) => {
    test.setTimeout(600000);
    const testApp = await applicationHelper.createTestApp(createCustomName('e2e-lifecycle'), {
      buildpacks: ['staticfile_buildpack'], memory: 64, disk: 256,
    });
    const { guid, name } = testApp.app;
    const { context, page } = await isolatedAdmin(browser);
    const web = () => cfApi['request'].get(`/pp/v1/proxy/v3/apps/${guid}/processes/web`, cfApi['proxyHeaders']);
    const running = async () => {
      const stats = await cfApi['request'].get(`/pp/v1/proxy/v3/apps/${guid}/processes/web/stats`, cfApi['proxyHeaders']);
      return stats.resources.filter((r: { state: string }) => r.state === 'RUNNING').length;
    };
    const answerTo = (p: Page, action: string): Promise<Response> => p.waitForResponse(
      r => r.request().method() !== 'GET' && r.url().includes(guid) && r.url().endsWith(`/${action}`), { timeout: 60000 });
    const press = async (action: 'start' | 'restart' | 'restage' | 'stop') => {
      const button = page.locator(`button[name=${action}]`);
      await expect(button).toBeEnabled({ timeout: 60000 });
      await expect(button).not.toHaveAttribute('aria-disabled', 'true', { timeout: 60000 });
      await button.click();
      const answer = answerTo(page, action);
      await page.locator('app-dialog-confirm [data-test="confirm-dialog-confirm"]').click();
      return answer;
    };
    const completeAtOnce = async (answer: Response) => {
      expect(answer.status()).toBe(200);
      expect(await answer.json()).toMatchObject({ state: 'COMPLETE' });
    };
    const progress = page.getByRole('status').filter({ hasText: name });
    try {
      await stageApp(cfApi, guid);
      await page.goto(`/applications/${testApp.cfGuid}/${guid}/summary`);

      await completeAtOnce(await press('start'));
      await expect(progress).toContainText(`Started ${name}`);
      expect((await cfApi.getApp(guid)).state).toBe('STARTED');
      await expect.poll(running, { timeout: 120000 }).toBe(1);

      const scaled = answerTo(page, 'scale');
      await page.getByRole('button', { name: 'Increase instances' }).click();
      await completeAtOnce(await scaled);
      await expect(page.getByText('Desired instances: 2')).toBeAttached({ timeout: 15000 });
      expect((await web()).instances).toBe(2);
      await expect.poll(running, { timeout: 120000 }).toBe(2);

      await completeAtOnce(await press('restart'));
      await expect(progress).toContainText(`Restarted ${name}`);
      expect((await cfApi.getApp(guid)).state).toBe('STARTED');
      await expect.poll(running, { timeout: 120000 }).toBe(2);

      expect((await press('restage')).ok()).toBe(true);
      await expect(progress).toContainText(`Restaged ${name}`, { timeout: 240000 });
      await expect.poll(running, { timeout: 120000 }).toBe(2);

      await completeAtOnce(await press('stop'));
      await expect(progress).toContainText(`Stopped ${name}`);
      expect((await cfApi.getApp(guid)).state).toBe('STOPPED');
    } finally {
      await context.close();
      await applicationHelper.cleanupTestApp(testApp);
    }
  });
});
