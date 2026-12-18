import type { Ref } from 'react';
import type { JsonValue } from '../../sdk/annotation.js';

export type JsonSchemaLocation = {
  /** JSON Pointer in the original document. The empty string selects its root. */
  pointer: string;
  /** The external document's URI key in references. Omitted for the root document. */
  documentUri?: string;
};

export type JsonSchemaHandle = {
  /** Open and scroll to a schema location. */
  reveal(location: JsonSchemaLocation): Promise<void>;
};

export type JsonSchemaProps<TRef = JsonValue> = {
  /** Parsed JSON Schema. True and false are also valid schemas. */
  schema: Record<string, unknown> | boolean;
  /** Parsed external documents, keyed by URI. Relative keys are resolved against the root base URI. */
  references?: Readonly<Record<string, Record<string, unknown> | boolean>>;
  /** Initial number of expanded child levels. Defaults to 1. Use 0 to collapse child structures. */
  defaultExpandedDepth?: number;
  /** Map a schema location to the page's own text-annotation reference. */
  annotationTarget?: (location: JsonSchemaLocation) => TRef;
  className?: string;
  ref?: Ref<JsonSchemaHandle>;
};
