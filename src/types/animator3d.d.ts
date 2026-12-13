/**
 * 3D 动画全局入口（渲染进程内部）。
 *
 * 与 playLive2D 一样属于「视觉控制接口」，不走 IPC。
 * 由 ThreeCanvas 挂载时注册、卸载时删除，所以声明为可选属性。
 */

declare global {
  interface Window {
    play3DMotion?: (name: string, fbxPath?: string) => Promise<boolean>
    /**
     * 3D 口型入口：TTS 驱动器把 0~1 的音量交给 ThreeCanvas，
     * 由它平滑后写入 VRM expression（aa / A / ou …）。
     */
    play3DMouthOpen?: (value: number) => void
  }
}

export {}
