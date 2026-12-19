import { describe, expect, it } from 'vitest'
import { parseLocalCommand, type LocalCommandContext } from '@/core/localCommandRouter'

const NOW = new Date(2026, 11, 19, 10, 0, 0, 0)

function ctx(overrides: Partial<LocalCommandContext> = {}): LocalCommandContext {
  return { now: NOW, ...overrides }
}

describe('本地优先指令路由：记账', () => {
  it('「记一笔 35 午饭」解析为记账', () => {
    const command = parseLocalCommand('记一笔 35 午饭', ctx())
    expect(command).toMatchObject({
      kind: 'add_expense',
      amount: 35,
      desc: '午饭',
      category: '其他',
      rawText: '记一笔 35 午饭',
    })
    expect(command?.requiresConfirmation).toBeUndefined()
  })

  it('「花 20 打车」与「午饭 35 记一下」', () => {
    expect(parseLocalCommand('花 20 打车', ctx())).toMatchObject({
      kind: 'add_expense',
      amount: 20,
      desc: '打车',
    })
    expect(parseLocalCommand('午饭 35 记一下', ctx())).toMatchObject({
      kind: 'add_expense',
      amount: 35,
      desc: '午饭',
    })
    expect(parseLocalCommand('记一笔 20.5 元 咖啡', ctx())).toMatchObject({
      amount: 20.5,
      desc: '咖啡',
    })
  })

  it('「记一笔」无金额返回 requiresConfirmation，不直接写入', () => {
    const command = parseLocalCommand('记一笔', ctx())
    expect(command).toMatchObject({ kind: 'add_expense', amount: null })
    expect(command?.requiresConfirmation).toBe(true)
  })
})

describe('本地优先指令路由：待办', () => {
  it('「记个待办 买牛奶」「加个待办 整理桌面」', () => {
    expect(parseLocalCommand('记个待办 买牛奶', ctx())).toMatchObject({
      kind: 'add_todo',
      title: '买牛奶',
    })
    expect(parseLocalCommand('加个待办 整理桌面', ctx())).toMatchObject({
      kind: 'add_todo',
      title: '整理桌面',
    })
  })

  it('「完成任务 买牛奶」解析为完成待办', () => {
    expect(parseLocalCommand('完成任务 买牛奶', ctx())).toMatchObject({
      kind: 'complete_todo',
      title: '买牛奶',
    })
    expect(parseLocalCommand('完成待办 整理桌面', ctx())).toMatchObject({
      kind: 'complete_todo',
      title: '整理桌面',
    })
  })

  it('无标题时返回 requiresConfirmation', () => {
    const add = parseLocalCommand('记个待办', ctx())
    expect(add).toMatchObject({ kind: 'add_todo', title: '' })
    expect(add?.requiresConfirmation).toBe(true)

    const complete = parseLocalCommand('完成任务', ctx())
    expect(complete).toMatchObject({ kind: 'complete_todo', title: '' })
    expect(complete?.requiresConfirmation).toBe(true)
  })
})

describe('本地优先指令路由：查询', () => {
  it('「今天花了多少」「今天花了多少钱」', () => {
    expect(parseLocalCommand('今天花了多少', ctx())?.kind).toBe('query_today_expense')
    expect(parseLocalCommand('今天花了多少钱？', ctx())?.kind).toBe('query_today_expense')
  })

  it('「还有什么待办」「今天有什么待办」', () => {
    expect(parseLocalCommand('还有什么待办', ctx())?.kind).toBe('query_today_todo')
    expect(parseLocalCommand('今天有什么待办', ctx())?.kind).toBe('query_today_todo')
    expect(parseLocalCommand('今天还有什么待办？', ctx())?.kind).toBe('query_today_todo')
  })
})

