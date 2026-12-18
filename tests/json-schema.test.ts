import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRegularNode, SchemaTree, type SchemaFragment } from '@stoplight/json-schema-tree';
import { createSchemaModel } from '../dist/ui/json-schema/model.js';
import type { JsonSchemaProps } from '../dist/ui/json-schema/types.js';

function parseSchema(
  schema: JsonSchemaProps['schema'],
  references?: JsonSchemaProps['references'],
) {
  const model = createSchemaModel(schema, references);
  const tree = new SchemaTree(model.renderValueAt(model.root) as SchemaFragment, {
    mergeAllOf: true,
    refResolver: model.resolveRef,
  });
  tree.populate();
  return { model, node: tree.root.children[0] };
}

void test('JSON Schema viewer tree handles scalar schemas, object properties and nested arrays', () => {
  for (const type of ['string', 'integer', 'number', 'null', 'boolean'] as const) {
    const { node } = parseSchema({ type });
    assert.ok(isRegularNode(node));
    assert.equal(node.primaryType, type);
  }
  const { node, model } = parseSchema({
    type: 'object',
    properties: {
      values: {
        type: 'array',
        items: { type: 'object', properties: { amount: { type: 'number', minimum: 1 } } },
      },
      'a b/中~%': { type: ['string', 'null'] },
      forbidden: false,
    },
  });
  assert.ok(isRegularNode(node));
  assert.equal(node.children?.length, 3);
  const values = node.children?.[0];
  assert.ok(values && isRegularNode(values));
  assert.equal(values.primaryType, 'array');
  assert.deepEqual(
    model.nodeLocation(model.root, ['properties', 'values', 'items', 'properties', 'amount']),
    { pointer: '/properties/values/items/properties/amount' },
  );
  const escaped = model.nodeLocation(model.root, ['properties', 'a b/中~%']);
  assert.deepEqual(escaped, { pointer: '/properties/a b~1中~0%' });
  assert.deepEqual(model.valueAt(escaped), { type: ['string', 'null'] });
});

void test('JSON Schema viewer tree displays tuple items, oneOf, anyOf and allOf', () => {
  const tuple = parseSchema({
    type: 'array',
    items: [{ type: 'string' }, { type: 'integer' }],
  }).node;
  assert.ok(isRegularNode(tuple));
  assert.equal(tuple.children?.length, 2);
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    const { node } = parseSchema({
      [keyword]: [
        { title: 'Card', type: 'string' },
        { title: 'Bank', type: 'integer' },
      ],
    });
    assert.ok(isRegularNode(node));
    assert.ok(node.combiners?.includes(keyword as NonNullable<typeof node.combiners>[number]));
    assert.equal(node.children?.length, 2);
  }
  const merged = parseSchema({
    type: 'object',
    allOf: [
      { properties: { city: { type: 'string' } } },
      { properties: { code: { type: 'integer' } } },
    ],
  }).node;
  assert.ok(isRegularNode(merged));
  assert.deepEqual(merged.children?.map((child) => child.subpath.at(-1)).sort(), ['city', 'code']);
});

void test('modern definition references, anchors and recursive schemas retain their identities', () => {
  const { model, node } = parseSchema({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://example.org/tree.json',
    type: 'object',
    $defs: { label: { $anchor: 'label', type: 'string' } },
    properties: { name: { $ref: '#label' }, children: { type: 'array', items: { $ref: '#' } } },
  });
  assert.ok(isRegularNode(node));
  assert.deepEqual(model.effectiveLocation({ pointer: '/properties/name' }), {
    pointer: '/$defs/label',
  });
  assert.deepEqual(model.referencedLocation({ pointer: '/properties/children/items' }), {
    pointer: '',
  });
  assert.deepEqual(
    model.nodeLocation(model.root, ['properties', 'children', 'items', 'properties', 'name']),
    { pointer: '/properties/name' },
  );
});

void test('JSON Schema references resolve in their own documents and preserve original annotation locations', () => {
  const schema = {
    $id: 'https://example.org/schemas/order.json',
    properties: {
      'shipping /~': { $ref: './shipping/address.json' },
      billing: { $ref: './billing/address.json' },
      items: { items: { $ref: '#/definitions/item' } },
    },
    definitions: { item: { properties: { quantity: { type: 'integer' } } } },
  };
  const references = {
    './shipping/address.json': { properties: { city: { $ref: './city.json' } } },
    './billing/address.json': { properties: { city: { $ref: './city.json' } } },
    './shipping/city.json': { type: 'string', pattern: '^A' },
    './billing/city.json': { type: 'string', pattern: '^B' },
  };
  const model = createSchemaModel(schema, references);
  const shipping = model.nodeLocation(model.root, [
    'properties',
    'shipping /~',
    'properties',
    'city',
  ]);
  const billing = model.nodeLocation(model.root, ['properties', 'billing', 'properties', 'city']);
  assert.deepEqual(shipping, {
    pointer: '/properties/city',
    documentUri: './shipping/address.json',
  });
  assert.deepEqual(model.effectiveLocation(shipping), {
    pointer: '',
    documentUri: './shipping/city.json',
  });
  assert.deepEqual(model.valueAt(model.effectiveLocation(billing)), {
    type: 'string',
    pattern: '^B',
  });
  assert.deepEqual(model.nodeLocation(model.root, ['properties', 'shipping /~']), {
    pointer: '/properties/shipping ~1~0',
  });
  assert.deepEqual(
    model.nodeLocation(model.root, ['properties', 'items', 'items', 'properties', 'quantity']),
    { pointer: '/definitions/item/properties/quantity' },
  );
  assert.equal(schema.properties['shipping /~'].$ref, './shipping/address.json');
  assert.equal(references['./shipping/address.json'].properties.city.$ref, './city.json');
});

void test('boolean schemas and reference targets are represented as boolean values', () => {
  assert.equal(createSchemaModel(true, undefined).valueAt({ pointer: '' }), true);
  assert.equal(createSchemaModel(false, undefined).valueAt({ pointer: '' }), false);
  const model = createSchemaModel({ $ref: './deny.json' }, { './deny.json': false });
  assert.equal(model.valueAt(model.effectiveLocation(model.root)), false);
  assert.equal(model.renderValueAt(model.root), false);
  const nested = createSchemaModel(
    { properties: { field: { $ref: './deny.json' } } },
    { './deny.json': false },
  );
  assert.deepEqual(nested.renderValueAt(nested.root), { properties: { field: false } });
  assert.deepEqual(nested.referencedLocation({ pointer: '/properties/field' }), {
    pointer: '',
    documentUri: './deny.json',
  });
});
