import {
  Bell,
  Bot,
  Cloud,
  HeartPulse,
  Info,
  Link as LinkIcon,
  Mic,
  Monitor,
  Palette,
  Puzzle,
  ShieldCheck,
  Smartphone,
  User,
  type LucideIcon,
} from 'lucide-react'

/**
 * 设置面板的导航与搜索元数据。
 *
 * 这里刻意把「分类 / 分组 / 字段关键词」抽成纯数据：
 * 1. 侧边导航、搜索过滤、字段高亮三处共用同一份真相，不会各写一套；
 * 2. 新增设置项时只需要在 fields 里补一行，搜索立刻可用；
 * 3. 不包含任何 React 组件状态，放在模块顶层只会被创建一次。
 */

export type SettingsTabId =
  | 'ai'
  | 'characters'
  | 'visual'
  | 'voice'
  | 'environment'
  | 'proactivity'
  | 'desktop'
  | 'services'
  | 'reminders'
  | 'lan'
  | 'plugins'
  | 'health'
  | 'about'

export type SettingsGroupId = 'basic' | 'perception' | 'system' | 'about'

export interface SettingsFieldMeta {
  /** 与组件里 <SettingField fieldId="…" /> 的取值一一对应 */
  id: string
  /** 给用户看的中文名；搜索结果里直接展示 */
  label: string
  /** 额外检索词：英文名、别名、常见叫法 */
  keywords: readonly string[]
}

export interface SettingsCategoryMeta {
  id: SettingsTabId
  label: string
  /** 内容区标题下方的一句说明 */
  description: string
  icon: LucideIcon
  keywords: readonly string[]
  fields: readonly SettingsFieldMeta[]
}

export interface SettingsGroupMeta {
  id: SettingsGroupId
  label: string
  items: readonly SettingsTabId[]
}

export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  {
    id: 'basic',
    label: '基础设定',
    items: ['ai', 'characters', 'visual'],
  },
  {
    id: 'perception',
    label: '交互感知',
    items: ['voice', 'environment', 'proactivity'],
  },
  {
    id: 'system',
    label: '系统与生态',
    items: ['desktop', 'services', 'reminders', 'lan', 'plugins', 'health'],
  },
  {
    id: 'about',
    label: '关于',
    items: ['about'],
  },
]

