# SchemaReview

## Use when

Review SQL tables, their relationships, or changes between two complete DDL snapshots.

## Import

```ts
import {
  SchemaReview,
  type ColumnDetail,
  type SchemaReviewProps,
  type SchemaReviewHandle,
  type SchemaReviewLocation,
  type SchemaRelationship,
  type SchemaRename,
  type SchemaSnapshot,
} from '@qoggy/paneon/ui';
```

## Props

```ts
type SchemaReviewProps<TRef> = {
  dialect: 'mysql' | 'postgres';
  proposed: SchemaSnapshot;
  baseline?: SchemaSnapshot;
  renames?: SchemaRename[];
  className?: string;
  annotationTarget?: (location: SchemaReviewLocation) => TRef;
  ref?: Ref<SchemaReviewHandle>;
};

type SchemaSnapshot = {
  ddl: string; // complete schema DDL for this snapshot
  relations?: SchemaRelationship[];
  columns?: Record<string, ColumnDetail>; // table.column or schema.table.column
};

type ColumnDetail =
  | { enum: Array<{ value: string | number; description: string }> }
  | {
      json: {
        schema?: Record<string, unknown> | boolean; // parsed JSON Schema
        example?: string; // JSON or JSONC source text
      };
    };

type SchemaRelationship = {
  from: string; // table.column or schema.table.column
  to: string;
  cardinality?: { from: string; to: string }; // matches at each endpoint per row at the other endpoint
};

type SchemaRename = {
  kind: 'table' | 'column' | 'index';
  from: string; // baseline name
  to: string; // proposed name
};

type SchemaReviewHandle = {
  reveal(location: SchemaReviewLocation): Promise<void>;
};
```

`SchemaReview` renders field-to-field relationships, table fields, constraints, indexes, and the original DDL. Providing `baseline` also enables combined and separate snapshot views and a diff of the original DDL.

Use `renames` to pair objects across snapshots. Use table names for table renames and table-qualified names for column and index renames. For example, a rename from `tickets.note` to `support_tickets.agent_note` can accompany a table rename from `tickets` to `support_tickets`.

Single-column foreign keys in the DDL appear automatically. Use `relations` in each snapshot to describe associations maintained by application code or involving external systems. A relationship to a table absent from the snapshot appears as a link to an external node. An endpoint may appear in more than one relationship. Composite foreign keys appear in a parser notice and remain available in the original DDL.

Explicit `cardinality` values express the intended counts. The component also infers counts from supported foreign keys and compatible MySQL joins. An inferred count describes the constraints visible in the DDL. For example, uniqueness gives an upper bound of one match.

`columns` supplies application-level details for each snapshot using that version's field names. Each field expands independently. An enum shows stored values and meanings. JSON can show an example, a structure, or both in separate tabs. Fields without details keep their usual presentation.

The combined view compares enum entries by stored value, shows changes to JSON examples inline, and places changed schemas side by side. Only details supplied in both snapshots are compared. Otherwise, surviving fields show the proposed details and removed fields show the baseline details. Separate views use their own snapshot. Detail changes highlight the field and table without changing the DDL.

```tsx
<SchemaReview
  dialect="mysql"
  proposed={{
    ddl: `
      CREATE TABLE accounts (
        id bigint PRIMARY KEY,
        account_number varchar(64) NOT NULL UNIQUE
      );
      CREATE TABLE transactions (
        id bigint PRIMARY KEY,
        account_number varchar(64) NOT NULL,
        status varchar(16) NOT NULL,
        receipt text
      );
    `,
    relations: [{ from: 'transactions.account_number', to: 'accounts.account_number' }],
    columns: {
      'transactions.status': {
        enum: [
          { value: 'PENDING', description: 'Awaiting payment' },
          { value: 'PAID', description: 'Payment received' },
        ],
      },
      'transactions.receipt': {
        json: {
          schema: { type: 'object', properties: { fee: { type: 'number' } } },
          example: `{
  "fee": 0.25 // Processing fee in the transaction currency
}`,
        },
      },
    },
  }}
/>
```

With [page annotations](../authoring.md#annotations) enabled, `annotationTarget` maps a component location to the page's annotation reference. The page's adapter can call `ref.current?.reveal(location)` to open the relevant table version, column detail or DDL.
