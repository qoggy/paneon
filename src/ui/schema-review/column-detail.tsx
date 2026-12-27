import { useState, type ReactNode, type Ref } from 'react';
import { AnnotationText } from '../annotation';
import { CodeBlock } from '../code-block';
import { JsonSchema } from '../json-schema';
import { DiffViewContent } from '../diff';
import { SchemaPair, type SchemaDetailHandle, type SchemaLayout } from './schema-pair';
import type { ColumnChanges, EnumRow } from './column-changes';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../tabs';
import { useReviewLanguage } from './review-language';
import type { ColumnDetail } from './types';

export function ChangedText({ before, after }: { before: ReactNode; after: ReactNode }) {
  const { t } = useReviewLanguage();
  return (
    <span className="schema-review-inline-diff schema-review-change-text" data-change="modified">
      <del>{before || '—'}</del>
      <span aria-label={t('改为')}>→</span>
      <ins>{after || '—'}</ins>
    </span>
  );
}

export function ColumnDetailView({
  delta,
  detail,
  path,
  showSchema,
  onShowSchema,
  annotationTarget,
  schemaRef,
}: {
  delta?: ColumnChanges;
  detail: ColumnDetail;
  path: string;
  showSchema: boolean;
  onShowSchema: (show: boolean) => void;
  annotationTarget?: (item: string, version?: 'before' | 'after') => unknown;
  schemaRef: Ref<SchemaDetailHandle>;
}) {
  const { t } = useReviewLanguage();
  const [layout, setLayout] = useState<SchemaLayout>({ ratio: 50, hidden: null });
  if ('enum' in detail) {
    const rows: EnumRow[] = delta?.kind === 'enum' ? delta.rows : detail.enum;
    const numbers = new Set(
      rows.filter((row) => typeof row.value === 'number').map((row) => String(row.value)),
    );
    function text(value: string, item: string, version?: 'before' | 'after') {
      return annotationTarget ? (
        <AnnotationText target={annotationTarget(item, version)}>{value}</AnnotationText>
      ) : (
        value
      );
    }
    return (
      <Table aria-label={path} className="text-xs">
        <TableHeader>
          <TableRow>
            <TableHead>{t('存储值')}</TableHead>
            <TableHead>{t('含义')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map(({ value, description, change, previous }) => {
            const item = `enum:${JSON.stringify(value)}`;
            const display =
              typeof value === 'string' && numbers.has(value)
                ? JSON.stringify(value)
                : String(value);
            return (
              <TableRow key={item} data-change={change}>
                <TableCell
                  className="schema-review-change-text font-mono"
                  data-change={change === 'modified' ? change : undefined}
                >
                  {text(display, item + ':value')}
                </TableCell>
                <TableCell>
                  {previous === undefined ? (
                    text(description, item + ':description')
                  ) : (
                    <ChangedText
                      before={text(previous, item + ':description', 'before')}
                      after={text(description, item + ':description', 'after')}
                    />
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    );
  }

  const { example, schema } = detail.json;
  const previous = delta?.kind === 'json' ? delta.previous : undefined;
  const code =
    example !== undefined &&
    (previous?.example !== undefined ? (
      <DiffViewContent
        locateAfterAdapter
        oldPath={path + '.jsonc'}
        newPath={path + '.jsonc'}
        oldText={previous.example}
        newText={example}
        defaultMode="unified"
        defaultExpanded={false}
        defaultWrap
        annotationTargets={
          annotationTarget && {
            old: annotationTarget('example', 'before'),
            new: annotationTarget('example', 'after'),
          }
        }
      />
    ) : (
      <CodeBlock
        code={example}
        language="jsonc"
        header={false}
        annotationTarget={annotationTarget?.('example')}
      />
    ));
  const structure =
    schema !== undefined &&
    (previous?.schema !== undefined ? (
      <SchemaPair
        layout={layout}
        onLayout={setLayout}
        before={previous.schema}
        after={schema}
        ref={schemaRef}
        annotationTarget={annotationTarget}
      />
    ) : (
      <div className="overflow-x-auto">
        <JsonSchema
          ref={schemaRef}
          schema={schema}
          defaultExpandedDepth={3}
          annotationTarget={
            annotationTarget && (({ pointer }) => annotationTarget(`schema:${pointer}`))
          }
        />
      </div>
    ));
  if (example === undefined) return structure;
  if (schema === undefined) return code;
  return (
    <Tabs
      value={showSchema ? 'schema' : 'example'}
      onValueChange={(value) => onShowSchema(value === 'schema')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <code className="font-semibold wrap-anywhere">{path}</code>
        <TabsList aria-label={path}>
          <TabsTrigger value="example">{t('示例')}</TabsTrigger>
          <TabsTrigger value="schema">{t('结构')}</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="example">{code}</TabsContent>
      <TabsContent value="schema">{structure}</TabsContent>
    </Tabs>
  );
}
