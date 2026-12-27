import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { brokerage, tickets } from './schema-review-fixtures.ts';
import type { GraphInput } from '../src/ui/schema-review/graph-model';
import type { parseSchemaDdl as ParseSchemaDdl } from '../dist/ui/schema-review/index.js';

const library = new URL('../dist/ui/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('paneon-actions.json', library), 'utf8')) as {
  modules: Record<string, { id: string; serverModule: string; exportName: string }[]>;
};
const declaration = manifest.modules['./schema-review/index.js'].find(({ id }) =>
  id.endsWith('/schema-review/index#parseSchemaDdl'),
);
assert.ok(declaration);
const serverActions = (await import(new URL(declaration.serverModule, library).href)) as Record<
  string,
  typeof ParseSchemaDdl
>;
const action = serverActions[declaration.exportName];
const { compareSnapshots, graphTables, mergeSnapshots, relationKey } = (await import(
  '../dist/ui/schema-review/' + 'graph-model.js'
)) as typeof import('../src/ui/schema-review/graph-model');

function parseDdl(input: Parameters<typeof action>[0]) {
  return action.handler({ signal: new AbortController().signal }, action.input.parse(input));
}

async function convertDdl(input: Parameters<typeof action>[0]) {
  const result = await parseDdl(input);
  assert.ok(result.ok);
  return result;
}

function changesOf({ baseline, proposed, renames }: GraphInput) {
  assert.ok(baseline);
  return compareSnapshots(baseline, proposed, renames);
}

void test('MySQL joins without foreign keys infer only single-column uniqueness; external fields share a source', async () => {
  const { graph, notices } = await convertDdl(brokerage);
  assert.deepEqual(notices, []);
  const { tables, relations } = graph.proposed;
  assert.equal(relations.length, 3);
  assert.deepEqual(relations[0].cardinality, { from: '0..N', to: '0..1' });
  assert.equal(relations[0].foreignKey, undefined);
  assert.equal(relations[1].cardinality, undefined);
  assert.equal(relations[2].cardinality, undefined);
  assert.equal(tables[0].columns[0].type?.toLowerCase(), 'bigint unsigned');
  assert.equal(tables[0].columns[0].increment, true);
  assert.equal(tables[0].columns[1].description, 'Brokerage account number');
  assert.equal(tables[0].columns[1].type?.toLowerCase(), 'varchar(64) collate utf8mb4_bin');
  assert.deepEqual(
    tables[1].indexes?.map(({ columns }) => columns),
    [
      ['bank_account_number', 'ledger_type', 'category_code'],
      ['bank_account_number', 'market', 'category_code'],
    ],
  );
  const nodes = graphTables(graph.proposed);
  assert.equal(nodes.get('Brokerage platform')?.external, true);
  assert.deepEqual(nodes.get('Clearing platform')?.columns, [{ name: 'account_number' }]);
});

void test('MySQL charset literals in CHECK do not turn unchanged columns and joins into changes', async () => {
  const snapshot = (baseline: boolean) => ({
    ddl: `CREATE TABLE interest (
  id bigint unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,
  interest_uuid char(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
  ${baseline ? '' : 'category_code varchar(64) COLLATE utf8mb4_bin NOT NULL,'}
  note text
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE payment (
  interest_uuid char(36) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
  category_code varchar(64) COLLATE utf8mb4_bin,
  CONSTRAINT ck_source CHECK ((category_code IS NOT NULL)${baseline ? " AND (category_code = _utf8mb4'INTEREST')" : ''})
);
CREATE TABLE category (code varchar(64) COLLATE utf8mb4_bin PRIMARY KEY);`,
    relations: [{ from: 'payment.category_code', to: 'category.code' }],
  });
  const { graph, notices } = await convertDdl({
    dialect: 'mysql',
    baseline: snapshot(true),
    proposed: snapshot(false),
  });
  const changes = changesOf(graph);
  assert.deepEqual(changes.fields.get('interest'), new Map([['category_code', 'added']]));
  assert.equal(changes.fields.get('payment')?.size, 0);
  assert.equal(changes.tables.get('payment'), 'modified');
  assert.equal(changes.tables.has('category'), false);
  assert.equal(changes.relations.size, 0);
  assert.deepEqual(notices, []);
  assert.ok(graph.baseline);
  assert.equal(graph.baseline.tables[0].columns[0].type, 'bigint UNSIGNED');
  assert.equal(
    graph.baseline.tables[1].checks?.[0].expression,
    "(category_code IS NOT NULL) AND (category_code = _utf8mb4'INTEREST')",
  );
  assert.deepEqual(graph.baseline.relations[0].cardinality, { from: '0..N', to: '0..1' });
});

