import { describe, expect, it } from 'vitest'
import {
  filterVisibleTabs,
  resolveEffectiveSearchQuery,
} from '@/components/settings/settingsSearch'

describe('设置搜索防抖的 effective query', () => {
  it('防抖期间沿用上一次查询结果', () => {
    expect(resolveEffectiveSearchQuery('新输入', '旧查询')).toBe('旧查询')
    expect(resolveEffectiveSearchQuery(' 新输入 ', '旧查询')).toBe('旧查询')
  })

  it('清空输入立即生效，不需要等待 300ms', () => {
    expect(resolveEffectiveSearchQuery('', '旧查询')).toBe('')
    expect(resolveEffectiveSearchQuery('   ', '旧查询')).toBe('')
  })

  it('清空后搜索过滤立即恢复全量分类', () => {
    const effective = resolveEffectiveSearchQuery('', '旧查询')
    expect(effective).toBe('')
    expect(filterVisibleTabs(effective)).toHaveLength(filterVisibleTabs('').length)
  })
})
