import { CONFIG } from '../config.js';

/**
 * 许愿星点击气泡组件：
 * - 点击树上半部的许愿星时在对应屏幕位置弹出磨砂玻璃气泡展示愿望文字
 * - 自动避开屏幕边缘与安全区，支持自动淡出、点击空白或按 Esc 关闭
 */
export class WishBubble {
  constructor(parent = document.body) {
    this.el = document.createElement('div');
    this.el.className = 'wish-bubble';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-live', 'polite');
    this.el.setAttribute('aria-label', '许愿星内容');

    this.el.innerHTML = `
      <span class="wish-bubble-star" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
          <path d="M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3L12 2z"/>
        </svg>
      </span>
      <span class="wish-bubble-text"></span>
      <button type="button" class="wish-bubble-close" aria-label="关闭愿望气泡">
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <path d="M18 6L6 18M6 6l12 12"/>
        </svg>
      </button>
    `;

    this.textEl = this.el.querySelector('.wish-bubble-text');
    this.closeBtn = this.el.querySelector('.wish-bubble-close');

    this.visible = false;
    this.activeWishId = null;
    this._hideTimer = null;

    this._onCloseClick = (e) => {
      e.stopPropagation();
      this.hide();
    };
    this._onKeyDown = (e) => {
      if (this.visible && e.key === 'Escape') {
        this.hide();
      }
    };
    this._onDocPointerDown = (e) => {
      if (!this.visible) return;
      if (!this.el.contains(e.target)) {
        this.hide();
      }
    };

    this.closeBtn.addEventListener('click', this._onCloseClick);
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    window.addEventListener('keydown', this._onKeyDown);
    document.addEventListener('pointerdown', this._onDocPointerDown);

    parent.appendChild(this.el);
  }

  show(wish, screenPos) {
    if (!wish) return;
    this.activeWishId = wish.id;
    this.textEl.textContent = wish.text;
    this.visible = true;
    this.el.classList.add('is-visible');

    this.updatePosition(screenPos);

    if (this._hideTimer) clearTimeout(this._hideTimer);
    this._hideTimer = setTimeout(() => {
      this.hide();
    }, CONFIG.wish.bubbleAutoHideMs);
  }

  updatePosition(screenPos) {
    if (!this.visible || !screenPos) return;
    const vw = window.innerWidth || 390;
    const vh = window.innerHeight || 844;
    const bubbleW = this.el.offsetWidth || Math.min(260, vw - 36);
    const padX = Math.min(vw * 0.5 - 12, bubbleW * 0.5 + 16);
    const x = Math.max(padX, Math.min(vw - padX, screenPos.x));
    const y = Math.max(88, Math.min(vh - 110, screenPos.y - 26));
    this.el.style.left = `${x.toFixed(1)}px`;
    this.el.style.top = `${y.toFixed(1)}px`;
  }

  hide() {
    this.visible = false;
    this.activeWishId = null;
    this.el.classList.remove('is-visible');
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }
  }

  dispose() {
    this.hide();
    this.closeBtn.removeEventListener('click', this._onCloseClick);
    window.removeEventListener('keydown', this._onKeyDown);
    document.removeEventListener('pointerdown', this._onDocPointerDown);
    this.el.remove();
  }
}
