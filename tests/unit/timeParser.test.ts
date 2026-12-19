import { describe, expect, it } from 'vitest'
import { parseTimeExpression } from '@/core/timeParser'

// 2026-12-19 是星期六；所有用例都用本地时间构造，避免 UTC 时区漂移
const NOW = new Date(2026, 11, 19, 10, 0, 0, 0)

describe('parseTimeExpression：相对时间', () => {
  it('N 分钟后 / N 分钟之后', () => {
    const ten = parseTimeExpression('10 分钟后提醒喝水', NOW)
    expect(ten).not.toBeNull()
    expect(ten?.kind).toBe('relative')
    expect(ten?.dueAt.getTime()).toBe(NOW.getTime() + 10 * 60_000)
    expect(ten?.rest).toBe('提醒喝水')
    expect(ten?.explicitDate).toBe(false)

    const later = parseTimeExpression('2 分钟之后', NOW)
    expect(later?.dueAt.getTime()).toBe(NOW.getTime() + 2 * 60_000)
  })

  it('N 小时后 / N 小时之后', () => {
    const one = parseTimeExpression('1 小时后', NOW)
    expect(one?.dueAt.getTime()).toBe(NOW.getTime() + 60 * 60_000)
    const two = parseTimeExpression('2 小时之后', NOW)
    expect(two?.dueAt.getTime()).toBe(NOW.getTime() + 2 * 60 * 60_000)
  })

  it('半小时后 / 半个小时后', () => {
    expect(parseTimeExpression('半小时后提醒我站起来', NOW)?.dueAt.getTime()).toBe(
      NOW.getTime() + 30 * 60_000,
    )
    expect(parseTimeExpression('半个小时后', NOW)?.dueAt.getTime()).toBe(
      NOW.getTime() + 30 * 60_000,
    )
  })

  it('0 分钟/0 小时返回 null', () => {
    expect(parseTimeExpression('0 分钟后', NOW)).toBeNull()
    expect(parseTimeExpression('0 小时后', NOW)).toBeNull()
  })
})

describe('parseTimeExpression：绝对时间', () => {
  it('下午 3 点 → 今天 15:00', () => {
    const parsed = parseTimeExpression('下午 3 点开会', NOW)
    expect(parsed).not.toBeNull()
    expect(parsed?.kind).toBe('absolute')
    expect(parsed?.dueAt).toEqual(new Date(2026, 11, 19, 15, 0, 0, 0))
    expect(parsed?.rest).toBe('开会')
    expect(parsed?.explicitDate).toBe(false)
    expect(parsed?.pastExplicitDate).toBe(false)
  })

  it('明天上午 9 点 → 次日 09:00；明天 9 点（无时段）→ 09:00', () => {
    expect(parseTimeExpression('明天上午 9 点提醒我交报表', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 20, 9, 0, 0, 0),
    )
    expect(parseTimeExpression('明天 9 点开会', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 20, 9, 0, 0, 0),
    )
    expect(parseTimeExpression('后天 9 点', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 21, 9, 0, 0, 0),
    )
  })

  it('支持 H 点半与晚上 8 点', () => {
    expect(parseTimeExpression('明天 9 点半', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 20, 9, 30, 0, 0),
    )
    expect(parseTimeExpression('晚上 8 点', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 19, 20, 0, 0, 0),
    )
  })

  it('无日期前缀的时间已过 → 顺延明天', () => {
    const laterNow = new Date(2026, 11, 19, 16, 0, 0, 0)
    const parsed = parseTimeExpression('下午 3 点开会', laterNow)
    expect(parsed?.dueAt).toEqual(new Date(2026, 11, 20, 15, 0, 0, 0))
    expect(parsed?.explicitDate).toBe(false)
    expect(parsed?.pastExplicitDate).toBe(false)

    const morningNow = new Date(2026, 11, 19, 10, 0, 0, 0)
    expect(parseTimeExpression('9 点', morningNow)?.dueAt).toEqual(
      new Date(2026, 11, 20, 9, 0, 0, 0),
    )
  })

  it('显式今天且已过：返回 pastExplicitDate=true（不自动顺延）', () => {
    const parsed = parseTimeExpression('今天 9 点开会', NOW)
    expect(parsed).not.toBeNull()
    expect(parsed?.explicitDate).toBe(true)
    expect(parsed?.pastExplicitDate).toBe(true)
    expect(parsed?.dueAt).toEqual(new Date(2026, 11, 19, 9, 0, 0, 0))
  })

  it('下午 12 点 = 12:00；晚上 12 点 → 次日 00:00', () => {
    expect(parseTimeExpression('下午 12 点', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 19, 12, 0, 0, 0),
    )
    expect(parseTimeExpression('晚上 12 点', NOW)?.dueAt).toEqual(
      new Date(2026, 11, 20, 0, 0, 0, 0),
    )
  })
})

describe('parseTimeExpression：周几', () => {
  it('周六 10:00 说周五下午 2 点 → 下一个周五 14:00', () => {
    const parsed = parseTimeExpression('周五下午 2 点开会', NOW)
    expect(parsed?.dueAt).toEqual(new Date(2026, 11, 25, 14, 0, 0, 0))
    expect(parsed?.rest).toBe('开会')
    expect(parsed?.explicitDate).toBe(true)
  })

  it('当天是周五且时间已过 → 顺延到下周五', () => {
    const fridayMorning = new Date(2026, 11, 18, 10, 0, 0, 0)
    expect(parseTimeExpression('周五下午 2 点', fridayMorning)?.dueAt).toEqual(
      new Date(2026, 11, 18, 14, 0, 0, 0),
    )
    const fridayEvening = new Date(2026, 11, 18, 15, 0, 0, 0)
    expect(parseTimeExpression('周五下午 2 点', fridayEvening)?.dueAt).toEqual(
      new Date(2026, 11, 25, 14, 0, 0, 0),
    )
  })

  it('单独“周五”没有 H 点，不解析', () => {
    expect(parseTimeExpression('周五', NOW)).toBeNull()
  })
})

describe('parseTimeExpression：无效输入与位置约束', () => {
  it('中文数字、非法小时、非法时段或句中出现的时间不解析', () => {
    expect(parseTimeExpression('三点开会', NOW)).toBeNull()
    expect(parseTimeExpression('明天 25 点', NOW)).toBeNull()
    expect(parseTimeExpression('下午 15 点', NOW)).toBeNull()
    expect(parseTimeExpression('我想下午 3 点开会', NOW)).toBeNull()
    expect(parseTimeExpression('周五四点', NOW)).toBeNull()
    expect(parseTimeExpression('', NOW)).toBeNull()
  })

  it('解析结果保留剩余文本，供路由层提取标题', () => {
    const parsed = parseTimeExpression('明天上午 9 点提醒我交报表', NOW)
    expect(parsed?.rest).toBe('提醒我交报表')
    expect(parseTimeExpression('10 分钟后见', NOW)?.rest).toBe('见')
  })
})
