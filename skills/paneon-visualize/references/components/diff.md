# DiffView

## Use when

Compare two versions of a text, without needing a repository.

## Import

```ts
import {
  DiffView,
  type DiffViewProps,
  type DiffViewHandle,
  type DiffViewMode,
  type DiffLocation,
} from '@qoggy/paneon/ui';
```

## Props

```ts
// Pass oldText / newText, or a model from createDiffModel (imported from '@qoggy/paneon/sdk', not ui).
interface DiffViewProps<TRef> {
  oldText?: string;
  newText?: string;
  model?: DiffModel; // takes precedence over oldText / newText
  oldPath?: string;
  newPath?: string;
  oldRevision?: string;
  newRevision?: string;
  defaultWrap?: boolean; // default true, users can toggle word wrapping
  defaultMode?: DiffViewMode; // default 'auto'; read when the view mounts
  onModeChange?: (mode: DiffViewMode) => void; // user selects a different layout menu option
  defaultExpanded?: boolean; // default true: full file; false starts with changed hunks only
  onCollapse?: () => void; // when set, the toolbar shows a collapse button that calls it
  layout?: 'document' | 'bounded'; // default 'document' (natural flow); 'bounded' scrolls inside its container
  annotationTargets?: { old?: TRef; new?: TRef }; // an omitted side cannot be annotated; see authoring.md#markdown-codeblock-and-diffview
  ref?: Ref<DiffViewHandle>;
}

type DiffViewMode = 'auto' | 'unified' | 'side-by-side';

interface DiffViewHandle {
  reveal(location: DiffLocation): Promise<void>; // expands the needed context, then scrolls to and highlights the location
  getRanges(location: DiffLocation): Range[]; // DOM ranges for a 'text' location; [] for other kinds
}

type DiffLocation =
  | { kind: 'text'; side: 'old' | 'new'; start: number; end: number; quote: string } // offsets in the full old or new text
  | { kind: 'hunk'; index: number } // zero-based
  | { kind: 'file' };
```

Providing any path or revision displays the source headers. In Paneon 0.11.1 and later, each nonempty side has a button in its header that copies the full text of that version, including hidden unchanged lines.

Word wrapping is on by default in `DiffView`, Diff Review and Git Review. Set `defaultWrap={false}` to start with horizontal scrolling. As with CodeBlock, `defaultWrap` is read only on mount. Later prop or source changes preserve the user's choice. The toolbar toggles wrapping for both sides together, including unified and single-sided views. Wrapped lines retain their original logical line numbers and annotation coordinates. Horizontal scrolling moves only the source content and keeps the toolbar in place.

In Auto, a contiguous edit containing both removed and added lines opens side by side. If every edit only adds or only removes lines, the view opens unified, even when the file has both kinds in separate edits. Identical texts open side by side. Whole-file additions and deletions display at full width.

The toolbar button shows the current layout. The menu separately marks the selected option, including Auto. Diff Review and Git Review keep a manual choice across file switches within the panel session. A custom page can do the same by storing `onModeChange` and passing that choice as `defaultMode` when mounting another DiffView.
