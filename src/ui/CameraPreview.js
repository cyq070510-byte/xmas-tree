const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17]
];

const EYE_OPEN_SVG = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M1.5 12s3.8-6.5 10.5-6.5S22.5 12 22.5 12s-3.8 6.5-10.5 6.5S1.5 12 1.5 12z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>
`;

const EYE_OFF_SVG = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M17.94 17.94A10.94 10.94 0 0 1 12 18.5C5.3 18.5 1.5 12 1.5 12a18.5 18.5 0 0 1 4.92-5.17"/>
    <path d="M9.9 5.7A10.9 10.9 0 0 1 12 5.5c6.7 0 10.5 6.5 10.5 6.5a18.6 18.6 0 0 1-2.55 3.45"/>
    <path d="M14.12 14.12a3 3 0 0 1-4.24-4.24"/>
    <line x1="2.5" y1="2.5" x2="21.5" y2="21.5"/>
  </svg>
`;

const PALM_INDICATOR_SVG = `
  <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M18 11V6a2 2 0 0 0-4 0v4"/>
    <path d="M14 10V4a2 2 0 0 0-4 0v6"/>
    <path d="M10 10.5V6a2 2 0 0 0-4 0v8"/>
    <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>
  </svg>
`;

/**
 * 左下角镜像摄像头小预览窗（默认隐藏 + 小眼睛切换按钮）：
 * - 摄像头开启后默认隐藏预览画面，不暴露摄像头影像，仅显示小眼睛按钮（手势识别在后台照常运行）
 * - 点击小眼睛按钮可随时展开/收起镜像预览窗与实时手部骨架，方便调试查看
 * - 隐藏与展开状态均绝不遮挡左下角极光滑杆及右下角摄像头/音乐/麦克风按钮
 * - 内置 iOS 必需的 playsinline muted autoplay，隐藏时保持视频流持续解码不卡顿
 */
