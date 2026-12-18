import { pathToPointer, pointerToPath } from '@stoplight/json';
import type { SchemaTreeRefDereferenceFn } from '@stoplight/json-schema-tree';
import type { JsonSchemaLocation, JsonSchemaProps } from './types';

export type SchemaValue = JsonSchemaProps['schema'];
type SchemaObject = Record<string, unknown>;

const rootUri = 'https://paneon.invalid/schema.json';
const schemaMaps = [
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
  'dependencies',
];
const schemaChildren = [
  'items',
  'prefixItems',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
  'additionalItems',
  'additionalProperties',
  'propertyNames',
  'contains',
  'unevaluatedItems',
  'unevaluatedProperties',
  'contentSchema',
];

export function isSchemaObject(value: unknown): value is SchemaObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function childLocation(
  location: JsonSchemaLocation,
  ...path: (string | number)[]
): JsonSchemaLocation {
  return {
    ...location,
    pointer: location.pointer + decodeURIComponent(pathToPointer(path).slice(1)),
  };
}

/** Stoplight's pointer helpers use the URI-fragment form. The public location uses JSON Pointer. */
export function schemaPointerToPath(pointer: string) {
  return pointerToPath(`#${encodeURIComponent(pointer).replaceAll('%2F', '/')}`);
}

function locationKey(location: JsonSchemaLocation) {
  return JSON.stringify([location.documentUri, location.pointer]);
}

function resolveUri(value: string, base: string): string | undefined {
  return URL.canParse(value, base) ? new URL(value, base).href : undefined;
}

function documentBase(value: SchemaValue, retrievalUri: string) {
  if (typeof value === 'boolean') return retrievalUri;
  const id =
    value.$id ??
    (typeof value.$schema === 'string' && value.$schema.includes('draft-04')
      ? value.id
      : undefined);
  return typeof id === 'string' ? (resolveUri(id, retrievalUri) ?? retrievalUri) : retrievalUri;
}

