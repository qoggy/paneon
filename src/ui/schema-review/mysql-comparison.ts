import mysql from 'node-sql-parser/build/mysql.js';

type ColumnDefinition = Omit<mysql.CreateColumnDefinition, 'collate'> & {
  collate?: { collate?: { name?: string } } | null;
  generated?: { expr: unknown; storage_type?: string };
};

type MySqlIndex = Omit<mysql.CreateIndexDefinition, 'definition'> & {
  definition: { column?: string; suffix?: string; order_by?: string }[];
  constraint_type?: string;
  constraint?: string;
};

export type ColumnMetadata = {
  comparisonType?: string;
  typeSuffix?: string;
  generated?: string;
};

const integerTypes = new Set(['TINYINT', 'SMALLINT', 'MEDIUMINT', 'INT', 'INTEGER', 'BIGINT']);

function comparisonType(column: ColumnDefinition, tableCollation?: string) {
  const { dataType, length, suffix } = column.definition;
  if (
    integerTypes.has(dataType) &&
    (!suffix || suffix.every((value) => value === 'UNSIGNED' || value === 'ZEROFILL'))
  ) {
    return suffix?.length ? `${dataType} ${suffix.join(' ')}` : dataType;
  }

  if ((dataType !== 'CHAR' && dataType !== 'VARCHAR') || !length || suffix?.length) return;
  const collation =
    column.collate?.collate?.name ??
    (!column.collate && !column.character_set ? tableCollation : undefined);
  if (collation) return `${dataType}(${length}) COLLATE ${collation.toLowerCase()}`;
}

export function mysqlDdlMetadata(sql: string) {
  // Version-dependent statements and schema changes can override CREATE TABLE.
  if (/\/\*!|\/\*M!/.test(sql)) return;
  try {
    const parser = new mysql.Parser();
    const ast = parser.astify(sql);
    const statements = Array.isArray(ast) ? ast : [ast];
    const fields = new Map<string, ColumnMetadata>();
    const indexes = new Map<string, string>();
    const tables = new Set<string>();
    const unsupportedAlter = statements.some(
      (statement) =>
        statement.type === 'alter' &&
        (statement.expr as { resource?: string }[] | undefined)?.some(
          ({ resource }) => resource === 'column',
        ),
    );
    const comparableSchema = statements.every(
      (statement) =>
        statement.type === 'create' &&
        (statement.keyword === 'table' || statement.keyword === 'index'),
    );
    for (const statement of statements) {
      if (
        statement.type !== 'create' ||
        statement.keyword !== 'table' ||
        !statement.create_definitions
      )
        continue;
      const table = Array.isArray(statement.table) ? statement.table[0] : undefined;
      if (!table) return;
      const name = table.db && table.db !== 'public' ? `${table.db}.${table.table}` : table.table;
      if (tables.has(name)) return;
      tables.add(name);
      const options = statement.table_options as
        { keyword: string; value?: { value?: string } }[] | undefined;
      const defaultCollation = options?.find(
        (option) => option.keyword === 'collate' || option.keyword === 'default collate',
      )?.value?.value;

      for (const definition of statement.create_definitions) {
        if (definition.resource !== 'column') {
          const index = definition as MySqlIndex;
          const indexName = index.index ?? index.constraint;
          if (
            indexName &&
            (index.constraint_type?.startsWith('unique') || index.resource === 'index') &&
            index.definition.some(({ suffix, order_by }) => suffix || order_by)
          ) {
            const columns = index.definition.map(
              ({ column, suffix, order_by }) =>
                `${column ?? ''}${suffix ?? ''}${order_by ? ` ${order_by.toUpperCase()}` : ''}`,
            );
            indexes.set(`${name}.${indexName}`, `(${columns.join(', ')})`);
          }
          continue;
        }
        const item = definition as ColumnDefinition;
        if (!('column' in item.column)) continue;
        const column = item.column.column;
        if (typeof column !== 'string' || column.includes('.')) continue;
        const compareType =
          comparableSchema &&
          comparisonType(item, typeof defaultCollation === 'string' ? defaultCollation : undefined);
        const modifiers = Array.isArray(item.definition.suffix) ? item.definition.suffix : [];
        const charset = item.character_set?.value as string | { value?: string } | undefined;
        const encoding = typeof charset === 'string' ? charset : charset?.value;
        const textType = /^(?:CHAR|VARCHAR|(?:TINY|MEDIUM|LONG)?TEXT|ENUM|SET)$/.test(
          item.definition.dataType,
        );
        const collation =
          item.collate?.collate?.name ??
          (!encoding && textType && typeof defaultCollation === 'string'
            ? defaultCollation
            : undefined);
        const typeSuffix = [
          ...modifiers,
          encoding && `CHARACTER SET ${encoding}`,
          collation && `COLLATE ${collation}`,
        ]
          .filter(Boolean)
          .join(' ');
        fields.set(`${name}.${column}`, {
          comparisonType: compareType || undefined,
          typeSuffix: typeSuffix || undefined,
          generated:
            item.generated &&
            `GENERATED ALWAYS AS (${parser.exprToSQL(item.generated.expr)})${item.generated.storage_type ? ` ${item.generated.storage_type.toUpperCase()}` : ''}`,
        });
      }
    }
    return { fields, indexes, unsupportedAlter };
  } catch {
    return;
  }
}
