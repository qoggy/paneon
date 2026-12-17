import type { Parser } from '@dbml/core';
import {
  relationKey,
  splitEndpoint,
  type GraphInput,
  type GraphRelation,
  type GraphSnapshot,
  type GraphTable,
} from './graph-model';
import { mysqlDdlMetadata } from './mysql-comparison';
import { postgresDetails } from './postgres-details';
import type { LocalizedText, ReviewLanguageCode } from './review-language';

export class DdlParseError extends Error {
  readonly localized: LocalizedText;

  constructor(localized: LocalizedText) {
    super(localized['zh-CN']);
    this.localized = localized;
  }
}

import type { SchemaReviewProps, SchemaSnapshot } from './types';

type DdlInput = Pick<SchemaReviewProps, 'dialect' | 'proposed' | 'baseline' | 'renames'>;
type Snapshot = SchemaSnapshot;
type Dialect = DdlInput['dialect'];
type Database = ReturnType<Parser['parse']>;
type Table = Database['schemas'][number]['tables'][number];
type Field = Table['fields'][number];
type Endpoint = Database['schemas'][number]['refs'][number]['endpoints'][number];
type ParsedSnapshot = { graph: GraphSnapshot; notices: LocalizedText[] };

const SNAPSHOT_CACHE_SIZE = 32;
const parsedSnapshots = new Map<string, ParsedSnapshot>();

export function loadDdlParsers(dialect: Dialect) {
  // Keep parser initialization lazy and let panel builds discard it with an unused action.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Parser } = require('@dbml/core') as typeof import('@dbml/core');
  const mysql =
    dialect === 'mysql'
      ? // eslint-disable-next-line @typescript-eslint/no-require-imports
        (require('node-sql-parser/build/mysql.js') as typeof import('node-sql-parser/build/mysql.js'))
      : undefined;
  const postgres =
    dialect === 'postgres'
      ? // eslint-disable-next-line @typescript-eslint/no-require-imports
        (require('node-sql-parser/build/postgresql.js') as typeof import('node-sql-parser/build/postgresql.js'))
      : undefined;
  return { Parser, MysqlParser: mysql?.Parser, PostgresParser: postgres?.Parser };
}

type DdlParsers = ReturnType<typeof loadDdlParsers>;

function tableName(schema: string | null | undefined, table: string) {
  return schema && schema !== 'public' ? `${schema}.${table}` : table;
}

function sqlDefault(
  value: { type?: string; value?: string | number | boolean | null } | undefined,
) {
  if (!value || value.value === undefined) return;
  if (value.type === 'string') return `'${String(value.value).replaceAll("'", "''")}'`;
  return String(value.value);
}

function primaryColumns(table: Table) {
  return (
    table.indexes.find((index) => index.pk)?.columns.map((column) => String(column.value)) ??
    table.fields.filter((field) => field.pk).map(({ name }) => name)
  );
}

type MySqlMetadata = ReturnType<typeof mysqlDdlMetadata>;
type PostgresMetadata = ReturnType<typeof postgresDetails>;

function readTable(
  schema: string,
  table: Table,
  mysql: MySqlMetadata,
  postgres: PostgresMetadata,
): GraphTable {
  const primary = primaryColumns(table);
  const qualifiedName = tableName(schema, table.name);
  const indexes = table.indexes
    .filter((index) => !index.pk)
    .map((index) => {
      const path = `${qualifiedName}.${index.name}`;
      const detail = postgres?.indexes.get(path);
      const column = index.columns.length === 1 ? index.columns[0] : undefined;
      const global =
        index.unique &&
        column &&
        (detail?.global ??
          ((column.type === 'column' && !!mysql) ||
            !!postgres?.uniqueColumns.has(`${qualifiedName}.${column.value}`)));
      const sorted =
        index.columns.some((column) => column.sortOrder) &&
        `(${index.columns.map(({ value, sortOrder }) => `${value}${sortOrder ? ` ${sortOrder.toUpperCase()}` : ''}`).join(', ')})`;
      const definition = mysql?.indexes.get(path) ?? detail?.definition ?? sorted;
      return {
        ...(index.name ? { name: index.name } : {}),
        ...(definition ? { definition } : {}),
        ...(global ? { global: true as const } : {}),
        columns: index.columns.map((column) => String(column.value)),
        unique: !!index.unique,
      };
    });
  const keys = [
    ...(primary.length ? [{ label: 'PK', columns: primary }] : []),
    ...table.fields
      .filter((field) => field.unique)
      .map(({ name }) => ({ label: 'UK', columns: [name] })),
  ];
  const checks = [...table.checks, ...table.fields.flatMap((field) => field.checks)].map(
    ({ name, expression }) => ({ ...(name ? { name } : {}), expression }),
  );
  return {
    name: qualifiedName,
    ...(table.note ? { description: table.note } : {}),
    columns: table.fields.map((field) => {
      // DBML exposes these parsed field properties as any in its model declarations.
      const type = field.type as { schemaName?: string; type_name: string };
      const defaultValue = sqlDefault(field.dbdefault as Parameters<typeof sqlDefault>[0]);
      const path = `${qualifiedName}.${field.name}`;
      const metadata = mysql?.fields.get(path);
      return {
        name: field.name,
        type: [
          tableName(type.schemaName, type.type_name),
          metadata?.typeSuffix,
          metadata?.generated ?? postgres?.generated.get(path),
        ]
          .filter(Boolean)
          .join(' '),
        nullable: !(field.not_null || primary.includes(field.name)),
        ...(field.note ? { description: field.note } : {}),
        ...(defaultValue === undefined ? {} : { defaultValue }),
        ...(field.increment ? { increment: true } : {}),
      };
    }),
    keys,
    indexes,
    ...(checks.length ? { checks } : {}),
  };
}

