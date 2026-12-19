import { CONFIG } from '../config.js';

const GUIDE_STORAGE_KEY = 'xmas-camera-guide-seen-v1';
const TRAIL_POOL_SIZE = 10;

const STEP1_SVG = `
  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 11V6a2 2 0 0 0-4 0v4"/>
    <path d="M14 10V4a2 2 0 0 0-4 0v6"/>
    <path d="M10 10.5V6a2 2 0 0 0-4 0v8"/>
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>
  </svg>
`;

const STEP2_SVG = `
  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3a1.8 1.8 0 0 1 1.8 1.8V11h1.4a1.7 1.7 0 0 1 1.7 1.7V13h1.3a1.7 1.7 0 0 1 1.7 1.7v1.8A5.5 5.5 0 0 1 14.4 22H11a5.2 5.2 0 0 1-4.3-2.3L4.4 16a1.7 1.7 0 0 1 2.6-2.1l3.2 2.4V4.8A1.8 1.8 0 0 1 12 3z"/>
    <circle cx="12" cy="4.5" r="3.4" stroke-dasharray="2.4 2.4" opacity="0.65"/>
  </svg>
`;

const STEP3_SVG = `
  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 11.5V9.5a2 2 0 0 0-4 0V11"/>
    <path d="M14 10.5V8.5a2 2 0 0 0-4 0V11"/>
    <path d="M10 11V9.5a2 2 0 0 0-4 0V14a6 6 0 0 0 6 6h2a6 6 0 0 0 6-6v-2.5a2 2 0 0 0-4 0"/>
    <path d="M6 12.5H4.8a1.8 1.8 0 0 0 0 3.6H7"/>
  </svg>
`;

/**
 * 手势视觉反馈系统（预览隐藏时尤为关键）：
 * 1) 顶部状态提示胶囊：显示当前手势名（如「张开手」「握拳」「食指选择」），默认 0.8 秒后平滑淡出
 * 2) 食指发光光标：直径 >=28px（30px 粉白发光圆点）+ 0.3 秒平滑发光拖尾 + 0.75 秒环形选图进度
 * 3) 首次开启摄像头 3 步图示引导：①张开手 → 炸开 ②食指停留 → 打开照片 ③握拳 → 收回（可随时跳过）
 */
export class GestureBanner {
  constructor(parent) {
    this.parent = parent;

    this.banner = document.createElement('div');
    this.banner.className = 'gesture-banner';
    this.banner.setAttribute('aria-live', 'polite');
    parent.appendChild(this.banner);

    this._hideTimer = null;
    this._lastBannerText = '';
    this._lastBannerAt = 0;

    // 0.3 秒光标发光拖尾池（预创建 10 个 GPU 合成圆点，零 DOM 抖动、零重排）
    this.trailLayer = document.createElement('div');
    this.trailLayer.className = 'gesture-pointer-trail-layer';
    this._trailNodes = [];
    this._trailHistory = [];
    for (let i = 0; i < TRAIL_POOL_SIZE; i += 1) {
      const dot = document.createElement('span');
      dot.className = 'gesture-pointer-trail-dot';
      this.trailLayer.appendChild(dot);
      this._trailNodes.push(dot);
    }
    parent.appendChild(this.trailLayer);

    // 食指指向发光光标（30px 粉白发光圆点 + 58px 停留进度光环）
    this.pointerEl = document.createElement('div');
    this.pointerEl.className = 'gesture-pointer';
    this.pointerEl.innerHTML = `
      <svg class="gesture-pointer-ring" width="58" height="58" viewBox="0 0 58 58" aria-hidden="true">
        <circle class="gesture-ring-bg" cx="29" cy="29" r="24" />
        <circle class="gesture-ring-fill" cx="29" cy="29" r="24" />
      </svg>
      <span class="gesture-pointer-dot"></span>
    `;
    this.ringFill = this.pointerEl.querySelector('.gesture-ring-fill');
    this._ringCircumference = 2 * Math.PI * 24;
    this.ringFill.style.strokeDasharray = `${this._ringCircumference.toFixed(2)}`;
    this.ringFill.style.strokeDashoffset = `${this._ringCircumference.toFixed(2)}`;
    parent.appendChild(this.pointerEl);

    // 首次开启摄像头 3 步图示引导浮层
    this._guideOverlay = this._buildOnboardingModal();
    this._guideOpen = false;
    parent.appendChild(this._guideOverlay);

    // 一次性手势充能预反馈环（0.35s 聚拢光环 + SVG 充能环，手势成立 <100ms 立刻显现）
    this.chargeEl = document.createElement('div');
    this.chargeEl.className = 'gesture-charge-ring';
    this.chargeEl.innerHTML = `
      <span class="gesture-charge-halo" aria-hidden="true"></span>
      <svg class="gesture-charge-svg" width="96" height="96" viewBox="0 0 96 96" aria-hidden="true">
        <circle class="gesture-charge-bg" cx="48" cy="48" r="36" />
        <circle class="gesture-charge-fill" cx="48" cy="48" r="36" />
      </svg>
      <span class="gesture-charge-label"></span>
    `;
    this.chargeHalo = this.chargeEl.querySelector('.gesture-charge-halo');
    this.chargeFill = this.chargeEl.querySelector('.gesture-charge-fill');
    this.chargeLabel = this.chargeEl.querySelector('.gesture-charge-label');
    this._chargeCircumference = 2 * Math.PI * 36;
    this.chargeFill.style.strokeDasharray = `${this._chargeCircumference.toFixed(2)}`;
    this.chargeFill.style.strokeDashoffset = `${this._chargeCircumference.toFixed(2)}`;
    this._chargeVisible = false;
    this._pointerVisible = false;
    parent.appendChild(this.chargeEl);
  }

