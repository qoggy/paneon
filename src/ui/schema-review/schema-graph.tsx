import { Fragment, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { ELK, ElkNode, ElkPort } from 'elkjs/lib/elk-api';
import { Button } from '../button';
import { Spinner } from '../spinner';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../tabs';
import {
  changeLabels,
  graphTables,
  relationKey,
  splitEndpoint,
  type GraphChanges,
  type GraphHit,
  type GraphSnapshot,
} from './graph-model';

import type { SchemaStage as GraphStage } from './types';
import { edgeLabel, linearPath, placeLinearGraph } from './chain-layout';
import { GraphViewport } from './graph-viewport';
import { schemaStageLabels, useReviewLanguage } from './review-language';

let engine: Promise<ELK> | undefined;
const CARD_WIDTH = 168;
const MAX_TABLE_NAME_WIDTH = 220;
const HEADER_HEIGHT = 43;
const ROW_HEIGHT = 20;
const FRAME_PADDING = 2;
const HORIZONTAL_LAYOUT_MAX_WIDTH = 850;
type FieldStyle = { label: string; bracket?: 'start' | 'middle' | 'end' };
type PortSide = 'EAST' | 'WEST';
const graphButtonHover = 'hover:bg-background hover:text-foreground dark:hover:bg-input/30';

// Place heavily connected tables first, then visit their neighbors. This gives
// the layered layout shorter paths than orienting edges by the order of the DDL.
function orderTables(names: string[], relations: GraphSnapshot['relations']) {
  const neighbors = new Map(names.map((name) => [name, new Set<string>()]));
  for (const { from, to } of relations) {
    const a = splitEndpoint(from).table;
    const b = splitEndpoint(to).table;
    if (a === b) continue;
    neighbors.get(a)!.add(b);
    neighbors.get(b)!.add(a);
  }
  const byDegree = (a: string, b: string) =>
    neighbors.get(b)!.size - neighbors.get(a)!.size || a.localeCompare(b);
  const remaining = new Set(names);
  const ordered: string[] = [];
  for (const root of [...names].sort(byDegree)) {
    if (!remaining.delete(root)) continue;
    const queue = [root];
    for (const name of queue) {
      ordered.push(name);
      for (const neighbor of [...neighbors.get(name)!].sort(byDegree)) {
        if (remaining.delete(neighbor)) queue.push(neighbor);
      }
    }
  }
  return ordered;
}

function identifierWidth(value: string, ascii: number) {
  return [...value].reduce(
    (width, character) => width + (character.charCodeAt(0) < 128 ? ascii : 13),
    0,
  );
}

function diagramContent(snapshot: GraphSnapshot) {
  const tables = graphTables(snapshot);
  const links = new Map(snapshot.relations.map((link) => [relationKey(link), link]));
  const fields = new Map(
    [...tables].map(([id, table]) => {
      const byColumn = new Map<string, FieldStyle>();
      for (const { columns, label } of table.keys ?? []) {
        if (label !== 'PK') continue;
        const fresh = [...new Set(columns)].filter((column) => !byColumn.has(column));
        const complete = fresh.length === columns.length;
        fresh.forEach((column, index) =>
          byColumn.set(column, {
            label: complete && index === 0 ? label : '',
            ...(complete && fresh.length > 1
              ? {
                  bracket: index === 0 ? 'start' : index === fresh.length - 1 ? 'end' : 'middle',
                }
              : {}),
          }),
        );
      }
      return [id, byColumn];
    }),
  );
  const linkedFields = new Set<string>();
  for (const { from, to } of links.values()) {
    for (const value of [from, to]) {
      const { table, column } = splitEndpoint(value);
      const rows = fields.get(table)!;
      if (!rows.has(column)) {
        const endpointTable = tables.get(table);
        const unique =
          endpointTable?.keys?.some(
            (key) => key.label === 'UK' && key.columns.length === 1 && key.columns[0] === column,
          ) ||
          endpointTable?.indexes?.some(
            (index) =>
              index.unique &&
              index.global &&
              index.columns.length === 1 &&
              index.columns[0] === column,
          );
        rows.set(column, { label: unique ? 'UK' : '' });
      }
      linkedFields.add(value);
    }
  }
  const rows = new Map(
    [...fields].map(([id, columns]) => [
      id,
      [...columns].map(([value, style]) => ({ value, ...style })),
    ]),
  );
  return { tables, links, linkedFields, rows };
}

function buildGraph(
  snapshot: GraphSnapshot,
  changes: GraphChanges | undefined,
  unspecified: string,
) {
  const content = diagramContent(snapshot);
  const { tables, links, rows: rowsByTable } = content;
  const columns = [...tables.keys()];
  const order = new Map(
    orderTables(columns, [...links.values()]).map((name, index) => [name, index]),
  );
  const sizes = new Map(
    columns.map((id) => {
      const rows = rowsByTable.get(id)!;
      return [
        id,
        {
          width: Math.max(
            CARD_WIDTH,
            Math.min(MAX_TABLE_NAME_WIDTH, identifierWidth(id, 8) + 28),
            ...rows.map(
              ({ label, value, bracket }) =>
                29 +
                Math.max(22, label.length * 11) +
                identifierWidth(value, 6.8) +
                (bracket ? 12 : 0),
            ),
          ),
          height: HEADER_HEIGHT + FRAME_PADDING * 2 + rows.length * ROW_HEIGHT,
        },
      ];
    }),
  );

  function fieldY(value: string) {
    const { table, column } = splitEndpoint(value);
    const row = rowsByTable.get(table)!.findIndex((entry) => entry.value === column);
    return HEADER_HEIGHT + FRAME_PADDING + (row + 0.5) * ROW_HEIGHT;
  }

  function layout(direction: 'RIGHT' | 'DOWN'): ElkNode {
    const targetSide = direction === 'DOWN' ? 'EAST' : 'WEST';
    const routes = [...links].map(([id, link]) => {
      const a = splitEndpoint(link.from).table;
      const b = splitEndpoint(link.to).table;
      const forward = order.get(a)! <= order.get(b)!;
      return {
        id,
        source: forward ? link.from : link.to,
        target: forward ? link.to : link.from,
        label: edgeLabel(link, forward, changes?.previousRelations.get(id), unspecified),
      };
    });
    const ports = new Map(columns.map((id) => [id, new Map<string, ElkPort>()]));
    const connections = new Map<string, number>();
    const usedConnections = new Map<string, number>();
    function portKey(value: string, side: PortSide) {
      return JSON.stringify([value, side]);
    }
    for (const { source, target } of routes) {
      for (const key of [portKey(source, 'EAST'), portKey(target, targetSide)]) {
        connections.set(key, (connections.get(key) ?? 0) + 1);
      }
    }
    function fieldPort(value: string, side: PortSide) {
      const { table, column } = splitEndpoint(value);
      const key = portKey(value, side);
      const index = usedConnections.get(key) ?? 0;
      usedConnections.set(key, index + 1);
      const count = connections.get(key)!;
      const spacing = count > 1 ? Math.min(6, 10 / (count - 1)) : 0;
      const id = JSON.stringify(['field', table, column, side, index]);
      const tablePorts = ports.get(table)!;
      tablePorts.set(id, {
        id,
        x: side === 'EAST' ? sizes.get(table)!.width : 0,
        y: fieldY(value) + (index - (count - 1) / 2) * spacing,
        width: 0,
        height: 0,
        layoutOptions: { 'elk.port.side': side },
      });
      return id;
    }

    const edges = routes.map(({ id, source, target, label }) => ({
      id,
      sources: [fieldPort(source, 'EAST')],
      targets: [fieldPort(target, targetSide)],
      labels: label ? [label] : [],
    }));
    return {
      id: 'schema',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.spacing.nodeNode': '24',
        'elk.layered.spacing.nodeNodeBetweenLayers': '18',
        'elk.layered.spacing.edgeNodeBetweenLayers': '10',
        'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
        'elk.aspectRatio': '1.5',
        'elk.padding': '[top=18,left=18,bottom=18,right=18]',
      },
      children: [...order.keys()].map((id) => ({
        id,
        ...sizes.get(id),
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
        ports: [...ports.get(id)!.values()],
      })),
      edges,
    };
  }

  return {
    content,
    layout,
    sizes,
    fieldY,
    path: snapshot.relations.some(
      (link) =>
        changes?.relations.get(relationKey(link)) === 'removed' &&
        splitEndpoint(link.from).table === splitEndpoint(link.to).table,
    )
      ? undefined
      : linearPath(
          columns,
          snapshot.relations.filter(
            (link) => changes?.relations.get(relationKey(link)) !== 'removed',
          ),
        ),
  };
}