function uniqueColumn(
  field: Field | undefined,
  dialect: Dialect,
  postgres?: PostgresMetadata,
  endpoint?: string,
) {
  if (!field) return;
  const primary = primaryColumns(field.table);
  if (primary.length === 1 && primary[0] === field.name) return 'PRIMARY KEY';
  if (field.unique) return 'UNIQUE';
  if (endpoint && postgres?.uniqueColumns.has(endpoint)) return 'UNIQUE';
  // The PostgreSQL importer drops index predicates.
  if (
    dialect === 'mysql' &&
    field.table.indexes.some(
      (index) =>
        index.unique &&
        index.columns.length === 1 &&
        index.columns[0].type === 'column' &&
        index.columns[0].value === field.name,
    )
  )
    return 'UNIQUE';
}

function endpointColumns(endpoint: Endpoint | undefined) {
  return endpoint?.fieldNames ?? endpoint?.fields?.map(({ name }) => name) ?? [];
}

function readRelation(
  from: Endpoint,
  to: Endpoint,
  dialect: Dialect,
  foreignKey: NonNullable<GraphRelation['foreignKey']>,
  postgres: PostgresMetadata,
) {
  const link: GraphRelation = {
    from: `${tableName(from.schemaName, from.tableName)}.${endpointColumns(from)[0]}`,
    to: `${tableName(to.schemaName, to.tableName)}.${endpointColumns(to)[0]}`,
    foreignKey,
  };
  const sourceKey = uniqueColumn(from.fields[0], dialect, postgres, link.from);
  const targetKey = uniqueColumn(to.fields[0], dialect, postgres, link.to);
  const field = from.fields[0];
  if (!field || !targetKey) return link;

  const required = field.not_null || primaryColumns(field.table).includes(field.name);
  const ambiguousIndex =
    dialect === 'postgres' &&
    field.table.indexes.some(
      (index) =>
        index.unique && index.columns.length === 1 && index.columns[0].value === field.name,
    );
  link.cardinality = {
    from: sourceKey ? '0..1' : ambiguousIndex ? '?' : '0..N',
    to: required ? '1' : '0..1',
  };
  return link;
}

function readEquality(
  link: GraphRelation,
  fields: ReadonlyMap<string, Field>,
  mysql: NonNullable<MySqlMetadata>,
) {
  const from = fields.get(link.from);
  const to = fields.get(link.to);
  const type = mysql.fields.get(link.from)?.comparisonType;
  if (!from || !to || !type || type !== mysql.fields.get(link.to)?.comparisonType) return;

  const fromKey = uniqueColumn(from, 'mysql');
  const toKey = uniqueColumn(to, 'mysql');
  return {
    from: fromKey ? '0..1' : '0..N',
    to: toKey ? '0..1' : '0..N',
  };
}