  _buildOnboardingModal() {
    const overlay = document.createElement('div');
    overlay.className = 'gesture-guide-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', '摄像头手势三步引导');
    overlay.innerHTML = `
      <div class="gesture-guide-card">
        <div class="gesture-guide-head">
          <div>
            <h3>手势魔法 3 步上手</h3>
            <p class="gesture-guide-sub">画面仅在本机识别，不上传任何影像</p>
          </div>
          <button type="button" class="gesture-guide-skip" aria-label="跳过引导">跳过</button>
        </div>
        <div class="gesture-guide-steps">
          <div class="gesture-guide-step">
            <div class="gesture-guide-icon">${STEP1_SVG}</div>
            <div class="gesture-guide-num">① 张开手</div>
            <div class="gesture-guide-desc">稳定保持 0.35 秒<br/>圣诞树炸开成粉紫星云</div>
          </div>
          <div class="gesture-guide-step">
            <div class="gesture-guide-icon">${STEP2_SVG}</div>
            <div class="gesture-guide-num">② 食指停留</div>
            <div class="gesture-guide-desc">滑动拨动星空<br/>停在照片 0.75 秒打开大图</div>
          </div>
          <div class="gesture-guide-step">
            <div class="gesture-guide-icon">${STEP3_SVG}</div>
            <div class="gesture-guide-num">③ 握拳收回</div>
            <div class="gesture-guide-desc">握紧拳头凝聚星尘<br/>重新聚拢回圣诞树</div>
          </div>
        </div>
        <button type="button" class="gesture-guide-cta">开始体验 ✨</button>
      </div>
    `;

