import { CONFIG } from '../config.js';

function isIOSDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
}

/**
 * 比耶（Victory）合照倒计时、快门闪白、1080×1440 竖版海报合成与保存/分享浮层：
 * - 屏幕中央 3-2-1 柔光倒计时 -> 快门闪白 + 音效
 * - 合成 1080×1440：夜空 + 实时 3D 圣诞树 + 人物抠像（MediaPipe selfie_segmenter，边缘带柔和粉白光晕；若不可用则降级为圆角相框） + 底部「Merry Christmas · 年份」
 * - 电脑/安卓支持直接下载；iOS 优先调用 navigator.share 分享图片，不可用则提示「长按图片保存」
 */
export class SelfiePosterModal {
  constructor(parent, toast, { onClose = null } = {}) {
    this.toast = toast;
    this.onClose = onClose;
    this.isBusy = false;
    this.isOpen = false;
    this._currentBlob = null;
    this._currentUrl = null;
    this._countdownTimers = [];

    // 1. 屏幕中央 3-2-1 倒计时层
    this.countdownEl = document.createElement('div');
    this.countdownEl.className = 'selfie-countdown';
    this.countdownEl.setAttribute('aria-live', 'assertive');
    parent.appendChild(this.countdownEl);

    // 2. 快门闪白幕
    this.flashEl = document.createElement('div');
    this.flashEl.className = 'selfie-flash';
    parent.appendChild(this.flashEl);

    // 3. 合照结果浮层
    this.overlay = document.createElement('div');
    this.overlay.className = 'selfie-modal-overlay';
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-modal', 'true');
    this.overlay.setAttribute('aria-label', '圣诞合照预览');

    this.overlay.innerHTML = `
      <div class="selfie-modal-card">
        <button type="button" class="glass-icon-btn selfie-close-btn" aria-label="关闭合照预览">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <path d="M18 6L6 18M6 6l12 12"/>
          </svg>
        </button>
        <div class="selfie-img-wrap">
          <img class="selfie-result-img" alt="圣诞树合照海报" />
        </div>
        <p class="selfie-ios-hint">长按上方图片即可保存到相册</p>
        <div class="selfie-actions">
          <button type="button" class="selfie-save-btn">保存合照</button>
          <button type="button" class="selfie-dismiss-btn">关闭</button>
        </div>
      </div>
    `;

    this.cardEl = this.overlay.querySelector('.selfie-modal-card');
    this.imgEl = this.overlay.querySelector('.selfie-result-img');
    this.iosHintEl = this.overlay.querySelector('.selfie-ios-hint');
    this.saveBtn = this.overlay.querySelector('.selfie-save-btn');
    this.closeBtn = this.overlay.querySelector('.selfie-close-btn');
    this.dismissBtn = this.overlay.querySelector('.selfie-dismiss-btn');

    const stop = (e) => e.stopPropagation();
    this.cardEl.addEventListener('pointerdown', stop);
    this.cardEl.addEventListener('touchstart', stop, { passive: true });

    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) this.close();
    });
    this.closeBtn.addEventListener('click', () => this.close());
    this.dismissBtn.addEventListener('click', () => this.close());
    this.saveBtn.addEventListener('click', () => this._handleSaveOrShare());

    this._onKeyDown = (e) => {
      if (this.isOpen && e.key === 'Escape') {
        this.close();
      }
    };
    window.addEventListener('keydown', this._onKeyDown);

    parent.appendChild(this.overlay);
  }

  /**
   * 启动完整 3-2-1 倒计时 -> 闪白快门 -> 1080×1440 合成 -> 弹出结果浮层
   */
  async startPhotoFlow({ renderFreshTreeFrame, getWebGLCanvas, getVideoElement, segmentSelfie, onShutter, onComplete }) {
    if (this.isBusy || this.isOpen) return false;
    this.isBusy = true;

    const totalSec = CONFIG.gestures.victory.countdownSec ?? 3;
    await this._runCountdown(totalSec);

    if (!this.isBusy) return false;

    // 播放快门声与短暂闪白
    if (onShutter) onShutter();
    this._triggerFlash();

    // 同步渲染一帧确保 WebGL 画布有完整最新内容
    if (renderFreshTreeFrame) renderFreshTreeFrame();
    const glCanvas = getWebGLCanvas ? getWebGLCanvas() : null;
    const videoEl = getVideoElement ? getVideoElement() : null;

    let posterBlob = null;
    try {
      posterBlob = await this._composePoster(glCanvas, videoEl, segmentSelfie);
    } catch {
      posterBlob = null;
    }

    this.isBusy = false;
    if (!posterBlob) {
      if (this.toast) this.toast.show('合照生成失败，请稍后重试');
      if (onComplete) onComplete(false);
      return false;
    }

    this._showResult(posterBlob);
    if (onComplete) onComplete(true);
    return true;
  }

  _runCountdown(seconds = 3) {
    return new Promise((resolve) => {
      this._clearCountdownTimers();
      let step = seconds;
      const tick = () => {
        if (!this.isBusy) {
          this.countdownEl.classList.remove('is-visible');
          resolve();
          return;
        }
        if (step <= 0) {
          this.countdownEl.classList.remove('is-visible');
          resolve();
          return;
        }
        this.countdownEl.textContent = String(step);
        this.countdownEl.classList.remove('is-pop');
        void this.countdownEl.offsetWidth;
        this.countdownEl.classList.add('is-visible', 'is-pop');
        step -= 1;
        const tid = setTimeout(tick, 920);
        this._countdownTimers.push(tid);
      };
      tick();
    });
  }

  _clearCountdownTimers() {
    for (const id of this._countdownTimers) clearTimeout(id);
    this._countdownTimers = [];
  }

  _triggerFlash() {
    this.flashEl.classList.remove('is-flashing');
    void this.flashEl.offsetWidth;
    this.flashEl.classList.add('is-flashing');
    setTimeout(() => {
      this.flashEl.classList.remove('is-flashing');
    }, 360);
  }

  /**
   * 合成 1080×1440 竖版圣诞合照海报
   */
  async _composePoster(glCanvas, videoEl, segmentSelfie) {
    const W = CONFIG.gestures.victory.posterWidth ?? 1080;
    const H = CONFIG.gestures.victory.posterHeight ?? 1440;

    const out = document.createElement('canvas');
    out.width = W;
    out.height = H;
    const ctx = out.getContext('2d');

    // 1. 深邃夜空背景 + 细腻粉白微星
    const bgGrad = ctx.createLinearGradient(0, 0, 0, H);
    bgGrad.addColorStop(0, '#04050c');
    bgGrad.addColorStop(0.55, '#070a16');
    bgGrad.addColorStop(1, '#020206');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // 2. 绘制 3D 圣诞树实时画面（居中裁切并稍微向左微偏以留出右侧人物合影空间）
    if (glCanvas && glCanvas.width > 0 && glCanvas.height > 0) {
      const srcW = glCanvas.width;
      const srcH = glCanvas.height;
      const targetAspect = W / (H * 0.92);
      const srcAspect = srcW / srcH;

      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcAspect > targetAspect) {
        sw = srcH * targetAspect;
        sx = (srcW - sw) * 0.5;
      } else {
        sh = srcW / targetAspect;
        sy = (srcH - sh) * 0.45;
      }

      const hasLiveVideo = Boolean(videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0);
      const treeShiftX = hasLiveVideo ? -W * 0.08 : 0;
      ctx.drawImage(glCanvas, sx, sy, sw, sh, treeShiftX, 0, W, H * 0.94);
    }

    // 3. 合成拍照人物：优先用 MediaPipe selfie_segmenter 抠像 + 边缘柔光晕，不可用时降级为圆角相框
    const hasLiveVideo = Boolean(videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0);
    if (hasLiveVideo) {
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const mirrorCam = document.createElement('canvas');
      mirrorCam.width = vw;
      mirrorCam.height = vh;
      const mctx = mirrorCam.getContext('2d');
      mctx.translate(vw, 0);
      mctx.scale(-1, 1);
      mctx.drawImage(videoEl, 0, 0, vw, vh);

      let mask = null;
      if (typeof segmentSelfie === 'function') {
        try {
          mask = await segmentSelfie(mirrorCam);
        } catch {
          mask = null;
        }
      }

      if (mask && mask.data && mask.width > 0 && mask.height > 0) {
        this._drawSegmentedPerson(ctx, mirrorCam, mask, W, H);
      } else {
        this._drawRoundedCameraFrame(ctx, mirrorCam, W, H);
      }
    } else {
      // 无摄像头调试模式下绘制精致粉金纪念角标，保证 1080×1440 合照流程完整可测
      this._drawFestiveWatermarkFrame(ctx, W, H);
    }

    // 4. 底部极细渐变暗托与克制高级文字「Merry Christmas · 当前年份」
    const footerGrad = ctx.createLinearGradient(0, H - 220, 0, H);
    footerGrad.addColorStop(0, 'rgba(3, 4, 10, 0)');
    footerGrad.addColorStop(1, 'rgba(3, 4, 10, 0.86)');
    ctx.fillStyle = footerGrad;
    ctx.fillRect(0, H - 220, W, 220);

    // 顶部细香槟粉微光装饰线
    ctx.strokeStyle = 'rgba(255, 225, 238, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(26, 26, W - 52, H - 52);

    const year = new Date().getFullYear();
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = "500 34px 'PingFang SC','HarmonyOS Sans SC','Microsoft YaHei',sans-serif";
    ctx.fillStyle = 'rgba(255, 238, 246, 0.92)';
    ctx.shadowColor = 'rgba(255, 210, 232, 0.45)';
    ctx.shadowBlur = 14;
    ctx.fillText(`Merry Christmas · ${year}`, W / 2, H - 76);
    ctx.restore();

    return new Promise((resolve) => {
      out.toBlob((blob) => resolve(blob), 'image/png', 0.94);
    });
  }

  /**
   * 用 MediaPipe selfie_segmenter 置信度掩码抠出人物并叠加柔和粉白边缘光晕放在树右侧
   */
  _drawSegmentedPerson(ctx, mirrorCam, mask, W, H) {
    const mw = mask.width;
    const mh = mask.height;

    // 将摄像头画面缩放到掩码分辨率以逐像素应用平滑羽化 alpha
    const personCanvas = document.createElement('canvas');
    personCanvas.width = mw;
    personCanvas.height = mh;
    const pctx = personCanvas.getContext('2d', { willReadFrequently: true });
    pctx.drawImage(mirrorCam, 0, 0, mw, mh);

    const imgData = pctx.getImageData(0, 0, mw, mh);
    const px = imgData.data;
    const mdata = mask.data;
    for (let i = 0; i < mdata.length; i += 1) {
      // 平滑 S 曲线羽化人像边缘
      const conf = mdata[i];
      const alpha = Math.max(0, Math.min(1, (conf - 0.32) / 0.36));
      px[i * 4 + 3] = Math.round(alpha * alpha * (3 - 2 * alpha) * 255);
    }
    pctx.putImageData(imgData, 0, 0);

    // 计算放置在圣诞树右侧下方的位置与比例
    const targetH = H * 0.44;
    const targetW = targetH * (mw / mh);
    const destX = W - targetW - 46;
    const destY = H - targetH - 128;

    // 先铺一层柔和粉白背光晕（增强融合感）
    ctx.save();
    ctx.shadowColor = 'rgba(255, 206, 230, 0.72)';
    ctx.shadowBlur = 32;
    ctx.drawImage(personCanvas, destX, destY, targetW, targetH);
    ctx.shadowBlur = 0;
    ctx.drawImage(personCanvas, destX, destY, targetW, targetH);
    ctx.restore();
  }

  /**
   * 抠像模型不可用时的优雅降级：柔和圆角磨砂相框放入镜像摄像头画面
   */
  _drawRoundedCameraFrame(ctx, mirrorCam, W, H) {
    const frameW = 340;
    const frameH = Math.round(frameW * (mirrorCam.height / Math.max(1, mirrorCam.width)));
    const x = W - frameW - 58;
    const y = H - frameH - 156;
    const r = 28;

    ctx.save();
    // 柔粉外发光
    ctx.shadowColor = 'rgba(255, 210, 232, 0.45)';
    ctx.shadowBlur = 28;
    this._roundRectPath(ctx, x - 8, y - 8, frameW + 16, frameH + 16, r + 6);
    ctx.fillStyle = 'rgba(255, 238, 246, 0.16)';
    ctx.fill();
    ctx.shadowBlur = 0;

    // 裁切圆角绘制摄像头画面
    this._roundRectPath(ctx, x, y, frameW, frameH, r);
    ctx.clip();
    ctx.drawImage(mirrorCam, x, y, frameW, frameH);
    ctx.restore();

    // 香槟粉细描边
    ctx.save();
    this._roundRectPath(ctx, x, y, frameW, frameH, r);
    ctx.strokeStyle = 'rgba(255, 233, 184, 0.65)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * 调试键盘无摄像头时的优雅纪念章点缀
   */
  _drawFestiveWatermarkFrame(ctx, W, H) {
    ctx.save();
    const cx = W - 165;
    const cy = H - 220;
    const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, 96);
    grad.addColorStop(0, 'rgba(255, 236, 210, 0.36)');
    grad.addColorStop(0.55, 'rgba(255, 180, 216, 0.16)');
    grad.addColorStop(1, 'rgba(255, 180, 216, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, 96, 0, Math.PI * 2);
    ctx.fill();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = "500 22px 'PingFang SC','HarmonyOS Sans SC','Microsoft YaHei',sans-serif";
    ctx.fillStyle = 'rgba(255, 233, 184, 0.85)';
    ctx.fillText('✦ 圣诞纪念 ✦', cx, cy);
    ctx.restore();
  }

  _roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  _showResult(blob) {
    this._revokeUrl();
    this._currentBlob = blob;
    this._currentUrl = URL.createObjectURL(blob);
    this.imgEl.src = this._currentUrl;

    const showIosTip = isIOSDevice() && !(typeof navigator.share === 'function');
    this.iosHintEl.classList.toggle('is-visible', showIosTip);
    this.saveBtn.textContent = isIOSDevice() && typeof navigator.share === 'function' ? '分享 / 保存' : '保存合照';

    this.isOpen = true;
    this.overlay.classList.add('is-open');
  }

  async _handleSaveOrShare() {
    if (!this._currentBlob) return;
    const year = new Date().getFullYear();
    const filename = `merry-christmas-${year}.png`;

    // iOS 优先用 navigator.share 分享图片；不支持时提示长按图片保存
    if (isIOSDevice()) {
      if (typeof navigator.share === 'function' && typeof File === 'function') {
        try {
          const file = new File([this._currentBlob], filename, { type: 'image/png' });
          if (!navigator.canShare || navigator.canShare({ files: [file] })) {
            await navigator.share({
              files: [file],
              title: `Merry Christmas · ${year}`
            });
            return;
          }
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      this.iosHintEl.classList.add('is-visible');
      if (this.toast) this.toast.show('请长按上方图片保存到相册', 2800);
      return;
    }

    // 电脑与安卓浏览器：触发直接下载
    const a = document.createElement('a');
    a.href = this._currentUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    if (this.toast) this.toast.show('合照已开始下载 ✨');
  }

  _revokeUrl() {
    if (this._currentUrl) {
      URL.revokeObjectURL(this._currentUrl);
      this._currentUrl = null;
    }
    this._currentBlob = null;
  }

  close() {
    const wasOpenOrBusy = this.isOpen || this.isBusy;
    this.isBusy = false;
    this._clearCountdownTimers();
    this.countdownEl.classList.remove('is-visible');
    this.isOpen = false;
    this.overlay.classList.remove('is-open');
    if (wasOpenOrBusy && typeof this.onClose === 'function') {
      this.onClose();
    }
    setTimeout(() => {
      if (!this.isOpen) {
        this.imgEl.removeAttribute('src');
        this._revokeUrl();
      }
    }, 280);
  }

  dispose() {
    this.close();
    window.removeEventListener('keydown', this._onKeyDown);
    this.countdownEl.remove();
    this.flashEl.remove();
    this.overlay.remove();
  }
}