function layoutCost(graph: ElkNode) {
  const edges = graph.edges ?? [];
  let wireLength = 0;
  for (const edge of edges) {
    for (const section of edge.sections ?? []) {
      let previous = section.startPoint;
      for (const point of [...(section.bendPoints ?? []), section.endPoint]) {
        wireLength += Math.abs(point.x - previous.x) + Math.abs(point.y - previous.y);
        previous = point;
      }
    }
  }
  // Compare each drawing in a landscape viewport and account for average
  // wire length, so a narrower graph with long detours does not automatically win.
  const extent = Math.max((graph.width ?? 0) / 1.5, graph.height ?? 0);
  return extent + wireLength / Math.max(1, edges.length);
}

async function arrange(layout: ReturnType<typeof buildGraph>['layout']) {
  const elk = await (engine ??= import('elkjs/lib/elk.bundled.js').then(
    ({ default: Elk }) => new Elk(),
  ));
  const horizontal = await elk.layout(layout('RIGHT'));
  if ((horizontal.width ?? 0) <= HORIZONTAL_LAYOUT_MAX_WIDTH) return horizontal;
  const vertical = await elk.layout(layout('DOWN'));
  return layoutCost(vertical) < layoutCost(horizontal) ? vertical : horizontal;
}

export function SchemaGraph({
  snapshot,
  label,
  selectedTable,
  selectedStage,
  selectedRelation,
  changes,
  onSelect,
  toolbarAction,
  comparison,
  view,
}: {
  snapshot: GraphSnapshot;
  label: string;
  selectedTable: string;
  selectedStage: GraphStage;
  selectedRelation?: string;
  changes?: GraphChanges;
  onSelect: (hit: GraphHit, stage?: GraphStage) => void;
  toolbarAction?: ReactNode;
  comparison?: Record<GraphStage, GraphSnapshot>;
  view?: {
    value: 'merged' | 'comparison';
    onChange: (value: 'merged' | 'comparison') => void;
  };
}) {
  const { t } = useReviewLanguage();
  const lineStates = changes?.relations;
  const styleEntries = [
    ...(snapshot.relations.some((relation) => !lineStates?.has(relationKey(relation)))
      ? ['unchanged' as const]
      : []),
    'added',
    'removed',
    'modified',
  ] as const;

  const toolbar = (changes || toolbarAction || view) && (
    <div className="schema-review-graph-toolbar">
      {changes && (
        <ul className="schema-review-line-legend" aria-label={t('变更图例')}>
          {styleEntries.map((style) => (
            <li key={style} className="schema-review-change-text" data-change={style}>
              <svg width="30" height="12" aria-hidden="true">
                <line
                  className="schema-review-edge-stroke"
                  x1="2"
                  x2="28"
                  y1="6"
                  y2="6"
                  data-change={style}
                />
              </svg>
              {t(style === 'unchanged' ? '保留' : changeLabels[style])}
            </li>
          ))}
        </ul>
      )}
      {(view || toolbarAction) && (
        <div className="schema-review-graph-action schema-review-graph-tools">
          {view && (
            <TabsList aria-label={t('关系图视图')}>
              <TabsTrigger value="merged">{t('合并')}</TabsTrigger>
              <TabsTrigger value="comparison">{t('前后对照')}</TabsTrigger>
            </TabsList>
          )}
          {toolbarAction}
        </div>
      )}
    </div>
  );

  const diagram = comparison ? (
    <div className="schema-review-comparison-frame">
      {(['baseline', 'proposed'] as const).map((stage) => (
        <section key={stage} className="schema-review-comparison-version">
          <h3 className="schema-review-comparison-heading">{t(schemaStageLabels[stage])}</h3>
          <GraphVersion
            snapshot={comparison[stage]}
            label={t('{version}关系图', {
              version: t(schemaStageLabels[stage]),
            })}
            selection={{
              selectedTable: selectedStage === stage ? selectedTable : undefined,
              selectedRelation,
              onSelect: (hit) => onSelect(hit, stage),
            }}
            changes={changes}
            stage={stage}
          />
        </section>
      ))}
    </div>
  ) : (
    <GraphVersion
      snapshot={snapshot}
      label={label}
      selection={{ selectedTable, selectedRelation, onSelect }}
      changes={changes}
    />
  );

  return view ? (
    <Tabs value={view.value} onValueChange={view.onChange} className="schema-review-graph-tabs">
      {toolbar}
      <TabsContent value="merged">{!comparison && diagram}</TabsContent>
      <TabsContent value="comparison">{comparison && diagram}</TabsContent>
    </Tabs>
  ) : (
    <>
      {toolbar}
      {diagram}
    </>
  );
}

