import {
  Children,
  isValidElement,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from 'react';
import { CodeBlockFrame } from './code-block-frame';
import { CodeBlockContent } from './code-block-primitives';
import { CodeSource } from './code-source';
import { markdownCodeText } from './code-highlighting';
import { MarkdownCode } from './markdown-code';
import { MarkdownCodeRevealContext } from './markdown-code-reveal';
import { useCodeFolding } from './use-code-folding';
import { useCodeReveal } from './use-code-reveal';

function defaultCode(children: ReactNode): { offsets?: (number | null)[] } | undefined {
  // The default code node contains text directly or in one document-mapping leaf.
  const nodes = Children.toArray(children);
  if (nodes.every((node) => !isValidElement(node))) return {};
  const [node] = nodes;
  if (
    nodes.length === 1 &&
    isValidElement<{
      children?: ReactNode;
      'data-source-leaf'?: string;
      'data-source-offsets'?: string;
    }>(node) &&
    node.type === 'span' &&
    node.props['data-source-leaf'] !== undefined &&
    node.props['data-source-offsets'] !== undefined &&
    Children.toArray(node.props.children).every((child) => !isValidElement(child))
  )
    return { offsets: JSON.parse(node.props['data-source-offsets']) as (number | null)[] };
}

export function MarkdownCodeBlock({
  children,
  language,
  ...props
}: Omit<ComponentProps<'pre'>, 'children'> & {
  children: ReactElement<ComponentProps<'code'> & { children?: ReactNode }>;
  language?: string;
}) {
  const { children: content, ...codeProps } = children.props;
  const code = useMemo(() => markdownCodeText(content), [content]);
  const source = useMemo(() => defaultCode(content), [content]);
  const folding = useCodeFolding(source ? code : '', language, true);
  const { model, folded, toggle, actions } = folding;
  const scope = useContext(MarkdownCodeRevealContext);
  const { reveal, rendered } = useCodeReveal(folding, source?.offsets);
  const hasFolds = Boolean(actions);
  useLayoutEffect(() => {
    if (!scope || !hasFolds || !source?.offsets) return;
    scope.add(reveal);
    return () => {
      scope.delete(reveal);
    };
  }, [scope, hasFolds, source, reveal]);
  // The Markdown document's observer rebinds the source leaves after the DOM commit.
  const ready = useCallback(() => queueMicrotask(rendered), [rendered]);
  return (
    <CodeBlockFrame
      code={code}
      language={language}
      data-slot="markdown-code-block"
      foldActions={actions}
    >
      {(wrap) =>
        source ? (
          <CodeSource
            model={model}
            folded={folded}
            toggle={toggle}
            language={language}
            lineNumbers={false}
            wrap={wrap}
            preProps={props}
            codeProps={codeProps}
            sourceOffsets={source.offsets}
            onReady={scope && hasFolds ? ready : undefined}
          />
        ) : (
          <CodeBlockContent {...props} wrap={wrap} codeProps={codeProps}>
            <MarkdownCode language={language}>{content}</MarkdownCode>
          </CodeBlockContent>
        )
      }
    </CodeBlockFrame>
  );
}
