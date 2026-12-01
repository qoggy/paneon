# CodeBlock

## Use when

Show a read-only code snippet with syntax highlighting, optional line numbers and a highlighted line range.

## Import

```ts
import { CodeBlock, type CodeBlockProps } from '@qoggy/paneon/ui';
```

## Props

```ts
interface CodeBlockProps<TRef> {
  code: string; // the only required prop
  // Selects bundled highlighting. Omitted or unknown languages render as plain text.
  // 'json' and 'jsonc' enable folding for multiline objects and arrays.
  language?: string;
  header?: boolean | string; // default true: title bar with the language; a string sets a custom title; false hides the title bar
  lineNumbers?: boolean; // default false; use it when line references help the explanation
  defaultWrap?: boolean; // default true; false starts with horizontal scrolling; the human can toggle it
  highlightedLines?: { start: number; end: number }; // 1-based, both endpoints included
  annotationTarget?: TRef; // opt into page annotations; see authoring.md#markdown-codeblock-and-diffview
  className?: string; // root container
}
```
