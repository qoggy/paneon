import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PACKAGE_VERSION } from '../panel-fixture.ts';
import { startServer } from '../runtime-fixture.ts';

const root = await mkdtemp(join(tmpdir(), 'paneon-json-schema-'));
let service, browser;
try {
  const entry = join(root, 'panel.tsx');
  await writeFile(
    entry,
    `
    import { definePanel, z } from '@qoggy/paneon/sdk';
    import { JsonSchema } from '@qoggy/paneon/ui';
    const flat = { type: 'object', properties: { sku: { type: 'string' } } };
    const deliveryWindow = {
      type: 'object',
      required: ['startAt'],
      properties: { startAt: { type: 'string', format: 'date-time' } },
    };
    const nested = {
      type: 'object',
      properties: {
        packages: { type: 'array', items: { type: 'object', properties: { deliveryWindow } } },
        status: { type: 'string' },
      },
    };
    export default definePanel({
      id: 'json-schema-spacing',
      requires: { paneon: '${PACKAGE_VERSION}' },
      input: z.object({}),
      render: () => <div style={{width: 305}}>
        <div id="flat"><JsonSchema schema={flat} /></div>
        <div id="nested"><JsonSchema schema={nested} defaultExpandedDepth={3} /></div>
      </div>,
    });
    `,
  );
  service = await startServer(join(root, 'data'));
  const panel = await service.runtime.run(entry, root, {}, false);
  browser = await chromium.launch({ channel: process.env.PANEON_TEST_BROWSER_CHANNEL ?? 'chrome' });
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${service.descriptor.port}/panels/${panel.instanceId}`);
  const frame = page.frameLocator('iframe');
  const nested = frame.locator('#nested');
  const field = (name) => frame.getByText(name, { exact: true });
  const offset = (name) =>
    field(name).evaluate((element) => {
      const root = element.closest('[data-slot="json-schema"]');
      return element.getBoundingClientRect().left - root.getBoundingClientRect().left;
    });
  await field('startAt').waitFor();
  assert.equal(await offset('sku'), 8);
  assert.equal(await offset('packages'), 32);
  assert.equal(await offset('status'), 32);
  assert.ok(await nested.evaluate((el) => el.scrollWidth <= el.clientWidth));

  const caret = nested.getByRole('button').first();
  assert.equal(await caret.evaluate((el) => el.clientWidth), 32);
  await caret.click({ position: { x: 1, y: 5 } });
  await field('startAt').waitFor({ state: 'hidden' });
  assert.equal(await offset('packages'), 32);
  await caret.click({ position: { x: 30, y: 5 } });
  await field('startAt').waitFor();
} finally {
  await browser?.close();
  await service?.stop();
  await rm(root, { recursive: true, force: true });
}
