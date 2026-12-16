import { useLocale } from '../../shared/i18n';
import { cloneElement, useMemo, useState } from 'react';
import { Button, Input, Tree } from '@qoggy/paneon/ui';
import type { HistoryRef } from './git.ts';
import { RevisionContextMenu } from './revision-context-menu.tsx';

type Node = { name: string; path: string; children: Map<string, Node>; entry?: HistoryRef };
type BranchItem = Omit<Node, 'children'> & { id: string; children?: BranchItem[] };
const branchKinds = ['branch', 'remote', 'tag'] as const;
const matchesRef = (entry: HistoryRef, term: string) =>
  entry.name.toLocaleLowerCase().includes(term);
const isCurrentRef = (entry: HistoryRef | undefined, currentBranch?: string) =>
  entry?.kind === 'branch' && entry.name === currentBranch;

function branchTree(
  refs: HistoryRef[],
  kind: HistoryRef['kind'],
  currentBranch: string | undefined,
  term: string,
) {
  const root: Node = { name: '', path: '', children: new Map() };
  for (const entry of [...refs].sort((a, b) => a.name.localeCompare(b.name))) {
    let parent = root;
    for (const name of entry.name.split('/')) {
      let child = parent.children.get(name);
      if (!child) {
        child = { name, path: `${parent.path}/${name}`, children: new Map() };
        parent.children.set(name, child);
      }
      parent = child;
    }
    parent.entry = entry;
  }
  const directories: string[] = [];
  const hasMainline = (node: Node): boolean =>
    (node.entry?.mainline && matchesRef(node.entry, term)) ||
    [...node.children.values()].some(hasMainline);
  function order(nodes: Map<string, Node>): BranchItem[] {
    return [...nodes.values()]
      .sort(
        (a, b) =>
          Number(isCurrentRef(b.entry, currentBranch)) -
            Number(isCurrentRef(a.entry, currentBranch)) ||
          Number(hasMainline(b)) - Number(hasMainline(a)),
      )
      .map(({ children, ...node }) => {
        if (node.entry) return { ...node, id: node.entry.ref };
        const id = `${kind}:${node.path}`;
        directories.push(id);
        return { ...node, id, children: order(children) };
      });
  }
  return { items: order(root.children), directories };
}
function RefIcon({
  tag = false,
  mainline = false,
  current = false,
}: {
  tag?: boolean;
  mainline?: boolean;
  current?: boolean;
}) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill={mainline ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.3"
      className={`size-3.5 shrink-0 ${mainline || current ? 'text-amber-500 dark:text-amber-400' : 'text-muted-foreground'}`}
      data-ref-icon={current ? 'current' : mainline ? 'mainline' : tag ? 'tag' : 'branch'}
      aria-hidden="true"
    >
      {mainline && !current ? (
        <path d="m8 1.5 2 4.2 4.6.6-3.3 3.2.8 4.5L8 11.8l-4.1 2.2.8-4.5L1.4 6.3l4.6-.6Z" />
      ) : tag || current ? (
        <>
          <path d="m2 8 6-6h6v6l-6 6-6-6Z" />
          <circle cx="11" cy="5" r="1" strokeWidth="1" fill="var(--background)" />
        </>
      ) : (
        <>
          <circle cx="4" cy="3" r="1.5" />
          <circle cx="4" cy="13" r="1.5" />
          <circle cx="12" cy="4" r="1.5" />
          <path d="M4 4.5v7M12 5.5V7a3 3 0 0 1-3 3H4" />
        </>
      )}
    </svg>
  );
}