describe('本地优先指令路由：提醒', () => {
  it('「10 分钟后提醒喝水」解析为相对时间提醒', () => {
    const command = parseLocalCommand('10 分钟后提醒喝水', ctx())
    expect(command).toMatchObject({
      kind: 'create_reminder',
      title: '喝水',
      dueAt: NOW.getTime() + 10 * 60_000,
    })
    expect(command?.requiresConfirmation).toBeUndefined()
  })

  it('「半小时后提醒我站起来」「提醒我 10 分钟后喝水」', () => {
    expect(parseLocalCommand('半小时后提醒我站起来', ctx())).toMatchObject({
      kind: 'create_reminder',
      title: '站起来',
      dueAt: NOW.getTime() + 30 * 60_000,
    })
    expect(parseLocalCommand('提醒我 10 分钟后喝水', ctx())).toMatchObject({
      kind: 'create_reminder',
      title: '喝水',
      dueAt: NOW.getTime() + 10 * 60_000,
    })
  })

  it('「下午 3 点开会」解析为今天 15:00（已过则顺延明天）', () => {
    expect(parseLocalCommand('下午 3 点开会', ctx())).toMatchObject({
      kind: 'create_reminder',
      title: '开会',
      dueAt: new Date(2026, 11, 19, 15, 0, 0, 0).getTime(),
    })
    const later = parseLocalCommand(
      '下午 3 点开会',
      ctx({ now: new Date(2026, 11, 19, 16, 0, 0, 0) }),
    )
    expect(later).toMatchObject({
      kind: 'create_reminder',
      title: '开会',
      dueAt: new Date(2026, 11, 20, 15, 0, 0, 0).getTime(),
    })
  })

  it('「明天 9 点开会」「明天上午 9 点提醒我交报表」', () => {
    expect(parseLocalCommand('明天 9 点开会', ctx())).toMatchObject({
      kind: 'create_reminder',
      title: '开会',
      dueAt: new Date(2026, 11, 20, 9, 0, 0, 0).getTime(),
    })
    expect(parseLocalCommand('明天上午 9 点提醒我交报表', ctx())).toMatchObject({
      kind: 'create_reminder',
      title: '交报表',
      dueAt: new Date(2026, 11, 20, 9, 0, 0, 0).getTime(),
    })
  })

  it('「周五下午 2 点开会」解析为最近的周五 14:00', () => {
    expect(parseLocalCommand('周五下午 2 点开会', ctx())).toMatchObject({
      kind: 'create_reminder',
      title: '开会',
      dueAt: new Date(2026, 11, 25, 14, 0, 0, 0).getTime(),
    })
  })

  it('单独“周五”不命中；缺少时间/标题返回确认回执', () => {
    expect(parseLocalCommand('周五', ctx())).toBeNull()
    expect(parseLocalCommand('明天 9 点', ctx())).toMatchObject({
      kind: 'create_reminder',
      dueAt: new Date(2026, 11, 20, 9, 0, 0, 0).getTime(),
    })
    expect(parseLocalCommand('下午 3 点', ctx())?.requiresConfirmation).toBe(true)
    expect(parseLocalCommand('下午 3 点提醒', ctx())?.requiresConfirmation).toBe(true)

    const noTime = parseLocalCommand('提醒我喝水', ctx())
    expect(noTime).toMatchObject({ kind: 'create_reminder', title: '喝水', dueAt: null })
    expect(noTime?.requiresConfirmation).toBe(true)

    const bare = parseLocalCommand('提醒我', ctx())
    expect(bare?.requiresConfirmation).toBe(true)
  })

  it('显式“今天”且时间已过 → 确认回执，不自动顺延', () => {
    const command = parseLocalCommand('今天 9 点开会', ctx())
    expect(command).toMatchObject({ kind: 'create_reminder', title: '开会', dueAt: null })
    expect(command?.requiresConfirmation).toBe(true)
  })

  it('相对时间没有提醒动词（「10 分钟后见」）交给 LLM', () => {
    expect(parseLocalCommand('10 分钟后见', ctx())).toBeNull()
  })
})

describe('本地优先指令路由：专注', () => {
  it('「专注 25 分钟」「番茄钟 25 分钟」', () => {
    expect(parseLocalCommand('专注 25 分钟', ctx())).toMatchObject({
      kind: 'start_focus',
      minutes: 25,
    })
    expect(parseLocalCommand('番茄钟 25 分钟', ctx())).toMatchObject({
      kind: 'start_focus',
      minutes: 25,
    })
  })

  it('「开始专注」默认 25 分钟', () => {
    expect(parseLocalCommand('开始专注', ctx())).toMatchObject({
      kind: 'start_focus',
      minutes: 25,
    })
    expect(parseLocalCommand('开始专注 40 分钟', ctx())).toMatchObject({
      kind: 'start_focus',
      minutes: 40,
    })
  })

  it('「专注 0 分钟」返回 requiresConfirmation', () => {
    const command = parseLocalCommand('专注 0 分钟', ctx())
    expect(command).toMatchObject({ kind: 'start_focus', minutes: null })
    expect(command?.requiresConfirmation).toBe(true)
  })
})

describe('本地优先指令路由：静默', () => {
  it('安静 / 闭嘴 / 静音 / 别说话 → 静默', () => {
    for (const text of ['安静', '闭嘴', '静音', '别说话']) {
      expect(parseLocalCommand(text, ctx())?.kind).toBe('set_silent')
    }
  })

  it('恢复说话 / 取消静默 → 解除静默', () => {
    for (const text of ['恢复说话', '取消静默']) {
      expect(parseLocalCommand(text, ctx())?.kind).toBe('clear_silent')
    }
  })
})

describe('本地优先指令路由：防误触', () => {
  it('带金额的无指令动词普通聊天返回 null', () => {
    expect(parseLocalCommand('我今天花了 35 元好心疼', ctx())).toBeNull()
    expect(parseLocalCommand('记一笔 35 午饭真的不便宜啊', ctx())).not.toBeNull()
    expect(parseLocalCommand('这个月一共花了不少钱', ctx())).toBeNull()
  })

  it('普通聊天中的“专注/安静/待办/提醒”等词不命中', () => {
    expect(parseLocalCommand('我现在很专注', ctx())).toBeNull()
    expect(parseLocalCommand('房间里很安静', ctx())).toBeNull()
    expect(parseLocalCommand('我想记一笔 35 午饭', ctx())).toBeNull()
    expect(parseLocalCommand('下午三点开会', ctx())).toBeNull()
    expect(parseLocalCommand('我在想要不要记个待办', ctx())).toBeNull()
    expect(parseLocalCommand('提醒他明天来', ctx())).toBeNull()
  })

  it('来源透传（lan / relay / clipboard / voice / plugin）', () => {
    for (const source of ['lan', 'relay', 'clipboard', 'voice', 'plugin'] as const) {
      expect(parseLocalCommand('安静', ctx({ source }))).toMatchObject({
        kind: 'set_silent',
        source,
      })
    }
  })
})
