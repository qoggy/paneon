import { useId, useImperativeHandle, useRef, useState, type Ref } from 'react';
import {
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
} from 'lucide-react';
import { Button } from '../button';
import { JsonSchema } from '../json-schema';
import type { JsonSchemaHandle, JsonSchemaLocation, JsonSchemaProps } from '../json-schema/types';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  type ResizablePanelGroupHandle,
} from '../resizable';
import { useReviewLanguage } from './review-language';

type Version = 'before' | 'after';
export type SchemaLayout = { ratio: number; hidden: Version | null };
export type SchemaDetailHandle = {
  reveal(location: JsonSchemaLocation & { version?: Version }): Promise<void>;
};

export function SchemaPair({
  layout,
  onLayout,
  before,
  after,
  annotationTarget,
  ref,
}: {
  layout: SchemaLayout;
  onLayout: (layout: SchemaLayout) => void;
  before: JsonSchemaProps['schema'];
  after: JsonSchemaProps['schema'];
  annotationTarget?: (item: string, version: Version) => unknown;
  ref: Ref<SchemaDetailHandle>;
}) {
  const { t } = useReviewLanguage();
  const id = useId();
  const left = id + '-before';
  const right = id + '-after';
  const group = useRef<ResizablePanelGroupHandle>(null);
  // Tabs unmount inactive panels. Keep their sizes with the open column.
  const { ratio, hidden } = layout;
  const [initial] = useState(() => (hidden === 'before' ? 0 : hidden === 'after' ? 100 : ratio));
  const oldTree = useRef<JsonSchemaHandle>(null);
  const newTree = useRef<JsonSchemaHandle>(null);

  function resize(percent: number) {
    group.current?.setLayout({ [left]: percent, [right]: 100 - percent });
  }
  useImperativeHandle(ref, () => ({
    async reveal({ version = 'after', ...location }) {
      if (hidden === version) {
        resize(ratio);
        await new Promise(requestAnimationFrame);
      }
      const tree = version === 'before' ? oldTree : newTree;
      await tree.current?.reveal(location);
    },
  }));

  function panel(version: Version) {
    const first = version === 'before';
    const action = hidden
      ? t(hidden === 'before' ? '显示变更前' : '显示变更后')
      : t(first ? '隐藏变更前' : '隐藏变更后');
    const Icon = hidden
      ? hidden === 'before'
        ? PanelLeftOpenIcon
        : PanelRightOpenIcon
      : first
        ? PanelLeftCloseIcon
        : PanelRightCloseIcon;
    return (
      <ResizablePanel
        id={first ? left : right}
        defaultSize={`${first ? initial : 100 - initial}%`}
        minSize="22%"
        collapsible
        collapsedSize="0%"
      >
        <section hidden={hidden === version} data-schema-side={version}>
          <div className="flex items-center justify-between ps-2 pe-1 text-xs text-muted-foreground">
            {t(first ? '变更前' : '变更后')}
            <Button
              variant="ghost"
              size={hidden ? 'xs' : 'icon-xs'}
              title={action}
              aria-label={action}
              className="h-5"
              onClick={() => resize(hidden ? ratio : first ? 0 : 100)}
            >
              <Icon aria-hidden className="size-3.5" />
              {hidden && action}
            </Button>
          </div>
          <div className="overflow-x-auto">
            <JsonSchema
              schema={first ? before : after}
              defaultExpandedDepth={3}
              annotationTarget={
                annotationTarget &&
                (({ pointer }) => annotationTarget('schema:' + pointer, version))
              }
              ref={first ? oldTree : newTree}
            />
          </div>
        </section>
      </ResizablePanel>
    );
  }

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      groupRef={group}
      style={{ height: 'auto' }}
      resizeTargetMinimumSize={{ fine: 8, coarse: 24 }}
      onLayoutChanged={(sizes) => {
        if (sizes[left] === undefined || sizes[right] === undefined) return;
        const side = sizes[left] === 0 ? 'before' : sizes[right] === 0 ? 'after' : null;
        const next = side ? ratio : sizes[left];
        if (next !== ratio || side !== hidden) onLayout({ ratio: next, hidden: side });
      }}
    >
      {panel('before')}
      <ResizableHandle
        aria-label={t('调整变更前和变更后的宽度')}
        withHandle
        className="cursor-col-resize after:w-2 hover:bg-muted-foreground/50"
      />
      {panel('after')}
    </ResizablePanelGroup>
  );
}
