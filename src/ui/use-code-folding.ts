import { useCallback, useMemo, useState } from 'react';
import { codeBlockSource } from './code-block-source';

export function useCodeFolding(code: string, language?: string, preserveLineEndings = false) {
  const lang = language?.toLowerCase();
  const json = lang === 'json' || lang === 'jsonc';
  const model = useMemo(
    () => codeBlockSource(code, json, preserveLineEndings),
    [code, json, preserveLineEndings],
  );
  const [view, setView] = useState(() => ({ model, folded: new Set<number>() }));
  if (view.model !== model) setView({ model, folded: new Set() });
  const { folded } = view;
  const setFolded = useCallback((next: Set<number>) => setView({ model, folded: next }), [model]);
  const toggle = useCallback(
    (start: number) => {
      setView((current) => {
        const next = new Set(current.folded);
        if (next.has(start)) next.delete(start);
        else next.add(start);
        return { model, folded: next };
      });
    },
    [model],
  );
  const atBulkFold =
    folded.size === model.bulkFolded.size &&
    [...folded].every((start) => model.bulkFolded.has(start));

  return {
    model,
    folded,
    setFolded,
    toggle,
    actions: model.sections.length
      ? {
          canExpand: folded.size > 0,
          canCollapse: model.bulkFolded.size > 0 && !atBulkFold,
          expand: () => setFolded(new Set()),
          collapse: () => setFolded(model.bulkFolded),
        }
      : undefined,
  };
}