function previewNotice(
  dialect: Dialect,
  sql: string,
  skippedForeignKeys: string[],
  mysql: MySqlMetadata,
  postgres: PostgresMetadata,
): LocalizedText[] {
  return [
    ...(skippedForeignKeys.length
      ? [
          {
            'zh-CN': `图中暂未展示以下外键，请在原始 DDL 中核对：${skippedForeignKeys.join('、')}`,
            en: `Check the original DDL for these foreign keys omitted from the diagram: ${skippedForeignKeys.join(', ')}`,
          },
        ]
      : []),
    ...(dialect === 'mysql' && !mysql && /\b(?:UNSIGNED|ZEROFILL|COLLATE|GENERATED)\b/i.test(sql)
      ? [
          {
            'zh-CN':
              '解析器会省略部分 MySQL 类型修饰词，例如 UNSIGNED。字段的完整类型以原始 DDL 为准。',
            en: 'The parser omits some MySQL type modifiers, including UNSIGNED. See the original DDL for complete column types.',
          },
        ]
      : []),
    ...(dialect === 'postgres' &&
    !postgres &&
    /\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX|GENERATED)\b/i.test(sql)
      ? [
          {
            'zh-CN': '部分 PostgreSQL 索引或生成列的细节可能未展示，请核对原始 DDL。',
            en: 'Check the original DDL for PostgreSQL index or generated-column details that may be omitted.',
          },
        ]
      : []),
    ...(mysql?.unsupportedAlter ||
    postgres?.unsupportedAlter ||
    (!(mysql || postgres) && /\bALTER\s+TABLE\b/i.test(sql))
      ? [
          {
            'zh-CN': '无法核对 ALTER TABLE 的结构变更。请提供合并后的 CREATE TABLE 快照。',
            en: 'ALTER TABLE changes could not be verified. Supply a CREATE TABLE snapshot with the changes applied.',
          },
        ]
      : []),
  ];
}

function parseSnapshot(
  dialect: Dialect,
  input: Snapshot,
  stage: LocalizedText,
  { Parser, MysqlParser, PostgresParser }: DdlParsers,
): ParsedSnapshot {
  if (!input.ddl.trim()) {
    return { graph: { tables: [], relations: [] }, notices: [] };
  }
  const key = JSON.stringify([dialect, stage, input]);
  const cached = parsedSnapshots.get(key);
  if (cached) {
    parsedSnapshots.delete(key);
    parsedSnapshots.set(key, cached);
    return cached;
  }
  const mysql = MysqlParser && mysqlDdlMetadata(input.ddl, new MysqlParser());
  const postgres = PostgresParser && postgresDetails(input.ddl, new PostgresParser());
  let database: Database;
  try {
    database = new Parser().parse(input.ddl, dialect);
  } catch (error) {
    const diagnostics = (
      error as {
        diags?: {
          text?: string;
          message?: string;
          location?: { start?: { line: number; column: number } };
        }[];
      }
    ).diags;
    const detail = (language: ReviewLanguageCode) =>
      diagnostics
        ?.slice(0, 3)
        .map(({ text, message, location }) => {
          const explanation = text ?? message;
          if (!explanation) return;
          const start = location?.start;
          if (!start) return explanation;
          return language === 'en'
            ? `Line ${start.line}, column ${start.column + 1}: ${explanation}`
            : `第 ${start.line} 行，第 ${start.column + 1} 列：${explanation}`;
        })
        .filter(Boolean)
        .join(language === 'en' ? '\n' : '。');
    const fallback =
      error instanceof Error ? error.message : typeof error === 'string' ? error : '';
    throw new DdlParseError({
      'zh-CN': `${stage['zh-CN']} DDL 解析失败。${detail('zh-CN') || fallback || '请核对语法和引用的表。'}`,
      en: `Could not parse the ${stage.en} DDL. ${detail('en') || fallback || 'Check the SQL syntax and referenced tables.'}`,
    });
  }

  const tables = database.schemas.flatMap((schema) =>
    schema.tables.map((table) => readTable(schema.name, table, mysql, postgres)),
  );
  const skipped: string[] = [];
  const relations = new Map<string, GraphRelation>();
  for (const ref of database.schemas.flatMap((schema) => schema.refs)) {
    const [from, to] = ref.endpoints;
    const fromColumns = endpointColumns(from);
    const toColumns = endpointColumns(to);
    if (
      !from ||
      !to ||
      fromColumns.length !== 1 ||
      toColumns.length !== 1 ||
      fromColumns[0].includes('.') ||
      toColumns[0].includes('.')
    ) {
      skipped.push(ref.name || ref.endpoints.map((endpoint) => endpoint.tableName).join(' ↔ '));
      continue;
    }
    const link = readRelation(
      from,
      to,
      dialect,
      {
        ...(typeof ref.onDelete === 'string' ? { onDelete: ref.onDelete } : {}),
        ...(typeof ref.onUpdate === 'string' ? { onUpdate: ref.onUpdate } : {}),
      },
      postgres,
    );
    relations.set(relationKey(link), link);
  }
  const tableColumns = new Map(
    tables.map((table) => [table.name, new Set(table.columns?.map(({ name }) => name))]),
  );
  const tableNames = new Set(tableColumns.keys());
  const fields =
    mysql && input.relations?.length
      ? new Map(
          database.schemas.flatMap((schema) =>
            schema.tables.flatMap((table) =>
              table.fields.map(
                (field) => [`${tableName(schema.name, table.name)}.${field.name}`, field] as const,
              ),
            ),
          ),
        )
      : undefined;

  const unknownEndpoints = new Set<string>();
  for (const relation of input.relations ?? []) {
    let link: GraphRelation = {
      ...relation,
      from: normalizePublicEndpoint(relation.from, tableNames, dialect),
      to: normalizePublicEndpoint(relation.to, tableNames, dialect),
    };
    const unresolved = [link.from, link.to].filter((value) => {
      const { table, column } = splitEndpoint(value);
      return !table || !column || tableColumns.get(table)?.has(column) === false;
    });
    if (unresolved.length) {
      unresolved.forEach((value) => unknownEndpoints.add(value));
      continue;
    }
    const reversed = { from: link.to, to: link.from };
    if (
      !relations.get(relationKey(link))?.foreignKey &&
      relations.get(relationKey(reversed))?.foreignKey
    ) {
      link = {
        ...reversed,
        ...(link.cardinality && {
          cardinality: { from: link.cardinality.to, to: link.cardinality.from },
        }),
      };
    }
    const key = relationKey(link);
    const existing = relations.get(key);
    const inferred =
      !link.cardinality && !existing && fields && mysql && readEquality(link, fields, mysql);
    if (inferred) {
      relations.set(key, { ...link, cardinality: inferred });
    } else {
      relations.set(key, { ...existing, ...link });
    }
  }
  const result: ParsedSnapshot = {
    graph: { tables, relations: [...relations.values()] },
    notices: [
      ...previewNotice(dialect, input.ddl, skipped, mysql, postgres),
      ...(unknownEndpoints.size
        ? [
            {
              'zh-CN': `未找到${stage['zh-CN']}关联字段：${[...unknownEndpoints].join('、')}`,
              en: `Unknown ${stage.en} relation fields: ${[...unknownEndpoints].join(', ')}`,
            },
          ]
        : []),
    ],
  };
  parsedSnapshots.set(key, result);
  if (parsedSnapshots.size > SNAPSHOT_CACHE_SIZE) {
    const [oldest] = parsedSnapshots.keys();
    parsedSnapshots.delete(oldest);
  }
  return result;
}

