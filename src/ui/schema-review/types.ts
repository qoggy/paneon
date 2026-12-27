import type { Ref } from 'react';
import type { JsonValue } from '../../sdk/annotation.js';

export type SchemaStage = 'baseline' | 'proposed';

export type SchemaRelationship = {
  /** A field path such as orders.customer_id or billing.orders.customer_id. */
  from: string;
  to: string;
  /** Count at each endpoint, relative to one row at the other endpoint. */
  cardinality?: { from: string; to: string };
};

export type SchemaSnapshot = {
  ddl: string;
  relations?: SchemaRelationship[];
  /** Application-defined values keyed by table.column or schema.table.column. */
  columns?: Record<string, ColumnDetail>;
};

export type ColumnDetail =
  | { enum: Array<{ value: string | number; description: string }> }
  | {
      json: {
        schema?: Record<string, unknown> | boolean;
        /** JSON or JSONC source, including any explanatory comments. */
        example?: string;
      };
    };

export type SchemaRename = {
  kind: 'table' | 'column' | 'index';
  /** Table name for tables. Table-qualified name for columns and indexes. */
  from: string;
  to: string;
};

export type SchemaReviewLocation =
  | { ddl: SchemaStage; comparison?: true }
  | {
      table: string;
      stage: SchemaStage;
      view: 'merged' | 'comparison';
      item: string;
      version?: 'before' | 'after';
    };

export type SchemaReviewHandle = {
  /** Open the relevant table/version or DDL so the page can locate an annotation. */
  reveal(location: SchemaReviewLocation): Promise<void>;
};

export type SchemaReviewProps<TRef = JsonValue> = {
  dialect: 'mysql' | 'postgres';
  proposed: SchemaSnapshot;
  baseline?: SchemaSnapshot;
  renames?: SchemaRename[];
  className?: string;
  /** Optional references to register in the containing page's annotation session. */
  annotationTarget?: (location: SchemaReviewLocation) => TRef;
  ref?: Ref<SchemaReviewHandle>;
};
