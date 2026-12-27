import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '../alert';
import { AnnotationText } from '../annotation';
import { Button } from '../button';
import { CodeBlock } from '../code-block';
import { DiffView } from '../diff';
import type { SchemaDetailHandle } from './schema-pair';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '../resizable';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../table';
import { ColumnDetailView, ChangedText } from './column-detail';
import {
  changeLabels,
  compareEntries,
  compareSnapshots,
  graphTables,
  mergeEntries,
  mergeSnapshots,
  snapshotColumns,
  type GraphChanges,
  type GraphHit,
  type GraphInput,
  type GraphTable,
} from './graph-model';
import { schemaStageLabels, useReviewLanguage } from './review-language';
import { SchemaGraph } from './schema-graph';
import type {
  ColumnDetail,
  SchemaReviewHandle,
  SchemaReviewLocation,
  SchemaReviewProps,
  SchemaStage as Stage,
} from './types';

type GraphView = 'merged' | 'comparison';
type DdlView = Stage | 'diff';
type DetailLocation = Extract<SchemaReviewLocation, { table: string }>;
type Selection = Pick<DetailLocation, 'table' | 'stage' | 'view'>;

type DetailTab = 'enum' | 'example' | 'schema';

function initialDetailTab(detail?: ColumnDetail): DetailTab | undefined {
  if (!detail) return;
  if ('enum' in detail) return detail.enum.length ? 'enum' : undefined;
  if (detail.json.example !== undefined) return 'example';
  if (detail.json.schema !== undefined) return 'schema';
}

function detailKey({ stage, table }: Selection, column: string) {
  return JSON.stringify([stage, table, column]);
}

const AnnotationTarget = createContext<((location: SchemaReviewLocation) => unknown) | undefined>(
  undefined,
);

function initialTable(input: GraphInput, changes?: GraphChanges) {
  if (changes) {
    const modifiedFields = input.proposed.tables.find(({ name }) =>
      [...(changes.fields.get(name)?.values() ?? [])].includes('modified'),
    );
    if (modifiedFields) return modifiedFields.name;
    for (const stage of ['proposed', 'baseline'] as const) {
      const table = input[stage]?.tables.find(({ name }) => changes.tables.has(name));
      if (table) return table.name;
    }
  }
  return input.proposed.tables[0]?.name ?? input.baseline?.tables[0]?.name ?? '';
}

function InlineDiff({
  before,
  after,
  target,
}: {
  before?: string;
  after?: string;
  target: DetailLocation;
}) {
  const annotationTarget = useContext(AnnotationTarget);
  function text(value: string | undefined, version?: DetailLocation['version']) {
    if (!value || !annotationTarget) return value;
    return (
      <AnnotationText target={annotationTarget(version ? { ...target, version } : target)}>
        {value}
      </AnnotationText>
    );
  }
  if (before === after) return <>{text(after)}</>;
  return <ChangedText before={text(before, 'before')} after={text(after, 'after')} />;
}

type Column = NonNullable<GraphTable['columns']>[number];

function fieldTypeParts(column: Column, t: ReturnType<typeof useReviewLanguage>['t']) {
  return [
    column.type,
    column.nullable === undefined ? undefined : column.nullable ? t('可空') : t('不可空'),
    column.defaultValue === undefined ? undefined : `DEFAULT ${column.defaultValue}`,
    column.increment ? t('自增') : undefined,
  ];
}

function FieldType({
  column,
  previous,
  selection,
}: {
  column: Column;
  previous?: Column;
  selection: Selection;
}) {
  const { t } = useReviewLanguage();
  const before = previous && fieldTypeParts(previous, t);
  const parts = fieldTypeParts(column, t)
    .map((after, index) => ({ before: before?.[index], after, index }))
    .filter(({ before, after }) => before !== undefined || after !== undefined);

  return (
    <code>
      {parts.map(({ before, after, index }, position) => {
        const part = ['type', 'nullability', 'default', 'increment'][index];
        return (
          <span key={part}>
            {position > 0 && ' · '}
            <InlineDiff
              before={previous ? before : after}
              after={after}
              target={{ ...selection, item: `column:${column.name}:${part}` }}
            />
          </span>
        );
      })}
    </code>
  );
}

type Constraint = {
  id: string;
  kind: string;
  columns: string[];
  name?: string;
  definition?: string;
};

