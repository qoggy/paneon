// v4.16.5 publishes declarations but its package exports omit the types entry.
// Describe the public Viewer props used by Paneon until upstream exposes them.
declare module '@stoplight/json-schema-viewer' {
  import type { ComponentType, ReactNode } from 'react';
  import type {
    SchemaFragment,
    SchemaNode,
    SchemaTreeRefDereferenceFn,
  } from '@stoplight/json-schema-tree';

  export const JsonSchemaViewer: ComponentType<{
    schema: SchemaFragment;
    defaultExpandedDepth?: number;
    resolveRef?: SchemaTreeRefDereferenceFn;
    renderRowAddon?: (props: { schemaNode: SchemaNode; nestingLevel: number }) => ReactNode;
    emptyText?: string;
  }>;
}
