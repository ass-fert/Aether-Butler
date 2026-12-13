/**
 * 本地 RAG 记忆的共享常量与 Worker 协议（Sprint 8.3）。
 *
 * 单独拆文件是为了让主线程（memoryService）和 Worker（memoryWorker）引用同一份
 * 维度/上限定义 —— 向量维度一旦对不上，voy 构建索引时会直接抛错或越界。
 */

/** Xenova/all-MiniLM-L6-v2 的输出维度，必须与 voy 索引里所有向量一致 */
export const EMBEDDING_DIMENSION = 384

/** 向量化模型：首次使用会从 Hugging Face 下载并缓存到浏览器 Cache API */
export const MEMORY_MODEL_ID = 'Xenova/all-MiniLM-L6-v2'

/** 记忆条数硬上限：超出后淘汰最旧的一条，防止索引无限膨胀 */
export const MAX_MEMORIES = 400

/** 单条记忆文本上限：约一段对话摘要的长度 */
export const MAX_MEMORY_TEXT_LENGTH = 800

/** 模型加载完成前最多暂存多少条待写入记忆 */
export const MAX_PENDING_MEMORIES = 50

/** 记忆来源：对话 / 记账 / 手动 */
export type MemorySource = 'conversation' | 'expense' | 'manual'

/** 一条长期记忆：向量常驻内存，文本用于拼 Prompt */
export interface MemoryRecord {
  id: string
  text: string
  createdAt: number
  source: MemorySource
  /** 384 维归一化向量 */
  embedding: number[]
}

/** 主线程 → Worker */
export type MemoryWorkerRequest =
  | { id: number; type: 'warmup' }
  | { id: number; type: 'embed'; text: string }

/** Worker → 主线程 */
export type MemoryWorkerResponse =
  | { id: number; type: 'ready'; dimension: number }
  | { id: number; type: 'embedding'; vector: number[] }
  | { id: number; type: 'error'; error: string }

/** 记忆服务状态：UI/日志可以据此判断是否可用 */
export type MemoryStatus = 'idle' | 'loading' | 'ready' | 'unavailable'

export interface MemoryDiagnostics {
  status: MemoryStatus
  /** 已索引记忆条数 */
  count: number
  /** 当前使用的向量维度（未加载时为 0） */
  dimension: number
  /** 给日志/设置面板看的状态说明 */
  message: string
}
