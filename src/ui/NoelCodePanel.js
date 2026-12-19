import { CONFIG } from '../config.js';

const NOEL_LINES = [
  '// Christmas Eve',
  'const tree = new Pine();',
  '',
  'const light = gift.open();',
  'await light.spiral();',
  'const dust = light.scatter();',
  'await dust.gather();',
  '',
  'tree.formFrom(dust);'
];

/**
 * 桌面端左上角 noel.js 代码打字彩蛋面板（宽度 <= 1000px 自动隐藏）
 */
export class NoelCodePanel {
  constructor(parent) {
    this.panel = document.createElement('aside');
    this.panel.className = 'noel-panel';
    this.panel.setAttribute('aria-hidden', 'true');

    const header = document.createElement('div');
    header.className = 'noel-header';
    header.textContent = 'noel.js';

    const list = document.createElement('div');
    list.className = 'noel-lines';

    this.lineEls = NOEL_LINES.map((text, idx) => {
      const row = document.createElement('div');
      row.className = 'noel-line';
      if (text.startsWith('//')) {
        row.classList.add('is-comment');
      }

      const ln = document.createElement('span');
      ln.className = 'noel-ln';
      ln.textContent = String(idx + 1);

      const code = document.createElement('span');
      code.className = 'noel-code';
      code.textContent = '';

      row.appendChild(ln);
      row.appendChild(code);
      list.appendChild(row);
      return { row, code, fullText: text };
    });

    this.caret = document.createElement('span');
    this.caret.className = 'noel-caret';

    this.panel.appendChild(header);
    this.panel.appendChild(list);
    parent.appendChild(this.panel);

    this._enabledByQuality = true;
    this._shouldShow = false;
    this._currentProgress = 0;
  }

  setQualityEnabled(enabled) {
    this._enabledByQuality = enabled;
    this._syncVisibility();
  }

  setVisible(visible) {
    this._shouldShow = visible;
    this._syncVisibility();
  }

  _syncVisibility() {
    const wideEnough = window.innerWidth > CONFIG.ui.desktopCodeMinWidth;
    const show = this._shouldShow && this._enabledByQuality && wideEnough;
    this.panel.classList.toggle('is-visible', show);
  }

  /**
   * 按浮点行进度打字（0..9）
   */
  setProgress(lineProgress) {
    this._currentProgress = Math.max(0, Math.min(NOEL_LINES.length, lineProgress));
    const wholeLines = Math.floor(this._currentProgress);
    const partial = this._currentProgress - wholeLines;

    let caretHost = null;

    this.lineEls.forEach((item, idx) => {
      if (idx < wholeLines) {
        item.code.textContent = item.fullText;
        caretHost = item.row;
      } else if (idx === wholeLines && this._currentProgress < NOEL_LINES.length) {
        const count = Math.floor(item.fullText.length * partial);
        item.code.textContent = item.fullText.slice(0, count);
        caretHost = item.row;
      } else if (this._currentProgress >= NOEL_LINES.length) {
        item.code.textContent = item.fullText;
        caretHost = item.row;
      } else {
        item.code.textContent = '';
      }
    });

    if (caretHost && caretHost !== this.caret.parentNode) {
      caretHost.appendChild(this.caret);
    }
  }

  showAll() {
    this.setProgress(NOEL_LINES.length);
  }
}
