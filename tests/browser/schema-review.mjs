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
const tableNames = Array.from({ length: 16 }, (_, i) => `workflow_configuration_${i}`);
const dense = {
  dialect: 'postgres',
  proposed: {
    ddl: tableNames
      .map(
        (name) =>
          `CREATE TABLE ${name} (id bigint PRIMARY KEY, parent_id bigint, owner_id bigint);`,
      )
      .join('\n'),
    relations: [
      ...tableNames.slice(1).flatMap((name, i) => [
        { from: `${name}.parent_id`, to: `${tableNames[i]}.id` },
        { from: `${name}.owner_id`, to: `${tableNames[0]}.id` },
      ]),
      {
        from: `${tableNames[0]}.parent_id`,
        to: `${tableNames[0]}.id`,
        cardinality: { from: '0..N', to: '0..1' },
      },
    ],
  },
};
const cases = {
  tickets,
  brokerage,
  singleTable,
  dense,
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

  await page.setViewportSize({ width: 1320, height: 920 });
  await button('dense').click();
  const diagram = component.getByRole('region', { name: '待审关系图', exact: true });
  await diagram.locator('.schema-review-graph-card').last().waitFor();
  assert.equal(await diagram.locator('.schema-review-graph-card').count(), tableNames.length);
  assert.equal(await diagram.getByRole('button', { name: /^高亮关系 / }).count(), 31);
  const fitBounds = () =>
    diagram.evaluate((element) => {
      const drawing = element.querySelector('.schema-review-graph-stage').getBoundingClientRect();
      return {
        zoom: Number(element.querySelector('.schema-review-graph-stage').style.zoom),
        width: drawing.width,
        height: drawing.height,
        clientWidth: element.clientWidth,
        clientHeight: element.clientHeight,
        scrollWidth: element.scrollWidth,
        scrollHeight: element.scrollHeight,
      };
    });
  const fit = await fitBounds();
  assert.ok(fit.zoom < 1);
  assert.ok(fit.width <= fit.clientWidth + 1 && fit.height <= fit.clientHeight + 1);
  assert.ok(fit.scrollWidth <= fit.clientWidth + 1 && fit.scrollHeight <= fit.clientHeight + 1);
  await button('放大').click();
  assert.ok((await fitBounds()).zoom > fit.zoom);
  await button('缩小').click();
  assert.ok(Math.abs((await fitBounds()).zoom - fit.zoom) < 0.01);
  const selected = diagram.getByRole('button', { name: `查看 ${tableNames[12]}`, exact: true });
  await selected.click();
  await heading(tableNames[12]).waitFor();
  await button('定位当前表').click();
  assert.ok((await fitBounds()).zoom >= 1);
  const selectedBox = await selected.boundingBox();
  const diagramBox = await diagram.boundingBox();
  assert.ok(selectedBox.x >= diagramBox.x && selectedBox.y >= diagramBox.y);
  assert.ok(selectedBox.x + selectedBox.width <= diagramBox.x + diagramBox.width + 1);
  assert.ok(selectedBox.y + selectedBox.height <= diagramBox.y + diagramBox.height + 1);
  const pan = await diagram.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    for (let y = bounds.top + 12; y < bounds.bottom - 12; y += 24) {
      for (let x = bounds.left + 12; x < bounds.right - 12; x += 24) {
        const target = element.ownerDocument.elementFromPoint(x, y);
        if (target && element.contains(target) && !target.closest('button, [role="button"]')) {
          return {
            x: x - bounds.left,
            y: y - bounds.top,
            dx: element.scrollLeft > 100 ? 90 : -90,
            before: element.scrollLeft,
          };
        }
      }
    }
  });
  assert.ok(pan);
  await page.mouse.move(diagramBox.x + pan.x, diagramBox.y + pan.y);
  await page.mouse.down();
  await page.mouse.move(diagramBox.x + pan.x + pan.dx, diagramBox.y + pan.y, { steps: 8 });
  await page.mouse.up();
  assert.ok(Math.abs((await diagram.evaluate((element) => element.scrollLeft)) - pan.before) > 60);
  await button('适应画布').click();
  assert.ok(Math.abs((await fitBounds()).zoom - fit.zoom) < 0.01);

  const expand = button('展开图表');
  await expand.click();
  const viewer = frame.getByRole('dialog', { name: '待审关系图', exact: true });
  const expanded = viewer.getByRole('region', { name: '待审关系图', exact: true });
  await expanded.waitFor();
  assert.ok((await expanded.boundingBox()).width > diagramBox.width + 300);
  assert.equal(await expanded.locator('.schema-review-graph-card').count(), tableNames.length);
  assert.equal(await expanded.getByRole('button', { name: /^高亮关系 / }).count(), 31);
  const readExpandedZoom = () =>
    expanded
      .locator('.schema-review-graph-stage')
      .evaluate((element) => Number(element.style.zoom));
  const expandedFit = await readExpandedZoom();
  assert.ok(expandedFit > fit.zoom);
  const zoomIn = viewer.getByRole('button', { name: '放大', exact: true });
  await zoomIn.click();
  assert.ok((await readExpandedZoom()) > expandedFit);
  await viewer.getByRole('button', { name: '适应画布', exact: true }).click();
  assert.ok(Math.abs((await readExpandedZoom()) - expandedFit) < 0.01);
  const expandedTable = expanded.getByRole('button', {
    name: `查看 ${tableNames[3]}`,
    exact: true,
  });
  await expandedTable.click();
  assert.equal(await expandedTable.getAttribute('aria-pressed'), 'true');
  await zoomIn.focus();
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'hidden' });
  await heading(tableNames[3]).waitFor();
  assert.ok(await expand.evaluate((element) => element === document.activeElement));
  assert.ok(Math.abs((await fitBounds()).zoom - fit.zoom) < 0.01);
  await expand.click();
  await viewer.getByRole('button', { name: '关闭大图', exact: true }).click();
  await viewer.waitFor({ state: 'hidden' });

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
    'SchemaReview browser passed: DDL and field diffs, relation highlighting, resizing, expanded diagram navigation, version selection, annotations, 30 columns, MySQL, and localization.',
  );
} finally {
  await browser?.close();
  await service?.stop();
  await rm(root, { recursive: true, force: true });
}