    const dismiss = (e) => {
      if (e) e.stopPropagation();
      this.hideOnboarding();
    };
    overlay.querySelector('.gesture-guide-skip').addEventListener('click', dismiss);
    overlay.querySelector('.gesture-guide-cta').addEventListener('click', dismiss);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) dismiss(e);
    });
    const stop = (e) => e.stopPropagation();
    overlay.addEventListener('pointerdown', stop);
    overlay.addEventListener('touchstart', stop, { passive: true });
    return overlay;
  }

  hasSeenOnboarding() {
    try {
      return window.localStorage.getItem(GUIDE_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  }

  markOnboardingSeen() {
    try {
      window.localStorage.setItem(GUIDE_STORAGE_KEY, '1');
    } catch {
      // 隐私模式下忽略存储失败
    }
  }

  showOnboarding({ force = false } = {}) {
    if (!force && this.hasSeenOnboarding()) return false;
    this.markOnboardingSeen();
    this._guideOpen = true;
    this._guideOverlay.classList.add('is-open');
    return true;
  }

  hideOnboarding() {
    this._guideOpen = false;
    this._guideOverlay.classList.remove('is-open');
  }

  get isOnboardingOpen() {
    return this._guideOpen;
  }

  /**
   * 顶部手势状态条（默认 0.8s 自动淡出，同类高频调用温和去抖避免反复闪烁）
   */
  show(label, durationMs = CONFIG.gestures?.bannerDurationMs ?? 800, { throttleSameMs = 0 } = {}) {
    if (!label) return;
    const now = performance.now();
    if (throttleSameMs > 0 && label === this._lastBannerText && now - this._lastBannerAt < throttleSameMs) {
      return;
    }
    this._lastBannerText = label;
    this._lastBannerAt = now;

    this.banner.textContent = label;
    this.banner.classList.add('is-visible');
    if (this._hideTimer) clearTimeout(this._hideTimer);
    this._hideTimer = setTimeout(() => {
      this.banner.classList.remove('is-visible');
      this._hideTimer = null;
    }, Math.max(500, durationMs));
  }

  hideBanner() {
    if (this._hideTimer) {
      clearTimeout(this._hideTimer);
      this._hideTimer = null;
    }
    this.banner.classList.remove('is-visible');
  }

  /**
   * 更新食指指尖发光光标（>=28px 粉白光点，纯 GPU translate3d 零重排）、0.3s 拖尾与 0.75s 停留选图进度环
   */
  updatePointer(clientX, clientY, dwellProgress01 = 0, hoveringPhoto = false) {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const now = performance.now();

    this.pointerEl.style.transform = `translate3d(${clientX.toFixed(1)}px, ${clientY.toFixed(1)}px, 0) translate(-50%, -50%) scale(1)`;
    if (!this._pointerVisible) {
      this._pointerVisible = true;
      this.pointerEl.classList.add('is-visible');
    }
    this.pointerEl.classList.toggle('is-photo-hover', Boolean(hoveringPhoto));

    const p = Math.max(0, Math.min(1, Number(dwellProgress01) || 0));
    const offset = this._ringCircumference * (1 - p);
    this.ringFill.style.strokeDashoffset = `${offset.toFixed(2)}`;

    // 记录 0.3 秒拖尾轨迹（过滤微小抖动，保证拖尾顺滑丝润）
    const trailMs = CONFIG.gestures?.pointing?.cursorTrailMs ?? 300;
    const last = this._trailHistory[this._trailHistory.length - 1];
    if (!last || Math.hypot(clientX - last.x, clientY - last.y) >= 3.5 || now - last.t >= 26) {
      this._trailHistory.push({ x: clientX, y: clientY, t: now });
      if (this._trailHistory.length > TRAIL_POOL_SIZE + 4) {
        this._trailHistory.shift();
      }
    }
    this._renderTrail(now, trailMs);
  }

  /**
   * 一次性手势充能预反馈（手势成立 <100ms 即刻显现：手心聚拢光环 + 0.35s 充能进度环）
   */
  updateChargeRing(clientX, clientY, progress01 = 0, gestureType = '') {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
    const p = Math.max(0.04, Math.min(1, Number(progress01) || 0));
    this.chargeEl.style.transform = `translate3d(${clientX.toFixed(1)}px, ${clientY.toFixed(1)}px, 0) translate(-50%, -50%)`;
    const offset = this._chargeCircumference * (1 - p);
    this.chargeFill.style.strokeDashoffset = `${offset.toFixed(2)}`;
    // 外光环随充能向手心聚拢收紧（1.62 -> 0.84）
    const haloScale = 1.62 - p * 0.78;
    this.chargeHalo.style.transform = `translate(-50%, -50%) scale(${haloScale.toFixed(3)})`;
    this.chargeHalo.style.opacity = (0.38 + p * 0.56).toFixed(3);

    const labelMap = {
      openPalm: '炸开星云',
      implode: '凝聚成树',
      lightboxClose: '关闭照片',
      heart: '双手比心',
      prayer: '星尘重生',
      victory: '准备合照',
      thumbUp: '圣诞祝福'
    };
    const nextLabel = labelMap[gestureType] || '';
    if (this.chargeLabel.textContent !== nextLabel) {
      this.chargeLabel.textContent = nextLabel;
    }
    if (!this._chargeVisible) {
      this._chargeVisible = true;
      this.chargeEl.classList.add('is-visible');
    }
  }

  hideChargeRing() {
    if (!this._chargeVisible) return;
    this._chargeVisible = false;
    this.chargeEl.classList.remove('is-visible');
    this.chargeFill.style.strokeDashoffset = `${this._chargeCircumference.toFixed(2)}`;
  }

  /**
   * 每帧调用以保证光标停止移动后拖尾也在 0.3 秒内丝滑淡出归零
   */
  tickTrail() {
    if (this._trailHistory.length === 0) return;
    const trailMs = CONFIG.gestures?.pointing?.cursorTrailMs ?? 300;
    this._renderTrail(performance.now(), trailMs);
  }

  _renderTrail(now, trailMs) {
    while (this._trailHistory.length > 0 && now - this._trailHistory[0].t > trailMs) {
      this._trailHistory.shift();
    }
    const len = this._trailHistory.length;
    for (let i = 0; i < TRAIL_POOL_SIZE; i += 1) {
      const node = this._trailNodes[i];
      // 从倒数第二个历史点开始画拖尾（最新点已是主光标）
      const histIdx = len - 2 - i;
      if (histIdx < 0) {
        node.style.opacity = '0';
        continue;
      }
      const pt = this._trailHistory[histIdx];
      const ageFrac = Math.max(0, Math.min(1, (now - pt.t) / Math.max(60, trailMs)));
      const life = 1 - ageFrac;
      const scale = 0.32 + life * 0.62;
      const alpha = life * life * 0.66;
      node.style.transform = `translate3d(${pt.x.toFixed(1)}px, ${pt.y.toFixed(1)}px, 0) translate(-50%, -50%) scale(${scale.toFixed(3)})`;
      node.style.opacity = alpha.toFixed(3);
    }
  }

  hidePointer() {
    this._pointerVisible = false;
    this.pointerEl.classList.remove('is-visible', 'is-photo-hover');
    this.ringFill.style.strokeDashoffset = `${this._ringCircumference.toFixed(2)}`;
    this._trailHistory.length = 0;
    for (let i = 0; i < TRAIL_POOL_SIZE; i += 1) {
      this._trailNodes[i].style.opacity = '0';
    }
  }

  dispose() {
    this.hideBanner();
    this.hidePointer();
    this.hideChargeRing();
    this.hideOnboarding();
    this.banner.remove();
    this.trailLayer.remove();
    this.pointerEl.remove();
    this.chargeEl.remove();
    this._guideOverlay.remove();
  }
}
