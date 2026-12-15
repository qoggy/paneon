import { useEffect, useMemo, useState } from 'react';
import type { JsonValue } from '../../sdk/annotation.js';
import { Spinner } from '../spinner';
import { cn } from '../utils';
import type { GraphInput } from './graph-model';
import { useReviewLanguage } from './review-language';
import type { LocalizedText } from './review-language';
import type { SchemaReviewProps } from './types';
import { SchemaReviewWorkspace } from './workspace';

const emptyGraph: GraphInput = { proposed: { tables: [], relations: [] } };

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
  const source = useMemo(
    () => ({ dialect, proposed, baseline, renames }),
    [dialect, proposed, baseline, renames],
  );
  const [result, setResult] = useState<{
    source: typeof source;
    graph: GraphInput;
    notices: LocalizedText[];
    error?: string | LocalizedText;
  }>();

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { convertDdl } = await import('./ddl-converter');
        if (active) setResult({ source, ...convertDdl(source) });
      } catch (error) {
        if (active) {
          setResult({
            source,
            graph: emptyGraph,
            notices: [],
            error:
              error instanceof Error && 'localized' in error
                ? (error.localized as LocalizedText)
                : String(error),
          });
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [source]);

  const current = result?.source === source ? result : undefined;
  return (
    <div data-slot="schema-review" className={cn('flex min-w-0 flex-col', className)}>
      {current ? (
        <SchemaReviewWorkspace
          input={current.graph}
          source={source}
          notices={current.notices.map((notice) => notice[language])}
          error={typeof current.error === 'string' ? current.error : current.error?.[language]}
          annotationTarget={annotationTarget}
          reviewRef={ref}
        />
      ) : (
        <Spinner className="m-4" aria-label={t('正在读取 DDL')} />
      )}
    </div>
  );
}
