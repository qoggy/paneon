import { type ElkLabel, type ElkNode, type ElkPoint } from 'elkjs/lib/elk.bundled.js';
import { relationKey, splitEndpoint, type Change, type GraphRelation } from './graph-model';

type Size = { width: number; height: number };
type Placed = Required<Pick<ElkNode, 'id' | 'x' | 'y' | 'width' | 'height' | 'ports'>>;
type Side = 'EAST' | 'WEST';

const PADDING = 20;
const GAP = 88;
const ROW_GAP = 46;

export function linearPath(names: string[], relations: GraphRelation[]) {
  if (names.length < 2 || names.length > 6 || relations.length !== names.length - 1) return;
  const neighbors = new Map(names.map((name) => [name, new Set<string>()]));
  for (const { from, to } of relations) {
    const a = splitEndpoint(from).table;
    const b = splitEndpoint(to).table;
    if (a === b || neighbors.get(a)!.has(b)) return;
    neighbors.get(a)!.add(b);
    neighbors.get(b)!.add(a);
  }
  if ([...neighbors.values()].some((list) => list.size > 2)) return;

  const remaining = new Set(names);
  let next = names.find((name) => neighbors.get(name)!.size === 1);
  const ordered: string[] = [];
  while (next !== undefined && remaining.delete(next)) {
    ordered.push(next);
    next = [...neighbors.get(next)!].find((name) => remaining.has(name));
  }
  if (!remaining.size) return ordered;
}

function formatCardinality(
  count: GraphRelation['cardinality'],
  inReadingOrder: boolean,
  unspecified: string,
) {
  if (!count) return unspecified;
  return (inReadingOrder ? [count.from, count.to] : [count.to, count.from]).join(' : ');
}

export function edgeLabel(
  relation: GraphRelation,
  inReadingOrder: boolean,
  previous: GraphRelation | undefined,
  unspecified: string,
) {
  if (!relation.cardinality && !previous?.cardinality) return;
  const current = formatCardinality(relation.cardinality, inReadingOrder, unspecified);
  const before = previous && formatCardinality(previous.cardinality, inReadingOrder, unspecified);
  const text = before && before !== current ? `${before} → ${current}` : current;
  return { text, width: Math.max(35, text.length * 6.5 + 12), height: 23 };
}

function linearGrid(order: string[], sizes: Map<string, Size>) {
  const count = Math.ceil(order.length / (order.length > 3 ? 2 : 1));
  const rows: (string | undefined)[][] = [order.slice(0, count)];
  const second = order.slice(count).reverse();
  if (second.length) {
    rows.push([...Array<string | undefined>(count - second.length).fill(undefined), ...second]);
  }
  return {
    rows,
    widths: Array.from({ length: count }, (_, column) =>
      Math.max(...rows.map((row) => sizes.get(row[column] ?? '')?.width ?? 0)),
    ),
    heights: rows.map((row) => Math.max(...row.map((name) => sizes.get(name ?? '')?.height ?? 0))),
  };
}

export function placeLinearGraph({
  order,
  relations,
  sizes,
  fieldY,
  changes,
  previousRelations,
  unspecified,
}: {
  order: string[];
  relations: GraphRelation[];
  sizes: Map<string, Size>;
  fieldY: (endpoint: string) => number;
  changes?: ReadonlyMap<string, Change>;
  previousRelations?: ReadonlyMap<string, GraphRelation>;
  unspecified: string;
}): ElkNode {
  const { rows, widths, heights } = linearGrid(order, sizes);
  const gap = Math.max(
    GAP,
    ...relations.map((relation) => {
      const previous = previousRelations?.get(relationKey(relation));
      return (edgeLabel(relation, true, previous, unspecified)?.width ?? 0) + 10;
    }),
  );
  const nodes = new Map<string, Placed>();
  let y = PADDING;
  for (const [rowIndex, row] of rows.entries()) {
    let x = PADDING;
    for (const [column, name] of row.entries()) {
      const size = name === undefined ? undefined : sizes.get(name);
      if (name !== undefined && size) {
        nodes.set(name, {
          id: name,
          x,
          y,
          width: widths[column],
          height: size.height,
          ports: [],
        });
      }
      x += widths[column] + gap;
    }
    y += heights[rowIndex] + ROW_GAP;
  }

  function anchor(node: Placed, endpoint: string, side: Side): ElkPoint {
    const { table, column } = splitEndpoint(endpoint);
    const id = JSON.stringify(['field', table, column, side]);
    const x = side === 'EAST' ? node.width : 0;
    const y = fieldY(endpoint);
    if (!node.ports.some((port) => port.id === id)) node.ports.push({ id, x, y });
    return { x: node.x + x, y: node.y + y };
  }

  let farRight = 0;
  let farBottom = y - ROW_GAP;
  const edges = relations.map((relation) => {
    const from = nodes.get(splitEndpoint(relation.from).table)!;
    const to = nodes.get(splitEndpoint(relation.to).table)!;
    const wrapped = from.y !== to.y;
    const inReadingOrder = wrapped ? from.y < to.y : from.x < to.x;
    const start = inReadingOrder ? from : to;
    const end = inReadingOrder ? to : from;
    const id = relationKey(relation);
    const change = changes?.get(id);
    const removed = change === 'removed';
    const startPoint = anchor(
      start,
      inReadingOrder ? relation.from : relation.to,
      removed ? 'WEST' : 'EAST',
    );
    const endPoint = anchor(
      end,
      inReadingOrder ? relation.to : relation.from,
      wrapped && !removed ? 'EAST' : 'WEST',
    );
    const channel = wrapped
      ? Math.max(startPoint.x, endPoint.x) + 23
      : (startPoint.x + endPoint.x) / 2;
    const content = edgeLabel(relation, inReadingOrder, previousRelations?.get(id), unspecified);
    const rowGapY = start.y + heights[start.y === PADDING ? 0 : 1] + ROW_GAP / 2;
    const removedRoute = removed
      ? [
          { x: startPoint.x - 14, y: startPoint.y },
          { x: startPoint.x - 14, y: rowGapY },
          { x: endPoint.x - 14, y: rowGapY },
          { x: endPoint.x - 14, y: endPoint.y },
        ]
      : undefined;
    const label: ElkLabel | undefined = content && {
      ...content,
      x: removedRoute
        ? Math.max(2, (startPoint.x + endPoint.x) / 2 - content.width - 16)
        : wrapped
          ? channel + 6
          : channel - content.width / 2,
      y: removedRoute
        ? rowGapY - 11.5
        : wrapped
          ? (startPoint.y + endPoint.y) / 2 - 11.5
          : Math.min(startPoint.y, endPoint.y) - 28,
    };
    farRight = Math.max(farRight, channel, (label?.x ?? 0) + (label?.width ?? 0));
    if (removedRoute) farBottom = Math.max(farBottom, rowGapY + (content?.height ?? 0) / 2);
    return {
      id,
      sources: [start.id],
      targets: [end.id],
      labels: label ? [label] : [],
      sections: [
        {
          id: `${id}:route`,
          startPoint,
          endPoint,
          bendPoints:
            removedRoute ??
            (startPoint.y === endPoint.y
              ? []
              : [
                  { x: channel, y: startPoint.y },
                  { x: channel, y: endPoint.y },
                ]),
        },
      ],
    };
  });

  return {
    id: 'schema',
    children: [...nodes.values()],
    edges,
    width:
      Math.max(
        widths.reduce((sum, width) => sum + width, PADDING) + (widths.length - 1) * gap,
        farRight,
      ) + PADDING,
    height: farBottom + PADDING,
  };
}
