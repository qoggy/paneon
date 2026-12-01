import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@qoggy/paneon/ui';
import type { ResizablePanelGroupHandle } from '@qoggy/paneon/ui';
import { useLocale } from '../../shared/i18n';

type Layout = Record<string, number>;
export type HistoryLayout = {
  columns?: { branches: number; files: number };
  rows?: Layout;
  fileDetails?: Layout;
};
type Props = {
  branches: ReactNode;
  commits: ReactNode;
  files: ReactNode;
  details: ReactNode;
  diff: ReactNode;
  showDiff: boolean;
  layoutRef: RefObject<HistoryLayout>;
};
const paneClass = 'flex h-full min-h-0 min-w-0 flex-col [&>*]:flex-1';
const columnHandleClass = 'z-10 after:w-3 focus-visible:ring-2';
const diffMinHeightRem = 15;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function HistoryColumns({ branches, commits, files, details, diff, showDiff, layoutRef }: Props) {
  const { t } = useLocale();
  const root = useRef<HTMLDivElement>(null);
  const group = useRef<ResizablePanelGroupHandle>(null);
  const overview = useRef<HTMLDivElement>(null);
  const overviewGroup = useRef<ResizablePanelGroupHandle>(null);
  const gesture = useRef<{ handle: HTMLDivElement; pointerId: number } | null>(null);
  const [columns, setColumns] = useState(layoutRef.current.columns);
  const [{ width, rem }, setSize] = useState({ width: 0, rem: 16 });
  const finish = () => {
    gesture.current = null;
  };
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    let previousWidth = 0;
    const measure = () => {
      const width = element.clientWidth;
      if (width === previousWidth) return;
      const current = gesture.current;
      if (current) {
        current.handle.dispatchEvent(
          new PointerEvent('pointercancel', { pointerId: current.pointerId, bubbles: true }),
        );
      }
      previousWidth = width;
      setSize({
        width,
        rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('blur', finish);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener('blur', finish);
    };
  }, []);

  const available = Math.max(0, width - 2);
  const wide = matchMedia('(min-width: 80rem)').matches;
  const minBranches = 9 * rem;
  const minCommits = 16 * rem;
  const minFiles = 12 * rem;
  const defaultLeft = wide ? Math.min(27 * rem, available * 0.22) : 14 * rem;
  const left = clamp(
    columns ? (columns.branches / 100) * available : defaultLeft,
    minBranches,
    Math.max(minBranches, available - minCommits - minFiles),
  );
  const defaultRight = wide ? Math.max(14 * rem, ((available - left) * 0.35) / 1.35) : 14 * rem;
  const right = clamp(
    columns ? (columns.files / 100) * available : defaultRight,
    minFiles,
    Math.max(minFiles, available - minCommits - left),
  );
  const mainWidth = available + 1 - right;

  useLayoutEffect(() => {
    const element = overview.current;
    if (!element || available <= 0 || mainWidth <= 1) return;
    group.current?.setLayout({
      main: (mainWidth / (available + 1)) * 100,
      files: (right / (available + 1)) * 100,
    });
    const restoreBranches = () => {
      // The outer group commits its new width before the nested group can restore its split.
      if (Math.abs(element.clientWidth - mainWidth) > 1) return;
      const branches = (left / (element.clientWidth - 1)) * 100;
      overviewGroup.current?.setLayout({ branches, commits: 100 - branches });
      observer.disconnect();
    };
    const observer = new ResizeObserver(restoreBranches);
    observer.observe(element);
    restoreBranches();
    return () => observer.disconnect();
  }, [available, left, mainWidth, right]);

  const saveColumns = (branches: number, files: number) => {
    if (available <= 0) return;
    const next = {
      branches: (branches / available) * 100,
      files: (files / available) * 100,
    };
    layoutRef.current.columns = next;
    setColumns(next);
  };

  const resizeByKey = (event: KeyboardEvent, side: 'branches' | 'files') => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const isBranch = side === 'branches';
    const min = isBranch ? minBranches : minFiles;
    const max = Math.max(min, available - minCommits - (isBranch ? right : left));
    const delta = (event.key === 'ArrowRight' ? 16 : -16) * (isBranch ? 1 : -1);
    const home = isBranch ? min : max;
    const end = isBranch ? max : min;
    const current = isBranch ? left : right;
    const requested = event.key === 'Home' ? home : event.key === 'End' ? end : current + delta;
    const size = clamp(requested, min, max);
    saveColumns(isBranch ? size : left, isBranch ? right : size);
  };

  const handle = (side: 'branches' | 'files') => (
    <ResizableHandle
      aria-label={side === 'branches' ? t('调整分支栏宽度') : t('调整文件区宽度')}
      className={columnHandleClass}
      disableDoubleClick
      onPointerDownCapture={(event) => {
        if (event.button !== 0) return;
        gesture.current = { handle: event.currentTarget, pointerId: event.pointerId };
      }}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onKeyDownCapture={(event) => resizeByKey(event, side)}
    />
  );
  return (
    <ResizablePanelGroup
      elementRef={root}
      groupRef={group}
      orientation="horizontal"
      className="min-h-0 min-w-0 gap-0"
      data-history-workspace=""
      resizeTargetMinimumSize={{ fine: 12, coarse: 24 }}
      onLayoutChanged={(layout, meta) => {
        if (meta.isUserInteraction) saveColumns(left, (layout.files / 100) * (available + 1));
      }}
    >
      <ResizablePanel id="main" minSize={Math.floor(left) + minCommits + 1} className={paneClass}>
        <HistoryMain showDiff={showDiff} diff={diff} layoutRef={layoutRef}>
          <ResizablePanelGroup
            elementRef={overview}
            groupRef={overviewGroup}
            orientation="horizontal"
            className="min-h-0 min-w-0 gap-0"
            data-history-overview=""
            resizeTargetMinimumSize={{ fine: 12, coarse: 24 }}
            onLayoutChanged={(layout, meta) => {
              if (meta.isUserInteraction && overview.current) {
                const width = (layout.branches / 100) * (overview.current.clientWidth - 1);
                saveColumns(width, right);
              }
            }}
          >
            <ResizablePanel
              id="branches"
              minSize={minBranches}
              groupResizeBehavior="preserve-pixel-size"
              className={paneClass}
            >
              {branches}
            </ResizablePanel>
            {handle('branches')}
            <ResizablePanel id="commits" minSize={minCommits} className={paneClass}>
              {commits}
            </ResizablePanel>
          </ResizablePanelGroup>
        </HistoryMain>
      </ResizablePanel>
      {handle('files')}
      <ResizablePanel id="files" minSize={minFiles} className={paneClass}>
        <HistoryFiles files={files} details={details} layoutRef={layoutRef} />
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function HistoryFiles({
  files,
  details,
  layoutRef,
}: Pick<Props, 'files' | 'details' | 'layoutRef'>) {
  const { t } = useLocale();
  return (
    <ResizablePanelGroup
      orientation="vertical"
      data-history-files=""
      className="min-h-0 min-w-0 gap-0"
      defaultLayout={layoutRef.current.fileDetails}
      resizeTargetMinimumSize={{ fine: 12, coarse: 24 }}
      onLayoutChanged={(_layout, meta) => {
        if (meta.isUserInteraction) layoutRef.current.fileDetails = meta.requestedLayout;
      }}
    >
      <ResizablePanel id="file-list" defaultSize="50%" minSize={0} className={paneClass}>
        {files}
      </ResizablePanel>
      <ResizableHandle
        aria-label={t('调整文件列表与提交说明高度')}
        className="z-10 after:h-3 focus-visible:ring-2"
      />
      <ResizablePanel id="commit-details" minSize={0} className={paneClass}>
        {details}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

function HistoryMain({
  children,
  diff,
  showDiff,
  layoutRef,
}: Pick<Props, 'diff' | 'showDiff' | 'layoutRef'> & { children: ReactNode }) {
  const { t } = useLocale();
  const group = useRef<ResizablePanelGroupHandle>(null);
  useLayoutEffect(() => {
    if (showDiff && group.current) {
      group.current.setLayout(
        layoutRef.current.rows ?? { overview: (0.8 / 2.8) * 100, diff: (2 / 2.8) * 100 },
      );
    }
  }, [showDiff, layoutRef]);
  return (
    <ResizablePanelGroup
      groupRef={group}
      orientation="vertical"
      className="min-h-0 min-w-0 gap-0"
      data-history-split=""
      disabled={!showDiff}
      resizeTargetMinimumSize={{ fine: 12, coarse: 24 }}
      onLayoutChanged={(_value, meta) => {
        if (showDiff && meta.isUserInteraction) layoutRef.current.rows = meta.requestedLayout;
      }}
    >
      <ResizablePanel
        id="overview"
        minSize={0}
        defaultSize={`${(0.8 / 2.8) * 100}%`}
        className={paneClass}
      >
        {children}
      </ResizablePanel>
      <ResizableHandle
        aria-label={t('调整提交历史与文件差异高度')}
        className={showDiff ? 'z-10 after:h-3 focus-visible:ring-2' : 'hidden'}
        disabled={!showDiff}
        disableDoubleClick
        onKeyDownCapture={(event) => {
          if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key) || !group.current)
            return;
          event.preventDefault();
          const element = event.currentTarget.parentElement;
          if (!element) return;
          const available = element.clientHeight - 1;
          const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
          const maxOverviewHeight = Math.max(0, available - diffMinHeightRem * rem);
          const current = (group.current.getLayout().overview / 100) * available;
          const requested =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? maxOverviewHeight
                : current + (event.key === 'ArrowUp' ? -16 : 16);
          const value = (clamp(requested, 0, maxOverviewHeight) / available) * 100;
          layoutRef.current.rows = group.current.setLayout({ overview: value, diff: 100 - value });
        }}
      />
      <ResizablePanel
        id="diff"
        minSize={showDiff ? `${diffMinHeightRem}rem` : 0}
        maxSize={showDiff ? undefined : 0}
        className={paneClass}
      >
        {diff}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}

export function HistoryWorkspace(props: Props) {
  const { branches, commits, files, details, diff } = props;
  const [desktop, setDesktop] = useState(() => matchMedia('(min-width: 48rem)').matches);
  useEffect(() => {
    const media = matchMedia('(min-width: 48rem)');
    const update = () => setDesktop(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  if (desktop) return <HistoryColumns {...props} />;
  return (
    <div className="grid min-h-0 gap-3">
      <div data-history-workspace="" className="grid min-h-0 gap-3">
        {branches}
        {commits}
        <div data-history-files="" className="flex min-h-0 min-w-0 flex-col gap-1">
          {files}
          {details}
        </div>
      </div>
      {diff}
    </div>
  );
}
