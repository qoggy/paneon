import { serverAction, z } from '@qoggy/paneon/sdk';
import { useEffect, useMemo, useState } from 'react';
import type { JsonValue } from '../../sdk/annotation.js';
import { Spinner } from '../spinner';
import { cn } from '../utils';
import { convertDdl, DdlParseError, loadDdlParsers } from './ddl-converter';
import type { GraphInput } from './graph-model';
import { useReviewLanguage } from './review-language';
import type { LocalizedText } from './review-language';
import type { SchemaReviewProps } from './types';
import { SchemaReviewWorkspace } from './workspace';

const emptyGraph: GraphInput = { proposed: { tables: [], relations: [] } };

type ParsedSchema = { ok: true } & ReturnType<typeof convertDdl>;
type ParseResult = ParsedSchema | { ok: false; error: LocalizedText | string };

// Keep the validator and handler tree-shakable for panels using other component actions.
const reviewInput = /* @__PURE__ */ (() => {
  const snapshot = z.object({
    ddl: z.string(),
    relations: z
      .array(
        z.object({
          from: z.string(),
          to: z.string(),
          cardinality: z.object({ from: z.string(), to: z.string() }).optional(),
        }),
      )
      .optional(),
  });
  return z.object({
    dialect: z.enum(['mysql', 'postgres']),
    proposed: snapshot,
    baseline: snapshot.optional(),
    renames: z
      .array(
        z.object({ kind: z.enum(['table', 'column', 'index']), from: z.string(), to: z.string() }),
      )
      .optional(),
  });
})();

// eslint-disable-next-line react-refresh/only-export-components -- The build separates component actions before React compilation.
export const parseSchemaDdl = /* @__PURE__ */ serverAction({
  kind: 'query',
  input: reviewInput,
  handler: (_ctx, input): ParseResult => {
    const parsers = loadDdlParsers(input.dialect);
    try {
      return { ok: true, ...convertDdl(input, parsers) };
    } catch (error) {
      if (error instanceof DdlParseError) return { ok: false, error: error.localized };
      throw error;
    }
  },
});

export function SchemaReview<TRef = JsonValue>({
  dialect,
  proposed,
  baseline,
  renames,
  className,
  annotationTarget,
  ref,
}: SchemaReviewProps<TRef>) {
  const { language, t } = useReviewLanguage();
  // Column details stay in the browser. Updating them does not require parsing the DDL.
  const { ddl, relations } = proposed;
  const baselineDdl = baseline?.ddl;
  const baselineRelations = baseline?.relations;
  const source = useMemo(
    () => ({
      dialect,
      proposed: { ddl, relations },
      baseline:
        baselineDdl === undefined ? undefined : { ddl: baselineDdl, relations: baselineRelations },
      renames,
    }),
    [dialect, ddl, relations, baselineDdl, baselineRelations, renames],
  );
  const [result, setResult] = useState<{
    source: typeof source;
    value: ParseResult;
  }>();

  useEffect(() => {
    let active = true;
    void parseSchemaDdl(source).then(
      (value) => {
        if (active) setResult({ source, value });
      },
      (error: unknown) => {
        if (active) {
          setResult({
            source,
            value: { ok: false, error: String(error) },
          });
        }
      },
    );
    return () => {
      active = false;
    };
  }, [source]);

  const current = result?.source === source ? result.value : undefined;
  const error = current && !current.ok ? current.error : undefined;
  return (
    <div data-slot="schema-review" className={cn('flex min-w-0 flex-col', className)}>
      {current ? (
        <SchemaReviewWorkspace
          input={current.ok ? current.graph : emptyGraph}
          source={{ dialect, proposed, baseline }}
          notices={current.ok ? current.notices.map((notice) => notice[language]) : []}
          error={typeof error === 'string' ? error : error?.[language]}
          annotationTarget={annotationTarget}
          reviewRef={ref}
        />
      ) : (
        <Spinner className="m-4" aria-label={t('正在读取 DDL')} />
      )}
    </div>
  );
}
