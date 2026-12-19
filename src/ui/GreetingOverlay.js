import { GREETING } from '../greeting.js';

/**
 * 圣诞树右侧祝福语面板（全本地 OFL 子集字体 + 逐字书写/打字动画）：
 * - 第一行：Great Vibes 64px 白色带粉色光晕，逐字书写 2 秒
 * - 中间 3–4 行：Noto Serif SC 22px，行距 1.9，逐字打出 + 光标闪烁
 * - 末尾签名：Great Vibes 28px
 * - 4 秒空闲时仍保持清晰可见（沉浸式画面里仅留圣诞树与祝福语）
 */
export class GreetingOverlay {
  constructor(parent) {
    this.el = document.createElement('section');
    this.el.className = 'greeting-overlay';
    this.el.setAttribute('aria-label', '圣诞祝福语');
    this.el.setAttribute('aria-live', 'polite');

    this.titleEl = document.createElement('h1');
    this.titleEl.className = 'greeting-title';

    this.bodyEl = document.createElement('div');
    this.bodyEl.className = 'greeting-body';

    this.sigEl = document.createElement('div');
    this.sigEl.className = 'greeting-signature';

    this.cursorEl = document.createElement('span');
    this.cursorEl.className = 'greeting-cursor';
    this.cursorEl.setAttribute('aria-hidden', 'true');

    this.el.appendChild(this.titleEl);
    this.el.appendChild(this.bodyEl);
    this.el.appendChild(this.sigEl);
    parent.appendChild(this.el);

    this._timers = new Set();
    this._playing = false;
    this._hasPlayed = false;
    this._suppressed = false;
    this._greeting = { ...GREETING };
  }

  /**
   * 写入当前朋友解密后的专属祝福语（未传时回退默认祝福）
   */
  setGreeting(custom = null) {
    if (!custom || typeof custom !== 'object') {
      this._greeting = { ...GREETING };
      return;
    }
    this._greeting = {
      ...GREETING,
      title: typeof custom.title === 'string' && custom.title.trim() ? custom.title.trim() : GREETING.title,
      lines:
        Array.isArray(custom.lines) && custom.lines.length > 0
          ? custom.lines.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 4)
          : GREETING.lines,
      signature:
        typeof custom.signature === 'string' && custom.signature.trim()
          ? custom.signature.trim()
          : GREETING.signature
    };
  }

  _schedule(fn, ms) {
    const id = setTimeout(() => {
      this._timers.delete(id);
      fn();
    }, ms);
    this._timers.add(id);
    return id;
  }

  _clearTimers() {
    for (const id of this._timers) {
      clearTimeout(id);
    }
    this._timers.clear();
  }

  /**
   * 播放（或重播）完整祝福时刻：
   * 1) 标题 Merry Christmas 逐字书写 2 秒
   * 2) 3–4 行中文祝福逐字打出 + 光标闪烁
   * 3) 末尾手写签名浮现
   */
  play() {
    this._clearTimers();
    this._playing = true;
    this._hasPlayed = true;

    this.titleEl.innerHTML = '';
    this.bodyEl.innerHTML = '';
    this.sigEl.textContent = '';
    this.sigEl.classList.remove('is-shown');
    this.cursorEl.classList.remove('is-resting');

    this.el.classList.add('is-visible');
    this.el.classList.toggle('is-suppressed', this._suppressed);

    const g = this._greeting || GREETING;
    const titleText = String(g.title || 'Merry Christmas');
    const titleChars = Array.from(titleText);
    const titleDurMs = Math.max(800, (g.titleDurationSec ?? 2.0) * 1000);
    const titleSpans = [];

    for (let i = 0; i < titleChars.length; i += 1) {
      const ch = titleChars[i];
      const span = document.createElement('span');
      span.className = ch === ' ' ? 'greeting-title-char is-space' : 'greeting-title-char';
      span.textContent = ch === ' ' ? '\u00A0' : ch;
      this.titleEl.appendChild(span);
      titleSpans.push(span);
    }

    // 预建 3–4 行中文容器，保持行高与版式从头到尾零跳动
    const rawLines = Array.isArray(g.lines) ? g.lines.slice(0, 4) : [];
    const lineEls = rawLines.map(() => {
      const p = document.createElement('p');
      p.className = 'greeting-line';
      const textNode = document.createElement('span');
      textNode.className = 'greeting-line-text';
      p.appendChild(textNode);
      this.bodyEl.appendChild(p);
      return { p, textNode };
    });

    // 1. 英文手写标题逐字书写（精确覆盖 2.0 秒）
    const totalTitleSteps = Math.max(1, titleSpans.length);
    const titleStepMs = titleDurMs / totalTitleSteps;
    for (let i = 0; i < titleSpans.length; i += 1) {
      const sp = titleSpans[i];
      this._schedule(() => {
        sp.classList.add('is-drawn');
      }, Math.round(i * titleStepMs));
    }

    // 2. 标题落笔后逐字打出中文祝福，光标紧随当前字并闪烁
    let cursorMs = Math.round(titleDurMs + 220);
    const charMs = g.charIntervalMs ?? 85;
    const linePauseMs = g.linePauseMs ?? 360;

    rawLines.forEach((lineText, lineIdx) => {
      const chars = Array.from(String(lineText || ''));
      const { p, textNode } = lineEls[lineIdx];

      this._schedule(() => {
        p.appendChild(this.cursorEl);
      }, cursorMs);

      for (let c = 0; c < chars.length; c += 1) {
        const nextStr = chars.slice(0, c + 1).join('');
        cursorMs += charMs;
        this._schedule(() => {
          textNode.textContent = nextStr;
          if (this.cursorEl.parentNode !== p) {
            p.appendChild(this.cursorEl);
          }
        }, cursorMs);
      }

      cursorMs += linePauseMs;
    });

    // 3. 末尾手写签名优雅浮现，光标保持柔和闪烁
    const sigText = String(g.signature || '').trim();
    const sigDelayMs = g.signatureDelayMs ?? 320;
    this._schedule(() => {
      if (sigText) {
        this.sigEl.textContent = sigText;
        this.sigEl.classList.add('is-shown');
      }
      this.cursorEl.classList.add('is-resting');
      this._playing = false;
    }, cursorMs + sigDelayMs);
  }

  /**
   * 在炸开星云、大图浮层或合照弹层打开时暂时退让，返回主树后自动恢复显示
   */
  setSuppressed(suppressed) {
    this._suppressed = Boolean(suppressed);
    this.el.classList.toggle('is-suppressed', this._suppressed);
  }

  hasPlayed() {
    return this._hasPlayed;
  }

  dispose() {
    this._clearTimers();
    this.el.remove();
  }
}
