import type { ReactElement } from 'react'
import CharacterSection from '@/components/CharacterSection'
import ModelMappingSection from '@/components/ModelMappingSection'
import { HighlightField } from '../SettingsSearchContext'
import type { SettingsSectionProps } from '../settingsTypes'

/**
 * 「角色与模型」分类的聚合容器。
 *
 * 角色档案与模型映射共享同一份 store.model，但属于两个独立的业务组件；
 * 这里只负责把它们放进同一个懒加载 chunk，并在搜索时给对应区块加高亮。
 */
export default function CharacterModelSection({
  themeColor,
  active,
}: SettingsSectionProps): ReactElement {
  return (
    <div className="space-y-6">
      <HighlightField fieldId="character-list" fieldIds={['character-model-path']}>
        <CharacterSection themeColor={themeColor} active={active} />
      </HighlightField>

      <ModelMappingSection themeColor={themeColor} active={active} />
    </div>
  )
}
