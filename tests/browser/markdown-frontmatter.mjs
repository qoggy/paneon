import { PACKAGE_VERSION } from '../panel-fixture.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../runtime-fixture.ts';
import {
  assertAnnotationEditorOpensAfterLocate,
  assertEditorBlocksAnnotationNavigation,
  openAnnotationDirectory,
  selectAnnotationText,
  submitAnnotations,
  waitForAnnotationScrollIdle,
} from './annotation-tools.mjs';

const root = await mkdtemp(join(tmpdir(), 'paneon-frontmatter-'));
let service, browser;
try {
  const examples = JSON.parse(
    await readFile(new URL('../fixtures/markdown-frontmatter.json', import.meta.url), 'utf8'),
  );
  const source =
    '\uFEFF---\r\nname: "发布中文🙂"\r\nversion: 900719925474099312345\r\nitems:\r\n  - first\r\n  - second\r\n---\r\n\r\n# 正文标题\r\n\r\n**正文中文🙂** and repeated text.\r\n';
  const longYaml = [
    '---',
    'name: visible-field',
    ...Array.from({ length: 12 }, (_, index) => `field_${index}: value`),
    'last: hidden-field',
    '---',
    '',
    '# Long YAML body',
  ].join('\n');
  const entry = join(root, 'panel.tsx');
  await writeFile(
    entry,
    `
import {agent,annotationValueSchema,definePanel,z} from '@qoggy/paneon/sdk';
import {Button,Markdown,Page,usePageAnnotations} from '@qoggy/paneon/ui';
import {useState} from 'react';
const source=${JSON.stringify(source)}, examples=${JSON.stringify(examples)}, longYaml=${JSON.stringify(longYaml)};
function Panel(){const [example,setExample]=useState(-1);usePageAnnotations({onSubmit:value=>agent.emit('annotations',value)});return <Page title="Frontmatter acceptance"><div data-testid="annotated"><Markdown annotationTarget="document">{source}</Markdown></div><Button onClick={()=>setExample(value=>(value+1)%examples.length)}>Next YAML case</Button><output data-case-index={example}>{example < 0 ? 'No case' : examples[example].id}</output>{example>=0&&<div data-testid="case"><Markdown>{examples[example].source}</Markdown></div>}<div data-testid="off"><Markdown frontmatter="off">{source}</Markdown></div><div data-testid="short"><Markdown>{'---\\nname: short\\n---\\n\\n# Short YAML body'}</Markdown></div><div data-testid="long"><Markdown annotationTarget="long">{longYaml}</Markdown></div></Page>}
export default definePanel({id:'frontmatter-acceptance',requires:{paneon:'${PACKAGE_VERSION}'},input:z.object({}),render:Panel});`,
  );
  service = await startServer(join(root, 'runtime'));
  const panel = await service.runtime.run(entry, root, {}, false);
  browser = await chromium.launch({
    headless: true,
    channel: process.env.PANEON_TEST_BROWSER_CHANNEL ?? 'chrome',
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(15000);
  const errors = [],
    warnings = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.goto(`http://127.0.0.1:${service.descriptor.port}/panels/${panel.instanceId}`);
  const frame = page.frameLocator('iframe');
  const document = frame.getByTestId('annotated');
  const metadata = document.locator('[data-markdown-frontmatter]');
  await metadata.waitFor();
  assert.equal(await metadata.locator('button, details, script').count(), 0);
  assert.match(await metadata.textContent(), /发布中文🙂/);
  assert.match(await metadata.textContent(), /900719925474099312345/);
  assert.equal(await metadata.locator('li').count(), 2);
  assert.equal(await document.getByRole('button', { name: 'Show all', exact: true }).count(), 0);
  await document.getByRole('heading', { name: '正文标题', exact: true }).waitFor();
  assert.equal(await frame.getByTestId('off').locator('[data-markdown-frontmatter]').count(), 0);
  const save = async (selector, quote, comment) => {
    await selectAnnotationText(frame, selector, 0, quote.length);
    await frame.locator('[data-annotation-action]').click();
    await frame.locator('[data-annotation-editor] textarea').fill(comment);
    await frame.locator('[data-annotation-editor] textarea').press('Enter');
    await frame.locator('[data-annotation-editor]').waitFor({ state: 'hidden' });
  };
  await save(
    '[data-testid="annotated"] [data-markdown-frontmatter] > dl > .yaml-entry:first-child > dd .yaml-value [data-source-leaf="yaml"]',
    '发布中文🙂',
    'Metadata annotation',
  );
  await save(
    '[data-testid="annotated"] strong [data-source-leaf]',
    '正文中文🙂',
    'Body annotation',
  );
  const events = async () =>
    (await service.runtime.events(panel.instanceId, 'frontmatter', 100, 0)).events;
  const submit = async () => {
    const receipt = page.waitForResponse(
      (response) => response.url().endsWith('/events') && response.request().method() === 'POST',
    );
    await submitAnnotations(frame);
    assert.equal((await receipt).status(), 200);
  };
  assert.equal((await events()).length, 0);
  await submit();
  const [first] = await events();
  assert.equal(first.type, 'annotations');
  assert.equal(first.payload.annotations.length, 2);
  for (const [index, quote] of ['发布中文🙂', '正文中文🙂'].entries()) {
    const annotation = first.payload.annotations[index];
    assert.deepEqual(annotation.targets, [
      {
        ref: 'document',
        text: { start: source.indexOf(quote), end: source.indexOf(quote) + quote.length, quote },
      },
    ]);
  }
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: 'Locate annotation 1', exact: true }).click();
  await metadata.waitFor();
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: 'Edit annotation 1', exact: true }).click();
  await frame.locator('[data-annotation-editor] textarea').fill('Corrected metadata annotation');
  await frame.locator('[data-annotation-editor] textarea').press('Enter');
  await frame.locator('[data-annotation-editor]').waitFor({ state: 'hidden' });
  await submit();
  const all = await events();
  assert.equal(all.length, 2);
  assert.ok(all[1].id > first.id, 'Custom pages append the event supplied by onSubmit');
  assert.deepEqual(all[0], first, 'Editing cannot rewrite the previously submitted event');
  assert.equal(all[1].payload.annotations[0].comment, 'Corrected metadata annotation');
  assert.deepEqual(
    all[1].payload.annotations.map((x) => x.targets),
    first.payload.annotations.map((x) => x.targets),
  );

  // A directory edit returns to offscreen Markdown body text and opens beside it.
  await document.evaluate((element) => {
    element.style.marginTop = '1200px';
    window.scrollTo(0, 0);
  });
  await assertAnnotationEditorOpensAfterLocate(
    frame,
    '[data-testid="annotated"] strong [data-source-leaf]',
    async () => {
      await openAnnotationDirectory(frame);
      await frame.getByRole('button', { name: 'Edit annotation 2', exact: true }).click();
    },
  );
  const bodyText = document.locator('strong [data-source-leaf]');
  const content = page.frames().find((candidate) => candidate.url().endsWith('/frame.html'));
  await content.waitForFunction(() => {
    const rect = document
      .querySelector('[data-testid="annotated"] strong [data-source-leaf]')
      .getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= window.innerHeight;
  });
  const editor = frame.locator('[data-annotation-editor]');
  const editInput = editor.locator('textarea');
  await editInput.and(frame.locator(':focus')).waitFor();
  assert.equal(await editInput.inputValue(), 'Body annotation');
  await content.waitForFunction(() => {
    const text = document
      .querySelector('[data-testid="annotated"] strong [data-source-leaf]')
      .getBoundingClientRect();
    const editor = document.querySelector('[data-annotation-editor]').getBoundingClientRect();
    return Math.abs(editor.y - text.y) < editor.height + 60 && editor.x < text.right;
  });
  const bodyBox = await bodyText.boundingBox();
  const editBox = await editor.boundingBox();
  assert.ok(Math.abs(editBox.y - bodyBox.y) < editBox.height + 60);
  assert.ok(editBox.x < bodyBox.x + bodyBox.width);
  await editInput.fill('Unsaved body correction');
  await waitForAnnotationScrollIdle(frame);
  const scroll = await bodyText.evaluate(() => window.scrollY);
  await assertEditorBlocksAnnotationNavigation(frame, 1, async () => {
    assert.equal(await bodyText.evaluate(() => window.scrollY), scroll);
    assert.equal((await events()).length, 2, 'Blocked navigation never submits feedback');
  });
  await editInput.press('Escape');
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: 'Edit annotation 2', exact: true }).click();
  assert.equal(
    await editInput.inputValue(),
    'Body annotation',
    'Cancel discards the unsaved buffer',
  );
  await editInput.fill('Saved body correction');
  await editInput.press('Enter');
  await openAnnotationDirectory(frame);
  await frame.getByRole('button', { name: 'Edit annotation 1', exact: true }).click();
  assert.equal(await editInput.inputValue(), 'Corrected metadata annotation');
  await editInput.press('Escape');
  await document.evaluate((element) => {
    element.style.marginTop = '';
  });

  for (const [index, example] of examples.entries()) {
    await frame.getByRole('button', { name: 'Next YAML case', exact: true }).click();
    await frame.locator(`[data-case-index="${index}"]`).waitFor();
    const rendered = frame.getByTestId('case');
    assert.equal(
      await rendered.locator('[data-markdown-frontmatter]').count(),
      example.expected === 'markdown' ? 0 : 1,
      example.id,
    );
    assert.equal(
      await rendered.locator('[data-markdown-frontmatter][data-invalid]').count(),
      example.expected === 'error' ? 1 : 0,
      example.id,
    );
    assert.equal(await rendered.locator('script').count(), 0, example.id);
    if (example.expected === 'error') assert.match(await rendered.textContent(), /./, example.id);
  }
  const short = frame.getByTestId('short');
  assert.equal(await short.getByRole('button', { name: 'Show all', exact: true }).count(), 0);
  const long = frame.getByTestId('long');
  const yaml = long.getByRole('region', { name: 'YAML metadata' });
  const expand = yaml.getByRole('button', { name: 'Show all', exact: true });
  const collapse = yaml.getByRole('button', { name: 'Show less', exact: true });
  await expand.waitFor();
  const clip = long.locator('[data-yaml-viewport]');
  const visibleField = yaml.getByText('visible-field', { exact: true });
  const hiddenField = yaml.getByText('hidden-field', { exact: true });
  const previewHeight = (await clip.boundingBox()).height;
  assert.ok(previewHeight > 0 && previewHeight <= 160);
  assert.equal(
    await clip.evaluate((element) => {
      const { bottom } = element.getBoundingClientRect();
      const range = element.ownerDocument.createRange();
      return [...element.querySelectorAll('[data-source-leaf]')].some((leaf) => {
        range.selectNodeContents(leaf);
        return [...range.getClientRects()].some(
          (rect) => rect.top < bottom && rect.bottom > bottom,
        );
      });
    }),
    false,
    'The preview stops between text lines',
  );
  assert.ok((await visibleField.boundingBox()).y < (await expand.boundingBox()).y);
  assert.ok((await hiddenField.boundingBox()).y > (await expand.boundingBox()).y);
  assert.ok((await long.getByRole('heading').boundingBox()).y - (await clip.boundingBox()).y < 250);
  assert.equal(
    await expand.evaluate((element) => getComputedStyle(element).borderTopColor),
    'rgba(0, 0, 0, 0)',
  );
  const inspectToggle = (button) =>
    button.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
      const { backgroundColor, color } = getComputedStyle(element);
      const icon = element.querySelector('[data-icon="inline-end"]').getBoundingClientRect();
      const text = element.ownerDocument.createRange();
      text.selectNode(element.firstChild);
      const label = text.getBoundingClientRect();
      const offset = Math.abs(icon.y + icon.height / 2 - label.y - label.height / 2);
      return { backgroundColor, color, offset };
    });
  await page.mouse.move(0, 0);
  const collapsedRest = await inspectToggle(expand);
  assert.equal(collapsedRest.backgroundColor, 'rgba(0, 0, 0, 0)');
  await expand.hover();
  const collapsedHover = await inspectToggle(expand);
  assert.notEqual(collapsedHover.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.ok(collapsedHover.offset < 1);
  await expand.press('Enter');
  await collapse.waitFor();
  await page.mouse.move(0, 0);
  const expandedRest = await inspectToggle(collapse);
  assert.equal(expandedRest.backgroundColor, collapsedRest.backgroundColor);
  assert.equal(expandedRest.color, collapsedRest.color);
  await collapse.hover();
  const expandedHover = await inspectToggle(collapse);
  assert.equal(expandedHover.backgroundColor, collapsedHover.backgroundColor);
  assert.equal(expandedHover.color, collapsedHover.color);
  assert.ok(expandedHover.offset < 1);
  await page.mouse.move(0, 0);
  assert.equal((await inspectToggle(collapse)).backgroundColor, expandedRest.backgroundColor);
  assert.ok((await hiddenField.boundingBox()).y < (await collapse.boundingBox()).y);
  const hiddenText = '[data-testid="long"] .yaml-entry:last-child dd [data-source-leaf]';
  await save(hiddenText, 'hidden-field', 'Located inside expanded YAML');
  await collapse.click();
  await expand.waitFor();
  assert.equal((await clip.boundingBox()).height, previewHeight);
  await assertAnnotationEditorOpensAfterLocate(frame, hiddenText, async () => {
    await openAnnotationDirectory(frame);
    await frame.getByRole('button', { name: 'Edit annotation 3', exact: true }).click();
  });
  assert.equal(await editInput.inputValue(), 'Located inside expanded YAML');
  assert.ok((await clip.boundingBox()).height > previewHeight);
  await editInput.press('Escape');
  assert.equal(await collapse.getAttribute('aria-expanded'), 'true');
  assert.ok(warnings.some((warning) => warning.includes('Invalid YAML frontmatter:')));
  assert.deepEqual(errors, []);
  console.log(
    `Markdown frontmatter passed: ${examples.length} shared YAML cases, exact BOM/CRLF/Unicode annotation coordinates, explicit submit/correction, long YAML preview and annotation reveal, literal invalid YAML and frontmatter=off.`,
  );
} finally {
  await browser?.close();
  await service?.stop();
  await rm(root, { recursive: true, force: true });
}
