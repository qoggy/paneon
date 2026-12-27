// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Stoplight's exports omit its declarations.
/// <reference path="./stoplight.d.ts" />
import { JsonSchemaViewer as StoplightViewer } from '@stoplight/json-schema-viewer';
import { computeTheme, defaultTheme } from '@stoplight/mosaic';
import mosaicCss from '@stoplight/mosaic/styles.css?inline';
import type { SchemaNode } from '@stoplight/json-schema-tree';
import {
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
} from 'react';
import type { JsonValue } from '../../sdk/annotation.js';
import { AnnotationText } from '../annotation';
import { Button } from '../button';
import { useUI } from '../use-ui';
import { cn } from '../utils';
import { RegisterSchemaText } from './annotation';
import {
  childLocation,
  createSchemaModel,
  isSchemaObject,
  schemaPointerToPath,
  type SchemaModel,
} from './model';
import type { JsonSchemaLocation, JsonSchemaProps } from './types';

type ViewerSchema = ComponentProps<typeof StoplightViewer>['schema'];

// Stoplight places its 32px caret before the field name. Count the viewer's
// existing 8px inset toward that space and align all siblings, even when collapsed.
const viewerSpacing = `
  .JsonSchemaViewer:has([role="button"].sl--ml-8) {
    padding-inline-start: 24px;
  }
  /* At 360px wide or narrower (344px inside the insets), leave more room for required labels. */
  @container (max-width: 344px) {
    [data-test="schema-row"] .sl-flex-1.sl-h-px.sl-mx-3 {
      margin-inline: 4px;
    }
  }
`;

type LocationTitle = { location: JsonSchemaLocation; text: string };
type SchemaView = {
  key: number;
  location: JsonSchemaLocation;
  depth: number;
  returnTo?: HTMLElement;
};

function schemaTitle(model: SchemaModel, location: JsonSchemaLocation): LocationTitle | undefined {
  const value = model.valueAt(location);
  const name = schemaPointerToPath(location.pointer).at(-1);
  if (name !== undefined) return { location, text: String(name) };
  if (isSchemaObject(value) && typeof value.title === 'string')
    return { location: childLocation(location, 'title'), text: value.title };
  if (location.documentUri)
    return {
      location,
      text: location.documentUri.split('/').at(-1) || location.documentUri,
    };
}

function SchemaHeaderText<TRef>({
  text,
  location,
  annotationTarget,
}: LocationTitle & Pick<JsonSchemaProps<TRef>, 'annotationTarget'>) {
  return (
    <span
      data-json-schema-pointer={location.pointer}
      data-json-schema-document={location.documentUri}
    >
      {annotationTarget ? (
        <AnnotationText target={annotationTarget(location)}>{text}</AnnotationText>
      ) : (
        text
      )}
    </span>
  );
}

function RowAddon<TRef>({
  node,
  model,
  view,
  annotationTarget,
  open,
}: {
  node: SchemaNode;
  model: SchemaModel;
  view: JsonSchemaLocation;
  annotationTarget?: JsonSchemaProps<TRef>['annotationTarget'];
  open: (location: JsonSchemaLocation, anchor: HTMLElement) => void;
}) {
  const marker = useRef<HTMLSpanElement>(null);
  const original = 'originalFragment' in node ? node.originalFragment : node.fragment;
  const location = model.nodeLocation(view, node.path, original);
  const referred = model.referencedLocation(location);
  const title = referred && schemaTitle(model, referred);
  return (
    <span
      ref={marker}
      data-json-schema-pointer={location.pointer}
      data-json-schema-document={location.documentUri}
    >
      {annotationTarget && (
        <RegisterSchemaText
          element={marker}
          node={node}
          model={model}
          location={location}
          annotationTarget={annotationTarget}
        />
      )}
      {referred && (
        <Button
          size="xs"
          variant="link"
          className="ml-2 h-auto px-1 font-mono text-xs"
          onClick={(event: MouseEvent<HTMLButtonElement>) => {
            event.stopPropagation();
            open(referred, event.currentTarget);
          }}
        >
          ↗ {title?.text ?? referred.documentUri ?? referred.pointer}
        </Button>
      )}
    </span>
  );
}

