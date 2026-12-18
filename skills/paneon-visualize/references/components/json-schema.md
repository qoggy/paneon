# JsonSchema

## Use when

Render a JSON Schema with nested fields, constraints and references for reading and text annotations.

## Import

```ts
import {
  JsonSchema,
  type JsonSchemaProps,
  type JsonSchemaLocation,
  type JsonSchemaHandle,
} from '@qoggy/paneon/ui';
```

## Props

```ts
type JsonSchemaProps<TRef> = {
  schema: Record<string, unknown> | boolean; // required; parsed Schema object or true/false
  references?: Readonly<Record<string, Record<string, unknown> | boolean>>; // parsed referenced documents, keyed by URI
  defaultExpandedDepth?: number; // default 1: expand the first child level; 0 collapses nested structures
  annotationTarget?: (location: JsonSchemaLocation) => TRef; // enable text annotations in a page annotation session
  className?: string;
  ref?: Ref<JsonSchemaHandle>;
};

type JsonSchemaLocation = {
  pointer: string; // RFC 6901 JSON Pointer in the original document; '' refers to its root
  documentUri?: string; // original document key in references; omitted for the root schema
};

type JsonSchemaHandle = {
  reveal(location: JsonSchemaLocation): Promise<void>; // open and scroll to the specified location
};
```

Supply already parsed documents. The root schema and references are resolved in memory. Reference URI keys may be absolute or relative to the root schema's base URI. A reference is resolved against the current schema resource's base URI, including its `$id` when present.

```tsx
<JsonSchema
  schema={{
    $id: 'https://example.org/schemas/order.json',
    type: 'object',
    properties: {
      address: { $ref: './address.json' },
    },
  }}
  references={{
    'https://example.org/schemas/address.json': {
      type: 'object',
      properties: { city: { type: 'string' } },
    },
  }}
  annotationTarget={(location) => ({ schema: 'order', ...location })}
/>
```

The component uses Stoplight JSON Schema Viewer. It displays its supported keywords and combination rules. A reference that is unavailable in the supplied documents is shown as unresolved.

With [page annotations](../authoring.md#annotations) enabled, `annotationTarget` maps selected rendered text to its original schema location. Quote offsets address the rendered text of that location. A reference occurrence and the contents of the referenced definition have different source locations. Use the page adapter to call `ref.current?.reveal(location)` when restoring a location that is hidden. Combine `JsonSchema` with `CodeBlock` when showing the original JSON alongside the structure.
