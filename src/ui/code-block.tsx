import { useMemo, type ComponentProps } from 'react';
import { annotationKey, type JsonValue } from '../sdk/annotation.js';
import { useAnnotationContext } from './annotation-context';
import { CodeBlockFrame } from './code-block-frame';
import { CodeSource } from './code-source';
import { useCodeFolding } from './use-code-folding';
import { useCodeSourceRegistration } from './use-code-source-registration';

export type CodeBlockProps<TRef = JsonValue> = {
  /** Original source used for copying and annotation coordinates. */
  code: string;
  /** Bundled highlighting language; omitted or unknown languages render as plain text. */
  language?: string;
  /** Defaults to true (language title); a string sets the title, false uses floating actions. */
  header?: boolean | string;
  /** Show logical line numbers starting at 1. Defaults to false. */
  lineNumbers?: boolean;
  /** Initial word wrapping; users can toggle it. Defaults to true. */
  defaultWrap?: boolean;
  /** One inclusive logical line range, starting at 1; independent of line numbers. */
  highlightedLines?: { start: number; end: number };
  /** Opt into the page annotation session; delivered unchanged as target.ref. */
  annotationTarget?: TRef;
  /** Class name for the entire root container. */
  className?: string;
};

export function CodeBlock<TRef = JsonValue>({
  code,
  language,
  header,
  lineNumbers = false,
  defaultWrap = true,
  highlightedLines,
  annotationTarget,
  className,
}: CodeBlockProps<TRef>) {
  const { model, folded, toggle, setFolded, actions } = useCodeFolding(code, language);
  const sourceProps = { language, lineNumbers, highlightedLines, model, folded, toggle };
  return (
    <CodeBlockFrame
      code={code}
      language={language}
      header={header}
      defaultWrap={defaultWrap}
      className={className}
      foldActions={actions}
    >
      {(wrap) =>
        annotationTarget === undefined ? (
          <CodeSource {...sourceProps} wrap={wrap} />
        ) : (
          <AnnotatedCodeSource
            {...sourceProps}
            wrap={wrap}
            code={code}
            target={annotationTarget}
            setFolded={setFolded}
          />
        )
      }
    </CodeBlockFrame>
  );
}

function AnnotatedCodeSource<TRef>({
  code,
  target,
  setFolded,
  ...props
}: ComponentProps<typeof CodeSource> & {
  code: string;
  target: TRef;
  setFolded: (next: Set<number>) => void;
}) {
  const { store } = useAnnotationContext<TRef>();
  const key = annotationKey(target);
  const reference = useMemo(() => ({ ref: JSON.parse(key) as TRef }), [key]);
  const ready = useCodeSourceRegistration(store, reference, code, { ...props, setFolded });
  return <CodeSource {...props} onReady={ready} />;
}
