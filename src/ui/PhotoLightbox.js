import {
  clampPhotoAspect,
  computeAdaptiveFrameLayout,
  createDemoPhotoCanvas,
  createPlaceholderPhotoCanvas,
  renderPhotoFrameCanvas
} from '../utils/photoFrames.js';

const CLOSE_SVG = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">
    <line x1="18" y1="6" x2="6" y2="18"/>
    <line x1="6" y1="6" x2="18" y2="18"/>
  </svg>
`;

const PREV_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="15 18 9 12 15 6"/>
  </svg>
`;

const NEXT_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <polyline points="9 18 15 12 9 6"/>
  </svg>
`;

/**
 * 照片大图查看浮层（阶段 2 收尾补丁 2）：
 * - 共享元素打开（0.4s）：树上卡片隐藏后，浮层大图从该卡片的屏幕位置和大小平滑放大到居中，与镜头同步无叠影
 * - 共享元素关闭（0.3s）：浮层大图缩回该卡片在树上的屏幕位置和大小后，再显示树上卡片，与镜头回位同步无叠影
 * - 顺序切图：旧图先完全淡出（150ms），在不可见态替换相框与新图后再淡入（200ms），杜绝新旧叠影
 * - 统一无黑边自适应相框（浅色衬纸 <= 3% 短边、窗口 = 照片比例）
 */
export class PhotoLightbox {
  constructor(parent, { onCloseStart = null, onCloseComplete = null, onClose = null, onIndexChange = null } = {}) {
    this.onCloseStart = onCloseStart;
    this.onCloseComplete = onCloseComplete || onClose;
    this.onIndexChange = onIndexChange;

    this.photos = [];
    this.currentIndex = 0;
    this.isOpen = false;
    this._isClosing = false;
    this._isSwitching = false;
    this._loadToken = 0;
    this._flipTimer = null;
    this._switchTimer = null;
    this._switchEndTimer = null;

    this._swipeStartX = 0;
    this._swipeStartY = 0;
    this._swipePointerId = null;
    this._didSwipe = false;
    this._didSwipeTimer = null;
    this._gestureHoverTarget = null;
    // 大图后台 createImageBitmap 预解码缓存（离线解码不卡主线程，最多保留 16 张）
    this._decodedBitmaps = new Map();
    this._decodingUrls = new Set();
    this._predecodeQueue = [];
    this._predecodeRunning = false;
    this._disposed = false;

    this.overlay = document.createElement('div');
    this.overlay.className = 'lightbox-overlay';
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-modal', 'true');
    this.overlay.setAttribute('aria-label', '照片大图预览');

    this.overlay.innerHTML = `
      <div class="lightbox-backdrop" aria-hidden="true"></div>
      <div class="lightbox-topbar">
        <span class="lightbox-topbar-spacer" aria-hidden="true"></span>
        <span class="lightbox-counter"></span>
        <button type="button" class="glass-icon-btn lightbox-close" aria-label="关闭大图">${CLOSE_SVG}</button>
      </div>
      <button type="button" class="glass-icon-btn lightbox-nav lightbox-prev" aria-label="上一张">${PREV_SVG}</button>
      <div class="lightbox-stage">
        <div class="lightbox-framed-box">
          <div class="lightbox-shimmer" aria-hidden="true"></div>
          <img class="lightbox-photo" alt="圣诞树纪念照片" draggable="false" />
          <canvas class="lightbox-photo-canvas" aria-hidden="true"></canvas>
          <canvas class="lightbox-frame-canvas" aria-hidden="true"></canvas>
        </div>
        <p class="lightbox-caption"></p>
      </div>
      <button type="button" class="glass-icon-btn lightbox-nav lightbox-next" aria-label="下一张">${NEXT_SVG}</button>
    `;

    parent.appendChild(this.overlay);

    this.backdropEl = this.overlay.querySelector('.lightbox-backdrop');
    this.topbarEl = this.overlay.querySelector('.lightbox-topbar');
    this.counterEl = this.overlay.querySelector('.lightbox-counter');
    this.closeBtn = this.overlay.querySelector('.lightbox-close');
    this.prevBtn = this.overlay.querySelector('.lightbox-prev');
    this.nextBtn = this.overlay.querySelector('.lightbox-next');
    this.stageEl = this.overlay.querySelector('.lightbox-stage');
    this.framedBoxEl = this.overlay.querySelector('.lightbox-framed-box');
    this.shimmerEl = this.overlay.querySelector('.lightbox-shimmer');
    this.photoImg = this.overlay.querySelector('.lightbox-photo');
    this.photoCanvas = this.overlay.querySelector('.lightbox-photo-canvas');
    this.photoCanvasCtx = this.photoCanvas ? this.photoCanvas.getContext('2d') : null;
    this.frameCanvas = this.overlay.querySelector('.lightbox-frame-canvas');
    this.captionEl = this.overlay.querySelector('.lightbox-caption');

    this._onKeyDown = this._onKeyDown.bind(this);
    this._onResize = this._onResize.bind(this);
    this._bindEvents();
  }

  _clearTimers() {
    if (this._flipTimer) {
      clearTimeout(this._flipTimer);
      this._flipTimer = null;
    }
    if (this._switchTimer) {
      clearTimeout(this._switchTimer);
      this._switchTimer = null;
    }
    if (this._switchEndTimer) {
      clearTimeout(this._switchEndTimer);
      this._switchEndTimer = null;
    }
    if (this._didSwipeTimer) {
      clearTimeout(this._didSwipeTimer);
      this._didSwipeTimer = null;
    }
  }

  _markSwipeBriefly() {
    this._didSwipe = true;
    if (this._didSwipeTimer) clearTimeout(this._didSwipeTimer);
    this._didSwipeTimer = setTimeout(() => {
      this._didSwipe = false;
      this._didSwipeTimer = null;
    }, 180);
  }

  /**
   * 供手势模式食指光标命中检测（支持左右切换箭头与关闭按钮，带扩边容错）
   */
  getGestureHitControl(clientX, clientY, padPx = 28) {
    if (!this.isOpen || this._isClosing) return null;
    const hitEl = (el) => {
      if (!el || el.disabled || el.classList.contains('is-hidden')) return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      return (
        clientX >= r.left - padPx &&
        clientX <= r.right + padPx &&
        clientY >= r.top - padPx &&
        clientY <= r.bottom + padPx
      );
    };
    if (hitEl(this.prevBtn)) return 'prev';
    if (hitEl(this.nextBtn)) return 'next';
    if (hitEl(this.closeBtn)) return 'close';
    return null;
  }

  /**
   * 供手势模式停留 0.75s 期间高亮浮层内被指中的按钮（左右箭头/关闭）
   */
  setGestureHoverTarget(targetName = null) {
    if (this._gestureHoverTarget === targetName) return;
    this._gestureHoverTarget = targetName;
    this.prevBtn.classList.toggle('is-gesture-hover', targetName === 'prev');
    this.nextBtn.classList.toggle('is-gesture-hover', targetName === 'next');
    this.closeBtn.classList.toggle('is-gesture-hover', targetName === 'close');
  }

  _bindEvents() {
    this.closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close();
    });

    this.prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.step(-1);
    });

    this.nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.step(1);
    });

    // 点空白区域关闭（若刚完成左右滑动则不误触发关闭）
    this.overlay.addEventListener('click', (e) => {
      if (this._didSwipe) {
        this._didSwipe = false;
        return;
      }
      if (e.target === this.overlay || e.target === this.backdropEl || e.target === this.stageEl) {
        this.close();
      }
    });

    // 统一触摸/鼠标横向滑动切图（忽略按钮上的按下）
    this.overlay.addEventListener('pointerdown', (e) => {
      if (!this.isOpen || this._isClosing || this._swipePointerId !== null) return;
      this._didSwipe = false;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      this._swipePointerId = e.pointerId;
      this._swipeStartX = e.clientX;
      this._swipeStartY = e.clientY;
    });

    this.overlay.addEventListener('pointerup', (e) => {
      if (!this.isOpen || this._isClosing || e.pointerId !== this._swipePointerId) return;
      this._swipePointerId = null;
      const dx = e.clientX - this._swipeStartX;
      const dy = e.clientY - this._swipeStartY;
      if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        this._markSwipeBriefly();
        this.step(dx < 0 ? 1 : -1);
      }
    });

    this.overlay.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this._swipePointerId) {
        this._swipePointerId = null;
      }
    });

    // 兼容旧版 Safari 触摸滑动
    let touchX = 0;
    let touchY = 0;
    this.overlay.addEventListener(
      'touchstart',
      (e) => {
        if (!this.isOpen || this._isClosing || e.touches.length !== 1) return;
        this._didSwipe = false;
        touchX = e.touches[0].clientX;
        touchY = e.touches[0].clientY;
      },
      { passive: true }
    );
    this.overlay.addEventListener(
      'touchend',
      (e) => {
        if (!this.isOpen || this._isClosing || e.changedTouches.length !== 1 || this._didSwipe) return;
        const dx = e.changedTouches[0].clientX - touchX;
        const dy = e.changedTouches[0].clientY - touchY;
        if (Math.abs(dx) > 46 && Math.abs(dx) > Math.abs(dy) * 1.2) {
          this._markSwipeBriefly();
          this.step(dx < 0 ? 1 : -1);
        }
      },
      { passive: true }
    );

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('resize', this._onResize);
  }

  _onKeyDown(e) {
    if (!this.isOpen || this._isClosing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      this.step(-1);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      this.step(1);
    }
  }

  _onResize() {
    if (this.isOpen && !this._isClosing && this.photos[this.currentIndex]) {
      this._layoutFrameBox(this.photos[this.currentIndex]);
    }
  }

  /**
   * 共享元素打开：从树上卡片的屏幕矩形（sourceRect）在 0.4 秒内平滑放大至居中
   */
  open(photos, index = 0, { sourceRect = null, durationMs = 400 } = {}) {
    if (!Array.isArray(photos) || photos.length === 0) return;
    this._clearTimers();

    this.photos = photos;
    this.currentIndex = Math.max(0, Math.min(photos.length - 1, Math.floor(index) || 0));
    this.isOpen = true;
    this._isClosing = false;
    this._isSwitching = false;
    this._swipePointerId = null;
    this._didSwipe = false;

    this.overlay.classList.remove('is-closing');
    this.framedBoxEl.style.transition = 'none';
    this.framedBoxEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
    this.framedBoxEl.style.opacity = '1';

    // 先渲染当前帧（实图优先立刻填充已缓存缩略图再无感升级高清大图，确保第 0 帧即完整无空白）
    this._renderPhotoIntoBox(this.photos[this.currentIndex], { useThumbPreview: true });

    const dur = Math.max(0, Number(durationMs) || 0);
    if (sourceRect && sourceRect.valid && dur > 0) {
      // 测量居中目标矩形
      this.overlay.classList.add('is-mounted');
      const targetRect = this.framedBoxEl.getBoundingClientRect();
      const targetW = Math.max(1, targetRect.width);
      const targetH = Math.max(1, targetRect.height);
      const targetCx = targetRect.left + targetW * 0.5;
      const targetCy = targetRect.top + targetH * 0.5;

      const dx = sourceRect.cx - targetCx;
      const dy = sourceRect.cy - targetCy;
      const sx = Math.max(0.06, Math.min(1.25, sourceRect.width / targetW));
      const sy = Math.max(0.06, Math.min(1.25, sourceRect.height / targetH));

      this.framedBoxEl.style.transition = 'none';
      this.framedBoxEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      this.framedBoxEl.style.opacity = '1';

      // 强制回流，确保浏览器提交起始 FLIP 帧后再启动 0.4s 过渡
      void this.framedBoxEl.offsetWidth;

      this.overlay.style.setProperty('--lb-dur', `${dur}ms`);
      this.overlay.classList.add('is-open');
      this.framedBoxEl.style.transition = `transform ${dur}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${Math.round(dur * 0.45)}ms ease`;
      this.framedBoxEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';

      this._flipTimer = setTimeout(() => {
        this._flipTimer = null;
        if (this.isOpen && !this._isClosing) {
          this.framedBoxEl.style.transition = '';
        }
      }, dur + 20);
    } else {
      this.overlay.style.setProperty('--lb-dur', '0ms');
      this.overlay.classList.add('is-mounted', 'is-open');
      this.framedBoxEl.style.transition = '';
      this.framedBoxEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
      this.framedBoxEl.style.opacity = '1';
    }
  }

  /**
   * 顺序切换照片：旧图先完全淡出（150ms），在完全不可见时替换相框与新图，再淡入新图（200ms），彻底杜绝新旧叠影
   */
  step(delta) {
    if (!this.isOpen || this._isClosing || this.photos.length <= 1) return;
    const nextIdx = this.currentIndex + delta;
    if (nextIdx < 0 || nextIdx >= this.photos.length) return;

    this._clearTimers();
    this._loadToken += 1;
    const switchToken = this._loadToken;
    const direction = delta > 0 ? 1 : -1;
    this._isSwitching = true;

    // 阶段 1：旧图先彻底淡出到 0（150ms）
    const outDx = direction > 0 ? -28 : 28;
    this.framedBoxEl.style.transition = 'opacity 150ms ease-in, transform 150ms ease-in';
    this.framedBoxEl.style.opacity = '0';
    this.framedBoxEl.style.transform = `translate3d(${outDx}px, 0, 0) scale(0.98)`;

    this._switchTimer = setTimeout(() => {
      this._switchTimer = null;
      if (switchToken !== this._loadToken || !this.isOpen || this._isClosing) return;

      this.currentIndex = nextIdx;
      if (this.onIndexChange) {
        this.onIndexChange(this.currentIndex);
      }

      // 在完全不可见态（opacity=0）替换新相框与新图，杜绝旧图残留进新框造成叠影
      this._renderPhotoIntoBox(this.photos[this.currentIndex], { useThumbPreview: true });

      const inDx = direction > 0 ? 30 : -30;
      this.framedBoxEl.style.transition = 'none';
      this.framedBoxEl.style.opacity = '0';
      this.framedBoxEl.style.transform = `translate3d(${inDx}px, 0, 0) scale(0.985)`;
      void this.framedBoxEl.offsetWidth;

      // 阶段 2：新图平滑淡入并滑回居中（200ms，总计 0.35s）
      this.framedBoxEl.style.transition =
        'opacity 200ms cubic-bezier(0.22, 1, 0.36, 1), transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
      this.framedBoxEl.style.opacity = '1';
      this.framedBoxEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';

      this._switchEndTimer = setTimeout(() => {
        this._switchEndTimer = null;
        this._isSwitching = false;
        if (this.isOpen && !this._isClosing) {
          this.framedBoxEl.style.transition = '';
        }
      }, 215);
    }, 155);
  }

  /**
   * 共享元素关闭（0.3s）：浮层大图缩回该卡片在树上的屏幕位置与大小后，再通知恢复树上卡片显示
   */
  close({ targetRect = null, durationMs = 300 } = {}) {
    if (!this.isOpen || this._isClosing) return;

    this._clearTimers();
    this.setGestureHoverTarget(null);
    this.isOpen = false;
    this._isClosing = true;
    this._isSwitching = false;
    this._loadToken += 1;
    this._swipePointerId = null;

    const closeInfo = this.onCloseStart ? this.onCloseStart(this.currentIndex) : null;
    const rect = targetRect || (closeInfo && closeInfo.targetRect) || null;
    const dur = Math.max(0, Number((closeInfo && closeInfo.durationMs) ?? durationMs) || 300);

    const finalize = () => {
      this._flipTimer = null;
      this._isClosing = false;
      this.overlay.classList.remove('is-open', 'is-closing', 'is-mounted');
      this.framedBoxEl.style.transition = 'none';
      this.framedBoxEl.style.transform = 'translate3d(0, 0, 0) scale(1, 1)';
      this.framedBoxEl.style.opacity = '1';
      if (this.onCloseComplete) {
        this.onCloseComplete();
      }
    };

    if (dur <= 0) {
      finalize();
      return;
    }

    const curBox = this.framedBoxEl.getBoundingClientRect();
    const curW = Math.max(1, curBox.width);
    const curH = Math.max(1, curBox.height);
    const curCx = curBox.left + curW * 0.5;
    const curCy = curBox.top + curH * 0.5;

    this.overlay.style.setProperty('--lb-dur', `${dur}ms`);
    this.overlay.classList.add('is-closing');

    if (rect && rect.valid) {
      const dx = rect.cx - curCx;
      const dy = rect.cy - curCy;
      const sx = Math.max(0.06, Math.min(1.25, rect.width / curW));
      const sy = Math.max(0.06, Math.min(1.25, rect.height / curH));

      this.framedBoxEl.style.transition = `transform ${dur}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${dur}ms ease-in`;
      this.framedBoxEl.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
      this.framedBoxEl.style.opacity = '0.96';
    } else {
      // 若切换到了位于树背面的卡片，平滑向树中心轻缩淡出
      this.framedBoxEl.style.transition = `transform ${dur}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${dur}ms ease`;
      this.framedBoxEl.style.transform = 'translate3d(0, 0, 0) scale(0.32, 0.32)';
      this.framedBoxEl.style.opacity = '0';
    }

    this._flipTimer = setTimeout(finalize, dur + 16);
  }

  _layoutFrameBox(photo) {
    const layout = computeAdaptiveFrameLayout(photo.width || 1000, photo.height || 1000, 1.0);

    const isMobile = window.innerWidth <= 680;
    const maxW = Math.min(window.innerWidth * (isMobile ? 0.88 : 0.72), 780);
    const maxH = Math.min(window.innerHeight * (isMobile ? 0.66 : 0.76), 760);

    let boxW = maxW;
    let boxH = boxW / layout.outerAspect;
    if (boxH > maxH) {
      boxH = maxH;
      boxW = boxH * layout.outerAspect;
    }
    boxW = Math.round(Math.max(180, boxW));
    boxH = Math.round(Math.max(180, boxH));

    this.framedBoxEl.style.width = `${boxW}px`;
    this.framedBoxEl.style.height = `${boxH}px`;

    // 以与 3D 卡片完全一致的固定边框、<=3% 浅色衬纸与窗口比例重绘高清晰相框
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(boxW * scale);
    const ch = Math.round(boxH * scale);
    const pxScaleX = cw / layout.outerW;
    const pxScaleY = ch / layout.outerH;
    const padSpec = {
      padLeft: layout.padLeft * pxScaleX,
      padRight: layout.padRight * pxScaleX,
      padTop: layout.padTop * pxScaleY,
      padBottom: layout.padBottom * pxScaleY
    };

    const { canvas, windowRect } = renderPhotoFrameCanvas(photo.frame, cw, ch, padSpec);

    this.frameCanvas.width = cw;
    this.frameCanvas.height = ch;
    const ctx = this.frameCanvas.getContext('2d');
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(canvas, 0, 0);

    // 照片外扩充足出血量压在不透明浅色衬纸后方，数学上彻底杜绝任何黑边、灰边与圆角露底
    const bleedX = Math.max(4, Math.round(padSpec.padLeft * 0.45));
    const bleedY = Math.max(4, Math.round(padSpec.padTop * 0.45));
    const x0 = Math.max(0, windowRect.x - bleedX);
    const y0 = Math.max(0, windowRect.y - bleedY);
    const x1 = Math.min(cw, windowRect.x + windowRect.w + bleedX);
    const y1 = Math.min(ch, windowRect.y + windowRect.h + bleedY);

    const leftPct = (x0 / cw) * 100;
    const topPct = (y0 / ch) * 100;
    const widthPct = ((x1 - x0) / cw) * 100;
    const heightPct = ((y1 - y0) / ch) * 100;

    this.photoImg.style.left = `${leftPct.toFixed(3)}%`;
    this.photoImg.style.top = `${topPct.toFixed(3)}%`;
    this.photoImg.style.width = `${widthPct.toFixed(3)}%`;
    this.photoImg.style.height = `${heightPct.toFixed(3)}%`;

    if (this.photoCanvas) {
      this.photoCanvas.style.left = this.photoImg.style.left;
      this.photoCanvas.style.top = this.photoImg.style.top;
      this.photoCanvas.style.width = this.photoImg.style.width;
      this.photoCanvas.style.height = this.photoImg.style.height;
    }

    this.shimmerEl.style.left = this.photoImg.style.left;
    this.shimmerEl.style.top = this.photoImg.style.top;
    this.shimmerEl.style.width = this.photoImg.style.width;
    this.shimmerEl.style.height = this.photoImg.style.height;
  }

  async _resolveFullUrl(photoOrUrl) {
    if (!photoOrUrl) return '';
    if (typeof photoOrUrl === 'string') return photoOrUrl;
    if (photoOrUrl.full) return photoOrUrl.full;
    if (typeof photoOrUrl.resolveFull === 'function') {
      const url = await photoOrUrl.resolveFull();
      if (url) {
        photoOrUrl.full = url;
        return url;
      }
    }
    return '';
  }

  /**
   * 使用 createImageBitmap 离主线程预解码单张大图（支持自动一次性解密 .enc 为内存 blob URL），点开瞬间零阻塞
   */
  async predecodeUrl(photoOrUrl) {
    if (!photoOrUrl || this._disposed || typeof createImageBitmap !== 'function') return null;
    const cacheKey =
      typeof photoOrUrl === 'string'
        ? photoOrUrl
        : photoOrUrl.fullEncUrl || photoOrUrl.full || photoOrUrl.id || '';
    if (!cacheKey) return null;
    if (this._decodedBitmaps.has(cacheKey)) return this._decodedBitmaps.get(cacheKey);
    if (this._decodingUrls.has(cacheKey)) return null;
    this._decodingUrls.add(cacheKey);
    try {
      const url = await this._resolveFullUrl(photoOrUrl);
      if (!url || this._disposed) return null;
      const res = await fetch(url);
      if (!res.ok) return null;
      const blob = await res.blob();
      if (this._disposed) return null;
      const bitmap = await createImageBitmap(blob);
      if (this._disposed) {
        bitmap.close();
        return null;
      }
      if (this._decodedBitmaps.size >= 16) {
        const oldestKey = this._decodedBitmaps.keys().next().value;
        const oldest = this._decodedBitmaps.get(oldestKey);
        if (oldest && typeof oldest.close === 'function') oldest.close();
        this._decodedBitmaps.delete(oldestKey);
      }
      this._decodedBitmaps.set(cacheKey, bitmap);
      return bitmap;
    } catch {
      return null;
    } finally {
      this._decodingUrls.delete(cacheKey);
    }
  }

  /**
   * 主场景稳定后在浏览器空闲期逐张预解密并预解码大图（每张整个会话只解密一次，不抢主线程帧预算）
   */
  scheduleIdlePredecode(photos = []) {
    if (this._disposed || !Array.isArray(photos) || typeof createImageBitmap !== 'function') return;
    this._predecodeQueue = photos.filter((p) => {
      if (!p || p.isDemo || p.isPlaceholder) return false;
      const key = p.fullEncUrl || p.full || p.id || '';
      return Boolean((p.full || typeof p.resolveFull === 'function') && key && !this._decodedBitmaps.has(key));
    });
    if (this._predecodeRunning || this._predecodeQueue.length === 0) return;
    this._predecodeRunning = true;

    const pump = () => {
      if (this._disposed || this._predecodeQueue.length === 0) {
        this._predecodeRunning = false;
        return;
      }
      const nextItem = this._predecodeQueue.shift();
      this.predecodeUrl(nextItem).finally(() => {
        if (this._disposed || this._predecodeQueue.length === 0) {
          this._predecodeRunning = false;
          return;
        }
        if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
          window.requestIdleCallback(pump, { timeout: 1500 });
        } else {
          setTimeout(pump, 220);
        }
      });
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(pump, { timeout: 1800 });
    } else {
      setTimeout(pump, 300);
    }
  }

  _drawBitmapToCanvas(bitmap) {
    if (!this.photoCanvas || !this.photoCanvasCtx || !bitmap) return false;
    const rect = this.photoCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const dstW = Math.max(2, Math.round((rect.width || 600) * dpr));
    const dstH = Math.max(2, Math.round((rect.height || 600) * dpr));
    if (this.photoCanvas.width !== dstW || this.photoCanvas.height !== dstH) {
      this.photoCanvas.width = dstW;
      this.photoCanvas.height = dstH;
    }
    const srcW = bitmap.width;
    const srcH = bitmap.height;
    const srcAspect = srcW / Math.max(1, srcH);
    const dstAspect = dstW / Math.max(1, dstH);
    let sx = 0;
    let sy = 0;
    let sw = srcW;
    let sh = srcH;
    if (srcAspect > dstAspect) {
      sw = srcH * dstAspect;
      sx = (srcW - sw) * 0.5;
    } else if (srcAspect < dstAspect) {
      sh = srcW / dstAspect;
      sy = (srcH - sh) * 0.5;
    }
    this.photoCanvasCtx.clearRect(0, 0, dstW, dstH);
    this.photoCanvasCtx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dstW, dstH);
    this.photoCanvas.classList.add('is-visible');
    return true;
  }

  _hidePhotoCanvas() {
    if (this.photoCanvas) {
      this.photoCanvas.classList.remove('is-visible');
    }
  }

  _setPlaceholderImage(index, photo) {
    const aspect = clampPhotoAspect(photo?.width, photo?.height);
    const cw = aspect >= 1 ? 760 : Math.round(760 * aspect);
    const ch = aspect >= 1 ? Math.round(760 / aspect) : 760;
    const fallbackCanvas = createPlaceholderPhotoCanvas(index, cw, ch);
    this.photoImg.src = fallbackCanvas.toDataURL('image/png');
    this.photoImg.classList.add('is-loaded');
    this.shimmerEl.classList.remove('is-loading');
  }

  _setDemoImage(photo) {
    const rawW = photo.width || 768;
    const rawH = photo.height || 960;
    const longPx = 920;
    const cw = rawW >= rawH ? longPx : Math.max(240, Math.round((longPx * rawW) / rawH));
    const ch = rawH > rawW ? longPx : Math.max(240, Math.round((longPx * rawH) / rawW));
    const demoCanvas = createDemoPhotoCanvas(photo.demoIndex ?? this.currentIndex, cw, ch);
    this.photoImg.src = demoCanvas.toDataURL('image/png');
    this.photoImg.alt = photo.caption || `演示照片 ${this.currentIndex + 1}`;
    this.photoImg.classList.add('is-loaded');
    this.shimmerEl.classList.remove('is-loading');
  }

  _syncBoundaryArrows() {
    const isFirst = this.currentIndex <= 0;
    const isLast = this.currentIndex >= this.photos.length - 1;

    this.prevBtn.classList.toggle('is-hidden', isFirst);
    this.prevBtn.disabled = isFirst;
    this.prevBtn.setAttribute('aria-hidden', String(isFirst));

    this.nextBtn.classList.toggle('is-hidden', isLast);
    this.nextBtn.disabled = isLast;
    this.nextBtn.setAttribute('aria-hidden', String(isLast));
  }

  _renderPhotoIntoBox(photo, { useThumbPreview = true } = {}) {
    if (!photo) return;

    this._loadToken += 1;
    const token = this._loadToken;

    // 顶部简洁居中序号，如 "3/12"，不显示相框名称
    this.counterEl.textContent = `${this.currentIndex + 1}/${this.photos.length}`;
    this._syncBoundaryArrows();

    if (photo.caption && photo.caption.trim()) {
      this.captionEl.textContent = photo.caption.trim();
      this.captionEl.classList.add('is-visible');
    } else {
      this.captionEl.textContent = '';
      this.captionEl.classList.remove('is-visible');
    }

    this._layoutFrameBox(photo);
    this._hidePhotoCanvas();

    if (photo.isDemo) {
      this._setDemoImage(photo);
      return;
    }

    const hasFullSource = Boolean(photo.full || typeof photo.resolveFull === 'function');
    if (photo.isPlaceholder || !hasFullSource) {
      this._setPlaceholderImage(this.currentIndex, photo);
      return;
    }

    // 顺手提前后台预解密/预解码相邻上一张 / 下一张，切图零延迟
    const prevP = this.photos[this.currentIndex - 1];
    const nextP = this.photos[this.currentIndex + 1];
    if (prevP && (prevP.full || typeof prevP.resolveFull === 'function')) this.predecodeUrl(prevP);
    if (nextP && (nextP.full || typeof nextP.resolveFull === 'function')) this.predecodeUrl(nextP);

    const cacheKey = photo.fullEncUrl || photo.full || photo.id || '';
    // 优先命中已用 createImageBitmap 预解码的位图（零主线程图片解码卡顿）
    const cachedBitmap = cacheKey ? this._decodedBitmaps.get(cacheKey) : null;
    if (cachedBitmap) {
      const manifestAspect = clampPhotoAspect(photo.width, photo.height);
      const realAspect = clampPhotoAspect(cachedBitmap.width, cachedBitmap.height);
      if (Math.abs(manifestAspect - realAspect) > 0.01) {
        photo.width = cachedBitmap.width;
        photo.height = cachedBitmap.height;
        this._layoutFrameBox(photo);
      }
      this._drawBitmapToCanvas(cachedBitmap);
      this.photoImg.classList.remove('is-loaded');
      this.shimmerEl.classList.remove('is-loading');
      return;
    }

    // 未命中缓存时先立刻显示已解密缩略图防空白，再用 createImageBitmap 异步离主线程解密并解码大图后绘制
    if (useThumbPreview && photo.thumb) {
      this.photoImg.src = photo.thumb;
      this.photoImg.alt = photo.caption || '圣诞树纪念照片';
      this.photoImg.classList.add('is-loaded');
      this.shimmerEl.classList.remove('is-loading');
    } else {
      this.photoImg.removeAttribute('src');
      this.photoImg.classList.remove('is-loaded');
      this.shimmerEl.classList.add('is-loading');
    }

    if (typeof createImageBitmap === 'function') {
      this.predecodeUrl(photo).then((bitmap) => {
        if (token !== this._loadToken || (!this.isOpen && !this._isClosing)) return;
        if (bitmap) {
          const manifestAspect = clampPhotoAspect(photo.width, photo.height);
          const realAspect = clampPhotoAspect(bitmap.width, bitmap.height);
          if (Math.abs(manifestAspect - realAspect) > 0.01) {
            photo.width = bitmap.width;
            photo.height = bitmap.height;
            this._layoutFrameBox(photo);
          }
          this._drawBitmapToCanvas(bitmap);
          this.photoImg.classList.remove('is-loaded');
          this.shimmerEl.classList.remove('is-loading');
          return;
        }
        // 回退 <img>
        this._loadViaImgElement(photo, token);
      });
      return;
    }

    this._loadViaImgElement(photo, token);
  }

  _loadViaImgElement(photo, token) {
    const startLoad = (fullUrl) => {
      if (token !== this._loadToken || (!this.isOpen && !this._isClosing)) return;
      if (!fullUrl) {
        if (!photo.thumb) this._setPlaceholderImage(this.currentIndex, photo);
        return;
      }
      const loader = new Image();
      loader.decoding = 'async';
      loader.onload = () => {
        if (token !== this._loadToken || (!this.isOpen && !this._isClosing)) return;
        if (loader.naturalWidth > 0 && loader.naturalHeight > 0) {
          const manifestAspect = clampPhotoAspect(photo.width, photo.height);
          const realAspect = clampPhotoAspect(loader.naturalWidth, loader.naturalHeight);
          if (Math.abs(manifestAspect - realAspect) > 0.01) {
            photo.width = loader.naturalWidth;
            photo.height = loader.naturalHeight;
            this._layoutFrameBox(photo);
          }
        }
        this.photoImg.src = fullUrl;
        this.photoImg.alt = photo.caption || '圣诞树纪念照片';
        this.photoImg.classList.add('is-loaded');
        this.shimmerEl.classList.remove('is-loading');
      };
      loader.onerror = () => {
        if (token !== this._loadToken || (!this.isOpen && !this._isClosing)) return;
        if (!photo.thumb) {
          this._setPlaceholderImage(this.currentIndex, photo);
        }
      };
      loader.src = fullUrl;
    };

    if (photo.full) {
      startLoad(photo.full);
    } else {
      this._resolveFullUrl(photo).then(startLoad);
    }
  }

  dispose() {
    this._disposed = true;
    this._clearTimers();
    this._predecodeQueue.length = 0;
    for (const bmp of this._decodedBitmaps.values()) {
      try {
        if (bmp && typeof bmp.close === 'function') bmp.close();
      } catch {
        // ignore
      }
    }
    this._decodedBitmaps.clear();
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('resize', this._onResize);
    this.overlay.remove();
  }
}
