/**
 * 所有设置 Section 的统一 Props。
 *
 * 现有 Section（Voice / Environment / Services …）只接收其中一部分字段，
 * 多传的 props 在 TypeScript 的结构化类型下是允许的，因此面板不需要为
 * 「新 Section / 旧 Section」维护两套渲染分支。
 */
import type { SettingsTabId } from './settingsNav'

export interface SettingsSectionProps {
  /** 当前主题色；由面板统一订阅 store.layout.themeColor */
  themeColor: string
  /** 当前分类是否处于激活状态；懒加载后通常恒为 true */
  active: boolean
  /** 供健康中心等 Section 执行「去设置」动作；旧 Section 可忽略 */
  onSelectTab?: (tab: SettingsTabId) => void
}
