# SchemaReview

## Use when

Review SQL tables, their relationships, or changes between two complete DDL snapshots.

## Import

```ts
import {
  SchemaReview,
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
        account_number varchar(64) NOT NULL
      );
    `,
    relations: [{ from: 'transactions.account_number', to: 'accounts.account_number' }],
  }}
/>
```

With [page annotations](../authoring.md#annotations) enabled, `annotationTarget` maps a component location to the page's annotation reference. The page's adapter can call `ref.current?.reveal(location)` to open the relevant table version or DDL.
