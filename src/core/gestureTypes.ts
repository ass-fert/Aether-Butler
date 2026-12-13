/**
 * 摄像头手势类型（Sprint 8.4）。
 *
 * 对外只暴露「业务语义」，不暴露 MediaPipe 的 categoryName：
 * MediaPipe 用的是 Open_Palm / Thumb_Up / Victory，Web 端统一成小写枚举，
 * 这样设置面板、Store、Live2DCanvas 都不需要知道底层模型怎么命名。
 */

export type HandGestureKind = 'victory' | 'thumbs_up' | 'open_palm'

export const HAND_GESTURE_KINDS: readonly HandGestureKind[] = [
  'victory',
  'thumbs_up',
  'open_palm',
]

export const HAND_GESTURE_LABELS: Record<HandGestureKind, string> = {
  victory: '比耶',
  thumbs_up: '点赞',
  open_palm: '张开手掌',
}

export interface HandGestureEvent {
  kind: HandGestureKind
  /** MediaPipe 置信度 0~1 */
  score: number
  /** 识别时间（毫秒时间戳） */
  at: number
}
