import { createContext, useContext, useMemo } from 'react'
import type { ReactElement, ReactNode } from 'react'

/**
 * 设置搜索上下文。
 *
 * SearchPanel 是唯一计算「哪些字段命中」的地方；
 * 各 Section 只通过 useSettingsSearch() 做一次 O(1) 的 Set 查询，
 * 不需要各自维护一份搜索状态，也不会因为搜索框输入而重新解析关键词表。
 */
export interface SettingsSearchContextValue {
  /** 已去除首尾空白并转小写的查询词；空串表示未搜索 */
  query: string
  /** 全部分类中命中的字段 id 集合 */
  matchedFieldIds: ReadonlySet<string>
  hasQuery: boolean
  isMatched: (fieldId: string) => boolean
}

const EMPTY_MATCHED_FIELDS: ReadonlySet<string> = new Set<string>()

const DEFAULT_CONTEXT_VALUE: SettingsSearchContextValue = {
  query: '',
  matchedFieldIds: EMPTY_MATCHED_FIELDS,
  hasQuery: false,
  isMatched: () => false,
}

const SettingsSearchContext = createContext<SettingsSearchContextValue>(DEFAULT_CONTEXT_VALUE)

export interface SettingsSearchProviderProps {
  query: string
  matchedFieldIds: ReadonlySet<string>
  children: ReactNode
}

export function SettingsSearchProvider({
  query,
  matchedFieldIds,
  children,
}: SettingsSearchProviderProps): ReactElement {
  const value = useMemo<SettingsSearchContextValue>(
    () => ({
      query,
      matchedFieldIds,
      hasQuery: query.length > 0,
      isMatched: (fieldId: string): boolean => matchedFieldIds.has(fieldId),
    }),
    [query, matchedFieldIds],
  )

  return <SettingsSearchContext.Provider value={value}>{children}</SettingsSearchContext.Provider>
}

export function useSettingsSearch(): SettingsSearchContextValue {
  return useContext(SettingsSearchContext)
}

export interface HighlightFieldProps {
  /** 必须与 settingsNav.ts 里 field.id 一致 */
  fieldId: string
  /** 同一区块承载多个检索字段时（例如角色列表 + 角色模型路径）可一并传入 */
  fieldIds?: readonly string[]
  children: ReactNode
  className?: string
}

/** 搜索命中时给任意区块加上统一的琥珀色高亮环 */
export function HighlightField({
  fieldId,
  fieldIds = [],
  children,
  className = '',
}: HighlightFieldProps): ReactElement {
  const { hasQuery, isMatched } = useSettingsSearch()
  const allFieldIds = [fieldId, ...fieldIds]
  const matched = hasQuery && allFieldIds.some((candidate) => isMatched(candidate))

  return (
    <div
      data-settings-field={allFieldIds.join(' ')}
      data-settings-match={matched ? 'true' : 'false'}
      className={`${matched ? 'settings-search-hit' : ''} ${className}`.trim()}
    >
      {children}
    </div>
  )
}
