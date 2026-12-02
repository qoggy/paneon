import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import type { AnnotationStore } from './annotation-store';
import type { AnnotationTextRegistration } from './annotation-types';
import { fileSourceOffsets, textSegmentsAt } from './file-annotation-source';
import type { useCodeFolding } from './use-code-folding';
import { useCodeReveal } from './use-code-reveal';

export function useCodeSourceRegistration<TRef>(
  store: AnnotationStore<TRef> | undefined,
  reference: Pick<AnnotationTextRegistration<TRef>, 'ref' | 'sourceRef'> | undefined,
  code: string,
  folding: Pick<ReturnType<typeof useCodeFolding>, 'model' | 'folded' | 'setFolded'>,
  onRegistered?: () => void,
) {
  const unregister = useRef<(() => void) | undefined>(undefined);
  const offsets = useMemo(() => (reference ? fileSourceOffsets(code) : []), [code, reference]);
  const { reveal, rendered } = useCodeReveal(folding, offsets);
  const hasFolds = folding.model.sections.length > 0;
  const ready = useCallback(
    (element: HTMLElement) => {
      unregister.current?.();
      unregister.current = undefined;
      if (store && reference) {
        unregister.current = store.registerText({
          ref: reference.ref,
          sourceRef: reference.sourceRef,
          source: code,
          segments: Array.from(
            element.querySelectorAll<HTMLElement>('[data-code-source-offset]'),
          ).flatMap((part) => textSegmentsAt(part, offsets, Number(part.dataset.codeSourceOffset))),
          locate: hasFolds ? ({ text }) => text && reveal(text) : undefined,
          locateAfterAdapter: true,
        });
        onRegistered?.();
      }
      // Wait for the newly visible source before positioning the annotation selection.
      rendered();
    },
    [store, reference, code, offsets, hasFolds, reveal, rendered, onRegistered],
  );
  useLayoutEffect(
    () => () => {
      unregister.current?.();
    },
    [],
  );
  return ready;
}
