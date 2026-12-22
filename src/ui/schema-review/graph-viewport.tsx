import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ExpandIcon,
  LocateFixedIcon,
  MaximizeIcon,
  MinusIcon,
  PlusIcon,
  XIcon,
} from 'lucide-react';
import type { ElkNode } from 'elkjs/lib/elk-api';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../dialog';
import { ViewerIconButton } from '../image-viewer';
import { TooltipProvider } from '../tooltip';
import { useUI } from '../use-ui';
import { useReviewLanguage } from './review-language';

type Point = { x: number; y: number };

const MAX_ZOOM = 1.5;
const ZOOM_STEP = 1.3;

type GraphViewportProps = {
  width: number;
  height: number;
  large: boolean;
  label: string;
  selectedNode?: ElkNode;
  style: CSSProperties;
  onPointerLeave: () => void;
  children: ReactNode;
};

export function GraphViewport(props: GraphViewportProps) {
  const { t } = useUI();
  const [open, setOpen] = useState(false);
  return (
    <TooltipProvider>
      <Dialog open={open} onOpenChange={setOpen}>
        <GraphDrawing
          {...props}
          action={
            <DialogTrigger
              render={
                <ViewerIconButton label={t('Expand diagram')}>
                  <ExpandIcon />
                </ViewerIconButton>
              }
            />
          }
        />
        <DialogContent
          data-slot="schema-review-graph-viewer"
          showCloseButton={false}
          className="schema-review-workspace schema-review-graph-viewer flex h-[calc(100dvh-4rem)] w-[calc(100vw-4rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
          onKeyDownCapture={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              setOpen(false);
            }
          }}
        >
          <DialogTitle className="sr-only">{props.label}</DialogTitle>
          <DialogDescription className="sr-only">
            {t('Drag to pan. Press Escape to close.')}
          </DialogDescription>
          <GraphDrawing
            {...props}
            expanded
            action={
              <DialogClose
                render={
                  <ViewerIconButton label={t('Close diagram')}>
                    <XIcon />
                  </ViewerIconButton>
                }
              />
            }
          />
          <div className="flex shrink-0 items-center justify-between gap-3 border-t px-3 py-2 text-xs text-muted-foreground">
            <span>{t('Drag to pan')}</span>
            <span>{t('Esc to close')}</span>
          </div>
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  );
}

function GraphDrawing({
  width,
  height,
  large,
  label,
  selectedNode,
  style,
  onPointerLeave,
  children,
  expanded = false,
  action,
}: GraphViewportProps & { expanded?: boolean; action: ReactNode }) {
  const { t } = useReviewLanguage();
  const viewport = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const anchor = useRef<Point | undefined>(undefined);
  const drag = useRef<{ pointerId: number; position: Point; scroll: Point } | undefined>(undefined);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [requestedZoom, setRequestedZoom] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const bounded = expanded || large || height > 680;

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      if (!width || !height) return;
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit = Math.min(
    1,
    size.width && width ? size.width / width : 1,
    bounded && size.height && height ? size.height / height : 1,
  );
  const zoom = Math.max(fit, requestedZoom ?? fit);
  const scrollable = width * zoom > size.width + 1 || height * zoom > size.height + 1;

  function centerOn(point: Point) {
    const element = viewport.current;
    const drawingElement = stage.current;
    if (!element || !drawingElement) return;
    const bounds = element.getBoundingClientRect();
    const drawing = drawingElement.getBoundingClientRect();
    element.scrollTo({
      left: element.scrollLeft + drawing.left - bounds.left + point.x * zoom - size.width / 2,
      top: element.scrollTop + drawing.top - bounds.top + point.y * zoom - size.height / 2,
    });
  }

  function zoomTo(next: number, point?: Point) {
    const element = viewport.current;
    const drawingElement = stage.current;
    if (!element || !drawingElement) return;
    const bounds = element.getBoundingClientRect();
    const drawing = drawingElement.getBoundingClientRect();
    const center = point ?? {
      x: (bounds.left + size.width / 2 - drawing.left) / zoom,
      y: (bounds.top + size.height / 2 - drawing.top) / zoom,
    };
    if (next === zoom) {
      centerOn(center);
      return;
    }
    anchor.current = center;
    setRequestedZoom(next <= fit ? undefined : next);
  }

  useLayoutEffect(() => {
    if (anchor.current) {
      centerOn(anchor.current);
      anchor.current = undefined;
    }
  });

  function stopDragging(pointerId: number) {
    if (drag.current?.pointerId !== pointerId) return;
    drag.current = undefined;
    setDragging(false);
  }

  return (
    <div className="schema-review-graph-frame">
      <div className="schema-review-graph-navigation" role="group" aria-label={t('关系图缩放')}>
        <div className="schema-review-zoom-controls">
          <ViewerIconButton
            label={t('缩小')}
            disabled={zoom <= fit + 0.001}
            onClick={() => zoomTo(Math.max(fit, zoom / ZOOM_STEP))}
          >
            <MinusIcon />
          </ViewerIconButton>
          <span aria-live="polite">{Math.round(zoom * 100)}%</span>
          <ViewerIconButton
            label={t('放大')}
            disabled={zoom >= MAX_ZOOM}
            onClick={() => zoomTo(Math.min(MAX_ZOOM, zoom * ZOOM_STEP))}
          >
            <PlusIcon />
          </ViewerIconButton>
          <ViewerIconButton
            label={t('适应画布')}
            aria-pressed={requestedZoom === undefined}
            className="aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => {
              anchor.current = undefined;
              setRequestedZoom(undefined);
              viewport.current?.scrollTo(0, 0);
            }}
          >
            <MaximizeIcon />
          </ViewerIconButton>
        </div>
        <span className="mx-1 h-4 shrink-0 border-l" aria-hidden="true" />
        <ViewerIconButton
          label={t('定位当前表')}
          disabled={!selectedNode}
          onClick={() => {
            if (!selectedNode) return;
            zoomTo(Math.max(1, zoom), {
              x: (selectedNode.x ?? 0) + (selectedNode.width ?? 0) / 2,
              y: (selectedNode.y ?? 0) + (selectedNode.height ?? 0) / 2,
            });
          }}
        >
          <LocateFixedIcon />
        </ViewerIconButton>
        {action}
      </div>
      <div
        className="schema-review-graph-scroll"
        ref={viewport}
        role="region"
        aria-label={label}
        tabIndex={scrollable ? 0 : undefined}
        data-bounded={bounded || undefined}
        data-scrollable={scrollable || undefined}
        data-dragging={dragging || undefined}
        onPointerLeave={onPointerLeave}
        onPointerDown={(event) => {
          const element = event.currentTarget;
          if (
            !scrollable ||
            event.button !== 0 ||
            (event.target as Element).closest('button, [role="button"]')
          )
            return;
          drag.current = {
            pointerId: event.pointerId,
            position: { x: event.clientX, y: event.clientY },
            scroll: { x: element.scrollLeft, y: element.scrollTop },
          };
          element.setPointerCapture(event.pointerId);
          setDragging(true);
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (current?.pointerId !== event.pointerId) return;
          event.currentTarget.scrollTo(
            current.scroll.x + current.position.x - event.clientX,
            current.scroll.y + current.position.y - event.clientY,
          );
        }}
        onPointerUp={(event) => stopDragging(event.pointerId)}
        onLostPointerCapture={(event) => stopDragging(event.pointerId)}
      >
        <div className="schema-review-graph-positioner">
          <div
            className="schema-review-graph-stage"
            ref={stage}
            style={{ ...style, width, height, zoom }}
          >
            {children}
          </div>
        </div>
      </div>
    </div>
  );
}
