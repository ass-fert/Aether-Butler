/**
 * Live2D 全局控制接口的类型声明（Sprint 3.3）。
 *
 * 为什么单独开一个 .d.ts 而不是塞进 electron.d.ts：
 * electron.d.ts 描述的是「主进程白名单桥接」，而这个是「渲染进程内部的视觉控制」，
 * 两者生命周期与安全边界完全不同，混在一起会让后来人误以为 playLive2D 也走 IPC。
 */

export interface Live2DControlApi {
  /**
   * 播放动作。
   * 注意返回的是 Promise：Live2DModel.motion() 本身是异步的（内部要加载 motion3.json），
   * 返回值表示「是否真的播起来了」，而不是「调用是否发出」。
   */
  motion: (name: string) => Promise<boolean>
  /** 设置表情；不传 id 时随机挑一个 */
  expression: (id?: number | string) => Promise<boolean>
  /**
   * 设置嘴型开合度（0~1）。
   * TTS / 音频口型共用；模型未加载时调用是安全的。
   * 0 会在短暂保持后把控制权交还给模型自身的动作。
   */
  setMouthOpen: (value: number) => void
}

declare global {
  interface Window {
    /**
     * 可选：模型未加载完成或被销毁时不存在。
     * 声明成可选属性有两个好处：
     * 1. 调用方必须写 window.playLive2D?.motion(...)，天然防呆；
     * 2. TypeScript 只允许对 optional 属性使用 delete，否则清理时会报错。
     */
    playLive2D?: Live2DControlApi

    /**
     * Cubism 4 Core 注入的全局对象（由 public/live2dcubismcore.min.js 提供）。
     * 类型标 unknown：这个 SDK 的类型定义不在我们工程里，
     * 我们只需要判断它「有没有」，不需要访问内部成员。
     */
    Live2DCubismCore?: unknown
  }
}

export {}
