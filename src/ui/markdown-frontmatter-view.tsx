import { Fragment, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { Button } from './button';
import { MarkdownRevealContext } from './markdown-reveal';
import { useUI } from './use-ui';
import type { Frontmatter, FrontmatterText, FrontmatterValue } from './markdown-frontmatter';

const previewHeight = 160;
const collapseThreshold = 240;

function previewHeightAtLineBoundary(element: HTMLElement, top: number): number {
  const limit = top + previewHeight;
  const partialLines: DOMRect[] = [];
  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = element.ownerDocument.createRange();
  while (walker.nextNode()) {
    range.selectNodeContents(walker.currentNode);
    for (const rect of range.getClientRects()) {
      if (rect.top < limit && rect.bottom > top) partialLines.push(rect);
    }
  }
  let bottom = limit;
  // Descending order also handles overlapping line boxes in the key and value columns.
  for (const line of partialLines.sort((a, b) => b.top - a.top)) {
    if (line.top < bottom && line.bottom > bottom) bottom = line.top;
  }
  return bottom - top;
}

function Text({ text, annotated }: { text: FrontmatterText; annotated: boolean }) {
  return annotated ? (
    <span data-source-leaf="yaml" data-source-offsets={JSON.stringify(text.offsets)}>
      {text.value}
    </span>
  ) : (
    <>{text.value}</>
  );
}

function Value({ value, annotated }: { value: FrontmatterValue | null; annotated: boolean }) {
  if (!value) return null;
  return (
    <>
      {value.properties.length > 0 && (
        <div className="yaml-properties">
          {value.properties.map((text, index) => (
            <Fragment key={index}>
              {index > 0 && ' '}
              <Text text={text} annotated={annotated} />
            </Fragment>
          ))}
        </div>
      )}
      {value.kind === 'map' ? (
        <dl>
          {value.entries.map((entry, index) => (
            <div className="yaml-entry" key={index}>
              <dt>
                <Value value={entry.key} annotated={annotated} />
              </dt>
              <dd>
                <Value value={entry.value} annotated={annotated} />
              </dd>
            </div>
          ))}
        </dl>
      ) : value.kind === 'sequence' ? (
        <ul>
          {value.items.map((item, index) => (
            <li key={index}>
              <Value value={item} annotated={annotated} />
            </li>
          ))}
        </ul>
      ) : (
        <span className="yaml-value">
          <Text text={value.text} annotated={annotated} />
        </span>
      )}
    </>
  );
}

export function MarkdownFrontmatter({
  value,
  annotated,
  allowPreview,
}: {
  value: Frontmatter;
  annotated: boolean;
  allowPreview: boolean;
}) {
  const { t } = useUI();
  const id = useId();
  const frame = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const toggled = useRef(false);
  const [expanded, setExpanded] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const overflows = preview !== null;
  const reveals = useContext(MarkdownRevealContext);

  useEffect(() => {
    if (value.errors.length > 0) console.warn('Invalid YAML frontmatter:', value.errors);
  }, [value]);

  useLayoutEffect(() => {
    const element = content.current;
    if (!element || !allowPreview) {
      setPreview(null);
      return;
    }
    const measure = () => {
      const { height, top } = element.getBoundingClientRect();
      setPreview(height > collapseThreshold ? previewHeightAtLineBoundary(element, top) : null);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [allowPreview]);

  useLayoutEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    if (expanded) viewport.current?.focus({ preventScroll: true });
    else frame.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);

  useLayoutEffect(() => {
    if (!reveals || !overflows || expanded) return;
    const first = value.raw.offsets[0];
    const last = value.raw.offsets.at(-1);
    let finish: (() => void) | undefined;
    const reveal = ({ start, end }: { start: number; end: number }) => {
      if (first == null || last == null || end <= first || start >= last) return;
      return new Promise<void>((resolve) => {
        const previous = finish;
        finish = () => {
          previous?.();
          resolve();
        };
        setExpanded(true);
      });
    };
    reveals.add(reveal);
    return () => {
      reveals.delete(reveal);
      // The locator can measure the range once the expanded render commits.
      finish?.();
    };
  }, [reveals, overflows, expanded, value]);

  const collapsed = overflows && !expanded;
  return (
    <div
      ref={frame}
      data-yaml-frame=""
      role={overflows ? 'region' : undefined}
      aria-label={overflows ? t('YAML metadata') : undefined}
      className={
        overflows ? 'rounded-xl bg-card pt-3 pb-1 inset-ring-1 inset-ring-foreground/10' : undefined
      }
    >
      <div className={overflows ? 'px-3' : undefined}>
        <div
          ref={viewport}
          id={id}
          data-yaml-viewport=""
          tabIndex={overflows ? -1 : undefined}
          style={
            collapsed
              ? {
                  maxHeight: preview,
                  overflow: 'clip',
                  maskImage: 'linear-gradient(black calc(100% - 16px), transparent)',
                }
              : undefined
          }
        >
          <div
            ref={content}
            data-markdown-frontmatter=""
            data-invalid={value.errors.length > 0 ? '' : undefined}
            className="flow-root"
          >
            {value.errors.length > 0 ? (
              <pre>
                <code>
                  <Text text={value.raw} annotated={annotated} />
                </code>
              </pre>
            ) : (
              <Value value={value.value} annotated={annotated} />
            )}
          </div>
        </div>
      </div>
      {overflows && (
        <div className="flex justify-center [overflow-anchor:none]">
          <Button
            variant="ghost"
            size="xs"
            className="text-muted-foreground aria-expanded:not-hover:bg-transparent aria-expanded:not-hover:text-muted-foreground"
            aria-controls={id}
            aria-expanded={expanded}
            onClick={() => {
              toggled.current = true;
              setExpanded((showAll) => !showAll);
            }}
          >
            {expanded ? t('Collapse YAML') : t('Expand YAML')}
            <ChevronDownIcon
              aria-hidden="true"
              data-icon="inline-end"
              className="group-aria-expanded/button:rotate-180"
            />
          </Button>
        </div>
      )}
    </div>
  );
}
