/**
 * 屏幕常亮管理器（特性检测安全降级）：
 * - 仅在浏览器支持 navigator.wakeLock.request 时启用
 * - 页面切到后台自动释放，返回前台时若主场景仍激活则自动重新申请
 * - 缺失或被系统省电策略拒绝时静默忽略，零报错
 */
export class ScreenWakeLock {
  constructor() {
    this._sentinel = null;
    this._wanted = false;
    this._disposed = false;
  }

  static isSupported() {
    return typeof navigator !== 'undefined' && Boolean(navigator.wakeLock && typeof navigator.wakeLock.request === 'function');
  }

  async acquire() {
    if (this._disposed || !ScreenWakeLock.isSupported()) return false;
    this._wanted = true;
    if (document.hidden || this._sentinel) return Boolean(this._sentinel);

    try {
      const sentinel = await navigator.wakeLock.request('screen');
      if (this._disposed || !this._wanted) {
        sentinel.release().catch(() => {});
        return false;
      }
      this._sentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (this._sentinel === sentinel) {
          this._sentinel = null;
        }
      });
      return true;
    } catch {
      return false;
    }
  }

  async release() {
    this._wanted = false;
    const s = this._sentinel;
    this._sentinel = null;
    if (s) {
      try {
        await s.release();
      } catch {
        // 忽略释放异常
      }
    }
  }

  onVisibilityChange(hidden) {
    if (hidden) {
      const s = this._sentinel;
      this._sentinel = null;
      if (s) s.release().catch(() => {});
    } else if (this._wanted && !this._disposed) {
      this.acquire();
    }
  }

  dispose() {
    this._disposed = true;
    this.release();
  }
}