/** The viewer caches references by string. Normalize each reference against its own document base. */
export function createSchemaModel(schema: SchemaValue, references: JsonSchemaProps['references']) {
  const root: JsonSchemaLocation = { pointer: '' };
  const base = documentBase(schema, rootUri);
  const documents = new Map<string | undefined, SchemaValue>();
  const resources = new Map<string, JsonSchemaLocation>();
  const objectLocations = new WeakMap<object, JsonSchemaLocation>();
  const schemaLocations = new Set<string>();
  const rendered = new Map<string, unknown>();

  function visit(value: unknown, location: JsonSchemaLocation, currentBase: string) {
    if (typeof value === 'boolean' || isSchemaObject(value))
      schemaLocations.add(locationKey(location));
    if (!isSchemaObject(value)) return;
    objectLocations.set(value, location);
    const nextBase = documentBase(value, currentBase);
    if (nextBase !== currentBase || location.pointer === '') resources.set(nextBase, location);
    if (typeof value.$anchor === 'string')
      resources.set(new URL(`#${value.$anchor}`, nextBase).href, location);
    if (typeof value.$ref === 'string') value.$ref = resolveUri(value.$ref, nextBase) ?? value.$ref;
    for (const key of schemaMaps) {
      const children = value[key];
      if (isSchemaObject(children)) {
        for (const [name, child] of Object.entries(children))
          visit(child, childLocation(location, key, name), nextBase);
      }
    }
    for (const key of schemaChildren) {
      const child = value[key];
      if (Array.isArray(child))
        child.forEach((item, index) => visit(item, childLocation(location, key, index), nextBase));
      else if (child !== undefined) visit(child, childLocation(location, key), nextBase);
    }
  }

  function addDocument(value: SchemaValue, retrievalUri: string, documentUri?: string) {
    const copy = structuredClone(value);
    const location = documentUri === undefined ? root : { pointer: '', documentUri };
    documents.set(documentUri, copy);
    resources.set(retrievalUri, location);
    visit(copy, location, retrievalUri);
  }

  addDocument(schema, rootUri);
  for (const [uri, value] of Object.entries(references ?? {})) {
    const resolvedUri = resolveUri(uri, base);
    if (resolvedUri !== undefined) addDocument(value, resolvedUri, uri);
  }

  function valueAt(location: JsonSchemaLocation): unknown {
    let value: unknown = documents.get(location.documentUri);
    for (const segment of schemaPointerToPath(location.pointer)) {
      value =
        value !== null && typeof value === 'object'
          ? (value as Record<string, unknown>)[String(segment)]
          : undefined;
    }
    return value;
  }

  function referenceLocation(ref: string): JsonSchemaLocation | undefined {
    const uri = resolveUri(ref, base);
    if (!uri) return;
    const exact = resources.get(uri);
    if (exact) return exact;
    const url = new URL(uri);
    const hash = url.hash;
    url.hash = '';
    const resource = resources.get(url.href);
    if (resource && (!hash || hash.startsWith('#/'))) {
      const location = hash ? childLocation(resource, ...pointerToPath(hash)) : resource;
      if (valueAt(location) !== undefined) return location;
    }
  }

  function referencedLocation(location: JsonSchemaLocation): JsonSchemaLocation | undefined {
    const value = valueAt(location);
    return isSchemaObject(value) && typeof value.$ref === 'string'
      ? referenceLocation(value.$ref)
      : undefined;
  }

  function effectiveLocation(location: JsonSchemaLocation): JsonSchemaLocation {
    const seen = new Set<string>();
    for (let target = referencedLocation(location); target; target = referencedLocation(location)) {
      const key = locationKey(target);
      if (seen.has(key)) break;
      seen.add(key);
      location = target;
    }
    return location;
  }

  /** Stoplight handles direct boolean subschemas, but its dereferencer expects an object. */
  function renderValueAt(location: JsonSchemaLocation): unknown {
    const key = locationKey(location);
    if (rendered.has(key)) return rendered.get(key);
    const value = valueAt(location);
    if (!isSchemaObject(value)) return value;
    const target = valueAt(effectiveLocation(location));
    if (typeof target === 'boolean') return target;
    const copy = { ...value };
    rendered.set(key, copy);
    objectLocations.set(copy, location);
    for (const name of schemaMaps) {
      const children = value[name];
      if (isSchemaObject(children)) {
        copy[name] = Object.fromEntries(
          Object.keys(children).map((child) => [
            child,
            renderValueAt(childLocation(location, name, child)),
          ]),
        );
      }
    }
    for (const name of schemaChildren) {
      const child = value[name];
      if (Array.isArray(child))
        copy[name] = child.map((_, index) => renderValueAt(childLocation(location, name, index)));
      else if (child !== undefined) copy[name] = renderValueAt(childLocation(location, name));
    }
    return copy;
  }

  function nodeLocation(
    view: JsonSchemaLocation,
    path: readonly (string | number)[],
    fragment?: unknown,
  ) {
    let location = view;
    for (const part of path) location = childLocation(effectiveLocation(location), part);
    if (valueAt(location) !== undefined) return location;
    // Composition can generate rows that have no literal tree path. Their source object may still be known.
    return isSchemaObject(fragment) ? (objectLocations.get(fragment) ?? view) : view;
  }

  function containingSchema(location: JsonSchemaLocation): JsonSchemaLocation {
    const path = schemaPointerToPath(location.pointer);
    while (path.length && !schemaLocations.has(locationKey(location))) {
      path.pop();
      location = { ...location, pointer: decodeURIComponent(pathToPointer(path).slice(1)) };
    }
    return location;
  }

  const resolveRef: SchemaTreeRefDereferenceFn = ({ source, pointer }) => {
    const reference = `${source ?? ''}${pointer ?? ''}`;
    const location = referenceLocation(reference);
    const value = location && renderValueAt(location);
    if (value === undefined) throw new Error(`Unresolved reference: ${reference}`);
    return value as ReturnType<SchemaTreeRefDereferenceFn>;
  };

  return {
    root,
    valueAt,
    renderValueAt,
    resolveRef,
    referenceLocation,
    referencedLocation,
    effectiveLocation,
    nodeLocation,
    containingSchema,
  };
}

export type SchemaModel = ReturnType<typeof createSchemaModel>;