export class CameraPreview {
  constructor(parent, { onVisibilityChange = null } = {}) {
    this.onVisibilityChange = onVisibilityChange;
    this.cameraActive = false;
    this.previewVisible = false;

    this.root = document.createElement('div');
    this.root.className = 'camera-preview-card';
    this.root.setAttribute('aria-label', '摄像头手势预览窗');

    this.video = document.createElement('video');
    this.video.className = 'camera-preview-video';
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('webkit-playsinline', '');
    this.video.muted = true;
    this.video.autoplay = true;

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'camera-preview-skeleton';
    this.canvas.width = 240;
    this.canvas.height = 180;
    this.ctx = this.canvas.getContext('2d');

    this.badge = document.createElement('div');
    this.badge.className = 'camera-preview-badge';
    this.badge.innerHTML = '<span class="camera-live-dot"></span><span class="camera-preview-status">手势识别中</span>';
    this.statusEl = this.badge.querySelector('.camera-preview-status');

    this.root.appendChild(this.video);
    this.root.appendChild(this.canvas);
    this.root.appendChild(this.badge);

    // 左下角极光滑杆上方的小眼睛切换按钮 + 旁边的小手掌识别状态灯（识别到手变亮、丢失变暗）
    this.toggleWrap = document.createElement('div');
    this.toggleWrap.className = 'camera-toggle-bar';

    this.toggleBtn = document.createElement('button');
    this.toggleBtn.type = 'button';
    this.toggleBtn.className = 'glass-icon-btn camera-preview-toggle';
    this.toggleBtn.setAttribute('aria-label', '显示摄像头骨架预览');
    this.toggleBtn.setAttribute('aria-pressed', 'false');
    this.toggleBtn.title = '显示/隐藏摄像头骨架预览';
    this.toggleBtn.innerHTML = `<span class="camera-toggle-icon">${EYE_OFF_SVG}</span><span class="camera-toggle-dot" aria-hidden="true"></span>`;
    this.toggleIconEl = this.toggleBtn.querySelector('.camera-toggle-icon');

    this.handIndicator = document.createElement('div');
    this.handIndicator.className = 'camera-hand-indicator';
    this.handIndicator.setAttribute('role', 'status');
    this.handIndicator.setAttribute('aria-label', '等待手势进入镜头');
    this.handIndicator.title = '手势识别状态（亮起表示已识别到手）';
    this.handIndicator.innerHTML = PALM_INDICATOR_SVG;
    this._handDetected = false;

    this.toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePreview();
    });

    // 阻止点击/触摸穿透到下层 3D 画布
    const stop = (e) => e.stopPropagation();
    this.root.addEventListener('pointerdown', stop);
    this.root.addEventListener('touchstart', stop, { passive: true });
    this.toggleBtn.addEventListener('pointerdown', stop);
    this.toggleBtn.addEventListener('touchstart', stop, { passive: true });

    this.toggleWrap.appendChild(this.toggleBtn);
    this.toggleWrap.appendChild(this.handIndicator);
    parent.appendChild(this.root);
    parent.appendChild(this.toggleWrap);
  }

  getVideoElement() {
    return this.video;
  }

  setStatusText(text) {
    if (this.statusEl) {
      this.statusEl.textContent = text;
    }
  }

  /**
   * 在模型加载/摄像头工作期间保持隐藏的 <video> 持续解码帧，不展示画面
   */
  setStreamLive(live) {
    this.root.classList.toggle('is-stream-live', Boolean(live));
  }

  /**
   * 摄像头开关联动：开启时默认隐藏预览窗并显示小眼睛按钮；关闭时全部收起
   */
  setCameraActive(active) {
    const isOn = Boolean(active);
    this.cameraActive = isOn;
    this.previewVisible = false;

    this.root.classList.toggle('is-stream-live', isOn);
    this.root.classList.remove('is-visible');
    this.toggleWrap.classList.toggle('is-visible', isOn);
    this.toggleBtn.classList.toggle('is-visible', isOn);
    this.toggleBtn.classList.remove('is-active');
    this.toggleBtn.setAttribute('aria-pressed', 'false');
    this.toggleBtn.setAttribute('aria-label', '显示摄像头骨架预览');
    if (this.toggleIconEl) {
      this.toggleIconEl.innerHTML = EYE_OFF_SVG;
    }
    this.setHandDetected(false);
    this.clearSkeleton();
    if (this.onVisibilityChange) {
      this.onVisibilityChange(false);
    }
  }

  /**
   * 实时更新手掌检测状态指示灯：识别到手变亮发粉金光，丢失变暗半透明
   */
  setHandDetected(detected) {
    const next = Boolean(detected) && this.cameraActive;
    if (this._handDetected === next) return;
    this._handDetected = next;
    this.handIndicator.classList.toggle('is-detected', next);
    this.handIndicator.setAttribute('aria-label', next ? '已识别到手部' : '等待手势进入镜头');
  }

  /**
   * 切换显示/隐藏预览窗（仅影响可见性与骨架绘制，不中断摄像头与手势识别）
   */
  setPreviewVisible(visible) {
    const next = Boolean(visible) && this.cameraActive;
    this.previewVisible = next;
    this.root.classList.toggle('is-visible', next);
    this.toggleBtn.classList.toggle('is-active', next);
    this.toggleBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
    this.toggleBtn.setAttribute('aria-label', next ? '隐藏摄像头骨架预览' : '显示摄像头骨架预览');
    if (this.toggleIconEl) {
      this.toggleIconEl.innerHTML = next ? EYE_OPEN_SVG : EYE_OFF_SVG;
    }
    if (!next) {
      this.clearSkeleton();
    }
    if (this.onVisibilityChange) {
      this.onVisibilityChange(next);
    }
  }

  togglePreview() {
    this.setPreviewVisible(!this.previewVisible);
    return this.previewVisible;
  }

  show() {
    this.setCameraActive(true);
  }

  hide() {
    this.setCameraActive(false);
  }

  clearSkeleton() {
    if (!this.ctx) return;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /**
   * 绘制镜像后的平滑手部骨架（预览窗隐藏时跳过绘制节省算力，展开时实时绘制）
   */
  drawLandmarks(smoothedHands = []) {
    if (!this.ctx || !this.previewVisible) return;
    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.clearRect(0, 0, w, h);
    if (!smoothedHands || smoothedHands.length === 0) return;

    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (const hand of smoothedHands) {
      if (!hand || hand.length < 21) continue;

      // 柔和粉白骨骼连线
      ctx.strokeStyle = 'rgba(255, 217, 232, 0.78)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (const [a, b] of HAND_CONNECTIONS) {
        ctx.moveTo(hand[a].x * w, hand[a].y * h);
        ctx.lineTo(hand[b].x * w, hand[b].y * h);
      }
      ctx.stroke();

      // 关键节点 + 指尖香槟金高亮
      for (let i = 0; i < hand.length; i += 1) {
        const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
        ctx.beginPath();
        ctx.fillStyle = isTip ? '#ffe9b8' : '#ffd9e8';
        ctx.arc(hand[i].x * w, hand[i].y * h, isTip ? 3.2 : 2.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  dispose() {
    this.hide();
    this.root.remove();
    this.toggleWrap.remove();
  }
}
