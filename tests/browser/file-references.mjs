import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { fileSourceCases, startFileReferenceFixture } from './file-reference-fixture.mjs';
import {
  assertAnnotationEditorOpensAfterLocate,
  assertEditorBlocksAnnotationNavigation,
  openAnnotationDirectory,
  selectAnnotationText,
  submitAnnotations,
  waitForAnnotationScrollIdle,
} from './annotation-tools.mjs';

const fixture = await startFileReferenceFixture();
let browser;
try {
  browser = await chromium.launch({
    headless: true,
    channel: process.env.PANEON_TEST_BROWSER_CHANNEL ?? 'chrome',
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  const reads = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    if (
      new URL(request.url()).pathname.includes('/actions/') &&
      request.method() === 'POST' &&
      decodeURIComponent(new URL(request.url()).pathname).endsWith('/markdown#readLocalFile')
    )
      reads.push(request.url());
  });
  await page.goto(fixture.url);
  const frame = page.frameLocator('iframe');
  const preview = frame.locator('[data-slot="file-preview"]');
  const source = preview.locator('[data-slot="file-preview-source"]');
  const events = async () =>
    (await fixture.service.runtime.events(fixture.panel.instanceId, 'file-references', 100, 0))
      .events;
  const submit = async () => {
    const receipt = page.waitForResponse(
      (response) => response.url().endsWith('/events') && response.request().method() === 'POST',
    );
    await submitAnnotations(frame);
    assert.equal((await receipt).status(), 200);
  };
  const open = async (label) => {
    const link = frame.getByRole('link', { name: label, exact: true });
    // Closing restores link focus; clear both focus and hover before waiting
    // for its address tooltip to close.
    await frame.getByRole('heading', { name: '文件引用验收', exact: true }).click();
    await page.mouse.move(0, 0);
    // A link tooltip and an annotation tooltip can finish closing together.
    await frame.locator('[data-slot="tooltip-content"]').first().waitFor({ state: 'detached' });
    try {
      await link.click();
    } catch (error) {
      console.error(
        'File link click evidence:',
        await link.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
          return {
            label: element.textContent,
            active: document.activeElement?.outerHTML,
            hit: hit?.outerHTML,
          };
        }),
      );
      if (process.env.PANEON_TEST_ARTIFACTS)
        await page.screenshot({
          path: join(process.env.PANEON_TEST_ARTIFACTS, 'file-references-failure.png'),
        });
      throw error;
    }
    await preview.waitFor();
    return link;
  };
  const close = async () => {
    await preview.press('Escape');
    await preview.waitFor({ state: 'hidden' });
  };
  await frame.getByRole('heading', { name: '文件引用验收', exact: true }).waitFor();
  assert.equal(await frame.getByRole('link', { name: 'source.ts', exact: true }).count(), 0);
  assert.equal(await frame.getByRole('link', { name: 'VS Code', exact: true }).count(), 0);
  assert.equal(await frame.locator('[data-custom-link]').textContent(), '自定义链接');

  const relativeLink = await open('相对路径');
  await source.getByText('export const line1 = 1;', { exact: false }).first().waitFor();
  assert.ok((await preview.textContent()).includes(fixture.root));
  await frame.getByRole('button', { name: /^(Select content to annotate|选取批注)$/ }).click();
  await source.getByText('export const line1 = 1;', { exact: false }).first().click();
  await frame.locator('[data-element-annotation-picker="review"]').waitFor();
  await page.keyboard.press('Enter');
  const elementEditor = frame.locator('[data-annotation-editor]');
  await elementEditor.locator('textarea').fill('File preview element');
  await elementEditor.locator('textarea').press('Enter');
  await elementEditor.waitFor({ state: 'hidden' });
  await frame.locator('[data-annotation-outline]').waitFor();
  await frame.locator('[data-annotation-marker]').click();
  await elementEditor.getByRole('button', { name: /^(Delete annotation|删除批注)$/ }).click();
  await elementEditor.waitFor({ state: 'hidden' });
  assert.deepEqual(await events(), [], 'Preview element opinions remain local until submission');
  await close();
  assert.equal(await relativeLink.evaluate((element) => element === document.activeElement), true);
  assert.equal(page.url(), fixture.url, 'Preview does not navigate or reload the panel');
  for (const label of ['绝对路径', 'file:// 本地文件']) {
    await open(label);
    await source.locator('[data-code-line="8"]').waitFor();
    await close();
  }
  await open('按文档目录解析');
  await source.getByText('export const documentRelative = true;', { exact: false }).waitFor();
  await close();
  await open('中文路径');
  await source.getByText('export const unicodePath = true;', { exact: false }).waitFor();
  await close();
  await open('CR 换行');
  await source.locator('[data-code-line="2"][data-line-highlighted]').waitFor();
  assert.match(await source.locator('[data-code-line="2"]').textContent(), /const second = 2;/);
  await close();

  for (const [label, expected] of [
    ['不存在', '引用的文件不存在。'],
    ['二进制', '仅支持预览 UTF-8 文本文件。'],
    ['过大文件', '文件预览大小上限为 1 MiB。'],
    ['目录', '引用目标不是普通文件。'],
  ]) {
    await open(label);
    await preview.getByRole('alert').waitFor();
    assert.equal(await preview.getByRole('alert').textContent(), expected);
    await close();
  }
  await open('空文件');
  await preview.locator('[data-slot="empty"]').waitFor();
  assert.equal(await preview.getByRole('alert').count(), 0);
  assert.equal(await preview.getByRole('button', { name: '自动换行', exact: true }).count(), 0);
  await close();
  await open('超出行号');
  await preview.getByRole('status').filter({ hasText: '引用的行号超出文件范围。' }).waitFor();
  await source.locator('[data-code-line="1"]').waitFor();
  await close();

  // The reader deliberately returns a mutable cached object and rerenders its provider.
  await open('读取器快照');
  await source.getByText('export const retained = 1;', { exact: false }).waitFor();
  await frame.locator('[data-reader-generation="1"]').waitFor();
  assert.match(await source.textContent(), /export const retained = 1;/);
  assert.doesNotMatch(await source.textContent(), /cacheUpdated/);
  await close();
  await open('读取器快照');
  await source.getByText('export const retained = 2;', { exact: false }).waitFor();
  await close();

  const original = await readFile(join(fixture.root, 'source.ts'), 'utf8');
  await open('source.ts:153–159');
  await source.locator('[data-code-line="153"] [data-shiki-token]').first().waitFor();
  assert.equal(await source.locator('[data-line-highlighted]').count(), 7);
  assert.equal(
    await source.locator('[data-code-line="153"]').evaluate((line) => {
      const viewport = line.closest('[data-slot="file-preview-source"]');
      const a = line.getBoundingClientRect(),
        b = viewport.getBoundingClientRect();
      return a.top >= b.top && a.bottom <= b.bottom && viewport.scrollTop > 0;
    }),
    true,
  );
  await preview.getByRole('button', { name: /^(复制路径|Copy path)$/ }).press('Tab');
  const keyboardFocus = await source.locator('pre').evaluate((element) => ({
    focused: element === element.ownerDocument.activeElement,
    visible: element.matches(':focus-visible'),
    shadow: getComputedStyle(element).boxShadow,
    outline: getComputedStyle(element).outlineStyle,
  }));
  assert.equal(keyboardFocus.focused && keyboardFocus.visible, true);
  assert.notEqual(keyboardFocus.shadow, 'none', JSON.stringify(keyboardFocus));
  assert.ok(keyboardFocus.shadow.includes('inset'), 'Focus ring stays inside the scrolling pane.');
  if (process.env.PANEON_TEST_ARTIFACTS) {
    await preview.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    await page.screenshot({
      path: join(process.env.PANEON_TEST_ARTIFACTS, 'file-code-keyboard-focus.png'),
    });
  }
  const resize = preview.getByRole('button', { name: '调整文件预览宽度', exact: true });
  const before = (await preview.boundingBox()).width;
  assert.equal(before, 1024);
  await resize.press('ArrowLeft');
  assert.equal(Math.round((await preview.boundingBox()).width - before), 32);
  const wrap = preview.getByRole('button', { name: '自动换行', exact: true });
  const longLine = source.locator('[data-code-line="154"]');
  const wrappedHeight = (await longLine.boundingBox()).height;
  const hasHorizontalScroll = () => source.evaluate((node) => node.scrollWidth > node.clientWidth);
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
  assert.equal(await hasHorizontalScroll(), false);
  await wrap.press('Space');
  assert.equal(await wrap.getAttribute('aria-pressed'), 'false');
  assert.equal(await hasHorizontalScroll(), true);
  assert.ok((await longLine.boundingBox()).height < wrappedHeight);
  await wrap.click();
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
  assert.equal(await hasHorizontalScroll(), false);
  assert.equal(await source.locator('code').textContent(), original);
  assert.equal(await source.locator('[data-line-highlighted]').count(), 7);
  await selectAnnotationText(frame, '[data-slot="file-preview"] [data-code-line="153"]', 0, 6);
  await frame.locator('[data-annotation-action]').click();
  await frame.locator('[data-annotation-editor] textarea').fill('Review the original file');
  // Editing in a file preview must block its close button and source controls too.
  const previewBox = await preview.boundingBox();
  await page.mouse.click(previewBox.x + previewBox.width - 24, previewBox.y + 24);
  assert.equal(await preview.isVisible(), true);
  assert.equal(await frame.locator('[data-annotation-editor]').isVisible(), true);
  assert.equal(
    await frame.locator('[data-annotation-editor] textarea').inputValue(),
    'Review the original file',
  );
  await frame.getByRole('button', { name: '取消', exact: true }).click();
  await frame.locator('[data-annotation-editor]').waitFor({ state: 'hidden' });
  assert.equal(await frame.locator('[data-annotation-marker]').count(), 0);
  assert.equal(await preview.isVisible(), true, 'Cancel closes only the editor');
  await selectAnnotationText(frame, '[data-slot="file-preview"] [data-code-line="153"]', 0, 6);
  await frame.locator('[data-annotation-action]').click();
  await frame.locator('[data-annotation-editor] textarea').fill('Review the original file');
  await frame.locator('[data-annotation-editor] textarea').press('Enter');
  await frame.locator('[data-annotation-editor]').waitFor({ state: 'hidden' });
  await wrap.click();
  assert.equal(await wrap.getAttribute('aria-pressed'), 'false');
  await close();
  assert.equal((await events()).length, 0, 'Saving a draft does not submit it');
  await submit();
  const [first] = await events();
  assert.equal(first.type, 'annotations');
  const [annotation] = first.payload.annotations;
  assert.equal(annotation.comment, 'Review the original file');
  assert.deepEqual(annotation.targets, [
    {
      ref: 'main',
      sourceRef: {
        path: join(await realpath(fixture.root), 'source.ts'),
        snapshotId: 'sha256:' + createHash('sha256').update(original).digest('hex'),
      },
      text: {
        start: original.indexOf('export const line153'),
        end: original.indexOf('export const line153') + 6,
        quote: 'export',
      },
    },
  ]);

  // Locating a saved annotation must reopen its snapshot without rereading changed disk contents.
  await writeFile(join(fixture.root, 'source.ts'), 'export const changedOnDisk = true;\n');
  const readsBeforeLocate = reads.length;
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '定位批注 1', exact: true }).click();
  await preview.waitFor();
  await source.locator('[data-code-line="153"]').waitFor();
  assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
  assert.match(await source.textContent(), /export const line153 = 153;/);
  assert.equal(reads.length, readsBeforeLocate);
  await close();
  await assertAnnotationEditorOpensAfterLocate(
    frame,
    '[data-slot="file-preview-source"] [data-code-line="153"]',
    async () => {
      await openAnnotationDirectory(frame);
      await frame.getByRole('button', { name: '编辑批注 1', exact: true }).click();
    },
  );
  await frame.locator('[data-annotation-editor] textarea').fill('Corrected file annotation');
  await frame.locator('[data-annotation-editor] textarea').press('Enter');
  await frame.locator('[data-annotation-editor]').waitFor({ state: 'hidden' });
  if (await preview.isVisible()) await close();
  await submit();
  const all = await events();
  assert.equal(all.length, 2);
  assert.ok(all[1].id > first.id, 'Custom pages append the event supplied by onSubmit');
  assert.deepEqual(all[0], first, 'Editing cannot rewrite the previously submitted event');
  assert.equal(all[1].payload.annotations[0].comment, 'Corrected file annotation');
  assert.deepEqual(all[1].payload.annotations[0].targets, annotation.targets);
  await open('相对路径');
  await source.getByText('export const changedOnDisk = true;', { exact: false }).waitFor();
  await close();

  for (const example of fileSourceCases) {
    await open(example.label);
    await source.locator('[data-code-line="1"]').waitFor();
    if (example.file.endsWith('.ts')) await source.locator('[data-shiki-token]').first().waitFor();
    const displayed = example.text.replace(/\r\n?/g, '\n');
    assert.equal(await source.locator('code').textContent(), displayed, example.label);
    assert.equal(await source.locator('[data-code-line]').count(), displayed.split('\n').length);
    assert.equal(await source.locator('[data-line-highlighted]').count(), example.anchor ? 2 : 0);
    // A whitespace-only file has no visible text anchor for the contextual action.
    if (displayed.trim()) {
      await selectAnnotationText(
        frame,
        '[data-slot="file-preview-source"] code',
        0,
        displayed.length,
      );
      assert.equal(
        await source.evaluate((el) => el.ownerDocument.getSelection().getRangeAt(0).toString()),
        displayed,
        'Selection boundaries retain all source characters and exclude CSS line numbers.',
      );
    }
    await close();
  }

  const boundary = fileSourceCases[0];
  const displayed = boundary.text.replace(/\r\n?/g, '\n');
  await open(boundary.label);
  await source.locator('[data-shiki-token]').first().waitFor();
  await selectAnnotationText(
    frame,
    '[data-slot="file-preview-source"] code',
    displayed.lastIndexOf('const repeated'),
    displayed.length,
  );
  await frame.locator('[data-annotation-action]').click();
  await frame.locator('[data-annotation-editor] textarea').fill('重复文本的第二处及末尾空行');
  await frame.locator('[data-annotation-editor] textarea').press('Enter');
  await close();
  await submit();
  const last = (await events()).at(-1).payload.annotations.at(-1);
  assert.equal(last.comment, '重复文本的第二处及末尾空行');
  assert.deepEqual(last.targets, [
    {
      ref: 'main',
      sourceRef: {
        path: join(await realpath(fixture.root), boundary.file),
        snapshotId: 'sha256:' + createHash('sha256').update(boundary.text).digest('hex'),
      },
      text: {
        start: boundary.text.lastIndexOf('const repeated'),
        end: boundary.text.length,
        quote: boundary.text.slice(boundary.text.lastIndexOf('const repeated')),
      },
    },
  ]);

  // An unsaved file editor must block navigation to another file and back to Markdown.
  await selectAnnotationText(frame, 'h1 [data-source-leaf]', 0, 8);
  await frame.locator('[data-annotation-action]').click();
  const input = frame.locator('[data-annotation-editor] textarea');
  const assertFileCloseBlocked = async () => {
    const comment = await input.inputValue();
    const text = await source.textContent();
    const eventCount = (await events()).length;
    const control = frame.getByRole('button', { name: '关闭', exact: true, includeHidden: true });
    const bounds = await control.boundingBox();
    // Exercise the actual pointer attempt; do not force a click through the modal editor.
    await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await input.and(frame.locator(':focus')).waitFor();
    await input.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    );
    assert.equal(await preview.isVisible(), true, 'An open editor blocks closing its source file');
    assert.equal(await input.inputValue(), comment);
    assert.equal(await source.textContent(), text);
    assert.equal((await events()).length, eventCount);
    assert.equal(await frame.locator('[data-annotation-editor] [role="alert"]').count(), 0);
  };
  await input.fill('Document annotation 3');
  await input.press('Enter');
  await frame.locator('[data-annotation-editor]').waitFor({ state: 'hidden' });
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '编辑批注 1', exact: true }).click();
  await input.fill('Unsaved file correction');
  await waitForAnnotationScrollIdle(frame);
  const fileText = await source.textContent();
  const fileScroll = await source.evaluate((element) => element.scrollTop);
  const eventCount = (await events()).length;
  const readCount = reads.length;
  for (const number of [2, 3]) {
    await assertEditorBlocksAnnotationNavigation(frame, number, async () => {
      assert.equal(await preview.isVisible(), true, 'Blocked navigation keeps the file open');
      assert.equal(
        await source.textContent(),
        fileText,
        'Blocked navigation keeps the same snapshot',
      );
      assert.equal(await source.evaluate((element) => element.scrollTop), fileScroll);
      assert.equal((await events()).length, eventCount);
      assert.equal(reads.length, readCount, 'Blocked navigation never reads another file');
    });
  }
  await assertFileCloseBlocked();
  await input.press('Escape');
  await close();
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '编辑批注 3', exact: true }).click();
  assert.equal(await preview.isVisible(), false, 'Cancel allows returning to Markdown');
  assert.equal(await input.inputValue(), 'Document annotation 3');
  await input.press('Escape');
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '编辑批注 1', exact: true }).click();
  assert.equal(
    await input.inputValue(),
    'Corrected file annotation',
    'Blocked navigation never autosaves',
  );
  await input.fill('Saved file correction');
  await input.press('Enter');
  await close();
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '编辑批注 2', exact: true }).click();
  assert.equal(await input.inputValue(), '重复文本的第二处及末尾空行');
  await input.press('Escape');
  await close();

  // A newly created, never-saved file annotation has the same navigation protection.
  const countBeforeNew = await frame
    .getByRole('button', { name: /^(批注|Annotations) \(\d+\)$/ })
    .textContent();
  await open(boundary.label);
  await selectAnnotationText(frame, '[data-slot="file-preview-source"] [data-code-line="1"]', 0, 5);
  await frame.locator('[data-annotation-action]').click();
  await input.fill('Never-saved file annotation');
  await waitForAnnotationScrollIdle(frame);
  const newFileText = await source.textContent();
  const newFileScroll = await source.evaluate((element) => element.scrollTop);
  for (const number of [1, 3]) {
    await assertEditorBlocksAnnotationNavigation(frame, number, async () => {
      assert.equal(await preview.isVisible(), true);
      assert.equal(await source.textContent(), newFileText);
      assert.equal(await source.evaluate((element) => element.scrollTop), newFileScroll);
      assert.equal(
        await frame
          .getByRole('button', { name: /^(批注|Annotations) \(\d+\)$/, includeHidden: true })
          .textContent(),
        countBeforeNew,
      );
      assert.equal((await events()).length, eventCount);
    });
  }
  await assertFileCloseBlocked();
  await input.press('Escape');
  await close();
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '编辑批注 3', exact: true }).click();
  assert.equal(await input.inputValue(), 'Document annotation 3');
  await input.press('Escape');

  await open('订单 JSONC');
  const jsonCode = source.locator('code');
  const jsonPath = join(fixture.root, 'orders.jsonc');
  const jsonSource = await readFile(jsonPath, 'utf8');
  const jsonDisplay = jsonSource.replaceAll('\r\n', '\n');
  await jsonCode.locator('[data-shiki-token]').first().waitFor();
  assert.equal(await jsonCode.textContent(), jsonDisplay);
  assert.equal(await source.locator('[data-line-highlighted]').count(), 2);
  const jsonQuote = '"name": "示例客户🙂",\r\n        "region": "华东"';
  const displayQuote = jsonQuote.replaceAll('\r\n', '\n');
  const displayStart = jsonDisplay.indexOf(displayQuote);
  await selectAnnotationText(
    frame,
    '[data-slot="file-preview-source"] code',
    displayStart,
    displayStart + displayQuote.length,
  );
  await frame.locator('[data-annotation-action]').click();
  await input.fill('定位折叠的 JSONC 原文');
  await input.press('Enter');
  await input.waitFor({ state: 'hidden' });
  await preview.getByRole('button', { name: '全部折叠', exact: true }).click();
  assert.match(await source.locator('[data-code-line="3"]').textContent(), /"orders": \[…\],/);
  assert.equal(await source.locator('[data-code-line="7"]').count(), 0);
  assert.equal(await source.locator('[data-code-line="13"]').count(), 0);
  const readsBeforeJsonLocate = reads.length;
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '定位批注 4', exact: true }).click();
  await source.locator('[data-code-line="7"][data-line-highlighted]').waitFor();
  assert.equal(
    await source.evaluate((node) => node.ownerDocument.getSelection().toString()),
    displayQuote,
  );
  assert.equal(await source.locator('[data-code-line="13"]').count(), 0);
  assert.equal(reads.length, readsBeforeJsonLocate);
  await preview.getByRole('button', { name: '全部展开', exact: true }).press('Enter');
  assert.equal(await jsonCode.textContent(), jsonDisplay);
  await close();
  await writeFile(jsonPath, '{}\n');
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: '定位批注 4', exact: true }).click();
  await source.locator('[data-code-line="13"]').waitFor();
  assert.equal(await jsonCode.textContent(), jsonDisplay);
  assert.equal(reads.length, readsBeforeJsonLocate);
  await close();
  await submit();
  const jsonAnnotation = (await events()).at(-1).payload.annotations.at(-1);
  const jsonStart = jsonSource.indexOf(jsonQuote);
  assert.deepEqual(jsonAnnotation.targets, [
    {
      ref: 'main',
      sourceRef: {
        path: join(await realpath(fixture.root), 'orders.jsonc'),
        snapshotId: 'sha256:' + createHash('sha256').update(jsonSource).digest('hex'),
      },
      text: { start: jsonStart, end: jsonStart + jsonQuote.length, quote: jsonQuote },
    },
  ]);
  assert.deepEqual(errors, []);
  console.log(
    'File references passed: path bases, Unicode, line ranges, focus return, resize, bounded read errors, reader snapshots, JSONC folding, exact file annotations, retained-source locate and explicit edit/resubmit events.',
  );
} finally {
  await browser?.close();
  await fixture.stop();
}
