import { useLayoutEffect, useMemo, useRef, type ComponentProps, type CSSProperties } from 'react';
import type { ThemedTokenWithVariants } from 'shiki';
import { JsonFoldMarker } from './code-block-fold-controls';
import { CodeBlockContent, CodeBlockLine } from './code-block-primitives';
import { visibleCodeRows, type CodeSourcePart } from './code-block-source';
import { codeTokenStyle, useCodeHighlighting } from './code-highlighting';
import type { useCodeFolding } from './use-code-folding';

type CodeSourceProps = Pick<ReturnType<typeof useCodeFolding>, 'model' | 'folded' | 'toggle'> & {
  language?: string;
  highlightedLines?: { start: number; end: number };
  lineNumbers: boolean;
  wrap: boolean;
  preProps?: ComponentProps<'pre'>;
  codeProps?: ComponentProps<'code'>;
  sourceOffsets?: readonly (number | null)[];
  onReady?: (element: HTMLElement) => void;
  waitForHighlighting?: boolean;
};

function renderTokens(tokens: ThemedTokenWithVariants[], from: number, to: number) {
  // Multiple fold markers can split a single tokenized line into many source parts.
  let first = 0;
  let last = tokens.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    const token = tokens[middle];
    if (token.offset + token.content.length <= from) first = middle + 1;
    else last = middle;
  }

  const parts = [];
  for (let index = first; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.offset >= to) break;
    const start = Math.max(from - token.offset, 0);
    const end = Math.min(to - token.offset, token.content.length);
    if (start < end)
      parts.push(
        <span key={token.offset} data-shiki-token="" style={codeTokenStyle(token)}>
          {token.content.slice(start, end)}
        </span>,
      );
  }
  return parts;
}

function SourcePart({
  model,
  part,
  tokens,
  sourceOffsets,
}: {
  model: CodeSourceProps['model'];
  part: CodeSourcePart;
  tokens: ThemedTokenWithVariants[] | undefined;
  sourceOffsets?: CodeSourceProps['sourceOffsets'];
}) {
  const { from, to, line } = part;
  const end = model.lines[line].end;
  return (
    <span
      data-code-source-offset={from}
      data-source-leaf={sourceOffsets ? '' : undefined}
      data-source-offsets={
        sourceOffsets ? JSON.stringify(sourceOffsets.slice(from, to + 1)) : undefined
      }
    >
      {tokens ? renderTokens(tokens, from, to) : model.display.slice(from, Math.min(end, to))}
      {model.display.slice(end, to)}
    </span>
  );
}

export function CodeSource({
  language,
  lineNumbers,
  highlightedLines,
  wrap,
  model,
  folded,
  toggle,
  preProps,
  codeProps,
  sourceOffsets,
  onReady,
  waitForHighlighting,
}: CodeSourceProps) {
  // Shiki handles CRLF directly. Map lone CR to LF without moving any token offsets.
  const highlightSource = useMemo(() => model.display.replace(/\r(?!\n)/g, '\n'), [model.display]);
  const { language: lang, tokens } = useCodeHighlighting(highlightSource, language);
  const rows = useMemo(() => visibleCodeRows(model, folded), [model, folded]);
  const hasFolds = model.sections.length > 0;
  const source = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (source.current && (!waitForHighlighting || lang === 'text' || tokens))
      onReady?.(source.current);
  }, [rows, lang, tokens, lineNumbers, onReady, waitForHighlighting]);
  return (
    <CodeBlockContent
      {...preProps}
      data-language={lang}
      data-json-folds={hasFolds || undefined}
      lineNumbers={lineNumbers}
      wrap={wrap}
      codeProps={{ ...codeProps, ref: source }}
      style={{
        ...preProps?.style,
        ...(hasFolds &&
          ({ '--code-line-digits': `${String(model.lines.length).length}ch` } as CSSProperties)),
      }}
    >
      {rows.map(({ line, parts }) => {
        const number = line + 1;
        const highlighted =
          highlightedLines && number >= highlightedLines.start && number <= highlightedLines.end;
        const gutter = parts.find((part) => 'start' in part);
        return (
          <CodeBlockLine
            key={line}
            data-code-line={number}
            data-line-highlighted={highlighted ? '' : undefined}
            variant={highlighted ? 'highlighted' : 'default'}
          >
            {parts.map((part) =>
              'start' in part ? (
                <JsonFoldMarker
                  key={`fold-${part.start}`}
                  section={part}
                  folded={folded.has(part.start)}
                  gutter={part === gutter}
                  toggle={() => toggle(part.start)}
                />
              ) : (
                <SourcePart
                  key={part.from}
                  model={model}
                  part={part}
                  tokens={tokens?.[part.line]}
                  sourceOffsets={sourceOffsets}
                />
              ),
            )}
          </CodeBlockLine>
        );
      })}
    </CodeBlockContent>
  );
}
