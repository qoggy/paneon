import { selectDiffLayout } from './diff-toolbar-tools.mjs';
import { SKILL_ROOT } from '../skill-paths.ts';
import { readPanelFixture } from '../panel-fixture.ts';
import { selectDiffLines } from './annotation-tools.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { annotationTools } from './annotation-tools.mjs';

const root = await mkdtemp(join(tmpdir(), 'paneon-diff-toolbar-'));
let service, browser;
try {
  const { startServer } = await import(
    process.env.PANEON_TEST_RUNTIME_ENTRY ??
      new URL('../../dist/runtime/server.js', import.meta.url).href
  );
  const skill = process.env.PANEON_TEST_SKILL_SOURCE ?? SKILL_ROOT;
  await cp(join(skill, 'assets/shared'), join(root, 'shared'), { recursive: true });
  const entry = join(root, 'panel.tsx');
  await writeFile(
    entry,
    await readPanelFixture(new URL('./diff-toolbar-fixture.txt', import.meta.url)),
  );
  await mkdir(join(root, 'data'), { recursive: true });
  await writeFile(join(root, 'data', 'config.json'), JSON.stringify({ server: { port: 0 } }));
  service = await startServer(join(root, 'data'));
  await service.app.inject({
    method: 'POST',
    url: '/api/preferences',
    headers: {
      host: `127.0.0.1:${service.descriptor.port}`,
      authorization: `Bearer ${service.descriptor.controlToken}`,
    },
    payload: { ui: { language: 'zh-CN' } },
  });
  const panel = await service.runtime.run(entry, root, {}, false);
  browser = await chromium.launch({
    headless: true,
    channel: process.env.PANEON_TEST_BROWSER_CHANNEL ?? 'chrome',
  });
  const page = await browser.newPage({ viewport: { width: 1100, height: 650 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${service.descriptor.port}/panels/${panel.instanceId}`);
  const frame = page.frameLocator('iframe');
  const button = (name) => frame.getByRole('button', { name, exact: true });
  const counter = button('定位当前差异');
  const previous = button('上一个差异');
  const next = button('下一个差异');
  const viewport = frame.locator('[data-toolbar-viewport]');
  await counter.waitFor();
  assert.equal(await counter.textContent(), '1 / 3');
  assert.equal(await previous.isDisabled(), true);
  assert.equal(await next.isEnabled(), true);
  assert.equal((await button('对比方式').innerText()).trim(), '左右对比');
  const toolbar = frame.getByRole('group', { name: '差异操作', exact: true });
  assert.equal(await toolbar.getByRole('group', { name: '差异导航', exact: true }).count(), 1);
  assert.equal(await toolbar.getByRole('group', { name: '差异显示选项', exact: true }).count(), 1);
  const context = button('隐藏未改动行');
  assert.equal(await context.getAttribute('aria-pressed'), 'true');
  assert.equal(await context.getAttribute('data-variant'), 'secondary');
  assert.equal(await context.getAttribute('data-size'), 'icon-sm');
  // Capture host writes without replacing the user's clipboard. Both sides share the same path.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copied = text;
    };
  });
  const original = Array.from(
    { length: 90 },
    (_, i) => `const line${i + 1} = "original ${i + 1}";\r\n`,
  ).join('');
  const modified = original.replace(/original (10|45|80)"/g, 'changed $1"');
  await button('复制 旧版 全文').click();
  await frame.getByText('已复制 旧版 全文', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.copied), original);
  const layout = button('对比方式');
  await layout.focus();
  await layout.press('Enter');
  assert.deepEqual(
    (await frame.getByRole('menuitemradio').allTextContents()).map((label) => label.trim()),
    ['自动', '单列对比', '左右对比'],
  );
  assert.equal(
    await frame
      .getByRole('menuitemradio', { name: '自动', exact: true })
      .getAttribute('aria-checked'),
    'true',
  );
  assert.equal(
    await frame
      .getByRole('menuitemradio', { name: '单列对比', exact: true })
      .getAttribute('aria-checked'),
    'false',
  );
  await page.keyboard.press('Escape');
  await next.click();
  assert.equal(await counter.textContent(), '2 / 3');
  assert.ok((await viewport.evaluate((e) => e.scrollTop)) > 0);
  const secondScroll = await viewport.evaluate((e) => e.scrollTop);
  await next.click();
  assert.equal(await counter.textContent(), '3 / 3');
  assert.equal(await next.isDisabled(), true);
  assert.ok((await viewport.evaluate((e) => e.scrollTop)) > secondScroll);
  await previous.focus();
  await page.keyboard.press('Enter');
  assert.equal(await counter.textContent(), '2 / 3');
  await viewport.evaluate((e) => {
    e.scrollTop = 0;
  });
  await counter.click();
  assert.ok((await viewport.evaluate((e) => e.scrollTop)) > 0);
  await viewport.evaluate((e) => {
    e.scrollTop = 0;
  });
  await selectDiffLayout(frame, '自动');
  assert.ok(
    (await viewport.evaluate((e) => e.scrollTop)) > 0,
    'Choosing the current layout still reveals the current difference.',
  );
  await selectDiffLayout(frame, '单列对比');
  assert.equal((await button('对比方式').innerText()).trim(), '单列对比');
  await button('复制 新版 全文').press('Enter');
  await frame.getByText('已复制 新版 全文', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.copied), modified);
  await layout.focus();
  await layout.press('Enter');
  const split = frame.getByRole('menuitemradio', { name: '左右对比', exact: true });
  await split.focus();
  await split.press('Enter');
  assert.equal((await layout.innerText()).trim(), '左右对比');
  await selectDiffLayout(frame, '单列对比');
  assert.equal(await frame.locator('[data-diff-split]').count(), 0);
  assert.equal(await counter.textContent(), '2 / 3');
  await button('隐藏未改动行').click();
  assert.equal(await context.getAttribute('aria-pressed'), 'false');
  assert.equal(await context.getAttribute('data-variant'), 'ghost');
  await counter.click();
  const changed = frame.locator('[data-code-side="new"][data-line="45"]');
  assert.ok(await changed.isVisible());
  const visible = await changed.boundingBox();
  const clip = await viewport.boundingBox();
  assert.ok(visible.y >= clip.y && visible.y < clip.y + clip.height);
  // Full source survives mode switches, including its CRLF line endings.
  assert.equal(
    await frame
      .locator('[data-code-side="new"]')
      .evaluateAll((elements) => elements.map((e) => e.textContent).join('')),
    modified,
  );
  await selectDiffLayout(frame, '左右对比');
  assert.equal(await frame.locator('[data-diff-split]').count(), 1);

  await selectDiffLines(frame, 'new', 45);
  const comments = annotationTools(frame, page);
  await comments.write('Keep exact line 45');
  await comments.save();
  assert.equal(await comments.count(), 1);
  await selectDiffLayout(frame, '单列对比');
  await button('隐藏未改动行').click();
  assert.equal(await comments.count(), 1);
  assert.equal(await comments.text(1), 'Keep exact line 45');
  if (process.env.PANEON_TEST_DESKTOP_ONLY !== '1') {
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(
      await frame.locator('body').evaluate((e) => e.scrollWidth > window.innerWidth),
      false,
    );
    await page.screenshot({ path: '/tmp/paneon-diff-toolbar-mobile.png', fullPage: true });
  }
  await button('Same source').click();
  assert.equal(await counter.textContent(), '无差异');
  assert.equal((await layout.innerText()).trim(), '左右对比');
  for (const control of [counter, previous, next]) assert.equal(await control.isDisabled(), true);
  for (const [sample, count] of [
    ['Separated edits', '1 / 2'],
    ['Added lines', '1 / 1'],
    ['Removed lines', '1 / 1'],
  ]) {
    await button(sample).click();
    await frame.locator('[data-diff-scroll="unified"]').waitFor();
    assert.equal(await frame.locator('[data-diff-hunk]').count(), 1);
    assert.equal((await layout.innerText()).trim(), '单列对比');
    assert.equal(await counter.textContent(), count);
  }
  await button('Binary source').click();
  assert.equal(await frame.getByRole('group', { name: '差异操作', exact: true }).count(), 0);
  await button('Changed source').click();
  assert.equal(await counter.textContent(), '1 / 3');
  await page.setViewportSize({ width: 1100, height: 650 });
  await selectDiffLayout(frame, '左右对比');

  await frame.getByRole('menu').waitFor({ state: 'hidden' });
  await viewport.evaluate(async (element) => {
    element.scrollTop = 0;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.ok((await viewport.boundingBox()).width > 1000);
  await page.screenshot({ path: '/tmp/paneon-diff-toolbar-desktop.png', fullPage: true });
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('Clipboard denied for test'));
  });
  await button('复制 旧版 全文').click();
  await frame.getByText('无法复制文本。', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'PASS Diff toolbar: three hunks, pointer navigation and current locate, boundaries, modes and exact CRLF, preserved annotation, source reset, same/binary, optional 390px layout.',
  );
} finally {
  await browser?.close();
  await service?.stop();
  await rm(root, { recursive: true, force: true });
}
