import { env, pipeline } from '@xenova/transformers'
import type { FeatureExtractionPipeline } from '@xenova/transformers'
import {
  EMBEDDING_DIMENSION,
  MEMORY_MODEL_ID,
  type MemoryWorkerRequest,
  type MemoryWorkerResponse,
} from './memoryProtocol'

/**
 * 文本向量化 Worker（Sprint 8.3）。
 *
 * 为什么必须放 Worker：
 * MiniLM 的 ONNX 推理即使走 WASM 也要几十到几百毫秒，跑在主线程会直接卡住
 * 输入框与 Live2D；放 Worker 后主线程只做 postMessage，UI 始终可交互。
 *
 * 模型与运行时：
 * - 模型：Xenova/all-MiniLM-L6-v2（quantized，384 维），首次从 Hugging Face 下载，
 *   之后由浏览器 Cache API 命中，不再联网；
 * - ONNX Runtime 的 wasm 由 scripts/copy-ort-wasm.cjs 复制到 public/ort，
 *   通过 app:// 协议本地加载，不依赖 CDN；
 * - 单线程 wasm：Electron 页面没有 cross-origin isolation，开多线程需要
 *   SharedArrayBuffer，反而会直接失败。
 */

interface WorkerScope {
  onmessage: ((event: MessageEvent<MemoryWorkerRequest>) => void) | null
  postMessage: (message: MemoryWorkerResponse) => void
}

const scope = self as unknown as WorkerScope

const ORT_WASM_BASE = new URL('/ort/', self.location.origin).href
const LOCAL_MODEL_BASE = new URL('/rag-models/', self.location.origin).href

env.allowRemoteModels = true
env.allowLocalModels = true
env.localModelPath = LOCAL_MODEL_BASE
env.backends.onnx.wasm.wasmPaths = ORT_WASM_BASE
env.backends.onnx.wasm.numThreads = 1

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null

function loadExtractor(): Promise<FeatureExtractionPipeline> {
  if (extractorPromise === null) {
    extractorPromise = pipeline('feature-extraction', MEMORY_MODEL_ID, {
      quantized: true,
    }).catch((error: unknown) => {
      // 失败后允许下一次请求重试（例如用户刚恢复网络）
      extractorPromise = null
      throw error
    })
  }
  return extractorPromise
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}

async function embed(text: string): Promise<number[]> {
  const extractor = await loadExtractor()
  const output = await extractor(text, { pooling: 'mean', normalize: true })
  const data = output.data

  if (!(data instanceof Float32Array)) {
    throw new Error('向量化结果不是 Float32Array，无法保证维度对齐')
  }
  if (data.length !== EMBEDDING_DIMENSION) {
    throw new Error(
      `向量维度不匹配：期望 ${String(EMBEDDING_DIMENSION)}，实际 ${String(data.length)}`,
    )
  }

  return Array.from(data)
}

async function handleRequest(request: MemoryWorkerRequest): Promise<void> {
  try {
    if (request.type === 'warmup') {
      await loadExtractor()
      scope.postMessage({
        id: request.id,
        type: 'ready',
        dimension: EMBEDDING_DIMENSION,
      })
      return
    }

    const vector = await embed(request.text)
    scope.postMessage({ id: request.id, type: 'embedding', vector })
  } catch (error: unknown) {
    scope.postMessage({ id: request.id, type: 'error', error: toError(error).message })
  }
}

scope.onmessage = (event: MessageEvent<MemoryWorkerRequest>): void => {
  const request = event.data
  if (request === null || typeof request !== 'object' || typeof request.id !== 'number') {
    return
  }
  void handleRequest(request)
}
