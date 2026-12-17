import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { PACKAGE_VERSION } from '../panel-fixture.ts';
import { startServer } from '../runtime-fixture.ts';
import { brokerage, singleTable, tickets } from '../schema-review-fixtures.ts';
import { annotationTools, selectAnnotationText, submitAnnotations } from './annotation-tools.mjs';

const root = await mkdtemp(join(tmpdir(), 'paneon-schema-review-'));
const cases = {
  tickets,
  brokerage,
  singleTable,
  invalid: { dialect: 'postgres', proposed: { ddl: 'CREATE TABLE broken (' } },
};
let service, browser;
try {
  const entry = join(root, 'panel.tsx');
  await writeFile(
    entry,
    `
    import { useRef, useState } from 'react';
    import { agent, definePanel, isElementAnnotationRef, z } from '@qoggy/paneon/sdk';
    import { Button, SchemaReview, useAnnotations, usePageAnnotations } from '@qoggy/paneon/ui';
    import type { SchemaReviewHandle, SchemaReviewLocation, SchemaReviewProps } from '@qoggy/paneon/ui';
    const cases: Record<string, SchemaReviewProps> = ${JSON.stringify(cases)};
    function Panel() {
      const [example, setExample] = useState('tickets');
      const review = useRef<SchemaReviewHandle>(null);
      const draft = useAnnotations<SchemaReviewLocation>();
      usePageAnnotations<SchemaReviewLocation>({
        adapter: { locate: async ({ ref }) => {
          if (!isElementAnnotationRef(ref)) await review.current?.reveal(ref);
        } },
        onSubmit: async ({ annotations }) => {
          await agent.emit('schema-review-test', annotations.map(({ targets, comment }) => ({ targets, comment })));
        },
      });
      return <>
        <div className="flex gap-2">
          {Object.keys(cases).map(name => <Button key={name} onClick={() => setExample(name)}>{name}</Button>)}
        </div>
        <output className="sr-only" data-draft>{JSON.stringify(draft.value)}</output>
        <SchemaReview {...cases[example]} annotationTarget={location => location} ref={review} />
      </>;
    }
    export default definePanel({ id: 'schema-review-test', requires: { paneon: '${PACKAGE_VERSION}' }, input: z.object({}), render: Panel });
  `,
  );
  service = await startServer(join(root, 'data'));
  const setLanguage = (language) =>
    service.app.inject({
      method: 'POST',
      url: '/api/preferences',
      headers: {
        host: `127.0.0.1:${service.descriptor.port}`,
        authorization: `Bearer ${service.descriptor.controlToken}`,
      },
      payload: { ui: { language } },
    });
  assert.equal((await setLanguage('zh-CN')).statusCode, 200);
  const panel = await service.runtime.run(entry, root, {}, false);
  const artifact = service.runtime.artifact(panel.instanceId, panel.revision);
  assert.ok(artifact);
  assert.ok(artifact.manifest.actions.some(({ id }) => id.endsWith('/index#parseSchemaDdl')));
  for (const asset of artifact.manifest.assets.filter((name) => /\.m?js$/.test(name))) {
    const script = await readFile(join(artifact.directory, 'client', asset), 'utf8');
    assert.doesNotMatch(script, /@dbml\/core|node-sql-parser|ddl-converter/);
  }
  browser = await chromium.launch({
    headless: true,
    channel: process.env.PANEON_TEST_BROWSER_CHANNEL ?? 'chrome',
  });
  const page = await browser.newPage({ viewport: { width: 1320, height: 920 } });
  const errors = [];
  const externalRequests = [];
  const origin = `http://127.0.0.1:${service.descriptor.port}`;
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('http**/*', async (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    externalRequests.push(route.request().url());
    await route.abort();
  });
  await page.goto(`${origin}/panels/${panel.instanceId}`);
  const frame = page.frameLocator('iframe');
  const component = frame.locator('[data-slot="schema-review"]');
  const details = component.getByRole('complementary', { name: '表结构详情' });
  const button = (name) => frame.getByRole('button', { name, exact: true });
  const graph = component.getByRole('region', { name: '表关系', exact: true });
  const separator = component.getByRole('separator', { name: '调整关系图和详情的宽度' });
  const heading = (name) => details.getByRole('heading', { name, exact: true });
  const annotated = annotationTools(frame, page);
  const readDraft = async () => JSON.parse(await frame.locator('[data-draft]').textContent());
  await button('查看 support_tickets').waitFor();
  assert.match(await details.getByRole('heading').textContent(), /tickets.*support_tickets/);
  const subject = details.getByRole('row').filter({ hasText: 'subject' });
  assert.match(await subject.textContent(), /varchar\(32\).*varchar\(64\)/);
  assert.match(
    await details.getByRole('row').filter({ hasText: 'status' }).textContent(),
    /不可空.*可空/,
  );
  assert.match(
    await details.getByRole('row').filter({ hasText: 'created_at' }).textContent(),
    /可空.*不可空/,
  );
  assert.match(
    await details.getByRole('region', { name: '键与索引' }).textContent(),
    /status_idx.*ticket_status_idx.*created_at/,
  );
  assert.equal(await details.getByText('键与索引', { exact: true }).count(), 0);
  assert.equal(await subject.evaluate((row) => getComputedStyle(row.cells[0]).fontSize), '12px');

  const link = button('高亮关系 support_tickets.contact_id → contacts.id');
  assert.match(await link.getAttribute('aria-description'), /0\.\.1.*0\.\.N/);
  await link.press('Enter');
  assert.equal(await link.getAttribute('aria-pressed'), 'true');
  assert.equal(await graph.locator('[data-relation-endpoint="true"]').count(), 2);
  assert.equal(await subject.isVisible(), true);

  await separator.waitFor();
  const widths = async () => {
    const boxes = await Promise.all([graph.boundingBox(), details.boundingBox()]);
    return boxes.map(({ width }) => Math.round(width));
  };
  async function drag(dx) {
    const { x, y, width } = await separator.boundingBox();
    await page.mouse.move(x + width / 2, y + 135);
    await page.mouse.down();
    await page.mouse.move(x + width / 2 + dx, y + 135, { steps: 14 });
    await page.mouse.up();
  }
  const initial = await widths();
  await drag(-215);
  const expandedFields = await widths();
  assert.ok(expandedFields[1] > initial[1] + 190);
  await drag(350);
  const expandedGraph = await widths();
  assert.ok(expandedGraph[0] > expandedFields[0] + 320);
  await separator.press('ArrowLeft');
  const editedWidths = await widths();
  assert.ok(editedWidths[1] > expandedGraph[1]);

  await button('查看整份 DDL').click();
  const diff = component.getByRole('region', { name: '整份 DDL' });
  await diff.locator('[data-diff-source]').waitFor();
  await separator.waitFor({ state: 'hidden' });
  await button('返回表结构').click();
  await separator.waitFor();
  assert.deepEqual(await widths(), editedWidths);

  await component.getByRole('tab', { name: '前后对照', exact: true }).click();
  const baseline = component.getByRole('region', { name: '基准版本关系图' });
  const proposed = component.getByRole('region', { name: '待审方案关系图' });
  await baseline.getByRole('button', { name: '查看 tickets', exact: true }).click();
  await heading('tickets').waitFor();
  assert.equal(
    await baseline
      .getByRole('button', { name: '查看 tickets', exact: true })
      .getAttribute('aria-pressed'),
    'true',
  );
  assert.equal(
    await proposed
      .getByRole('button', { name: '查看 support_tickets', exact: true })
      .getAttribute('aria-pressed'),
    'false',
  );
  assert.equal(
    await proposed.getByRole('button', { name: '查看 legacy_ticket_logs', exact: true }).count(),
    0,
  );
  assert.equal(
    await baseline.getByRole('button', { name: '查看 ticket_events', exact: true }).count(),
    0,
  );
  assert.equal(
    await details.getByRole('row').filter({ hasText: 'legacy_tag' }).getAttribute('data-change'),
    'removed',
  );
  assert.equal(await details.getByText('external_ref', { exact: true }).count(), 0);

  const legacyRow = details.getByRole('row').filter({ hasText: 'legacy_tag' });
  await legacyRow.evaluate((row) => row.setAttribute('data-test-annotation-row', 'legacy'));
  await selectAnnotationText(
    frame,
    '[data-test-annotation-row="legacy"] td:first-child code',
    0,
    10,
  );
  await annotated.write('Check the deprecated field');
  await annotated.save();
  const target = (await readDraft()).annotations[0].targets[0];
  assert.deepEqual(target.ref, {
    table: 'tickets',
    stage: 'baseline',
    view: 'comparison',
    item: 'column:legacy_tag:name',
  });
  assert.equal(target.text.quote, 'legacy_tag');

  await proposed.getByRole('button', { name: '查看 support_tickets', exact: true }).click();
  await heading('support_tickets').waitFor();
  assert.equal(
    await details.getByRole('row').filter({ hasText: 'external_ref' }).getAttribute('data-change'),
    'added',
  );
  assert.equal(await details.getByText('legacy_tag', { exact: true }).count(), 0);
  await button('查看整份 DDL').click();
  const changedDeclaration = [
    '[data-slot="schema-review"]',
    '[data-code-side="new"][data-line="2"]',
  ].join(' ');
  const declarationPrefix = 'CREATE TABLE '.length;
  await selectAnnotationText(
    frame,
    changedDeclaration,
    declarationPrefix,
    declarationPrefix + 'support_tickets'.length,
  );
  await annotated.write('Check the renamed table in SQL');
  await annotated.save();
  const ddlTarget = (await readDraft()).annotations[1].targets[0];
  assert.deepEqual(ddlTarget.ref, { ddl: 'proposed', comparison: true });
  assert.equal(ddlTarget.text.quote, 'support_tickets');
  await annotated.locate(1);
  await heading('tickets').waitFor();
  await annotated.locate(2);
  await diff.locator('[data-diff-source]').waitFor();
  await button('返回表结构').click();
  await submitAnnotations(frame);
  const { events } = await service.runtime.events(panel.instanceId, 'schema-review-test', 10, 0);
  assert.equal(events[0].payload[0].targets[0].ref.table, 'tickets');
  assert.deepEqual(events[0].payload[1].targets[0].ref, { ddl: 'proposed', comparison: true });

  await page.setViewportSize({ width: 820, height: 920 });
  await separator.waitFor({ state: 'hidden' });
  assert.equal((await widths())[0], (await widths())[1]);

  await button('singleTable').click();
  await heading('fulfillment_order').waitFor();
  assert.equal(await component.getByRole('separator').count(), 0);
  assert.equal(await details.getByRole('row').count(), 31);
  const scroller = details.getByRole('region', { name: '字段', exact: true });
  const { scrollHeight, clientHeight, position } = await scroller.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
    position: getComputedStyle(element.querySelector('thead th')).position,
  }));
  assert.ok(scrollHeight > clientHeight);
  assert.equal(position, 'sticky');
  await button('查看整份 DDL').click();
  const originalCode = diff.locator('pre');
  await originalCode.waitFor();
  assert.match(await originalCode.textContent(), /audit_field_28/);
  await button('返回表结构').click();

  await button('brokerage').click();
  await button('查看 Brokerage platform').waitFor();
  assert.equal(await graph.getByRole('button', { name: /^高亮关系 / }).count(), 3);
  await button('查看 bank_account').click();
  assert.match(
    await details.getByRole('row').filter({ hasText: 'bank_account_number' }).textContent(),
    /Brokerage account number/,
  );

  await button('invalid').click();
  await component.getByRole('alert').getByText('DDL 解析失败', { exact: true }).waitFor();
  assert.equal((await setLanguage('en')).statusCode, 200);
  await component.getByRole('alert').getByText('Unable to parse DDL', { exact: true }).waitFor();
  await button('View full DDL').click();
  await component.getByRole('region', { name: 'Full DDL' }).locator('pre').waitFor();
  await button('Back to schema').click();
  await button('View full DDL').waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(externalRequests, []);

  const markdownEntry = join(root, 'markdown-only.tsx');
  await writeFile(
    markdownEntry,
    `import { definePanel, z } from '@qoggy/paneon/sdk';
    import { Markdown } from '@qoggy/paneon/ui';
    export default definePanel({ id: 'markdown-only', requires: { paneon: '${PACKAGE_VERSION}' }, input: z.object({}), render: () => <Markdown>Review notes</Markdown> });`,
  );
  const markdownPanel = await service.runtime.run(markdownEntry, root, {}, false);
  const markdownArtifact = service.runtime.artifact(
    markdownPanel.instanceId,
    markdownPanel.revision,
  );
  assert.ok(markdownArtifact);
  assert.ok(
    markdownArtifact.manifest.actions.some(({ id }) => id.endsWith('/markdown#readLocalFile')),
  );
  const serverDirectory = join(markdownArtifact.directory, 'server');
  for (const asset of (await readdir(serverDirectory, { recursive: true })).filter((name) =>
    /\.m?js$/.test(name),
  )) {
    assert.doesNotMatch(
      await readFile(join(serverDirectory, asset), 'utf8'),
      /@dbml\/core|node-sql-parser|ddl-converter/,
    );
  }
  console.log(
    'SchemaReview browser passed: DDL and field diffs, relation highlighting, resizing, version selection, annotations, 30 columns, MySQL, and localization.',
  );
} finally {
  await browser?.close();
  await service?.stop();
  await rm(root, { recursive: true, force: true });
}
