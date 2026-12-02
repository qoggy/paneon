import { useCallback, useLayoutEffect, useRef } from 'react';
import type { useCodeFolding } from './use-code-folding';

export type CodeReveal = (text: { start: number; end: number }) => void | Promise<void>;

export function useCodeReveal(
  {
    model,
    folded,
    setFolded,
  }: Pick<ReturnType<typeof useCodeFolding>, 'model' | 'folded' | 'setFolded'>,
  offsets: readonly (number | null)[] | undefined,
) {
  const pending = useRef<(() => void) | undefined>(undefined);
  const rendered = useCallback(() => {
    pending.current?.();
    pending.current = undefined;
  }, []);
  useLayoutEffect(() => rendered, [rendered]);

  const reveal = useCallback<CodeReveal>(
    (text) => {
      if (!offsets || folded.size === 0) return;
      const next = new Set(folded);
      for (const section of model.sections) {
        const start = offsets[section.start];
        const end = offsets[section.end];
        if (start != null && end != null && start < text.end && end > text.start)
          next.delete(section.start);
      }
      if (next.size === folded.size) return;
      return new Promise<void>((resolve) => {
        rendered();
        pending.current = resolve;
        setFolded(next);
      });
    },
    [folded, model, offsets, rendered, setFolded],
  );
  return { reveal, rendered };
}
