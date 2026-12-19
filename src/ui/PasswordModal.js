import { CONFIG } from '../config.js';
import { normalizePassword } from '../utils/sha256.js';

const EYE_OPEN_SVG = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M2 12s3.8-6.5 10-6.5S22 12 22 12s-3.8 6.5-10 6.5S2 12 2 12z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>
`;

const EYE_OFF_SVG = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M17.94 17.94A10.9 10.9 0 0 1 12 18.5C5.8 18.5 2 12 2 12a18.5 18.5 0 0 1 5.06-5.94"/>
    <path d="M9.9 5.24A10.4 10.4 0 0 1 12 5.5c6.2 0 10 6.5 10 6.5a18.5 18.5 0 0 1-2.16 3.19"/>
    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/>
    <line x1="2" y1="2" x2="22" y2="22"/>
  </svg>
`;

const CLOSE_SVG = `
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
    <line x1="6" y1="6" x2="18" y2="18"/>
    <line x1="18" y1="6" x2="6" y2="18"/>
  </svg>
`;

/**
 * 礼盒密码玻璃卡片
 */
export class PasswordModal {
  constructor(
    parent,
    {
      verifyPassword = null,
      onSuccess,
      onWrong,
      onOpen = null,
      onClose = null,
      onUnlockAudio = null,
      allowDevSkip = false
    }
  ) {
    this.verifyPassword = verifyPassword;
    this.onSuccess = onSuccess;
    this.onWrong = onWrong;
    this.onOpen = onOpen;
    this.onClose = onClose;
    this.onUnlockAudio = onUnlockAudio;
    this.isOpen = false;
    this._checking = false;
    this._unlockingTimer = null;

    this.overlay = document.createElement('div');
    this.overlay.className = 'password-overlay';
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-modal', 'true');
    this.overlay.setAttribute('aria-label', '输入密码，打开礼物');

    this.card = document.createElement('div');
    this.card.className = 'password-card';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'password-close';
    closeBtn.setAttribute('aria-label', '关闭密码卡片');
    closeBtn.innerHTML = CLOSE_SVG;
    closeBtn.addEventListener('click', () => this.close());

    const title = document.createElement('p');
    title.className = 'password-title';
    title.textContent = '输入密码，打开礼物';

    const form = document.createElement('form');
    form.className = 'password-form';
    form.noValidate = true;

    const fieldWrap = document.createElement('div');
    fieldWrap.className = 'password-field-wrap';

    this.input = document.createElement('input');
    this.input.type = 'password';
    this.input.className = 'password-input';
    this.input.placeholder = '输入开启密码';
    this.input.autocomplete = 'off';
    this.input.setAttribute('autocapitalize', 'off');
    this.input.setAttribute('autocorrect', 'off');
    this.input.spellcheck = false;
    this.input.setAttribute('enterkeyhint', 'go');

    this.visBtn = document.createElement('button');
    this.visBtn.type = 'button';
    this.visBtn.className = 'password-toggle-vis';
    this.visBtn.setAttribute('aria-label', '显示密码');
    this.visBtn.innerHTML = EYE_OPEN_SVG;
    this.visBtn.addEventListener('click', () => this._toggleVisibility());

    fieldWrap.appendChild(this.input);
    fieldWrap.appendChild(this.visBtn);

    this.feedback = document.createElement('div');
    this.feedback.className = 'password-feedback';
    this.feedback.setAttribute('aria-live', 'polite');

    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'password-submit';
    submitBtn.textContent = '打开';
    this.submitBtn = submitBtn;

    form.appendChild(fieldWrap);
    form.appendChild(this.feedback);
    form.appendChild(submitBtn);

    // 仅开发模式且处于纯占位演示（?demo=1）时才显示快捷按钮；真实加密朋友模式必须输入密码派生密钥解密
    if (import.meta.env.DEV && allowDevSkip) {
      const devBtn = document.createElement('button');
      devBtn.type = 'button';
      devBtn.textContent = '跳过密码（仅演示模式）';
      devBtn.style.cssText =
        'margin-top:2px;height:36px;border:1px dashed rgba(255,217,232,0.28);border-radius:10px;background:transparent;color:rgba(255,217,232,0.72);font-family:var(--font-sans);font-size:12px;cursor:pointer;';
      devBtn.addEventListener('click', () => {
        this._completeUnlockAfterFade({ demo: true });
      });
      form.appendChild(devBtn);
    }

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      this._handleSubmit();
    });

    this.card.appendChild(closeBtn);
    this.card.appendChild(title);
    this.card.appendChild(form);
    this.overlay.appendChild(this.card);

    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) {
        this.close();
      }
    });

    parent.appendChild(this.overlay);
  }

  open() {
    if (this._unlockingTimer) {
      clearTimeout(this._unlockingTimer);
      this._unlockingTimer = null;
    }
    this.overlay.style.visibility = '';
    this.isOpen = true;
    this.feedback.textContent = '';
    this.feedback.classList.remove('is-visible');
    this.overlay.classList.add('is-open');
    if (this.onOpen) {
      this.onOpen();
    }
    setTimeout(() => {
      if (this.isOpen) {
        this.input.focus();
      }
    }, 120);
  }

  close(fromSuccess = false) {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.overlay.classList.remove('is-open');
    this.input.blur();
    if (this.onClose) {
      this.onClose(fromSuccess);
    }
  }

  _toggleVisibility() {
    const showText = this.input.type === 'password';
    this.input.type = showText ? 'text' : 'password';
    this.visBtn.innerHTML = showText ? EYE_OFF_SVG : EYE_OPEN_SVG;
    this.visBtn.setAttribute('aria-label', showText ? '隐藏密码' : '显示密码');
    this.input.focus();
  }

  /**
   * 盒盖掀开之前必须先让密码框完全淡出（CSS 过渡 320ms），随后再触发转场与冲击波，绝不叠盖密码框
   */
  _completeUnlockAfterFade(unlockResult = null) {
    if (this._unlockingTimer) return;
    if (this.onUnlockAudio) {
      this.onUnlockAudio();
    }
    this.close(true);
    this._unlockingTimer = setTimeout(() => {
      this._unlockingTimer = null;
      this.overlay.style.visibility = 'hidden';
      if (this.onSuccess) {
        this.onSuccess(unlockResult);
      }
    }, 380);
  }

  async _handleSubmit() {
    if (this._checking || this._unlockingTimer) return;
    this._checking = true;

    // 必须在用户手势同步阶段提前解锁 AudioContext（iOS Safari / 桌面自动播放策略）
    if (this.onUnlockAudio) {
      this.onUnlockAudio();
    }

    if (this.submitBtn) {
      this.submitBtn.disabled = true;
      this.submitBtn.textContent = '正在解锁…';
    }

    try {
      const normalized = normalizePassword(this.input.value);
      if (!normalized) {
        this._triggerWrongFeedback();
        return;
      }

      if (typeof this.verifyPassword === 'function') {
        const result = await this.verifyPassword(normalized);
        if (result) {
          this._completeUnlockAfterFade(result);
        } else {
          this._triggerWrongFeedback();
        }
      } else {
        this._triggerWrongFeedback();
      }
    } catch (err) {
      const msg =
        err && err.message === 'WEB_CRYPTO_UNAVAILABLE'
          ? '请在 HTTPS 安全链接下打开解锁'
          : CONFIG.auth.wrongHint;
      this._triggerWrongFeedback(msg);
    } finally {
      this._checking = false;
      if (this.submitBtn) {
        this.submitBtn.disabled = false;
        this.submitBtn.textContent = '打开';
      }
    }
  }

  _triggerWrongFeedback(customHint = '') {
    this.feedback.textContent = customHint || CONFIG.auth.wrongHint;
    this.feedback.classList.add('is-visible');
    this.card.classList.remove('is-shaking');
    void this.card.offsetWidth;
    this.card.classList.add('is-shaking');
    this.input.focus();
    if (this.onWrong) {
      this.onWrong();
    }
  }
}
