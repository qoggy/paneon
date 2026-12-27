import { useUI } from '../use-ui';
import type { UILanguage } from '../use-ui';

export type LocalizedText = Record<UILanguage, string>;
export type ReviewLanguageCode = UILanguage;

export const schemaStageLabels = {
  baseline: '基准版本',
  proposed: '待审方案',
} as const;

const english = {
  新增: 'Added',
  删除: 'Removed',
  修改: 'Modified',
  'DDL 解析失败': 'Unable to parse DDL',
  没有表: 'No tables',
  表结构详情: 'Schema details',
  基准版本: 'Baseline',
  待审方案: 'Proposed',
  表关系: 'Table relationships',
  表关系变更图: 'Relationship change diagram',
  待审关系图: 'Relationship diagram',
  布局计算中: 'Arranging the diagram…',
  '关系图布局失败。': 'Could not arrange the diagram.',
  变更图例: 'Change legend',
  关系图视图: 'Diagram view',
  关系图缩放: 'Diagram zoom',
  适应画布: 'Fit diagram',
  放大: 'Zoom in',
  缩小: 'Zoom out',
  定位当前表: 'Locate selected table',
  调整关系图和详情的宽度: 'Resize diagram and details',
  合并: 'Combined',
  前后对照: 'Before and after',
  '{version}关系图': '{version} relationship diagram',
  保留: 'Unchanged',
  改为: 'Changed to',
  '高亮关系 {from} → {to}': 'Highlight relationship {from} → {to}',
  '查看 {name}': 'View {name}',
  '基数变化（按关联方向） {changes}': 'Cardinality change (from → to): {changes}',
  默认规则: 'Default action',
  '{from} 的基数 {fromCount}，{to} 的基数 {toCount}': '{from}: {fromCount}, {to}: {toCount}',
  基数未标注: 'Cardinality unspecified',
  未标注: 'Unspecified',
  可空: 'Nullable',
  不可空: 'Not nullable',
  自增: 'Auto-increment',
  字段: 'Column',
  '{count} 个字段': '{count} columns',
  类型: 'Type',
  说明: 'Description',
  '枚举 {count}': 'Enum {count}',
  存储值: 'Stored value',
  含义: 'Meaning',
  示例: 'Example',
  结构: 'Structure',
  变更前: 'Before',
  变更后: 'After',
  隐藏变更前: 'Hide before',
  隐藏变更后: 'Hide after',
  显示变更前: 'Show before',
  显示变更后: 'Show after',
  调整变更前和变更后的宽度: 'Resize before and after',
  键与索引: 'Keys and indexes',
  解析提示: 'Parser notices',
  '整份 DDL': 'Full DDL',
  '查看整份 DDL': 'View full DDL',
  返回表结构: 'Back to schema',
  '待审 DDL': 'Proposed DDL',
  '基准 DDL': 'Baseline DDL',
  '正在读取 DDL': 'Reading DDL…',
};

export function useReviewLanguage() {
  const { language } = useUI();
  return {
    language,
    t: (key: keyof typeof english, params: Record<string, string> = {}) =>
      (language === 'en' ? english[key] : key).replace(
        /\{(\w+)\}/g,
        (match, name: string) => params[name] ?? match,
      ),
  };
}