export function Branches({
  refs,
  selected,
  currentBranch,
  onSelect,
  onOpen,
  onCompare,
  onCheckout,
}: {
  refs: HistoryRef[];
  selected?: string;
  currentBranch?: string;
  onSelect: (ref: string) => void;
  onOpen?: (ref: string) => void;
  onCompare?: (ref: string) => void;
  onCheckout?: (entry: HistoryRef) => void;
}) {
  const { t } = useLocale();
  const headLabel =
    refs.length > 0 && !currentBranch ? t('HEAD (detached)') : t('HEAD（当前分支）');
  const [filter, setFilter] = useState('');
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const needle = filter.trim().toLocaleLowerCase();
  const groups = useMemo(
    () =>
      branchKinds.flatMap((kind) => {
        const entries = refs.filter((entry) => entry.kind === kind);
        if (!entries.some((entry) => matchesRef(entry, needle))) return [];
        return [{ kind, entries, ...branchTree(entries, kind, currentBranch, needle) }];
      }),
    [refs, currentBranch, needle],
  );
  const groupLabels = { branch: t('本地分支'), remote: t('远程分支'), tag: t('标签') };
  return (
    <aside
      aria-label={t('历史分支')}
      className="flex max-h-64 min-h-0 min-w-0 flex-col md:max-h-none"
    >
      <div className="flex h-[33px] shrink-0 items-center px-1">
        <Input
          className="h-7"
          aria-label={t('搜索分支或标签')}
          placeholder={t('搜索分支或标签')}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      <nav aria-label={t('选择历史分支')} className="min-h-0 overflow-auto p-1">
        <RevisionContextMenu revision="HEAD" onCompare={onCompare}>
          <Button
            variant={!selected || selected === 'HEAD' ? 'secondary' : 'ghost'}
            aria-pressed={!selected || selected === 'HEAD'}
            aria-label={headLabel}
            className="h-7 w-full justify-start px-2 text-xs font-normal"
            onClick={() => onSelect('HEAD')}
            onContextMenu={() => onSelect('HEAD')}
            onDoubleClick={() => onOpen?.('HEAD')}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !onOpen) return;
              event.preventDefault();
              onSelect('HEAD');
              onOpen('HEAD');
            }}
          >
            {headLabel}
          </Button>
        </RevisionContextMenu>
        {groups.map(({ kind, entries, items, directories }) => (
          <section key={kind} aria-label={groupLabels[kind]}>
            <h2 className="px-2 pt-3 pb-1 text-xs font-medium text-muted-foreground">
              {{ branch: t('本地'), remote: t('远程'), tag: t('标签') }[kind]}
            </h2>
            <Tree
              items={items}
              aria-label={groupLabels[kind]}
              getItemId={(item) => item.id}
              getItemLabel={({ entry, path }) =>
                entry
                  ? `${groupLabels[kind]} ${entry.name}`
                  : t('Branch directory {path}', { path: path.slice(1) })
              }
              getItemChildren={(item) => item.children}
              selectedId={
                entries.find((entry) => selected === entry.ref || selected === entry.name)?.ref ??
                null
              }
              onSelectionChange={(id) => {
                if (id !== null) onSelect(id);
              }}
              onAction={({ id }) => onOpen?.(id)}
              expandedIds={directories.filter((id) => !collapsed.has(id))}
              onExpandedChange={(ids) => {
                const expanded = new Set(ids);
                setCollapsed((previous) => {
                  const next = new Set(previous);
                  for (const id of directories) {
                    if (expanded.has(id)) next.delete(id);
                    else next.add(id);
                  }
                  return next;
                });
              }}
              searchTerm={needle}
              isItemMatchingSearch={({ entry }, term) => !!entry && matchesRef(entry, term)}
              getItemPresentation={({ entry }, { level }) => {
                const current = isCurrentRef(entry, currentBranch);
                return {
                  className: 'gap-1.5 font-normal',
                  style: { paddingLeft: 8 + (level - 1) * 12 },
                  title: entry && `${entry.name}${current ? t(' · 当前分支') : ''}`,
                  'aria-description':
                    [entry?.mainline && t('主干分支'), current && t('当前分支')]
                      .filter(Boolean)
                      .join(' · ') || undefined,
                  'data-mainline': entry?.mainline || undefined,
                  'data-current-branch': current || undefined,
                  'data-history-ref': entry?.ref,
                };
              }}
              renderItemContent={({ entry, name }) => (
                <>
                  {entry && (
                    <RefIcon
                      tag={kind === 'tag'}
                      mainline={entry.mainline}
                      current={isCurrentRef(entry, currentBranch)}
                    />
                  )}
                  <span className="min-w-0 truncate">{name}</span>
                </>
              )}
              wrapLeafRow={({ entry, id }, row) => (
                <RevisionContextMenu
                  revision={id}
                  onCompare={onCompare}
                  onCheckout={
                    entry && onCheckout && !isCurrentRef(entry, currentBranch)
                      ? () => onCheckout(entry)
                      : undefined
                  }
                >
                  {cloneElement(row, { onContextMenu: () => onSelect(id) })}
                </RevisionContextMenu>
              )}
            />
          </section>
        ))}
        {needle && !groups.length && (
          <p className="px-2 py-3 text-xs text-muted-foreground">{t('没有匹配的分支或标签。')}</p>
        )}
      </nav>
    </aside>
  );
}
