import type { ColumnDetail } from './types';

type JsonDetail = Extract<ColumnDetail, { json: unknown }>['json'];

export type EnumRow = {
  value: string | number;
  description: string;
  change?: 'added' | 'removed' | 'modified';
  previous?: string;
};

export type ColumnChanges =
  { kind: 'enum'; rows: EnumRow[] } | { kind: 'json'; previous: JsonDetail };

// Object member order is insignificant. Retain array order and the original JSONC source.
function schemaSignature(schema: JsonDetail['schema']) {
  return JSON.stringify(schema, (_, value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, (value as Record<string, unknown>)[key]]),
        )
      : value,
  );
}

export function compareColumnDetails(
  before: ColumnDetail,
  after: ColumnDetail,
): ColumnChanges | undefined {
  if ('enum' in before && 'enum' in after) {
    const remaining = new Map(after.enum.map((entry) => [entry.value, entry]));
    const rows: EnumRow[] = before.enum.map((entry) => {
      const next = remaining.get(entry.value);
      if (!next) return { ...entry, change: 'removed' };
      remaining.delete(entry.value);
      return entry.description === next.description
        ? next
        : { ...next, change: 'modified', previous: entry.description };
    });
    for (const entry of remaining.values()) rows.push({ ...entry, change: 'added' });
    if (rows.some((row) => row.change)) return { kind: 'enum', rows };
  }
  if ('json' in before && 'json' in after) {
    const { schema, example } = before.json;
    const previous: JsonDetail = {};
    if (example !== undefined && after.json.example !== undefined && example !== after.json.example)
      previous.example = example;
    if (
      schema !== undefined &&
      after.json.schema !== undefined &&
      schemaSignature(schema) !== schemaSignature(after.json.schema)
    )
      previous.schema = schema;
    if (previous.schema !== undefined || previous.example !== undefined)
      return { kind: 'json', previous };
  }
}
