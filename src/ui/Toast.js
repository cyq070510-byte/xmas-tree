import { CONFIG } from '../config.js';

/**
 * 通用轻量玻璃拟态 Toast 提示
 */
export class Toast {
  constructor(parent) {
    this.el = document.createElement('div');
    this.el.className = 'toast-container';
    this.el.setAttribute('aria-live', 'polite');
    parent.appendChild(this.el);
    this._activeTimer = null;
  }

  show(message, durationMs = CONFIG.ui.toastDurationMs) {
    this.el.innerHTML = '';
    if (this._activeTimer) {
      clearTimeout(this._activeTimer);
      this._activeTimer = null;
    }

    const item = document.createElement('div');
    item.className = 'toast-item';
    item.textContent = message;
    this.el.appendChild(item);

    requestAnimationFrame(() => {
      item.classList.add('is-shown');
    });

    this._activeTimer = setTimeout(() => {
      item.classList.remove('is-shown');
      setTimeout(() => {
        if (item.parentNode === this.el) {
          this.el.removeChild(item);
        }
      }, 300);
    }, durationMs);
  }
}
