import { compareColumnDetails, type ColumnChanges } from './column-changes';
import type { SchemaRelationship, SchemaRename, SchemaReviewProps, SchemaSnapshot } from './types';

export type GraphTable = {
  name: string;
  description?: string;
  columns: {
    name: string;
    type?: string;
    description?: string;
    nullable?: boolean;
    defaultValue?: string;
    increment?: boolean;
  }[];
  keys?: { label: string; columns: string[] }[];
  indexes?: {
    name?: string;
    columns: string[];
    unique?: boolean;
    global?: true;
    definition?: string;
  }[];
  checks?: { name?: string; expression: string }[];
};

export type GraphRelation = SchemaRelationship & {
  foreignKey?: { onDelete?: string; onUpdate?: string };
};

export type GraphSnapshot = { tables: GraphTable[]; relations: GraphRelation[] };
export type GraphInput = {
  proposed: GraphSnapshot;
  baseline?: GraphSnapshot;
  renames?: SchemaRename[];
};
export type GraphHit = { kind: 'table'; name: string } | { kind: 'relation'; key: string };

function renameMappings(baseline: GraphSnapshot, proposed: GraphSnapshot, renames: SchemaRename[]) {
  const tables = new Map<string, string>();
  const baselineTables = new Map<string, string>();
  const columns = new Map<string, string>();
  const indexes = new Map<string, string>();
  const before = new Map(baseline.tables.map((table) => [table.name, table]));
  const after = new Map(proposed.tables.map((table) => [table.name, table]));
  for (const { kind, from, to } of renames) {
    if (
      kind === 'table' &&
      before.has(from) &&
      after.has(to) &&
      !before.has(to) &&
      !after.has(from) &&
      !tables.has(from) &&
      !baselineTables.has(to)
    ) {
      tables.set(from, to);
      baselineTables.set(to, from);
    }
  }
  for (const { kind, from, to } of renames) {
    if (kind === 'table') continue;
    const source = splitEndpoint(from);
    const target = splitEndpoint(to);
    const members = kind === 'column' ? 'columns' : 'indexes';
    if (
      (tables.get(source.table) ?? source.table) === target.table &&
      before.get(source.table)?.[members]?.some(({ name }) => name === source.column) &&
      after.get(target.table)?.[members]?.some(({ name }) => name === target.column)
    ) {
      (kind === 'column' ? columns : indexes).set(from, to);
    }
  }
  return { tables, baselineTables, columns, indexes };
}

export function splitEndpoint(value: string) {
  const boundary = value.lastIndexOf('.');
  return { table: boundary < 0 ? '' : value.slice(0, boundary), column: value.slice(boundary + 1) };
}

export function normalizePublicTable(
  name: string,
  known: Set<string>,
  dialect: SchemaReviewProps['dialect'],
) {
  const short = name.startsWith('public.') ? name.slice('public.'.length) : name;
  return dialect === 'postgres' && !known.has(name) && known.has(short) ? short : name;
}

export function normalizePublicEndpoint(
  value: string,
  known: Set<string>,
  dialect: SchemaReviewProps['dialect'],
) {
  if (!value.includes('.')) return value;
  const { table, column } = splitEndpoint(value);
  return `${normalizePublicTable(table, known, dialect)}.${column}`;
}

// The DDL parser drops the default schema. Use the same names for display and comparison.
export function snapshotColumns(
  columns: SchemaSnapshot['columns'],
  graph: GraphSnapshot | undefined,
  dialect: SchemaReviewProps['dialect'],
) {
  if (!columns || !graph || dialect !== 'postgres') return columns;
  const known = new Set(graph.tables.map((table) => table.name));
  const normalized: typeof columns = {};
  for (const [path, detail] of Object.entries(columns)) {
    const key = normalizePublicEndpoint(path, known, dialect);
    normalized[key] = columns[key] ?? detail;
  }
  return normalized;
}

export function relationKey({ from, to }: Pick<GraphRelation, 'from' | 'to'>) {
  return JSON.stringify([from, to]);
}

export function graphTables({ tables, relations }: GraphSnapshot) {
  const byName = new Map<string, GraphTable & { external: boolean }>(
    tables.map((entry) => [entry.name, { ...entry, external: false }]),
  );
  for (const link of relations) {
    for (const value of [link.from, link.to]) {
      const { table, column } = splitEndpoint(value);
      const existing = byName.get(table);
      if (!existing) {
        byName.set(table, {
          name: table,
          columns: [{ name: column }],
          external: true,
        });
      } else if (existing.external && !existing.columns?.some(({ name }) => name === column)) {
        existing.columns = [...(existing.columns ?? []), { name: column }];
      }
    }
  }
  return byName;
}

export type Change = 'added' | 'removed' | 'modified';

export const changeLabels = {
  added: '新增',
  removed: '删除',
  modified: '修改',
} as const satisfies Record<Change, string>;