void test('MySQL column and table checks ignore parentheses in literals and comments', async () => {
  const { graph, notices } = await convertDdl({
    dialect: 'mysql',
    proposed: {
      ddl: `CREATE TABLE labels (
  code varchar(64) COLLATE utf8mb4_bin CHECK (code <> _utf8mb4')'),
  amount bigint unsigned COMMENT 'CHECK (ignored)',
  CONSTRAINT ck_amount check ((amount > 0) /* ) */ AND code <> _utf8mb4'('),
  next_id bigint unsigned
);`,
    },
  });
  assert.deepEqual(notices, []);
  const table = graph.proposed.tables[0];
  assert.equal(table.checks?.length, 2);
  assert.equal(table.columns[1].description, 'CHECK (ignored)');
  assert.equal(table.columns[2].type, 'bigint UNSIGNED');
});

void test('supplied cardinality wins, unknown local fields leave other relations and DDL usable', async () => {
  const { graph, notices } = await convertDdl({
    ...brokerage,
    proposed: {
      ...brokerage.proposed,
      relations: [
        { ...brokerage.proposed.relations[0], cardinality: { from: '0..N', to: '1' } },
        { from: 'bank_account.missing', to: 'Other platform.account_number' },
      ],
    },
  });
  assert.deepEqual(
    graph.proposed.relations.map(({ cardinality }) => cardinality),
    [{ from: '0..N', to: '1' }],
  );
  assert.equal(graph.proposed.tables.length, 2);
  assert.match(notices[0].en, /bank_account\.missing/);
});

void test('DDL name hints align table, column, index and relationship changes', async () => {
  const { graph } = await convertDdl(tickets);
  const changes = changesOf(graph);
  assert.deepEqual(
    changes.tables,
    new Map([
      ['support_tickets', 'modified'],
      ['legacy_ticket_logs', 'removed'],
      ['ticket_events', 'added'],
    ]),
  );
  assert.deepEqual(
    changes.fields.get('support_tickets'),
    new Map([
      ['subject', 'modified'],
      ['status', 'modified'],
      ['created_at', 'modified'],
      ['agent_note', 'modified'],
      ['legacy_tag', 'removed'],
      ['external_ref', 'added'],
    ]),
  );
  assert.equal(changes.names.baselineTable('support_tickets'), 'tickets');
  assert.equal(changes.names.index('tickets', 'status_idx'), 'ticket_status_idx');
  const key = relationKey({ from: 'support_tickets.contact_id', to: 'contacts.id' });
  assert.equal(changes.relations.get(key), 'modified');
  assert.deepEqual(changes.previousRelations.get(key)?.cardinality, { from: '0..1', to: '1' });
  assert.deepEqual(graph.proposed.relations[0].cardinality, { from: '0..N', to: '1' });
  assert.ok(graph.baseline);
  const merged = mergeSnapshots(graph.baseline, graph.proposed, changes);
  assert.equal(
    merged.tables.some(({ name }) => name === 'tickets'),
    false,
  );
  assert.equal(merged.relations.length, 3);
});

void test('explicit join-table change yields one removed and two added field-to-field relationships', async () => {
  const { graph } = await convertDdl({
    dialect: 'postgres',
    baseline: {
      ddl: 'CREATE TABLE orders (id bigint PRIMARY KEY); CREATE TABLE invoices (id bigint PRIMARY KEY, order_id bigint REFERENCES orders(id));',
    },
    proposed: {
      ddl: `CREATE TABLE orders (id bigint PRIMARY KEY);
CREATE TABLE invoices (id bigint PRIMARY KEY);
CREATE TABLE invoice_orders (
  order_id bigint REFERENCES orders(id),
  invoice_id bigint REFERENCES invoices(id),
  PRIMARY KEY(order_id, invoice_id)
);`,
    },
  });
  assert.deepEqual([...changesOf(graph).relations.values()], ['removed', 'added', 'added']);
  assert.deepEqual(graph.proposed.tables[2].keys?.[0].columns, ['order_id', 'invoice_id']);
});

