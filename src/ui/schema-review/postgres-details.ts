import pg from 'node-sql-parser/build/postgresql.js';

type Identifier = { db?: string | null; table: string };
type PostgresIndex = Omit<pg.Create, 'table' | 'index_columns'> & {
  table: Identifier;
  index_columns?: Array<{
    type?: string;
    column?: { expr?: { value?: string } };
    order_by?: string;
    nulls?: string;
    collate?: unknown;
    opclass?: unknown;
  }>;
  include?: unknown;
  where?: unknown;
  with?: unknown;
  tablespace?: unknown;
};

type Constraint = {
  constraint_type?: string;
  definition?: Array<{ type?: string; column?: { expr?: { value?: string } } }>;
};

const marker = '__paneon_index_target__';

export function postgresDetails(sql: string) {
  try {
    const parser = new pg.Parser();
    const ast = parser.astify(sql);
    const statements = Array.isArray(ast) ? ast : [ast];
    const indexes = new Map<string, { definition?: string; global: boolean }>();
    const generated = new Map<string, string>();
    const uniqueColumns = new Set<string>();
    let unsupportedAlter = false;
    function addUniqueConstraint(table: Identifier, constraint: Constraint) {
      if (!constraint.constraint_type?.startsWith('unique') || constraint.definition?.length !== 1)
        return;
      const column = constraint.definition[0];
      if (column.type === 'column_ref' && column.column?.expr?.value)
        uniqueColumns.add(`${tablePath(table)}.${column.column.expr.value}`);
    }
    for (const statement of statements) {
      if (statement.type === 'alter') {
        const table = Array.isArray(statement.table) ? statement.table[0] : undefined;
        for (const item of statement.expr as {
          resource?: string;
          action?: string;
          create_definitions?: Constraint;
        }[]) {
          if (
            item.resource === 'column' ||
            (item.resource === 'constraint' && item.action !== 'add')
          )
            unsupportedAlter = true;
          if (table && 'table' in table && item.action === 'add' && item.create_definitions)
            addUniqueConstraint(table, item.create_definitions);
        }
      }
      if (statement.type !== 'create') continue;
      if (statement.keyword === 'index') {
        const index = statement as PostgresIndex;
        const indexName = typeof index.index === 'string' ? index.index : index.index?.name;
        if (!indexName || !index.table?.table) continue;
        let definition: string | undefined;
        if (
          index.where ||
          index.include ||
          index.index_using ||
          index.with ||
          index.tablespace ||
          index.index_columns?.some(
            (column) => column.nulls || column.order_by || column.collate || column.opclass,
          )
        ) {
          // Ask the SQL parser to format the index body with a unique table name.
          const formatted = parser.sqlify({
            ...statement,
            table: { db: null, table: marker },
          });
          const separator = `"${marker}"`;
          const position = formatted.indexOf(separator);
          if (position >= 0) definition = formatted.slice(position + separator.length).trim();
        }
        const columns = index.index_columns;
        const column = columns?.[0];
        const field = column?.column?.expr?.value;
        const global =
          index.index_type === 'unique' &&
          !index.where &&
          (!index.index_using || index.index_using.type === 'btree') &&
          columns?.length === 1 &&
          column?.type === 'column_ref' &&
          !column.collate &&
          !column.opclass &&
          Boolean(field);
        indexes.set(`${tablePath(index.table)}.${indexName}`, {
          definition,
          global,
        });
        if (global && field) uniqueColumns.add(`${tablePath(index.table)}.${field}`);
      }
      if (statement.keyword === 'table' && Array.isArray(statement.table)) {
        const table = statement.table[0];
        if (!table) continue;
        for (const definition of statement.create_definitions ?? []) {
          if (definition.resource === 'constraint')
            addUniqueConstraint(table, definition as Constraint);
          if (definition.resource !== 'column') continue;
          const item = definition as unknown as {
            column?: { column?: { expr?: { value?: string } } };
            generated?: { expr?: unknown; storage_type?: string };
          };
          const column = item.column?.column?.expr?.value;
          if (!column || !item.generated?.expr) continue;
          const storage = item.generated.storage_type;
          generated.set(
            `${tablePath(table)}.${column}`,
            `GENERATED ALWAYS AS (${parser.exprToSQL(item.generated.expr)})${storage ? ` ${storage.toUpperCase()}` : ''}`,
          );
        }
      }
    }
    return { indexes, generated, uniqueColumns, unsupportedAlter };
  } catch {
    return;
  }
}

function tablePath({ db, table }: Identifier) {
  return db && db !== 'public' ? `${db}.${table}` : table;
}
