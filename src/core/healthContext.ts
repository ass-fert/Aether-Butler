import { getMemoryDiagnostics } from '@/core/memoryService'
import { DEFAULT_MODEL_URL } from '@/core/modelDefaults'
import { isWebSpeechSupported } from '@/core/useWebSpeech'
import { useAppStore } from '@/store/useAppStore'
import type { HealthRendererContext } from '../../shared/health'
import type {
  DiagnosticExportRequest,
  DiagnosticRendererConfigFlags,
} from '../../shared/diagnostics'

/**
 * 渲染层健康检查上下文。
 *
 * 只收集「主进程读不到」的当前模型/语音/RAG/Web Speech/AI 配置布尔值：
 * - 不发送 API Key、token、URL 或密码；
 * - 不触发网络、语音或记忆初始化；
 * - 健康页与 Live2D 降级状态机共享同一份上下文，避免口径漂移。
 */
export function collectHealthRendererContext(): HealthRendererContext {
  const state = useAppStore.getState()
  const memory = getMemoryDiagnostics()
  const explicitModelPath = state.model.path.trim()
  return {
    modelPath: explicitModelPath.length > 0 ? explicitModelPath : DEFAULT_MODEL_URL,
    model3DPath: state.model.model3DPath,
    voiceEngine: state.voiceModel.sttEngine,
    voiceModelId: state.voiceModel.modelId,
    webSpeechSupported: isWebSpeechSupported(),
    hasOnlineVoiceError:
      state.voiceModel.sttEngine === 'online' && state.voice.error !== null,
    ragStatus: memory.status,
    ragCount: memory.count,
    aiBaseUrlConfigured: state.ai.baseUrl.trim().length > 0,
    aiModelConfigured: state.ai.model.trim().length > 0,
  }
}

/** 诊断包配置快照只需要“是否设置过”的布尔值，不发送实际值。 */
export function collectDiagnosticRendererConfigFlags(): DiagnosticRendererConfigFlags {
  const state = useAppStore.getState()
  return {
    aiBaseUrlConfigured: state.ai.baseUrl.trim().length > 0,
    aiModelConfigured: state.ai.model.trim().length > 0,
    voiceEngineConfigured: true,
    voiceModelIdConfigured: state.voiceModel.modelId.trim().length > 0,
    modelPathConfigured: state.model.path.trim().length > 0,
  }
}

/** 健康页 / 关于页导出诊断包时共用；日志缓存取当前 store 快照。 */
export function buildDiagnosticExportRequest(): DiagnosticExportRequest {
  return {
    logs: [...useAppStore.getState().logs],
    healthContext: collectHealthRendererContext(),
    configFlags: collectDiagnosticRendererConfigFlags(),
  }
}

/** 健康中心手动重检后广播；Live2D 画布只在收到该事件时重新检查，不做轮询。 */
export const HEALTH_REFRESH_EVENT = 'butler:health-refresh'

export function requestHealthRefresh(): void {
  if (typeof window === 'undefined') {
    return
  }
  window.dispatchEvent(new Event(HEALTH_REFRESH_EVENT))
}
