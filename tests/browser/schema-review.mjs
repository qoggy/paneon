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
const json = {
  example: '{ "city": "杭州" } // 收货城市',
  schema: { type: 'object', properties: { city: { type: 'string', description: '收货城市' } } },
};
function orderDetails(after) {
  const schema = {
    type: 'object',
    required: ['packages'],
    properties: {
      packages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            weight: {
              type: after ? 'integer' : 'string',
              description: after ? '重量（克）' : '带单位的重量',
            },
          },
        },
      },
    },
  };
  const address = JSON.stringify(
    {
      name: '张三',
      deliveries: Array.from({ length: 24 }, (_, i) => ({
        id: i,
        city: after && i === 20 ? '上海' : '杭州',
      })),
    },
    null,
    2,
  );
  const example = after ? '{ "weight": 250 } // 克' : '{ "weight": "250g" }';
  return {
    ddl: 'CREATE TABLE orders (status varchar(16), delivery_plan text, extra json, receiver_info text, note text);',
    columns: {
      'orders.status': {
        enum: [
          { value: after ? 'SHIPPED' : 'CREATED', description: after ? '已发货' : '已创建' },
          { value: 'PAID', description: after ? '支付成功，待发货' : '已支付' },
          { value: 'CLOSED', description: '已关闭' },
        ],
      },
      'orders.delivery_plan': { json: { schema } },
      'orders.extra': { json: { example, schema } },
      'orders.receiver_info': { json: { example: address } },
      'orders.note': { json: after ? { schema: json.schema } : { example } },
    },
  };
}
function publicOrders(after, reverse = false) {
  const states = [
    { value: 'PENDING', description: '待处理' },
    { value: 'REVIEWING', description: '待处理' },
  ];
  return {
    ddl: `CREATE TABLE public.orders (status varchar(20), channel ${after ? 'varchar(10)' : 'int'}, payload jsonb);`,
    columns: {
      'public.orders.status': { enum: reverse ? states.reverse() : states },
      'public.orders.channel': { enum: [{ value: after ? '0' : 0, description: '默认' }] },
      'public.orders.payload': { json: { example: after ? '{"fee": 2}' : '{"fee": 1}' } },
    },
  };
}
const pg = { dialect: 'postgres', baseline: publicOrders(false), proposed: publicOrders(true) };
const cases = {
  pg,
  reordered: { ...pg, proposed: publicOrders(true, true) },
  changes: { dialect: 'mysql', baseline: orderDetails(false), proposed: orderDetails(true) },
  tickets: {
    ...tickets,
    baseline: {
      ...tickets.baseline,
      columns: {
        'tickets.status': { enum: [{ value: 'open', description: '未处理' }] },
        'tickets.internal_note': { json: { example: JSON.stringify({ city: '上海' }, null, 2) } },
        'tickets.legacy_tag': { json: { example: '["old"]' } },
      },
    },
    proposed: {
      ...tickets.proposed,
      columns: {
        'support_tickets.status': { enum: [{ value: 'open', description: '处理中' }] },
        'support_tickets.agent_note': {
          json: {
            example: JSON.stringify({ city: '杭州' }, null, 2),
            schema: {
              ...json.schema,
              properties: {
                ...json.schema.properties,
                shipment: {
                  type: 'object',
                  properties: {
                    instructionsForInternationalDeliveryAndCustomsClearance: { type: 'string' },
                  },
                },
              },
            },
          },
        },
        'support_tickets.external_ref': { json },
      },
    },
  },
  columns: {
    dialect: 'mysql',
    proposed: {
      ddl: `CREATE TABLE orders (
        id bigint PRIMARY KEY,
        status int COMMENT '订单状态',
        receiver_info text COMMENT '收货地址',
        metadata json,
        extra varchar(255)
      );`,
      columns: {
        'orders.status': { enum: [{ value: 0, description: '待支付' }] },
        'orders.receiver_info': { json: { example: json.example } },
        'orders.metadata': { json: { schema: false } },
      },
    },
  },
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
  // Expanded details can repeat the column name and contain their own table rows.
  const fieldRows = details.locator(
    '.schema-review-field-table > tbody > tr:not(.schema-review-column-detail)',
  );
  const fieldRow = (name) => fieldRows.filter({ hasText: name });
  const subject = fieldRow('subject');
  assert.match(await subject.textContent(), /varchar\(32\).*varchar\(64\)/);
  assert.match(await fieldRow('status').textContent(), /不可空.*可空/);
  assert.match(await fieldRow('created_at').textContent(), /可空.*不可空/);
  assert.match(
    await details.getByRole('region', { name: '键与索引' }).textContent(),
    /status_idx.*ticket_status_idx.*created_at/,
  );
  assert.equal(await details.getByText('键与索引', { exact: true }).count(), 0);
  assert.equal(await subject.evaluate((row) => getComputedStyle(row.cells[0]).fontSize), '12px');

  const status = button('support_tickets.status 枚举 1');
  const note = button('support_tickets.agent_note JSON');
  const external = button('support_tickets.external_ref JSON');
  await status.click();
  const values = details.getByRole('table', { name: 'support_tickets.status' });
  assert.deepEqual(await values.getByRole('columnheader').allTextContents(), ['存储值', '含义']);
  assert.deepEqual(await values.getByRole('cell').allTextContents(), ['open', '未处理→处理中']);
  await note.click();
  await external.click();
  const tabs = (column) => details.getByRole('tablist', { name: 'support_tickets.' + column });
  await tabs('agent_note').getByRole('tab', { name: '结构' }).click();
  await details.locator('[data-slot="json-schema"]').getByText('收货城市').first().waitFor();
  // Narrow the details pane using the diagram splitter before measuring the long field.
  await separator.press('ArrowRight');
  await separator.press('ArrowRight');
  const tree = details.locator('[data-slot="json-schema"]');
  await tree.getByText('instructionsForInternationalDeliveryAndCustomsClearance').waitFor();
  assert.ok(
    await tree.evaluate((element) => {
      const scroller = element.parentElement;
      const table = element.closest('[data-slot="table-container"]');
      return (
        scroller.scrollWidth > scroller.clientWidth &&
        getComputedStyle(scroller).overflowX === 'auto' &&
        table.scrollWidth <= table.clientWidth
      );
    }),
    'Only the schema should scroll horizontally',
  );
  await separator.press('ArrowLeft');
  await separator.press('ArrowLeft');
  assert.equal(await tabs('external_ref').getByRole('tab', { selected: true }).innerText(), '示例');
  assert.match(await details.locator('pre').innerText(), /\/\/ 收货城市/);
  await selectAnnotationText(frame, '[data-test="property-description"]', 0, 4);
  await annotated.write('Confirm the JSON field');
  await annotated.save();
  assert.equal(
    (await readDraft()).annotations[0].targets[0].ref.item,
    'detail:agent_note:schema:/properties/city/description',
  );
  await note.click();
  await annotated.locate(1);
  await details.locator('[data-test="property-description"]').waitFor();
  assert.equal(await external.getAttribute('aria-expanded'), 'true');
  await annotated.remove(1);
  await external.click();
  assert.equal(await note.getAttribute('aria-expanded'), 'true');
  assert.equal(await status.getAttribute('aria-expanded'), 'true');
  await note.click();
  await status.click();
  await button('tickets.legacy_tag JSON').click();
  assert.match(await details.locator('pre').innerText(), /old/);
  await button('tickets.legacy_tag JSON').click();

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

  // The inline JSON diff stays mounted while the DDL is open. Both have a new line 2.
  await note.click();
  const newLine = '[data-code-side="new"][data-line="2"]';
  assert.match(await details.locator(newLine).textContent(), /杭州/);
  assert.equal(await fieldRow('agent_note').getAttribute('data-change'), 'modified');
  await button('查看整份 DDL').click();
  const diff = component.getByRole('region', { name: '整份 DDL' });
  await diff.locator('[data-diff-source]').waitFor();
  const changedDeclaration = `[data-slot="schema-review"] [aria-label="整份 DDL"] ${newLine}`;
  assert.match(
    await frame.locator(changedDeclaration).textContent(),
    /CREATE TABLE support_tickets/,
  );
  await separator.waitFor({ state: 'hidden' });
  await button('返回表结构').click();
  await separator.waitFor();
  assert.deepEqual(await widths(), editedWidths);
  await note.click();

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
  assert.equal(await fieldRow('legacy_tag').getAttribute('data-change'), 'removed');
  assert.equal(await details.getByText('external_ref', { exact: true }).count(), 0);

  await button('tickets.status 枚举 1').click();
  const baselineValues = details.getByRole('table', { name: 'tickets.status' });
  assert.deepEqual(await baselineValues.getByRole('cell').allTextContents(), ['open', '未处理']);
  await button('tickets.status 枚举 1').click();
  const legacyRow = fieldRow('legacy_tag');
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
  assert.equal(await fieldRow('external_ref').getAttribute('data-change'), 'added');
  assert.equal(await details.getByText('legacy_tag', { exact: true }).count(), 0);
  await status.click();
  assert.deepEqual(await values.getByRole('cell').allTextContents(), ['open', '处理中']);
  await status.click();
  await button('查看整份 DDL').click();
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

  await button('columns').click();
  await heading('orders').waitFor();
  assert.equal(await details.getByRole('button', { name: /orders\./ }).count(), 3);
  await button('orders.status 枚举 1').click();
  await button('orders.metadata JSON').click();
  await button('orders.receiver_info JSON').click();
  assert.equal(await details.getByRole('tab').count(), 0);
  await details.getByText('false', { exact: true }).waitFor();
  assert.match(await details.locator('pre').innerText(), /收货城市/);
  const enumSelector = '[aria-label="orders.status"] tbody tr td:first-child';
  await selectAnnotationText(frame, enumSelector, 0, 1);
  await annotated.write('Check stored value');
  await annotated.save();
  await button('orders.status 枚举 1').click();
  await annotated.locate(3);
  await details.getByText('待支付', { exact: true }).waitFor();

  await button('changes').click();
  const delivery = button('orders.delivery_plan JSON');
  await delivery.waitFor();
  const changeOf = (name) =>
    fieldRow(name).locator('td:first-child > code').getAttribute('data-change');
  for (const name of ['status', 'delivery_plan', 'extra', 'receiver_info']) {
    assert.equal(await changeOf(name), 'modified');
  }
  assert.equal(await changeOf('note'), null);
  assert.equal(await delivery.getAttribute('aria-expanded'), 'false');
  await button('orders.status 枚举 3').click();
  const enumRows = details.getByRole('table', { name: 'orders.status' }).locator('tbody tr');
  assert.deepEqual(await enumRows.allTextContents(), [
    'CREATED已创建',
    'PAID已支付→支付成功，待发货',
    'CLOSED已关闭',
    'SHIPPED已发货',
  ]);
  assert.deepEqual(
    await enumRows.evaluateAll((rows) => rows.map((row) => row.dataset.change ?? null)),
    ['removed', 'modified', null, 'added'],
  );
  const color = (name) =>
    details.getByText(name, { exact: true }).evaluate((el) => getComputedStyle(el).color);
  assert.equal(await color('PAID'), await color('status'));
  assert.notEqual(await color('CLOSED'), await color('status'));
  await delivery.click();
  const before = details.locator('[data-schema-side="before"]');
  const after = details.locator('[data-schema-side="after"]');
  await before.getByText('带单位的重量').waitFor();
  await after.getByText('重量（克）').waitFor();
  for (const side of [before, after]) {
    assert.equal(
      await side
        .getByText('packages', { exact: true })
        .evaluate(
          (el) =>
            el.getBoundingClientRect().left -
            el.closest('[data-schema-side]').getBoundingClientRect().left,
        ),
      32,
    );
  }
  assert.equal(
    await before
      .getByText('weight', { exact: true })
      .evaluate((el) => getComputedStyle(el).overflowWrap),
    'normal',
  );
  const split = details.getByRole('separator', { name: '调整变更前和变更后的宽度' });
  const widthOf = async (side) => (await side.boundingBox()).width;
  const original = await widthOf(before);
  await split.press('ArrowRight');
  const resized = await widthOf(before);
  assert.ok(resized > original);
  await selectAnnotationText(
    frame,
    '[data-schema-side="before"] [data-test="property-description"]',
    0,
    6,
  );
  await annotated.write('Check old weight units');
  await annotated.save();
  assert.equal((await readDraft()).annotations.at(-1).targets[0].ref.version, 'before');
  await button('隐藏变更前').click();
  await button('显示变更前').waitFor();
  assert.ok((await widthOf(after)) > original * 1.9);
  await annotated.locate(4);
  await before.getByText('带单位的重量').waitFor();
  assert.ok(Math.abs((await widthOf(before)) - resized) < 1);
  await annotated.remove(4);
  await button('隐藏变更后').click();
  await button('显示变更后').click();
  assert.ok(Math.abs((await widthOf(before)) - resized) < 1);
  await button('orders.extra JSON').click();
  const source = details.locator('[data-diff-scroll="unified"]');
  await source.waitFor();
  assert.match(await source.innerText(), /250g/);
  assert.match(await source.innerText(), /克/);
  await details.getByRole('tab', { name: '结构' }).click();
  await after.nth(1).getByText('重量（克）').waitFor();
  assert.equal(await split.count(), 2);
  const extraBefore = before.nth(1);
  const extraAfter = after.nth(1);
  await split.nth(1).press('ArrowRight');
  const extraWidth = await widthOf(extraBefore);
  assert.ok(extraWidth > (await widthOf(extraAfter)));
  await extraBefore.getByRole('button', { name: '隐藏变更前' }).click();
  await details.getByRole('tab', { name: '示例' }).click();
  await details.getByRole('tab', { name: '结构' }).click();
  await extraAfter.getByRole('button', { name: '显示变更前' }).click();
  await extraBefore.getByText('带单位的重量').waitFor();
  assert.ok(Math.abs((await widthOf(extraBefore)) - extraWidth) < 1);

  const receiver = button('orders.receiver_info JSON');
  await receiver.click();
  await source.waitFor();
  assert.equal(await delivery.getAttribute('aria-expanded'), 'true');
  const contextLine = '[data-code-side="new"][data-line="2"]';
  assert.equal(await source.locator(contextLine).count(), 0);
  await button('隐藏未改动行').click();
  await selectAnnotationText(frame, contextLine, 3, 7);
  await annotated.write('Check recipient name');
  await annotated.save();
  await receiver.click();
  await annotated.locate(4);
  await source.locator(contextLine).waitFor();
  assert.match(await source.locator(contextLine).innerText(), /name/);
  await source.locator('[data-line="52"]').scrollIntoViewIfNeeded();
  const toolbar = details.locator('[data-diff-header]');
  assert.ok(Math.abs(await toolbar.evaluate((el) => el.getBoundingClientRect().top)) < 1);
  await annotated.remove(4);

  await button('pg').click();
  await button('orders.channel 枚举 1').click();
  assert.deepEqual(
    await details
      .getByRole('table', { name: 'orders.channel' })
      .getByRole('cell')
      .allTextContents(),
    ['0', '默认', '"0"', '默认'],
  );
  assert.equal(await changeOf('payload'), 'modified');
  await button('orders.payload JSON').click();
  assert.match(await source.innerText(), /fee/);
  await button('orders.status 枚举 2').click();
  await selectAnnotationText(
    frame,
    '[aria-label="orders.status"] tbody tr:first-child td:last-child',
    0,
    3,
  );
  await annotated.write('Review PENDING');
  await annotated.save();
  const saved = (await readDraft()).annotations.at(-1).targets[0].ref.item;
  assert.match(saved, /PENDING/);
  await button('reordered').click();
  assert.equal(await enumRows.last().innerText(), 'PENDING\t待处理');
  await annotated.locate(4);
  await annotated.remove(4);

  await button('singleTable').click();
  await heading('fulfillment_order').waitFor();
  assert.equal(await component.getByRole('separator').count(), 0);
  assert.equal(await fieldRows.count(), 30);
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
  assert.match(await fieldRow('bank_account_number').textContent(), /Brokerage account number/);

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
    'SchemaReview browser passed: independent enum and JSON details, enum and JSONC changes, resizable schema pairs, DDL and field diffs, relation highlighting, resizing, expanded diagram navigation, version selection, annotations, 30 columns, MySQL, and localization.',
  );
} finally {
  await browser?.close();
  await service?.stop();
  await rm(root, { recursive: true, force: true });
}