export const SETTINGS_CATEGORIES: Record<SettingsTabId, SettingsCategoryMeta> = {
  ai: {
    id: 'ai',
    label: 'AI 引擎',
    description: '连接大模型服务，配置 API、模型与人格基线',
    icon: Bot,
    keywords: ['AI', 'API', '大模型', '引擎', 'DeepSeek', 'OpenAI', '温度', '人设', '密钥'],
    fields: [
      {
        id: 'ai-base-url',
        label: 'API 地址',
        keywords: ['API', '地址', 'Base URL', '接口', 'endpoint', '服务地址'],
      },
      {
        id: 'ai-api-key',
        label: 'API Key',
        keywords: ['API Key', '密钥', 'Key', 'Token', '凭据', '鉴权'],
      },
      {
        id: 'ai-model',
        label: '模型名称',
        keywords: ['模型', 'model', 'deepseek-chat', 'deepseek-reasoner'],
      },
      {
        id: 'ai-temperature',
        label: '温度',
        keywords: ['温度', 'temperature', '随机', '发散', '保守'],
      },
      {
        id: 'ai-prompt',
        label: '系统人设',
        keywords: ['人设', 'Prompt', '提示词', '系统提示', '性格', '说话方式'],
      },
    ],
  },
  characters: {
    id: 'characters',
    label: '角色与模型',
    description: '管理角色档案、Live2D 模型库与动作 / 互动映射',
    icon: User,
    keywords: ['角色', '模型', 'Live2D', 'VRM', '动作', '表情', '映射', '互动'],
    fields: [
      {
        id: 'character-list',
        label: '角色列表',
        keywords: ['角色', '人物', '切换', '添加', '删除', '档案', '头像'],
      },
      {
        id: 'character-model-path',
        label: '角色模型路径',
        keywords: ['模型路径', '路径', 'model3.json', '角色模型'],
      },
      {
        id: 'model-library',
        label: '模型库',
        keywords: ['模型库', '导入', 'zip', 'rar', '模型包', '扫描'],
      },
      {
        id: 'motion-map',
        label: '动作映射',
        keywords: ['动作映射', '动作', 'Happy', 'Sad', 'Thinking', 'motion'],
      },
      {
        id: 'expression-map',
        label: '表情映射',
        keywords: ['表情映射', '表情', 'exp3', 'smile', 'happy', 'sad'],
      },
      {
        id: 'interaction-map',
        label: '点击互动',
        keywords: ['点击互动', '点触', '互动', '滑动', '台词', 'HitArea', 'Swipe'],
      },
      {
        id: 'gesture-map',
        label: '手势映射',
        keywords: ['手势', '手势映射', '摄像头', 'victory', 'thumbs_up', 'open_palm'],
      },
      {
        id: 'rhythm-map',
        label: '音乐律动',
        keywords: ['音乐律动', 'BPM', '节拍', '摇摆', '媒体'],
      },
    ],
  },
  visual: {
    id: 'visual',
    label: '界面与视觉',
    description: '渲染引擎、布局比例、主题色、背景与粒子氛围',
    icon: Palette,
    keywords: ['界面', '视觉', '外观', '渲染', '背景', '主题', '粒子', '布局'],
    fields: [
      {
        id: 'visual-render-mode',
        label: '渲染引擎',
        keywords: ['渲染', 'Live2D', '3D', 'VRM', '引擎', '模型模式'],
      },
      {
        id: 'visual-model3d-path',
        label: '3D 模型路径',
        keywords: ['3D', '模型路径', 'VRM', 'glTF', 'avatar'],
      },
      {
        id: 'visual-model3d-anim',
        label: '3D 动作路径',
        keywords: ['3D', '动作', 'FBX', '动画'],
      },
      {
        id: 'visual-ratio',
        label: '分栏比例',
        keywords: ['比例', '分栏', '布局', '宽度', '左右'],
      },
      {
        id: 'visual-theme-color',
        label: '主题色',
        keywords: ['主题色', '颜色', '配色', 'theme', 'color'],
      },
      {
        id: 'visual-camera-track',
        label: '摄像头视线追踪',
        keywords: ['摄像头', '视线', '追踪', '眼神', 'camera'],
      },
      {
        id: 'visual-mouse-track',
        label: '鼠标视线跟随',
        keywords: ['鼠标', '视线', '跟随', 'mouse'],
      },
      {
        id: 'visual-background',
        label: '背景图片 / 视频',
        keywords: ['背景', '图片', '视频', '壁纸', 'background'],
      },
      {
        id: 'visual-particle',
        label: '粒子特效',
        keywords: ['粒子', '樱花', '星尘', '雪花', '雨', '特效', '氛围'],
      },
    ],
  },
  voice: {
    id: 'voice',
    label: '语音识别',
    description: '选择离线 / 在线识别引擎，检查模型与断句参数',
    icon: Mic,
    keywords: ['语音', '识别', '麦克风', 'STT', '离线', '在线', '模型', '打断'],
    fields: [
      {
        id: 'voice-engine',
        label: '语音引擎',
        keywords: ['语音引擎', '识别引擎', '麦克风', 'STT', '离在线切换'],
      },
      {
        id: 'voice-model',
        label: '离线语音模型',
        keywords: ['语音模型', '离线模型', 'Sherpa', 'Whisper', '下载', '模型文件夹'],
      },
      {
        id: 'voice-silence',
        label: '静音断句阈值',
        keywords: ['静音', '断句', '阈值', '毫秒', 'silence'],
      },
      {
        id: 'voice-barge-in',
        label: '开口即打断',
        keywords: ['打断', 'barge-in', '播报', '插话'],
      },
    ],
  },
  environment: {
    id: 'environment',
    label: '环境与天气',
    description: '天气同步与所在城市',
    icon: Cloud,
    keywords: ['环境', '天气', '城市', '温度', '刷新'],
    fields: [
      {
        id: 'env-auto-weather',
        label: '自动天气同步',
        keywords: ['天气', '自动同步', '刷新'],
      },
      {
        id: 'env-city',
        label: '所在城市',
        keywords: ['城市', '位置', '地点', '天气'],
      },
      {
        id: 'env-current',
        label: '当前天气',
        keywords: ['当前天气', '温度', '晴', '雨', '雪'],
      },
    ],
  },
  proactivity: {
    id: 'proactivity',
    label: '主动行为',
    description: '统一管理主动问候、勿扰时段、抑制源、每日上限与连续忽略降频',
    icon: ShieldCheck,
    keywords: [
      '主动',
      '主动行为',
      '勿扰',
      '静默',
      '心跳',
      '免打扰',
      'DND',
      '降频',
      '每日上限',
      '全屏',
      '专注',
    ],
    fields: [
      {
        id: 'proactivity-master',
        label: '开启主动问候',
        keywords: ['主动', '问候', '心跳', '关怀', '搭话', '开启'],
      },
      {
        id: 'proactivity-quiet',
        label: '勿扰时段',
        keywords: ['勿扰', '免打扰', 'DND', '安静', '夜间', '时段', '静默'],
      },
      {
        id: 'proactivity-limits',
        label: '每日上限',
        keywords: ['每日', '上限', '次数', '频次', '额度', '天气', '问候', '心跳'],
      },
      {
        id: 'proactivity-ignore',
        label: '连续忽略降频',
        keywords: ['忽略', '降频', '暂停', '沉默', '心跳'],
      },
      {
        id: 'proactivity-suppression',
        label: '抑制源',
        keywords: ['抑制', '全屏', '专注', '静默', '会议', '通话', '焦点'],
      },
      {
        id: 'proactivity-silence',
        label: '立即静默',
        keywords: ['静默', '一键', '恢复', '安静', '免打扰'],
      },
      {
        id: 'proactivity-last',
        label: '上次交互与主动问候',
        keywords: ['上次', '交互', '主动', '问候', '心跳'],
      },
    ],
  },
  desktop: {
    id: 'desktop',
    label: '桌面与启动',
    description: '托盘、关闭到托盘、开机自启与快捷输入全局快捷键',
    icon: Monitor,
    keywords: [
      '桌面',
      '托盘',
      '系统托盘',
      '开机',
      '自启',
      '启动',
      '快捷键',
      '快捷输入',
      '后台运行',
      '关闭',
    ],
    fields: [
      {
        id: 'desktop-shortcut',
        label: '快捷输入快捷键',
        keywords: ['快捷键', '全局快捷键', '快捷输入', '快捷条', 'Alt+Space', '唤醒'],
      },
      {
        id: 'desktop-close-to-tray',
        label: '关闭到托盘',
        keywords: ['托盘', '关闭', '后台', '最小化', '退出'],
      },
      {
        id: 'desktop-autostart',
        label: '开机自启',
        keywords: ['开机', '自启', '开机启动', '登录', '启动'],
      },
      {
        id: 'desktop-tray-info',
        label: '托盘菜单',
        keywords: ['托盘菜单', '显示', '隐藏', '静默', '退出'],
      },
    ],
  },
  services: {
    id: 'services',
    label: '外部服务',
    description: 'MQTT 物联网、SMTP 邮件与服务器中继的连接凭据',
    icon: LinkIcon,
    keywords: [
      '外部服务',
      'MQTT',
      '物联网',
      'SMTP',
      '邮件',
      '邮箱',
      '服务器中继',
      'relay',
      '连接',
    ],
    fields: [
      {
        id: 'services-mqtt',
        label: 'MQTT 物联网',
        keywords: ['MQTT', '物联网', 'Broker', '智能家居', '主题', '发布'],
      },
      {
        id: 'services-smtp',
        label: 'SMTP 邮件',
        keywords: ['SMTP', '邮件', '邮箱', '发信', '授权码', '收件人'],
      },
      {
        id: 'services-relay',
        label: '服务器中继',
        keywords: [
          '服务器中继',
          '中继',
          'relay',
          'wss',
          'ws',
          'Token',
          '设备名',
          '自动连接',
          '连接状态',
          '中继服务器',
        ],
      },
    ],
  },
  reminders: {
    id: 'reminders',
    label: '提醒',
    description: '查看待提醒与已推迟提醒，支持推迟、删除并展示数据库迁移状态',
    icon: Bell,
    keywords: ['提醒', '闹钟', '待办', '推迟', 'snooze', 'reminder', '到点', '错过', '数据库'],
    fields: [
      {
        id: 'reminder-db-status',
        label: '数据库状态',
        keywords: ['数据库', 'DB', '迁移', '备份', 'SQLite', '降级', 'schema'],
      },
      {
        id: 'reminder-list',
        label: '提醒列表',
        keywords: ['提醒列表', '待提醒', '已推迟', '已提醒', '删除', '推迟'],
      },
    ],
  },
  lan: {
    id: 'lan',
    label: '手机遥控',
    description: '启动局域网遥控，用手机扫码控制聊天与动作',
    icon: Smartphone,
    keywords: ['手机', '遥控', '局域网', 'LAN', '二维码', '扫码', '连接'],
    fields: [
      {
        id: 'lan-server',
        label: '遥控服务',
        keywords: ['遥控服务', '局域网', '启动', '停止', '端口', 'WebSocket'],
      },
      {
        id: 'lan-qr',
        label: '连接二维码',
        keywords: ['二维码', '扫码', '连接', '手机', '地址'],
      },
    ],
  },
  plugins: {
    id: 'plugins',
    label: '插件系统',
    description: '扫描本地插件目录，查看钩子、启用状态与定时器',
    icon: Puzzle,
    keywords: ['插件', 'Plugin', '脚本', '扩展', '钩子', '目录', '启用', '禁用', '状态', '定时器'],
    fields: [
      {
        id: 'plugins-list',
        label: '插件列表',
        keywords: ['插件', '列表', '加载', '重载', '钩子', '错误', '启用', '禁用', '状态', '定时器'],
      },
      {
        id: 'plugins-dir',
        label: '插件目录',
        keywords: ['插件目录', '文件夹', '路径', '打开目录'],
      },
    ],
  },
  health: {
    id: 'health',
    label: '健康中心',
    description: '只读聚合各能力状态，定位缺失项并导出脱敏诊断包',
    icon: HeartPulse,
    keywords: [
      '健康',
      '状态',
      '诊断',
      'capability',
      'cubism',
      '语音模型',
      '数据库',
      'API Key',
      '密钥',
      '能力',
      '服务',
    ],
    fields: [
      {
        id: 'health-summary',
        label: '整体状态',
        keywords: [
          '整体状态',
          '健康',
          '状态',
          '摘要',
          '正常',
          '需要处理',
          '检查中',
          '诊断',
        ],
      },
      {
        id: 'health-capabilities',
        label: '能力清单',
        keywords: [
          '能力',
          'capability',
          '能力清单',
          'cubism',
          'Cubism Core',
          '语音模型',
          '数据库',
          'API Key',
          '密钥',
          '原生模块',
          '插件',
          '服务',
          '提醒',
          '局域网',
          'MQTT',
          'SMTP',
          '更新',
          'RAG',
          '记忆',
          '摄像头',
          '麦克风',
        ],
      },
      {
        id: 'health-export',
        label: '诊断包',
        keywords: ['诊断', '诊断包', '导出', 'zip', '日志', '脱敏', '打开目录'],
      },
    ],
  },
  about: {
    id: 'about',
    label: '版本与日志',
    description: '版本信息、自动更新与本地诊断日志',
    icon: Info,
    keywords: ['关于', '版本', '更新', '日志', '诊断', 'Electron', '恢复默认'],
    fields: [
      {
        id: 'about-version',
        label: '版本信息',
        keywords: ['版本', 'version', 'Electron', 'Chromium', 'Node', '平台'],
      },
      {
        id: 'about-update',
        label: '自动更新',
        keywords: ['更新', '升级', '下载', '重启安装'],
      },
      {
        id: 'about-logs',
        label: '诊断包与日志',
        keywords: ['日志', 'log', '诊断', '诊断包', 'zip', '脱敏', '排错', '导出', '打开日志目录'],
      },
      {
        id: 'about-reset',
        label: '恢复默认设置',
        keywords: ['重置', '恢复默认', '清空', 'reset', '恢复出厂'],
      },
    ],
  },
}

/** 导航渲染顺序（按分组展开），也用于「搜索后自动选中第一个匹配项」 */
export const SETTINGS_TAB_ORDER: readonly SettingsTabId[] = SETTINGS_GROUPS.flatMap(
  (group) => group.items,
)

export function isSettingsTabId(value: string): value is SettingsTabId {
  return SETTINGS_TAB_ORDER.some((id) => id === value)
}