function tableConstraints(table?: GraphTable, names?: GraphChanges['names']): Constraint[] {
  if (!table) return [];
  const column = (name: string) => names?.column(table.name, name) ?? name;
  return [
    ...(table.keys ?? []).map(({ label, columns }) => ({
      id: JSON.stringify(['key', label, ...(label === 'PK' ? [] : columns.map(column))]),
      kind: label,
      columns,
    })),
    ...(table.indexes ?? []).map(({ name, columns, unique, definition }) => ({
      id: JSON.stringify(
        name
          ? ['named-index', names?.index(table.name, name) ?? name]
          : ['index', unique, ...columns.map(column)],
      ),
      kind: unique ? 'UNIQUE INDEX' : 'INDEX',
      name,
      columns,
      definition,
    })),
    ...(table.checks ?? []).map(({ name, expression }) => ({
      id: JSON.stringify(['check', name ?? expression]),
      kind: 'CHECK',
      name,
      columns: [],
      definition: '(' + expression + ')',
    })),
  ];
}

const constraintLabels = {
  PK: 'PRIMARY KEY',
  UK: 'UNIQUE',
  业务键: 'BUSINESS KEY',
} as const;

function ConstraintList({
  current,
  previous,
  wholeTableChange,
  selection,
  snapshotStage,
}: {
  current: Constraint[];
  previous?: Constraint[];
  wholeTableChange?: 'added' | 'removed';
  selection: Selection;
  snapshotStage?: Stage;
}) {
  const { t } = useReviewLanguage();
  const isIndex = ({ kind }: Constraint) => kind === 'INDEX' || kind === 'UNIQUE INDEX';
  const rows = (
    snapshotStage === 'baseline'
      ? [...(previous ?? [])]
      : snapshotStage === 'proposed'
        ? [...current]
        : mergeEntries(previous ?? [], current, ({ id }) => id)
  ).sort((a, b) => Number(isIndex(a)) - Number(isIndex(b)));
  if (!rows.length) return null;

  const changes = previous && compareEntries(previous, current, ({ id }) => id);
  const old = new Map(previous?.map((entry) => [entry.id, entry]));
  function label(kind: string) {
    return Object.hasOwn(constraintLabels, kind)
      ? constraintLabels[kind as keyof typeof constraintLabels]
      : kind;
  }
  return (
    <section className="schema-review-detail-section" aria-label={t('键与索引')}>
      <ul className="schema-review-constraint-list">
        {rows.map((row) => {
          const change = wholeTableChange ?? changes?.get(row.id);
          const previous = !snapshotStage && change === 'modified' ? old.get(row.id) : undefined;
          const rowChange = !snapshotStage && change === 'modified' ? undefined : change;
          const fields = row.definition ?? '(' + row.columns.join(', ') + ')';
          const kind = (
            <InlineDiff
              before={label(previous?.kind ?? row.kind)}
              after={label(row.kind)}
              target={{ ...selection, item: `constraint:${row.id}:type` }}
            />
          );
          return (
            <li key={row.id} className="schema-review-constraint-entry">
              <span className="schema-review-constraint-label">
                <code className="schema-review-change-text" data-change={rowChange}>
                  {row.name ? (
                    <InlineDiff
                      before={previous?.name ?? row.name}
                      after={row.name}
                      target={{ ...selection, item: `constraint:${row.id}:name` }}
                    />
                  ) : (
                    kind
                  )}
                </code>
                {row.name && (row.kind !== 'INDEX' || previous?.kind === 'UNIQUE INDEX') && (
                  <span className="schema-review-constraint-kind">{kind}</span>
                )}
              </span>
              <code
                className="schema-review-constraint-fields schema-review-change-text"
                data-change={rowChange}
              >
                <InlineDiff
                  before={
                    previous
                      ? (previous.definition ?? '(' + previous.columns.join(', ') + ')')
                      : fields
                  }
                  after={fields}
                  target={{ ...selection, item: `constraint:${row.id}:columns` }}
                />
              </code>
              {change && <span className="sr-only">{t(changeLabels[change])}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SchemaReviewPanes({
  hidden,
  children: [diagram, details],
}: {
  hidden: boolean;
  children: [ReactNode, ReactNode];
}) {
  const { t } = useReviewLanguage();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Record<string, number>>();
  const [canSplit, setCanSplit] = useState(false);
  const hasDiagram = Boolean(diagram);

  useLayoutEffect(() => {
    const element = root.current;
    if (!hasDiagram || !element) return;
    const update = () => {
      if (element.clientWidth > 0) setCanSplit(element.clientWidth >= 960);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasDiagram]);

  return (
    <div ref={root} className="schema-review-review-panes" hidden={hidden}>
      {diagram && canSplit ? (
        <ResizablePanelGroup
          orientation="horizontal"
          defaultLayout={layout}
          onLayoutChanged={(sizes, { isUserInteraction }) => {
            if (isUserInteraction) setLayout(sizes);
          }}
          style={{ height: 'auto', overflow: 'visible' }}
        >
          <ResizablePanel
            id={`${id}-diagram`}
            defaultSize="58%"
            minSize="24%"
            style={{ overflow: 'visible' }}
          >
            {diagram}
          </ResizablePanel>
          <ResizableHandle withHandle aria-label={t('调整关系图和详情的宽度')} />
          <ResizablePanel
            id={`${id}-details`}
            defaultSize="42%"
            minSize="28%"
            style={{ overflow: 'visible' }}
          >
            {details}
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <>
          {diagram}
          {details}
        </>
      )}
    </div>
  );
}

export function SchemaReviewWorkspace({
  input,
  source,
  notices,
  error,
  annotationTarget,
  reviewRef,
}: {
  input: GraphInput;
  source: Pick<SchemaReviewProps, 'dialect' | 'proposed' | 'baseline'>;
  notices: string[];
  error?: string;
  annotationTarget?: (location: SchemaReviewLocation) => unknown;
  reviewRef?: Ref<SchemaReviewHandle>;
}) {
  const { t } = useReviewLanguage();
  const columns = useMemo(
    () => ({
      baseline: snapshotColumns(source.baseline?.columns, input.baseline, source.dialect),
      proposed: snapshotColumns(source.proposed.columns, input.proposed, source.dialect),
    }),
    [
      source.baseline?.columns,
      source.proposed.columns,
      source.dialect,
      input.baseline,
      input.proposed,
    ],
  );
  const changes = useMemo(
    () =>
      input.baseline && compareSnapshots(input.baseline, input.proposed, input.renames, columns),
    [input.baseline, input.proposed, input.renames, columns],
  );
  const tablesByStage = useMemo(
    () => ({
      baseline: input.baseline && graphTables(input.baseline),
      proposed: graphTables(input.proposed),
    }),
    [input.baseline, input.proposed],
  );
  const [requestedTable, setRequestedTable] = useState<{
    name: string;
    stage?: Stage;
  }>(() => ({ name: initialTable(input, changes) }));
  const [selectedRelation, setSelectedRelation] = useState<string>();
  const [graphView, setGraphView] = useState<GraphView>('merged');
  const [reviewDdl, setReviewDdl] = useState<DdlView | null>(null);
  const [expanded, setExpanded] = useState<Record<string, DetailTab | undefined>>({});
  const schemas = useRef(new Map<string, SchemaDetailHandle>());
  function displayDetail(key: string, tab?: DetailTab) {
    setExpanded((current) => ({ ...current, [key]: tab }));
  }

  const ddlHeading = useRef<HTMLHeadingElement>(null);
  const ddlTrigger = useRef<HTMLButtonElement>(null);
  const graph = useMemo(
    () =>
      input.baseline && changes
        ? mergeSnapshots(input.baseline, input.proposed, changes)
        : input.proposed,
    [input.baseline, input.proposed, changes],
  );
  const showDiagram = graph.tables.length > 1 || graph.relations.length > 0;
  const comparison =
    showDiagram && input.baseline && graphView === 'comparison'
      ? { baseline: input.baseline, proposed: input.proposed }
      : undefined;
  useImperativeHandle(reviewRef, () => ({
    async reveal(location) {
      let schemaTarget:
        { key: string; pointer: string; version?: DetailLocation['version'] } | undefined;
      if ('ddl' in location) {
        setReviewDdl(location.comparison ? 'diff' : location.ddl);
      } else {
        // Reopen just the annotated field and its tab, leaving other fields untouched.
        const [kind, column, part, ...path] = location.item.split(':');
        if (kind === 'detail' && (part === 'enum' || part === 'example' || part === 'schema')) {
          const key = detailKey(location, column);
          displayDetail(key, part);
          if (part === 'schema')
            schemaTarget = { key, pointer: path.join(':'), version: location.version };
        }
        setGraphView(location.view);
        setRequestedTable({ name: location.table, stage: location.stage });
        setSelectedRelation(undefined);
        setReviewDdl(null);
      }
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      if (schemaTarget) {
        await schemas.current
          .get(schemaTarget.key)
          ?.reveal({ pointer: schemaTarget.pointer, version: schemaTarget.version });
      }
    },
  }));

  const names = changes?.names;
  const requestedName =
    requestedTable.stage === 'baseline'
      ? (names?.table(requestedTable.name) ?? requestedTable.name)
      : requestedTable.name;
  const tableName =
    tablesByStage.proposed.has(requestedName) ||
    tablesByStage.baseline?.has(names?.baselineTable(requestedName) ?? requestedName)
      ? requestedName
      : initialTable(input, changes);
  const baselineName = names?.baselineTable(tableName) ?? tableName;
  const proposedTable = tablesByStage.proposed.get(tableName);
  const baselineTable = tablesByStage.baseline?.get(baselineName);
  const versions = { baseline: baselineTable, proposed: proposedTable };
  const change = changes?.tables.get(tableName);
  const stage =
    comparison &&
    requestedName === tableName &&
    requestedTable.stage &&
    versions[requestedTable.stage]
      ? requestedTable.stage
      : proposedTable
        ? 'proposed'
        : 'baseline';
  const table = versions[stage];
  const selection: Selection = { table: table?.name ?? tableName, stage, view: graphView };
  function ddlAnnotation(ddl: Stage, comparison?: true) {
    return annotationTarget?.({ ddl, ...(comparison ? { comparison } : {}) });
  }
  const previousTable = !comparison && change === 'modified' ? baselineTable : undefined;
  const currentFields = table?.columns ?? [];
  const previousFields = previousTable ? (previousTable.columns ?? []) : [];
  const oldFieldName = (column: Column) => names?.column(baselineName, column.name) ?? column.name;
  const fieldName = (column: Column) => (stage === 'baseline' ? oldFieldName(column) : column.name);
  const fields = comparison
    ? currentFields
    : mergeEntries(previousFields, currentFields, (column) => column.name, oldFieldName);
  const fieldChanges = changes?.fields.get(tableName);
  const wholeTableChange = change === 'added' || change === 'removed' ? change : undefined;
  const oldFields = new Map(previousFields.map((column) => [oldFieldName(column), column]));
  const rows = fields.map((column) => {
    const fieldChange = fieldChanges?.get(fieldName(column));
    const removed = !comparison && fieldChange === 'removed';
    const snapshot = removed ? columns.baseline : columns[stage];
    const path = (removed ? baselineName : selection.table) + '.' + column.name;
    const detail = snapshot?.[path];
    const name = encodeURIComponent(column.name);
    const key = detailKey(selection, name);
    const delta = comparison ? undefined : changes?.details.get(path);
    const tab =
      delta?.kind === 'enum'
        ? 'enum'
        : delta?.kind === 'json' && delta.previous.example === undefined
          ? 'schema'
          : initialDetailTab(detail);
    const active = tab && expanded[key];
    return { column, fieldChange, path, detail, delta, name, key, tab, active };
  });
  const hasDetails = rows.some(({ tab }) => tab);
  const showDescriptions =
    hasDetails ||
    fields.some((column) => column.description || oldFields.get(fieldName(column))?.description);
  // Keep the same scroll container when a long inline detail opens or closes.
  const scrollFields = fields.length > 14 && !hasDetails;
  const ddl = { proposed: source.proposed.ddl, baseline: source.baseline?.ddl };
  const comparingDdl = reviewDdl === 'diff' && ddl.baseline !== undefined;
  const originalStage = reviewDdl === 'diff' ? null : reviewDdl;
  const reviewCode = originalStage ? ddl[originalStage] : undefined;
  const showingDdl = comparingDdl || reviewCode !== undefined;
  const ddlTitle = t('整份 DDL');
  const ddlAction = (
    <Button
      ref={ddlTrigger}
      variant="ghost"
      size="sm"
      className="schema-review-ddl-action"
      onClick={() => setReviewDdl(source.baseline ? 'diff' : 'proposed')}
    >
      {t('查看整份 DDL')}
    </Button>
  );

  useEffect(() => {
    if (showingDdl) ddlHeading.current?.focus();
  }, [showingDdl]);

  function inspect(hit: GraphHit, stage?: Stage) {
    if (hit.kind === 'relation') {
      setSelectedRelation(hit.key);
      return;
    }
    setRequestedTable({ name: hit.name, stage });
    setSelectedRelation(undefined);
    setReviewDdl(null);
  }

  return (
    <AnnotationTarget.Provider value={annotationTarget}>
      <div
        className={
          showDiagram
            ? 'schema-review-workspace'
            : 'schema-review-workspace schema-review-workspace-single'
        }
        data-large-diagram={showDiagram && graph.tables.length > 6 ? '' : undefined}
      >
        {(error || notices.length > 0) && (
          <Alert variant={error ? 'destructive' : 'default'} className="schema-review-ddl-notices">
            <AlertTitle>{t(error ? 'DDL 解析失败' : '解析提示')}</AlertTitle>
            <AlertDescription>
              {error && <p className="whitespace-pre-wrap">{error}</p>}
              {notices.map((notice) => (
                <p key={notice}>{notice}</p>
              ))}
            </AlertDescription>
          </Alert>
        )}
        {showingDdl && (
          <section className="schema-review-review-ddl" aria-label={ddlTitle}>
            <header className="schema-review-inspector-heading">
              <h2 ref={ddlHeading} tabIndex={-1}>
                {ddlTitle}
              </h2>
              <Button
                variant="outline"
                onClick={() => {
                  setReviewDdl(null);
                  requestAnimationFrame(() => ddlTrigger.current?.focus());
                }}
              >
                {t('返回表结构')}
              </Button>
            </header>
            {comparingDdl ? (
              <div className="schema-review-review-ddl-diff">
                <DiffView
                  oldText={ddl.baseline}
                  newText={ddl.proposed}
                  oldRevision={t('基准 DDL')}
                  newRevision={t('待审 DDL')}
                  defaultMode="auto"
                  defaultExpanded={false}
                  layout="bounded"
                  annotationTargets={{
                    old: ddlAnnotation('baseline', true),
                    new: ddlAnnotation('proposed', true),
                  }}
                />
              </div>
            ) : (
              originalStage &&
              reviewCode !== undefined && (
                <CodeBlock
                  key={originalStage}
                  className="schema-review-review-ddl-code"
                  code={reviewCode}
                  language="sql"
                  lineNumbers
                  defaultWrap={false}
                  annotationTarget={ddlAnnotation(originalStage)}
                />
              )
            )}
          </section>
        )}
        <SchemaReviewPanes hidden={showingDdl}>
          {showDiagram && (
            <section className="schema-review-overview" aria-label={t('表关系')}>
              <SchemaGraph
                snapshot={graph}
                label={changes ? t('表关系变更图') : t('待审关系图')}
                selectedTable={table?.name ?? tableName}
                selectedStage={stage}
                selectedRelation={selectedRelation}
                changes={changes}
                onSelect={inspect}
                comparison={comparison}
                view={input.baseline ? { value: graphView, onChange: setGraphView } : undefined}
                toolbarAction={ddlAction}
              />
            </section>
          )}
          <aside className="schema-review-inspector" aria-label={t('表结构详情')}>
            {table ? (
              <>
                <div className="schema-review-inspector-heading">
                  <div className="schema-review-table-heading">
                    <h2
                      className="schema-review-change-text schema-review-table-name"
                      data-change={change}
                      aria-description={change && t(changeLabels[change])}
                    >
                      <InlineDiff
                        before={previousTable?.name ?? table.name}
                        after={table.name}
                        target={{ ...selection, item: 'table' }}
                      />
                    </h2>
                    {(comparison || scrollFields) && (
                      <p className="schema-review-meta">
                        {comparison && t(schemaStageLabels[stage])}
                        {comparison && scrollFields && ' · '}
                        {scrollFields && t('{count} 个字段', { count: String(fields.length) })}
                      </p>
                    )}
                  </div>
                  {!showDiagram && ddlAction}
                </div>
                {(table.description || (previousTable && previousTable.description)) && (
                  <p
                    className="schema-review-copy schema-review-table-purpose schema-review-change-text"
                    data-change={wholeTableChange}
                  >
                    <InlineDiff
                      before={previousTable ? previousTable.description : table.description}
                      after={table.description}
                      target={{ ...selection, item: 'table-description' }}
                    />
                  </p>
                )}
                {!!fields.length && (
                  <div
                    className="schema-review-field-scroll"
                    data-scroll={scrollFields ? '' : undefined}
                    role={scrollFields ? 'region' : undefined}
                    aria-label={scrollFields ? t('字段') : undefined}
                    tabIndex={scrollFields ? 0 : undefined}
                  >
                    <Table
                      className="schema-review-field-table"
                      data-details={hasDetails ? '' : undefined}
                      data-snapshot={comparison ? stage : undefined}
                    >
                      <colgroup>
                        <col className="schema-review-column-name" />
                        <col />
                        {showDescriptions && <col className="schema-review-column-description" />}
                      </colgroup>
                      <TableHeader>
                        <TableRow>
                          <TableHead>{t('字段')}</TableHead>
                          <TableHead>{t('类型')}</TableHead>
                          {showDescriptions && <TableHead>{t('说明')}</TableHead>}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {rows.map(
                          ({
                            column,
                            fieldChange,
                            path,
                            detail,
                            delta,
                            name,
                            key,
                            tab,
                            active,
                          }) => {
                            const label =
                              detail && 'enum' in detail
                                ? t('枚举 {count}', { count: String(detail.enum.length) })
                                : 'JSON';
                            const previous =
                              fieldChange === 'modified'
                                ? oldFields.get(fieldName(column))
                                : undefined;
                            return (
                              <Fragment key={key}>
                                <TableRow
                                  data-change={fieldChange}
                                  data-expanded={active ? '' : undefined}
                                >
                                  <TableCell>
                                    <code
                                      className="schema-review-change-text"
                                      data-change={fieldChange}
                                    >
                                      <InlineDiff
                                        before={previous?.name ?? column.name}
                                        after={column.name}
                                        target={{
                                          ...selection,
                                          item: `column:${column.name}:name`,
                                        }}
                                      />
                                    </code>
                                    {fieldChange && (
                                      <span className="sr-only">
                                        {t(changeLabels[fieldChange])}
                                      </span>
                                    )}
                                  </TableCell>
                                  <TableCell>
                                    <FieldType
                                      column={column}
                                      previous={previous}
                                      selection={selection}
                                    />
                                  </TableCell>
                                  {showDescriptions && (
                                    <TableCell>
                                      {tab && (
                                        <Button
                                          size="xs"
                                          className="schema-review-column-trigger"
                                          variant={active ? 'default' : 'outline'}
                                          aria-label={path + ' ' + label}
                                          aria-expanded={!!active}
                                          onClick={() =>
                                            displayDetail(key, active ? undefined : tab)
                                          }
                                        >
                                          {label}
                                          <ChevronDownIcon
                                            aria-hidden
                                            className={active ? 'rotate-180' : undefined}
                                          />
                                        </Button>
                                      )}
                                      <InlineDiff
                                        before={
                                          previous ? previous.description : column.description
                                        }
                                        after={column.description}
                                        target={{
                                          ...selection,
                                          item: `column:${column.name}:description`,
                                        }}
                                      />
                                    </TableCell>
                                  )}
                                </TableRow>
                                {active && detail && (
                                  <TableRow className="schema-review-column-detail">
                                    <TableCell colSpan={3}>
                                      <ColumnDetailView
                                        detail={detail}
                                        delta={delta}
                                        path={path}
                                        showSchema={active === 'schema'}
                                        onShowSchema={(show) =>
                                          displayDetail(key, show ? 'schema' : 'example')
                                        }
                                        annotationTarget={
                                          annotationTarget &&
                                          ((item, version) =>
                                            annotationTarget({
                                              ...(version && { version }),
                                              ...selection,
                                              item: `detail:${name}:${item}`,
                                            }))
                                        }
                                        schemaRef={(handle) => {
                                          if (handle) schemas.current.set(key, handle);
                                          else schemas.current.delete(key);
                                        }}
                                      />
                                    </TableCell>
                                  </TableRow>
                                )}
                              </Fragment>
                            );
                          },
                        )}
                      </TableBody>
                    </Table>
                  </div>
                )}
                <ConstraintList
                  current={tableConstraints(comparison ? proposedTable : table)}
                  previous={
                    comparison
                      ? tableConstraints(baselineTable, names)
                      : previousTable
                        ? tableConstraints(previousTable, names)
                        : undefined
                  }
                  wholeTableChange={wholeTableChange}
                  selection={selection}
                  snapshotStage={comparison ? stage : undefined}
                />
              </>
            ) : (
              <div className="schema-review-inspector-heading">
                <p>{t('没有表')}</p>
                {!showDiagram && ddlAction}
              </div>
            )}
          </aside>
        </SchemaReviewPanes>
      </div>
    </AnnotationTarget.Provider>
  );
}
