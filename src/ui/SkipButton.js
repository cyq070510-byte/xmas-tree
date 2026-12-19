/**
 * 转场期间的半透明「跳过」按钮：
 * 转场结束前或点击跳过后 <= 0.5 秒内平滑淡出并从 DOM 移除，绝不与主界面按钮同时出现
 */
export class SkipButton {
  constructor(parent, onSkip) {
    this._parent = parent;
    this._removeTimer = null;
    this._removed = false;

    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'skip-btn';
    this.btn.textContent = '跳过';
    this.btn.setAttribute('aria-label', '跳过开场动画');
    this.btn.addEventListener('click', () => {
      if (onSkip) onSkip();
    });
    parent.appendChild(this.btn);
  }

  _clearRemoveTimer() {
    if (this._removeTimer) {
      clearTimeout(this._removeTimer);
      this._removeTimer = null;
    }
  }

  show() {
    this._clearRemoveTimer();
    if (this._removed || !this.btn.isConnected) {
      this._parent.appendChild(this.btn);
      this._removed = false;
      // 强制一次重排以保留淡入过渡
      void this.btn.offsetWidth;
    }
    this.btn.classList.add('is-visible');
  }

  hide({ remove = false, fadeMs = 400 } = {}) {
    this._clearRemoveTimer();
    this.btn.classList.remove('is-visible');
    if (remove && !this._removed) {
      const waitMs = Math.max(0, Math.min(460, Number(fadeMs) || 400));
      if (waitMs === 0) {
        this.removeImmediate();
      } else {
        this._removeTimer = setTimeout(() => {
          this._removeTimer = null;
          this.removeImmediate();
        }, waitMs);
      }
    }
  }

  removeImmediate() {
    this._clearRemoveTimer();
    this.btn.classList.remove('is-visible');
    if (this.btn.isConnected) {
      this.btn.remove();
    }
    this._removed = true;
  }

  isRemoved() {
    return this._removed || !this.btn.isConnected;
  }

  dispose() {
    this.removeImmediate();
  }
}
