import { useAppStore } from '@/store/useAppStore'
import { buildAiError } from '../../shared/aiProtocol'
import type { AiApi, AiKeyOperationResult } from '../../shared/ipc'
import { clearLegacyAiKey, readLegacyAiKey } from './aiKeyMigration'

/**
 * 渲染层的 API Key 状态与旧 Key 迁移编排（Batch A）。
 *
 * 渲染层永远拿不到 Key 明文：
 * - 只通过 ai.getKeyStatus 得到 configured/missing；
 * - 旧 Key 仅从暂存键读出后立即交给主进程，成功后清除暂存；
 * - 所有请求由主进程 ai:chat 发起，这里不拼 Authorization。
 */

function getAiApi(): AiApi | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }
  const bridge = window.electronAPI
  if (bridge === undefined) {
    return undefined
  }
  return bridge.ai
}

function setStatusFromBoolean(configured: boolean): void {
  useAppStore.getState().setAiKeyStatus(configured ? 'configured' : 'missing')
}

/** 读取主进程 Key 状态并写入 store；IPC 不可用时按“未配置”处理 */
export async function refreshAiKeyStatus(): Promise<void> {
  const api = getAiApi()
  if (api === undefined) {
    setStatusFromBoolean(false)
    return
  }
  try {
    const status = await api.getKeyStatus()
    setStatusFromBoolean(status.configured)
  } catch (error: unknown) {
    console.warn('[ai] 读取 API Key 状态失败:', error instanceof Error ? error.name : 'unknown')
    setStatusFromBoolean(false)
  }
}

export type LegacyAiKeyImportOutcome = 'none' | 'imported' | 'failed'

/**
 * 若存在旧 Key 暂存则尝试导入主进程；成功才清除暂存并刷新状态。
 * 失败保留暂存，下次启动/用户重试时继续。
 */
export async function importLegacyAiKeyIfAny(): Promise<LegacyAiKeyImportOutcome> {
  const legacyKey = readLegacyAiKey()
  if (legacyKey === null) {
    return 'none'
  }
  const api = getAiApi()
  if (api === undefined) {
    return 'failed'
  }
  try {
    const result = await api.importLegacyKey(legacyKey)
    if (!result.ok) {
      console.warn('[ai] 旧 API Key 导入失败:', result.error.code)
      return 'failed'
    }
    clearLegacyAiKey()
    await refreshAiKeyStatus()
    return 'imported'
  } catch (error: unknown) {
    console.warn('[ai] 旧 API Key 导入异常:', error instanceof Error ? error.name : 'unknown')
    return 'failed'
  }
}

function bridgeUnavailable(): AiKeyOperationResult {
  return {
    ok: false,
    error: buildAiError('unknown', { message: '无法与主进程通信，请重试。' }),
  }
}

/** 保存新 Key 到主进程安全存储（成功后自动刷新 aiKeyStatus） */
export async function setAiApiKey(apiKey: string): Promise<AiKeyOperationResult> {
  const api = getAiApi()
  if (api === undefined) {
    return bridgeUnavailable()
  }
  try {
    const result = await api.setKey(apiKey)
    if (result.ok) {
      await refreshAiKeyStatus()
    }
    return result
  } catch (error: unknown) {
    console.warn('[ai] 保存 API Key 异常:', error instanceof Error ? error.name : 'unknown')
    return bridgeUnavailable()
  }
}

/** 清除主进程安全存储中的 Key（成功后自动刷新 aiKeyStatus） */
export async function clearAiApiKey(): Promise<AiKeyOperationResult> {
  const api = getAiApi()
  if (api === undefined) {
    return bridgeUnavailable()
  }
  try {
    const result = await api.clearKey()
    if (result.ok) {
      await refreshAiKeyStatus()
    }
    return result
  } catch (error: unknown) {
    console.warn('[ai] 清除 API Key 异常:', error instanceof Error ? error.name : 'unknown')
    return bridgeUnavailable()
  }
}