function normalizePublicTable(name: string, known: Set<string>, dialect: Dialect) {
  const short = name.startsWith('public.') ? name.slice('public.'.length) : name;
  return dialect === 'postgres' && !known.has(name) && known.has(short) ? short : name;
}

function normalizePublicEndpoint(value: string, known: Set<string>, dialect: Dialect) {
  if (!value.includes('.')) return value;
  const { table, column } = splitEndpoint(value);
  return `${normalizePublicTable(table, known, dialect)}.${column}`;
}

export function convertDdl(
  input: DdlInput,
  parsers: DdlParsers,
): {
  graph: GraphInput;
  notices: LocalizedText[];
} {
  const proposed = parseSnapshot(
    input.dialect,
    input.proposed,
    { 'zh-CN': '待审', en: 'proposed' },
    parsers,
  );
  const baseline =
    input.baseline &&
    parseSnapshot(input.dialect, input.baseline, { 'zh-CN': '基准', en: 'baseline' }, parsers);
  const previousTables = new Set(baseline?.graph.tables.map(({ name }) => name));
  const nextTables = new Set(proposed.graph.tables.map(({ name }) => name));
  const renames = input.renames?.map((rename) => {
    const canonical = rename.kind === 'table' ? normalizePublicTable : normalizePublicEndpoint;
    return {
      kind: rename.kind,
      from: canonical(rename.from, previousTables, input.dialect),
      to: canonical(rename.to, nextTables, input.dialect),
    };
  });
  return {
    graph: {
      proposed: proposed.graph,
      ...(baseline ? { baseline: baseline.graph } : {}),
      ...(renames?.length ? { renames } : {}),
    },
    notices: [
      ...new Map(
        [...(baseline?.notices ?? []), ...proposed.notices].map((notice) => [notice.en, notice]),
      ).values(),
    ],
  };
}