void test('PostgreSQL partial unique indexes retain their predicate and do not imply global uniqueness', async () => {
  const { graph } = await convertDdl({
    dialect: 'postgres',
    proposed: {
      ddl: `CREATE TABLE parent (id bigint PRIMARY KEY);
CREATE TABLE child (id bigint PRIMARY KEY, parent_id bigint NOT NULL REFERENCES parent(id), active boolean);
CREATE UNIQUE INDEX active_parent_unique ON child(parent_id) WHERE active = true;`,
    },
  });
  const index = graph.proposed.tables[1].indexes?.[0];
  assert.ok(index?.definition);
  assert.match(index.definition, /WHERE.*active/i);
  assert.equal(index.global, undefined);
  assert.notEqual(graph.proposed.relations[0].cardinality?.from, '0..1');
});

void test('empty snapshots are usable and SQL syntax errors are returned in both languages', async () => {
  assert.deepEqual(
    (await convertDdl({ dialect: 'postgres', proposed: { ddl: '' } })).graph.proposed.tables,
    [],
  );
  const result = await parseDdl({
    dialect: 'postgres',
    proposed: { ddl: 'CREATE TABLE broken (' },
  });
  assert.equal(result.ok, false);
  assert.ok(typeof result.error !== 'string');
  assert.match(result.error['zh-CN'], /待审 DDL 解析失败/);
  assert.match(result.error.en, /Could not parse the proposed DDL/);
});

void test('the action reuses unchanged snapshots and refreshes changed relationship metadata', async () => {
  const first = await convertDdl(tickets);
  const equivalent = await convertDdl(structuredClone(tickets));
  assert.strictEqual(equivalent.graph.proposed, first.graph.proposed);
  assert.strictEqual(equivalent.graph.baseline, first.graph.baseline);
  const changed = await convertDdl({
    ...tickets,
    proposed: {
      ...tickets.proposed,
      relations: [{ from: 'support_tickets.missing', to: 'contacts.id' }],
    },
    renames: [],
  });
  assert.strictEqual(changed.graph.baseline, first.graph.baseline);
  assert.notStrictEqual(changed.graph.proposed, first.graph.proposed);
  assert.equal(changed.graph.renames, undefined);
  assert.match(changed.notices[0].en, /support_tickets\.missing/);
});

void test('detail comparisons use renamed field paths and typed enum values', () => {
  const snapshot = (table: string, column: string) => ({
    tables: [{ name: table, columns: [{ name: column }] }],
    relations: [],
  });
  const changes = compareSnapshots(
    snapshot('shop.sales', 'state'),
    snapshot('shop.orders', 'status'),
    [
      { kind: 'table', from: 'shop.sales', to: 'shop.orders' },
      { kind: 'column', from: 'shop.sales.state', to: 'shop.orders.status' },
    ],
    {
      baseline: { 'shop.sales.state': { enum: [{ value: 0, description: 'Pending' }] } },
      proposed: { 'shop.orders.status': { enum: [{ value: '0', description: 'Pending' }] } },
    },
  );
  assert.deepEqual(changes.details.get('shop.orders.status'), {
    kind: 'enum',
    rows: [
      { value: 0, description: 'Pending', change: 'removed' },
      { value: '0', description: 'Pending', change: 'added' },
    ],
  });
});

void test('only comparable detail changes mark unchanged DDL, including boolean schemas', () => {
  const columns = ['status', 'same', 'one_side', 'mixed', 'changed'].map((name) => ({ name }));
  const snapshot = { tables: [{ name: 'orders', columns }], relations: [] };
  const values = [
    { value: 'NEW', description: 'New' },
    { value: 'DONE', description: 'Done' },
  ];
  const changes = compareSnapshots(snapshot, snapshot, [], {
    baseline: {
      'orders.status': { enum: values },
      'orders.same': { json: { schema: { type: 'string', maxLength: 32 } } },
      'orders.mixed': { json: { example: '{}' } },
      'orders.changed': { json: { schema: false, example: '{}' } },
    },
    proposed: {
      'orders.status': { enum: [...values].reverse() },
      'orders.same': { json: { schema: { maxLength: 32, type: 'string' } } },
      'orders.one_side': { json: { schema: true } },
      'orders.mixed': { json: { schema: { type: 'object' } } },
      'orders.changed': { json: { schema: true, example: '{}' } },
    },
  });
  assert.deepEqual(changes.tables, new Map([['orders', 'modified']]));
  assert.deepEqual(changes.fields.get('orders'), new Map([['changed', 'modified']]));
  assert.deepEqual(changes.details.get('orders.changed'), {
    kind: 'json',
    previous: { schema: false },
  });
});
