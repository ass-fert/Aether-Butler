import {
  SETTINGS_CATEGORIES,
  SETTINGS_TAB_ORDER,
  type SettingsCategoryMeta,
  type SettingsFieldMeta,
  type SettingsTabId,
} from './settingsNav'

/**
 * 设置搜索的纯函数层。
 *
 * 匹配规则：去掉首尾空白、转小写后做「包含」匹配。
 * 中文没有大小写，英文设置名（API / BPM / SMTP）则统一按小写比较，
 * 所以输入 api、API、Api 都能命中。
 */

export function normalizeSearchQuery(raw: string): string {
  return raw.trim().toLocaleLowerCase()
}

/**
 * Batch G：搜索输入接入 300ms 防抖后，过滤/高亮/无结果文案统一使用这个
 * effective query。
 *
 * - 原始输入清空（或只剩空白）时立即生效，不等防抖；
 * - 其余情况沿用上一次已结算的查询，防抖期间保留上一份结果，避免闪烁。
 */
export function resolveEffectiveSearchQuery(
  rawQuery: string,
  debouncedQuery: string,
): string {
  return rawQuery.trim().length === 0 ? '' : debouncedQuery
}

function includesQuery(query: string, text: string): boolean {
  return text.toLocaleLowerCase().includes(query)
}

function fieldMatchesQuery(query: string, field: SettingsFieldMeta): boolean {
  if (includesQuery(query, field.label)) {
    return true
  }
  return field.keywords.some((keyword) => includesQuery(query, keyword))
}

/** 分类本身是否命中：分类名 / 分类关键词 / 任一字段命中 */
export function categoryMatchesQuery(query: string, category: SettingsCategoryMeta): boolean {
  if (query.length === 0) {
    return true
  }
  if (includesQuery(query, category.label)) {
    return true
  }
  if (category.keywords.some((keyword) => includesQuery(query, keyword))) {
    return true
  }
  return category.fields.some((field) => fieldMatchesQuery(query, field))
}

/** 该分类里命中的字段 id 集合 */
export function matchedFieldIdsForCategory(
  query: string,
  category: SettingsCategoryMeta,
): ReadonlySet<string> {
  if (query.length === 0) {
    return new Set<string>()
  }
  const matched = new Set<string>()
  for (const field of category.fields) {
    if (fieldMatchesQuery(query, field)) {
      matched.add(field.id)
    }
  }
  return matched
}

/** 全部分类里命中的字段 id 集合；Provider 只构造一次，子组件 O(1) 查询 */
export function collectMatchedFieldIds(query: string): ReadonlySet<string> {
  if (query.length === 0) {
    return new Set<string>()
  }
  const matched = new Set<string>()
  for (const tabId of SETTINGS_TAB_ORDER) {
    const category = SETTINGS_CATEGORIES[tabId]
    for (const fieldId of matchedFieldIdsForCategory(query, category)) {
      matched.add(fieldId)
    }
  }
  return matched
}

/** 搜索时显示在分类按钮右侧的「命中项数量」；分类名命中但无字段命中时返回 0 */
export function countMatchedFields(query: string, category: SettingsCategoryMeta): number {
  return matchedFieldIdsForCategory(query, category).size
}

/** 搜索状态下需要保留的分类（保持 SETTINGS_TAB_ORDER 的原始顺序） */
export function filterVisibleTabs(query: string): readonly SettingsTabId[] {
  if (query.length === 0) {
    return SETTINGS_TAB_ORDER
  }
  return SETTINGS_TAB_ORDER.filter((tabId) =>
    categoryMatchesQuery(query, SETTINGS_CATEGORIES[tabId]),
  )
}

/** 搜索结果为空时给用户一个可操作的提示 */
export function suggestedSearchTerms(): readonly string[] {
  return ['API', '麦克风', '模型路径', '主题色', 'BPM']
}
