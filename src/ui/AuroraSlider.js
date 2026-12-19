const AURORA_SVG = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M5 19V9"/>
    <path d="M9.5 19V5"/>
    <path d="M14.5 19V7"/>
    <path d="M19 19v-8"/>
    <path d="M3 19c4-2.5 14-2.5 18 0"/>
  </svg>
`;

/**
 * 左下角极光亮度滑杆（0–100%，默认 35%）：
 * - 粉白玻璃拟态轻盈样式，不抢主画面，遵守安全区
 * - 手机端支持手指顺滑拖动（touch-action: pan-x + 阻止事件冒泡防误转 3D 树）
 * - 数值与 AppController.setAuroraBrightness(0–1) 双向实时同步
 */
export class AuroraSlider {
  constructor(parent, { initialBrightness = 0.35, onChange = null } = {}) {
    this.onChange = onChange;

    this.root = document.createElement('div');
    this.root.className = 'aurora-slider-pill';
    this.root.innerHTML = `
      <span class="aurora-slider-icon" aria-hidden="true">${AURORA_SVG}</span>
      <span class="aurora-slider-label">极光</span>
      <input
        class="aurora-range"
        type="range"
        min="0"
        max="100"
        step="1"
        aria-label="调节极光亮度"
      />
      <span class="aurora-slider-val">35%</span>
    `;

    this.input = this.root.querySelector('.aurora-range');
    this.valEl = this.root.querySelector('.aurora-slider-val');

    // 阻止触摸/鼠标拖拽穿透到下层 WebGL 画布触发 OrbitControls 旋转
    const stopCanvasDrag = (e) => {
      e.stopPropagation();
    };
    this.root.addEventListener('pointerdown', stopCanvasDrag);
    this.root.addEventListener('touchstart', stopCanvasDrag, { passive: true });
    this.root.addEventListener('mousedown', stopCanvasDrag);

    this.input.addEventListener('input', () => {
      const pct = Math.max(0, Math.min(100, Number(this.input.value) || 0));
      this._renderValue(pct);
      if (this.onChange) {
        this.onChange(pct / 100);
      }
    });

    this.setValue(initialBrightness);
    parent.appendChild(this.root);
  }

  _renderValue(pct) {
    const rounded = Math.round(Math.max(0, Math.min(100, pct)));
    this.input.value = String(rounded);
    this.input.style.setProperty('--aurora-pct', `${rounded}%`);
    this.valEl.textContent = `${rounded}%`;
    this.root.classList.toggle('is-off', rounded === 0);
  }

  /**
   * 供外部 setAuroraBrightness(0–1) 同步更新滑杆刻度
   */
  setValue(brightness01) {
    const clamped = Math.max(0, Math.min(1, Number(brightness01) || 0));
    this._renderValue(clamped * 100);
  }

  show() {
    this.root.classList.add('is-visible');
  }

  hide() {
    this.root.classList.remove('is-visible');
  }

  dispose() {
    this.root.remove();
  }
}