function GraphVersion({
  snapshot,
  label,
  selection,
  changes,
  stage,
}: {
  snapshot: GraphSnapshot;
  label: string;
  selection: {
    selectedTable?: string;
    selectedRelation?: string;
    onSelect: (hit: GraphHit) => void;
  };
  changes?: GraphChanges;
  stage?: GraphStage;
}) {
  const { t } = useReviewLanguage();
  const unspecified = t('未标注');
  const layoutChanges = stage ? undefined : changes;
  const { content, layout, path, sizes, fieldY } = useMemo(
    () => buildGraph(snapshot, layoutChanges, unspecified),
    [snapshot, layoutChanges, unspecified],
  );
  const [result, setResult] = useState<{
    input: typeof layout;
    graph?: ElkNode;
    error?: string;
  }>();
  useEffect(() => {
    let active = true;
    const graph = path
      ? Promise.resolve(
          placeLinearGraph({
            order: path,
            relations: snapshot.relations,
            sizes,
            fieldY,
            changes: layoutChanges?.relations,
            previousRelations: layoutChanges?.previousRelations,
            unspecified,
          }),
        )
      : arrange(layout);
    void graph.then(
      (graph) => {
        if (active) setResult({ input: layout, graph });
      },
      (error: unknown) => {
        if (active) setResult({ input: layout, error: String(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [layoutChanges, fieldY, layout, path, sizes, snapshot.relations, unspecified]);

  if (!result || result.input !== layout)
    return (
      <>
        <div className="schema-review-graph-message">
          <Spinner /> {t('布局计算中')}
        </div>
      </>
    );
  if (!result.graph)
    return (
      <>
        <p className="schema-review-graph-message" role="alert">
          {t('关系图布局失败。')} {result.error}
        </p>
      </>
    );
  return (
    <GraphCanvas
      graph={result.graph}
      label={label}
      content={content}
      changes={changes}
      stage={stage}
      {...selection}
    />
  );
}

function GraphCanvas({
  graph,
  label,
  content,
  stage,
  selectedTable,
  selectedRelation,
  changes,
  onSelect,
}: {
  graph: ElkNode;
  label: string;
  content: ReturnType<typeof diagramContent>;
  stage?: GraphStage;
  selectedTable?: string;
  selectedRelation?: string;
  changes?: GraphChanges;
  onSelect: (hit: GraphHit) => void;
}) {
  const { language, t } = useReviewLanguage();
  const unspecified = t('未标注');
  const { tables, links, linkedFields, rows: fields } = content;
  const [hoveredField, setHoveredField] = useState<string>();
  const lineStates = changes?.relations;
  const oldNames = stage === 'baseline' ? changes?.names : undefined;
  const relationIdentity =
    stage === 'baseline' ? (changes?.baselineRelationKey ?? relationKey) : relationKey;
  const labelledNodes = new Map(graph.children?.map((node) => [node.id, node]));
  const selectedNode = selectedTable ? labelledNodes.get(selectedTable) : undefined;
  const edges = graph.edges ?? [];
  const selectedLink = selectedRelation
    ? [...links.values()].find((link) => relationIdentity(link) === selectedRelation)
    : undefined;
  const highlightedEdges = new Set<string>();
  for (const [key, { from, to }] of links) {
    if (
      (selectedLink?.from === from && selectedLink.to === to) ||
      hoveredField === from ||
      hoveredField === to ||
      (!selectedLink &&
        !hoveredField &&
        (splitEndpoint(from).table === selectedTable || splitEndpoint(to).table === selectedTable))
    ) {
      highlightedEdges.add(key);
    }
  }

  return (
    <GraphViewport
      width={graph.width ?? 0}
      height={graph.height ?? 0}
      large={tables.size > 6}
      label={label}
      selectedNode={selectedNode}
      onPointerLeave={() => setHoveredField(undefined)}
      style={
        {
          '--schema-review-graph-header-height': `${HEADER_HEIGHT}px`,
          '--schema-review-graph-row-height': `${ROW_HEIGHT}px`,
        } as CSSProperties
      }
    >
      <svg className="schema-review-graph-wires" width={graph.width} height={graph.height}>
        {edges.map((edge) => {
          if (!edge.sections?.length) return null;
          const relation = links.get(edge.id)!;
          const identity = relationIdentity(relation);
          const change = lineStates?.get(identity);
          const count = relation.cardinality;
          const previous = changes?.previousRelations.get(identity);
          const showingTransition = !stage && change === 'modified' && !!previous;
          const cardinalityChanged =
            showingTransition &&
            (count?.from !== previous?.cardinality?.from ||
              count?.to !== previous?.cardinality?.to);
          const countChange =
            cardinalityChanged && edgeLabel(relation, true, previous, unspecified);
          const foreignKeyRules = (['onDelete', 'onUpdate'] as const).flatMap((key) => {
            const action = key === 'onDelete' ? 'ON DELETE' : 'ON UPDATE';
            const before = previous?.foreignKey?.[key];
            const current = relation.foreignKey?.[key];
            if (showingTransition && before !== current) {
              return [
                action + ' ' + (before ?? t('默认规则')) + ' → ' + (current ?? t('默认规则')),
              ];
            }
            return current ? [action + ' ' + current] : [];
          });
          const description = [
            cardinalityChanged
              ? t('基数变化（按关联方向） {changes}', {
                  changes: countChange ? countChange.text : unspecified,
                })
              : change && t(changeLabels[change]),
            !cardinalityChanged &&
              (count
                ? t('{from} 的基数 {fromCount}，{to} 的基数 {toCount}', {
                    from: relation.from,
                    to: relation.to,
                    fromCount: count.from,
                    toCount: count.to,
                  })
                : t('基数未标注')),
            ...foreignKeyRules,
          ]
            .filter(Boolean)
            .join(language === 'en' ? '. ' : '。');
          const select = () => onSelect({ kind: 'relation', key: identity });
          return (
            <g
              key={edge.id}
              className="schema-review-edge-control"
              role="button"
              tabIndex={0}
              aria-label={t('高亮关系 {from} → {to}', {
                from: relation.from,
                to: relation.to,
              })}
              aria-description={description}
              aria-pressed={selectedRelation === identity}
              onClick={select}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                select();
              }}
            >
              <title>{description}</title>
              {edge.sections.map((section) => {
                const points = [section.startPoint, ...(section.bendPoints ?? []), section.endPoint]
                  .map(({ x, y }) => `${x},${y}`)
                  .join(' ');
                return (
                  <g key={section.id} aria-hidden="true">
                    <polyline
                      className="schema-review-edge-stroke"
                      points={points}
                      data-active={highlightedEdges.has(edge.id)}
                      data-change={change}
                    />
                    <polyline className="schema-review-edge-hit" points={points} />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
      {[...tables].map(([name, table]) => {
        const node = labelledNodes.get(name)!;
        const rows = fields.get(name)!;
        const tableName = oldNames?.table(name) ?? name;
        const change = table.external ? undefined : changes?.tables.get(tableName);
        return (
          <Button
            key={name}
            variant="outline"
            className={`schema-review-graph-card ${graphButtonHover}`}
            style={{
              left: node.x,
              top: node.y,
              width: node.width,
              height: node.height,
            }}
            aria-label={t('查看 {name}', { name })}
            aria-description={change && t(changeLabels[change])}
            aria-pressed={selectedTable === name}
            data-change={change}
            onClick={() => onSelect({ kind: 'table', name })}
          >
            <span className="schema-review-graph-card-head">
              <strong className="schema-review-change-text" data-change={change} title={name}>
                {name.split(/(?<=[_.])/).map((part, index) => (
                  <Fragment key={index}>
                    {part}
                    <wbr />
                  </Fragment>
                ))}
              </strong>
            </span>
            <span className="schema-review-graph-fields">
              {rows.map(({ label, value, bracket }) => {
                const field = `${name}.${value}`;
                const linked = linkedFields.has(field);
                const changedName = oldNames?.column(name, value) ?? value;
                const fieldChange = changes?.fields.get(tableName)?.get(changedName);
                return (
                  <span
                    key={value}
                    data-graph-field={field}
                    data-change={fieldChange}
                    data-relation-endpoint={
                      selectedLink?.from === field || selectedLink?.to === field
                    }
                    onPointerEnter={linked ? () => setHoveredField(field) : undefined}
                    onPointerLeave={linked ? () => setHoveredField(undefined) : undefined}
                  >
                    <span className="schema-review-graph-field-role">{label}</span>
                    {bracket && (
                      <span
                        className="schema-review-graph-key-bracket"
                        data-key-bracket={bracket}
                        aria-hidden="true"
                      />
                    )}
                    <code
                      className="schema-review-change-text"
                      data-change={fieldChange}
                      title={value}
                    >
                      {value}
                    </code>
                  </span>
                );
              })}
            </span>
          </Button>
        );
      })}
      <svg
        className="schema-review-graph-ports"
        width={graph.width}
        height={graph.height}
        aria-hidden="true"
      >
        {graph.children?.flatMap((node) =>
          (node.ports ?? []).map((port) => {
            const x = (node.x ?? 0) + (port.x ?? 0);
            const y = (node.y ?? 0) + (port.y ?? 0);
            const [, table, column] = JSON.parse(port.id) as [string, string, string];
            const field = `${table}.${column}`;
            return <circle key={port.id} cx={x} cy={y} r={3} data-field-port={field} />;
          }),
        )}
      </svg>
      {edges.map((edge) => {
        const label = edge.labels?.[0];
        if (label?.x === undefined || label.y === undefined) return null;
        return (
          <code
            key={edge.id}
            className="schema-review-edge-cardinality schema-review-change-text"
            data-change={
              lineStates?.get(relationIdentity(links.get(edge.id)!)) === 'modified'
                ? 'modified'
                : undefined
            }
            aria-hidden="true"
            style={{ left: label.x, top: label.y, width: label.width }}
          >
            {label.text}
          </code>
        );
      })}
    </GraphViewport>
  );
}