function SchemaViewContent<TRef>({
  model,
  view,
  annotationTarget,
  open,
}: {
  model: SchemaModel;
  view: SchemaView;
  annotationTarget?: JsonSchemaProps<TRef>['annotationTarget'];
  open: (location: JsonSchemaLocation, anchor: HTMLElement) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const value = model.renderValueAt(view.location);
  const title = schemaTitle(model, view.location);
  const renderRowAddon = useMemo(
    () =>
      ({ schemaNode }: { schemaNode: SchemaNode }) => (
        <RowAddon
          node={schemaNode}
          model={model}
          view={view.location}
          annotationTarget={annotationTarget}
          open={open}
        />
      ),
    [model, view.location, annotationTarget, open],
  );
  if (typeof value === 'boolean')
    return (
      <div
        className="space-y-1 font-mono"
        data-json-schema-pointer={view.location.pointer}
        data-json-schema-document={view.location.documentUri}
      >
        {title && (
          <div className="font-semibold">
            <SchemaHeaderText {...title} annotationTarget={annotationTarget} />
          </div>
        )}
        <SchemaHeaderText
          text={String(value)}
          location={view.location}
          annotationTarget={annotationTarget}
        />
        <span className="ml-2 font-sans text-muted-foreground">{value ? 'any' : 'never'}</span>
      </div>
    );
  return (
    <div
      data-json-schema-pointer={view.location.pointer}
      data-json-schema-document={view.location.documentUri}
    >
      {title && (
        <div className="mb-2 text-base font-semibold">
          <SchemaHeaderText {...title} annotationTarget={annotationTarget} />
        </div>
      )}
      <div ref={container} className="@container">
        {annotationTarget && (
          <RegisterSchemaText
            element={container}
            model={model}
            location={view.location}
            annotationTarget={annotationTarget}
          />
        )}
        <StoplightViewer
          schema={value as ViewerSchema}
          defaultExpandedDepth={view.depth}
          resolveRef={model.resolveRef}
          renderRowAddon={renderRowAddon}
          emptyText={isSchemaObject(value) && Object.keys(value).length === 0 ? 'any' : undefined}
        />
      </div>
    </div>
  );
}

function visibleLocation(root: HTMLElement | null, location: JsonSchemaLocation) {
  return Array.from(root?.querySelectorAll<HTMLElement>('[data-json-schema-pointer]') ?? []).find(
    (element) =>
      element.dataset.jsonSchemaPointer === location.pointer &&
      element.dataset.jsonSchemaDocument === location.documentUri &&
      element.getClientRects().length > 0,
  );
}

function nextPaint() {
  return new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
}

export default function JsonSchemaRenderer<TRef = JsonValue>({
  schema,
  references,
  defaultExpandedDepth = 1,
  annotationTarget,
  className,
  ref,
}: JsonSchemaProps<TRef>) {
  const { theme, language } = useUI();
  const model = useMemo(() => createSchemaModel(schema, references), [schema, references]);
  const initialView = useMemo<SchemaView>(
    () => ({ key: 0, location: model.root, depth: defaultExpandedDepth }),
    [model, defaultExpandedDepth],
  );
  const [navigation, setNavigation] = useState<{ model: SchemaModel; stack: SchemaView[] }>();
  const root = useRef<HTMLDivElement>(null);
  const serial = useRef(0);
  const stack = navigation?.model === model ? navigation.stack : [initialView];
  const active = stack[stack.length - 1];
  const scopedStyles = useMemo(
    () =>
      `@scope (.paneon-json-schema) {${mosaicCss.replaceAll(':root', ':scope')}${viewerSpacing}}`,
    [],
  );
  const themeCss = useMemo(
    () =>
      `@scope (.paneon-json-schema) {${computeTheme(defaultTheme, theme).css.replaceAll(':root', ':scope')}}`,
    [theme],
  );

  function open(location: JsonSchemaLocation, returnTo: HTMLElement) {
    setNavigation({
      model,
      stack: [...stack, { key: ++serial.current, location, depth: defaultExpandedDepth, returnTo }],
    });
  }

  async function back() {
    setNavigation({ model, stack: stack.slice(0, -1) });
    await nextPaint();
    active.returnTo?.scrollIntoView({ block: 'nearest' });
  }

  useImperativeHandle(ref, () => ({
    async reveal(location) {
      const display = visibleLocation(root.current, location);
      if (display) {
        display.scrollIntoView({ block: 'center' });
        return;
      }
      if (model.valueAt(location) === undefined) throw new Error('Schema location was not found.');
      const documentRoot = { ...location, pointer: '' };
      const path = schemaPointerToPath(location.pointer);
      const definition =
        path[0] === '$defs' || path[0] === 'definitions'
          ? { ...location, pointer: childLocation(documentRoot, ...path.slice(0, 2)).pointer }
          : documentRoot;
      const revealView = { key: ++serial.current, location: definition, depth: path.length };
      setNavigation({
        model,
        stack:
          definition.pointer || definition.documentUri ? [initialView, revealView] : [revealView],
      });
      await nextPaint();
      let target = visibleLocation(root.current, location);
      if (!target) {
        // Combinators and shared definitions can hide a field even in an expanded tree.
        // Open its containing schema directly using the original document location.
        const containing = model.containingSchema(location);
        const focused = {
          key: ++serial.current,
          location: containing,
          depth: defaultExpandedDepth,
        };
        setNavigation({ model, stack: [initialView, focused] });
        await nextPaint();
        target =
          visibleLocation(root.current, location) ?? visibleLocation(root.current, containing);
      }
      if (!target) throw new Error('Schema location could not be displayed.');
      target.scrollIntoView({ block: 'center' });
    },
  }));

  return (
    <div
      ref={root}
      data-slot="json-schema"
      data-theme={theme}
      className={cn('paneon-json-schema min-w-0 p-2 text-sm', className)}
    >
      <style>{scopedStyles + themeCss}</style>
      {stack.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 border-b pb-2">
          <Button variant="ghost" size="sm" onClick={() => void back()}>
            ← {language === 'zh-CN' ? '返回' : 'Back'}
          </Button>
          <span className="font-mono text-xs break-all text-muted-foreground">
            {active.location.documentUri ?? active.location.pointer}
          </span>
        </div>
      )}
      {stack.map((view) => (
        <div key={view.key} hidden={view !== active}>
          <SchemaViewContent
            model={model}
            view={view}
            annotationTarget={view === active ? annotationTarget : undefined}
            open={open}
          />
        </div>
      ))}
    </div>
  );
}
