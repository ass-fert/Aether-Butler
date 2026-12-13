/**
 * 轻量庆祝事件：不引入任何第三方粒子库。
 * actionRouter / 财务 UI 通过它触发全局撒花，ConfettiOverlay 负责绘制。
 */
export const CONFETTI_EVENT = 'ai-butler:confetti'

export function triggerConfetti(): void {
  if (typeof window === 'undefined') {
    return
  }
  window.dispatchEvent(new Event(CONFETTI_EVENT))
}