export function compareEntries<T>(
  baseline: T[],
  proposed: T[],
  key: (entry: T) => string,
  signature: (entry: T) => string = JSON.stringify,
  baselineKey = key,
) {
  const before = new Map(baseline.map((entry) => [baselineKey(entry), signature(entry)]));
  const after = new Map(proposed.map((entry) => [key(entry), signature(entry)]));
  const changes = new Map<string, Change>();
  for (const [id, value] of before) {
    if (!after.has(id)) changes.set(id, 'removed');
    else if (after.get(id) !== value) changes.set(id, 'modified');
  }
  for (const id of after.keys()) {
    if (!before.has(id)) changes.set(id, 'added');
  }
  return changes;
}

export function compareSnapshots(
  baseline: GraphSnapshot,
  proposed: GraphSnapshot,
  renames: SchemaRename[] = [],
  source?: { baseline?: SchemaSnapshot['columns']; proposed?: SchemaSnapshot['columns'] },
) {
  const { tables, baselineTables, columns, indexes } = renameMappings(baseline, proposed, renames);
  const names = {
    table: (baselineName: string) => tables.get(baselineName) ?? baselineName,
    baselineTable: (proposedName: string) => baselineTables.get(proposedName) ?? proposedName,
    column: (table: string, name: string) =>
      columns.get(`${table}.${name}`)?.split('.').at(-1) ?? name,
    index: (table: string, name: string) =>
      indexes.get(`${table}.${name}`)?.split('.').at(-1) ?? name,
  };
  const endpoint = (value: string) => {
    const { table, column } = splitEndpoint(value);
    return `${names.table(table)}.${names.column(table, column)}`;
  };
  const previousRelations = baseline.relations.map((relation) => ({
    ...relation,
    from: endpoint(relation.from),
    to: endpoint(relation.to),
  }));

  const before = new Map(baseline.tables.map((table) => [names.table(table.name), table]));
  const after = new Map(proposed.tables.map((table) => [table.name, table]));
  const tableChanges = compareEntries(
    baseline.tables,
    proposed.tables,
    ({ name }) => name,
    ({ name, description, columns, keys, indexes, checks }) =>
      JSON.stringify([
        name,
        description,
        columns ?? [],
        (keys ?? []).map((entry) => JSON.stringify(entry)).sort(),
        (indexes ?? [])
          .map(({ name, columns, unique, definition }) =>
            JSON.stringify([name, columns, unique, definition]),
          )
          .sort(),
        (checks ?? []).map((entry) => JSON.stringify(entry)).sort(),
      ]),
    ({ name }) => names.table(name),
  );
  const details = new Map<string, ColumnChanges>();
  const fields = new Map<string, Map<string, Change>>();
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(name);
    const next = after.get(name);
    const changes = compareEntries(
      previous?.columns ?? [],
      next?.columns ?? [],
      (column) => column.name,
      JSON.stringify,
      (column) => names.column(names.baselineTable(name), column.name),
    );
    fields.set(name, changes);
    if (!previous || !next || !source?.baseline || !source.proposed) continue;
    for (const column of previous.columns) {
      const path = previous.name + '.' + column.name;
      const current = names.column(previous.name, column.name);
      if (changes.get(current) === 'removed') continue;
      const nextPath = name + '.' + current;
      const oldDetail = source.baseline[path];
      const newDetail = source.proposed[nextPath];
      if (!oldDetail || !newDetail) continue;
      const diff = compareColumnDetails(oldDetail, newDetail);
      if (!diff) continue;
      details.set(nextPath, diff);
      changes.set(current, 'modified');
      tableChanges.set(name, 'modified');
    }
  }
  return {
    names,
    fields,
    baselineRelationKey: (relation: GraphRelation) =>
      relationKey({ from: endpoint(relation.from), to: endpoint(relation.to) }),
    tables: tableChanges,
    details,
    previousRelations: new Map(
      previousRelations.map((relation) => [relationKey(relation), relation]),
    ),
    relations: compareEntries(
      previousRelations,
      proposed.relations,
      relationKey,
      ({ cardinality, foreignKey }) =>
        JSON.stringify([cardinality?.from, cardinality?.to, foreignKey]),
    ),
  };
}

export type GraphChanges = ReturnType<typeof compareSnapshots>;

export function mergeEntries<T>(
  baseline: T[],
  proposed: T[],
  key: (entry: T) => string,
  baselineKey = key,
) {
  const present = new Set(proposed.map(key));
  return [...proposed, ...baseline.filter((entry) => !present.has(baselineKey(entry)))];
}

export function mergeSnapshots(
  baseline: GraphSnapshot,
  proposed: GraphSnapshot,
  changes: GraphChanges,
): GraphSnapshot {
  return {
    tables: mergeEntries(
      baseline.tables,
      proposed.tables,
      ({ name }) => name,
      ({ name }) => changes.names.table(name),
    ),
    relations: mergeEntries(
      [...changes.previousRelations.values()],
      proposed.relations,
      relationKey,
    ),
  };
}
