import { CONFIG } from '../config.js';
import { GestureClassifier } from './GestureClassifier.js';

/**
 * 检测微信 / QQ / 抖音 / 微博 / 钉钉等内置 WebView 浏览器
 */
export function detectInAppBrowser(uaStr = typeof navigator !== 'undefined' ? navigator.userAgent : '') {
  const ua = String(uaStr || '');
  return /MicroMessenger|QQ\/|MQQBrowser|Douyin|Aweme|BytedanceWebview|Weibo|DingTalk|FBAN|FBAV/i.test(ua);
}

/**
 * 摄像头手势控制器（Web Worker 异步推理 + 空闲预加载 + requestVideoFrameCallback 30Hz 零拷贝传帧）：
 * - 场景稳定 3 秒后通过 requestIdleCallback 在 Worker 内预加载 WASM 与手势模型（不请求摄像头权限）
 * - 点击摄像头按钮仅做 getUserMedia 并绑定 video，主线程卡顿 <50ms
 * - 主线程用 requestVideoFrameCallback + createImageBitmap(320×240) 零拷贝转移给 Worker，单帧背压防堆积
 * - 主线程绝不阻塞等待推理，只消费 Worker 异步回传的最新结果
 */
export class CameraGestureController {
  constructor({ onStatusChange, onFrameResult, onError, onPreloadProgress, getContextOptions } = {}) {
    this.onStatusChange = onStatusChange || null;
    this.onFrameResult = onFrameResult || null;
    this.onError = onError || null;
    this.onPreloadProgress = onPreloadProgress || null;
    this.getContextOptions = getContextOptions || null;

    this.classifier = new GestureClassifier();

    this.videoEl = null;
    this.stream = null;
    this.active = false;
    this.loading = false;
    this.paused = false;

    this._worker = null;
    this._workerReady = false;
    this._workerBusy = false;
    this._workerFailed = false;
    this._workerReadyPromise = null;
    this._resolveWorkerReady = null;
    this._rejectWorkerReady = null;
    this._preloadState = 'idle'; // 'idle' | 'loading' | 'ready' | 'error'
    this._preloadPct = 0;
    this._preloadStage = '';

    // 降级兜底（仅当浏览器不支持 Web Worker 或 Worker 初始化异常时才回退主线程）
    this._visionModule = null;
    this._filesetResolver = null;
    this._fallbackRecognizer = null;
    this._imageSegmenter = null;
    this._segmenterTried = false;
    this._delegate = 'CPU';

    this._targetHz = CONFIG.gestures.maxRecognizeHz ?? 30;
    this._lastCaptureMs = 0;
    this._lastVideoTime = -1;
    this._lastResultMs = 0;
    this._lastRvfcTickMs = 0;
    this._workerBusySinceMs = 0;
    this._bitmapInFlightSinceMs = 0;
    this._vfcHandle = 0;
    this._rafFallbackId = 0;
    this._watchdogTimerId = 0;
    this._bitmapInFlight = false;
    this._latestClassified = null;
    this._disposed = false;

    this._onWorkerMessage = this._onWorkerMessage.bind(this);
    this._onWorkerError = this._onWorkerError.bind(this);
  }

  setQualityTier(tier) {
    const tierCfg = CONFIG.quality.tiers[tier];
    this._targetHz = tierCfg?.recognizeHz ?? CONFIG.gestures.maxRecognizeHz ?? 30;
  }

  isPreloaded() {
    return this._preloadState === 'ready';
  }

  getPreloadInfo() {
    return {
      state: this._preloadState,
      pct: this._preloadPct,
      stage: this._preloadStage
    };
  }

  static isSupported() {
    if (typeof navigator === 'undefined') return false;
    return Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function');
  }

  attachVideoElement(videoEl) {
    this.videoEl = videoEl;
  }

  /**
   * 场景稳定 3 秒后调用：在 requestIdleCallback 中启动 Web Worker 预加载 WASM 与手势模型（不碰摄像头）
   */
  preloadInIdle() {
    if (this._disposed || this._preloadState !== 'idle') return;
    if (typeof Worker === 'undefined') return;

    const kickOff = () => {
      if (this._disposed || this._preloadState !== 'idle') return;
      this._ensureWorkerInit().catch(() => {
        // 静默留待点击摄像头时兜底提示
      });
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(kickOff, { timeout: 2000 });
    } else {
      setTimeout(kickOff, 120);
    }
  }

  _resolveAbsoluteUrl(relPath) {
    if (typeof document !== 'undefined' && document.baseURI) {
      return new URL(relPath, document.baseURI).href;
    }
    return new URL(relPath, window.location.href).href;
  }

  _ensureWorkerInit() {
    if (this._workerReady) return Promise.resolve(true);
    if (this._workerReadyPromise) return this._workerReadyPromise;
    if (this._workerFailed || typeof Worker === 'undefined') {
      return Promise.reject(new Error('Web Worker unavailable'));
    }

    this._preloadState = 'loading';
    this._preloadPct = 10;
    this._preloadStage = '启动识别线程…';
    if (this.onPreloadProgress) this.onPreloadProgress(this._preloadPct, this._preloadStage);

    this._workerReadyPromise = new Promise((resolve, reject) => {
      this._resolveWorkerReady = resolve;
      this._rejectWorkerReady = reject;

      try {
        this._worker = new Worker(new URL('./gestureWorker.js', import.meta.url), { type: 'module' });
        this._worker.addEventListener('message', this._onWorkerMessage);
        this._worker.addEventListener('error', this._onWorkerError);

        const wasmUrl = this._resolveAbsoluteUrl(CONFIG.gestures.wasmPath);
        const modelUrl = this._resolveAbsoluteUrl(CONFIG.gestures.gestureModelPath);
        this._worker.postMessage({ type: 'init', wasmUrl, modelUrl });
      } catch (err) {
        this._workerFailed = true;
        this._preloadState = 'error';
        this._workerReadyPromise = null;
        reject(err);
      }
    });

    return this._workerReadyPromise;
  }

  _onWorkerError(err) {
    this._workerFailed = true;
    this._workerReady = false;
    this._workerBusy = false;
    this._preloadState = 'error';
    if (this._rejectWorkerReady) {
      const rej = this._rejectWorkerReady;
      this._rejectWorkerReady = null;
      this._resolveWorkerReady = null;
      this._workerReadyPromise = null;
      rej(err);
    }
  }

  _onWorkerMessage(event) {
    if (this._disposed) return;
    const msg = event.data;
    if (!msg || !msg.type) return;

    if (msg.type === 'progress') {
      this._preloadPct = msg.pct ?? this._preloadPct;
      this._preloadStage = msg.stage || this._preloadStage;
      if (this.onPreloadProgress) {
        this.onPreloadProgress(this._preloadPct, this._preloadStage);
      }
      return;
    }

    if (msg.type === 'ready') {
      this._workerReady = true;
      this._delegate = msg.delegate || 'CPU';
      this._preloadState = 'ready';
      this._preloadPct = 100;
      this._preloadStage = '手势引擎就绪';
      if (this.onPreloadProgress) this.onPreloadProgress(100, this._preloadStage);
      if (this._resolveWorkerReady) {
        const res = this._resolveWorkerReady;
        this._resolveWorkerReady = null;
        this._rejectWorkerReady = null;
        res(true);
      }
      return;
    }

    if (msg.type === 'init-error') {
      this._onWorkerError(new Error(msg.message || 'Worker init failed'));
      return;
    }

    if (msg.type === 'dropped') {
      this._workerBusy = false;
      this._workerBusySinceMs = 0;
      return;
    }

    if (msg.type === 'frame-error') {
      // 若 Worker 推理连续异常，自动无感降级回主线程 CPU 识别，绝不静默卡死
      this._workerBusy = false;
      this._workerBusySinceMs = 0;
      this._workerFailed = true;
      this._workerReady = false;
      if (this.active && !this._fallbackRecognizer) {
        this._ensureMainThreadFallback().catch(() => {});
      }
      return;
    }

    if (msg.type === 'result') {
      this._workerBusy = false;
      this._workerBusySinceMs = 0;
      if (!this.active || this.paused) return;
      if (msg.delegate) this._delegate = msg.delegate;

      const nowMs = performance.now();
      const dt =
        this._lastResultMs > 0
          ? Math.min(0.12, Math.max(0.01, (nowMs - this._lastResultMs) / 1000))
          : 0.033;
      this._lastResultMs = nowMs;

      const ctx = this.getContextOptions ? this.getContextOptions() : {};
      const classified = this.classifier.process(msg, nowMs / 1000, dt, ctx);
      classified._meta = {
        captureMs: msg.captureMs || nowMs,
        inferMs: msg.inferMs || 0,
        doneMs: nowMs,
        delegate: msg.delegate || this._delegate
      };
      this._latestClassified = classified;

      if (this.onFrameResult) {
        this.onFrameResult(classified, msg);
      }
    }
  }

  /**
   * 仅在不支持 Worker 的极端环境下回退主线程 CPU 识别
   */
  async _ensureMainThreadFallback() {
    if (this._fallbackRecognizer) return this._fallbackRecognizer;
    if (!this._visionModule) {
      this._visionModule = await import('@mediapipe/tasks-vision');
    }
    if (!this._filesetResolver) {
      this._filesetResolver = await this._visionModule.FilesetResolver.forVisionTasks(
        CONFIG.gestures.wasmPath
      );
    }
    this._fallbackRecognizer = await this._visionModule.GestureRecognizer.createFromOptions(
      this._filesetResolver,
      {
        baseOptions: {
          modelAssetPath: CONFIG.gestures.gestureModelPath,
          delegate: 'CPU'
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.36,
        minHandPresenceConfidence: 0.36,
        minTrackingConfidence: 0.36
      }
    );
    this._delegate = 'CPU-Main';
    return this._fallbackRecognizer;
  }

  /**
   * 点击摄像头按钮启动：Worker 已预热时仅做 getUserMedia + video.play()，零主线程模型卡顿
   */
  async start({ customStream = null } = {}) {
    if (this.active || this.loading) return true;

    if (!customStream && detectInAppBrowser()) {
      this._emitError('in-app', '请点右上角···选择在浏览器中打开，再开启摄像头');
      return false;
    }

    if (!customStream && !CameraGestureController.isSupported()) {
      const insecure =
        typeof window !== 'undefined' &&
        window.location &&
        window.location.protocol !== 'https:' &&
        window.location.hostname !== 'localhost' &&
        window.location.hostname !== '127.0.0.1';
      this._emitError(
        'unsupported',
        insecure
          ? '手机开启摄像头需使用 HTTPS 访问，其余功能可正常使用'
          : '当前浏览器不支持摄像头，其余功能照常可用'
      );
      return false;
    }

    this.loading = true;
    if (this.onStatusChange) {
      this.onStatusChange('loading', { preloaded: this._workerReady, pct: this._preloadPct });
    }

    // 1. 若预加载尚未启动则并发在 Worker 中发起（绝不卡主线程），同时立刻执行 getUserMedia
    const workerPromise = this._workerReady
      ? Promise.resolve(true)
      : this._ensureWorkerInit().catch(() => false);

    let stream = customStream;
    if (!stream) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: CONFIG.gestures.videoIdealWidth },
            height: { ideal: CONFIG.gestures.videoIdealHeight },
            frameRate: { ideal: CONFIG.gestures.videoIdealFps }
          },
          audio: false
        });
      } catch (err) {
        this.loading = false;
        this._handleGumError(err);
        return false;
      }
    }

    if (this._disposed) {
      for (const t of stream.getTracks()) t.stop();
      this.loading = false;
      return false;
    }

    this.stream = stream;
    if (this.videoEl) {
      this.videoEl.srcObject = stream;
      this.videoEl.setAttribute('playsinline', '');
      this.videoEl.setAttribute('webkit-playsinline', '');
      this.videoEl.muted = true;
      this.videoEl.autoplay = true;
      try {
        await this.videoEl.play();
      } catch {
        // 忽略偶发 AbortError
      }
    }

    // 2. 等待已在后台运行的 Worker 就绪（预加载完成时此处 0ms 直接通过）
    const workerOk = await workerPromise;
    if (!workerOk) {
      try {
        await this._ensureMainThreadFallback();
      } catch {
        this.loading = false;
        this.stop();
        this._emitError(
          'model-failed',
          '手势模型加载失败，请确认 public/models/gesture_recognizer.task 已就位'
        );
        return false;
      }
    }

    if (this._disposed || !this.stream) {
      this.loading = false;
      return false;
    }

    this.loading = false;
    this.active = true;
    this.paused = false;
    this._workerBusy = false;
    this._bitmapInFlight = false;
    this._lastCaptureMs = 0;
    this._lastVideoTime = -1;
    this._lastResultMs = performance.now();
    this.classifier.reset();
    this._startFrameCaptureLoop();

    if (this.onStatusChange) {
      this.onStatusChange('active', { delegate: this._delegate, worker: this._workerReady });
    }
    return true;
  }

  _handleGumError(err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
      this._emitError('permission-denied', '未开启摄像头权限，可在浏览器地址栏允许后重试');
    } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      this._emitError('no-camera', '未检测到可用摄像头，其余功能照常可用');
    } else if (name === 'NotReadableError' || name === 'TrackStartError') {
      this._emitError('busy', '摄像头正被其他应用占用，关闭后重试');
    } else {
      this._emitError('camera-error', '摄像头启动失败，手机端请用 HTTPS 访问并重试');
    }
  }

  _emitError(code, message) {
    if (this.onStatusChange) this.onStatusChange('off');
    if (this.onError) this.onError(code, message);
  }

  /**
   * 供「比耶合照」按需懒加载自拍抠像模型（缺失或失败时返回 null，由合照模块降级为圆角相框）
   */
  async segmentSelfieFrame(videoOrCanvas) {
    if (!videoOrCanvas) return null;
    if (!this._imageSegmenter && !this._segmenterTried) {
      this._segmenterTried = true;
      try {
        if (!this._visionModule) {
          this._visionModule = await import('@mediapipe/tasks-vision');
        }
        if (!this._filesetResolver) {
          this._filesetResolver = await this._visionModule.FilesetResolver.forVisionTasks(
            CONFIG.gestures.wasmPath
          );
        }
        this._imageSegmenter = await this._visionModule.ImageSegmenter.createFromOptions(
          this._filesetResolver,
          {
            baseOptions: {
              modelAssetPath: CONFIG.gestures.selfieModelPath,
              delegate: 'CPU'
            },
            runningMode: 'IMAGE',
            outputCategoryMask: false,
            outputConfidenceMasks: true
          }
        );
      } catch {
        this._imageSegmenter = null;
        return null;
      }
    }

    if (!this._imageSegmenter) return null;
    try {
      const res = this._imageSegmenter.segment(videoOrCanvas);
      const mask = res?.confidenceMasks?.[0];
      if (!mask) return null;
      const w = mask.width;
      const h = mask.height;
      const data = new Float32Array(mask.getAsFloat32Array());
      if (typeof mask.close === 'function') mask.close();
      if (typeof res.close === 'function') res.close();
      return { width: w, height: h, data };
    } catch {
      return null;
    }
  }

  /**
   * 优先使用 HTMLVideoElement.requestVideoFrameCallback 取帧（30Hz），并搭配 66ms 保活心跳防隐藏预览窗 rVFC 节流停顿；
   * 仅允许 1 帧在途（单帧背压 + 1.5s 超时看门狗防死锁），主线程绝不阻塞等待推理
   */
  _startFrameCaptureLoop() {
    this._stopFrameCaptureLoop();
    const video = this.videoEl;
    if (!video) return;

    const hasRvfc = typeof video.requestVideoFrameCallback === 'function';
    this._lastRvfcTickMs = 0;

    const onFrame = () => {
      this._vfcHandle = 0;
      this._rafFallbackId = 0;
      if (!this.active || this._disposed) return;

      const curMs = performance.now();
      this._lastRvfcTickMs = curMs;
      this._maybeDispatchVideoFrame(curMs);

      if (this.active && !this._disposed) {
        if (hasRvfc) {
          this._vfcHandle = video.requestVideoFrameCallback(onFrame);
        } else {
          this._rafFallbackId = requestAnimationFrame(onFrame);
        }
      }
    };

    if (hasRvfc) {
      this._vfcHandle = video.requestVideoFrameCallback(onFrame);
    } else {
      this._rafFallbackId = requestAnimationFrame(onFrame);
    }

    // 关键保活看门狗：预览窗隐藏（极小低透明）时部分 Chrome 版本会节流 rVFC；
    // 若 rVFC 超过 75ms 未回调，由定时心跳无缝接管取帧，确保后台手势识别 100% 持续响应
    this._watchdogTimerId = setInterval(() => {
      if (!this.active || this.paused || this._disposed) return;
      const nowMs = performance.now();
      if (this._workerBusy && this._workerBusySinceMs > 0 && nowMs - this._workerBusySinceMs > 1500) {
        this._workerBusy = false;
        this._workerBusySinceMs = 0;
      }
      if (this._bitmapInFlight && this._bitmapInFlightSinceMs > 0 && nowMs - this._bitmapInFlightSinceMs > 1500) {
        this._bitmapInFlight = false;
        this._bitmapInFlightSinceMs = 0;
      }
      if (nowMs - this._lastRvfcTickMs >= 75) {
        this._maybeDispatchVideoFrame(nowMs);
      }
    }, 50);
  }

  _stopFrameCaptureLoop() {
    if (this._watchdogTimerId) {
      clearInterval(this._watchdogTimerId);
      this._watchdogTimerId = 0;
    }
    if (this._vfcHandle && this.videoEl && typeof this.videoEl.cancelVideoFrameCallback === 'function') {
      try {
        this.videoEl.cancelVideoFrameCallback(this._vfcHandle);
      } catch {
        // ignore
      }
      this._vfcHandle = 0;
    }
    if (this._rafFallbackId) {
      cancelAnimationFrame(this._rafFallbackId);
      this._rafFallbackId = 0;
    }
  }

  _maybeDispatchVideoFrame(nowMs) {
    if (!this.active || this.paused || !this.videoEl) return;
    if (this.videoEl.readyState < 2 || this.videoEl.videoWidth <= 0) return;

    const minIntervalMs = 1000 / Math.max(10, this._targetHz || 30);
    // 放宽抖动门槛至 0.65× 周期，避免 30fps 摄像头因 ±5ms 采集抖动被误丢半数帧
    if (nowMs - this._lastCaptureMs < minIntervalMs * 0.65) return;

    const curVideoTime = this.videoEl.currentTime;
    if (curVideoTime === this._lastVideoTime && nowMs - this._lastCaptureMs < 220) return;

    // Web Worker 路径（默认）：createImageBitmap 降采样到 256×192（兼顾双手指尖精度与稳定 CPU 高频推理）零拷贝传给 Worker
    if (this._worker && this._workerReady) {
      if (this._workerBusy || this._bitmapInFlight) return;
      this._lastCaptureMs = nowMs;
      this._lastVideoTime = curVideoTime;
      this._bitmapInFlight = true;
      this._bitmapInFlightSinceMs = nowMs;
      const captureMs = nowMs;

      const bitmapPromise =
        typeof createImageBitmap === 'function'
          ? createImageBitmap(this.videoEl, {
              resizeWidth: 256,
              resizeHeight: 192,
              resizeQuality: 'medium'
            }).catch(() => createImageBitmap(this.videoEl))
          : Promise.reject(new Error('No createImageBitmap'));

      bitmapPromise
        .then((bitmap) => {
          this._bitmapInFlight = false;
          this._bitmapInFlightSinceMs = 0;
          if (!this.active || this.paused || this._disposed || !this._worker || !this._workerReady) {
            try {
              bitmap.close();
            } catch {
              // ignore
            }
            return;
          }
          this._workerBusy = true;
          this._workerBusySinceMs = performance.now();
          this._worker.postMessage(
            {
              type: 'frame',
              bitmap,
              timestampMs: captureMs,
              captureMs
            },
            [bitmap]
          );
        })
        .catch(() => {
          this._bitmapInFlight = false;
          this._bitmapInFlightSinceMs = 0;
        });
      return;
    }

    // 极少见降级路径（主线程兜底）
    if (this._fallbackRecognizer) {
      this._lastCaptureMs = nowMs;
      this._lastVideoTime = curVideoTime;
      const dt =
        this._lastResultMs > 0 ? Math.min(0.12, Math.max(0.016, (nowMs - this._lastResultMs) / 1000)) : 0.033;
      this._lastResultMs = nowMs;
      const t0 = performance.now();
      let mpRes = null;
      try {
        mpRes = this._fallbackRecognizer.recognizeForVideo(this.videoEl, nowMs);
      } catch {
        return;
      }
      const inferMs = performance.now() - t0;
      const ctx = this.getContextOptions ? this.getContextOptions() : {};
      const classified = this.classifier.process(mpRes, nowMs / 1000, dt, ctx);
      classified._meta = {
        captureMs: t0,
        inferMs,
        doneMs: performance.now(),
        delegate: this._delegate
      };
      this._latestClassified = classified;
      if (this.onFrameResult) this.onFrameResult(classified, mpRes);
    }
  }

  getLatestResult() {
    return this._latestClassified;
  }

  setPaused(paused) {
    this.paused = Boolean(paused);
    if (this.paused) {
      this.classifier.reset();
    } else {
      this._lastResultMs = performance.now();
    }
  }

  stop() {
    this._stopFrameCaptureLoop();
    this.active = false;
    this.loading = false;
    this.paused = false;
    this._workerBusy = false;
    this._bitmapInFlight = false;
    this._lastVideoTime = -1;
    this._latestClassified = null;
    this.classifier.reset();

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      this.stream = null;
    }

    if (this.videoEl) {
      try {
        this.videoEl.pause();
      } catch {
        // ignore
      }
      this.videoEl.srcObject = null;
    }

    if (this.onStatusChange) this.onStatusChange('off');
  }

  dispose() {
    this._disposed = true;
    this.stop();
    if (this._worker) {
      try {
        this._worker.postMessage({ type: 'dispose' });
      } catch {
        // ignore
      }
      try {
        this._worker.terminate();
      } catch {
        // ignore
      }
      this._worker = null;
      this._workerReady = false;
    }
    if (this._fallbackRecognizer) {
      try {
        this._fallbackRecognizer.close();
      } catch {
        // ignore
      }
      this._fallbackRecognizer = null;
    }
    if (this._imageSegmenter) {
      try {
        this._imageSegmenter.close();
      } catch {
        // ignore
      }
      this._imageSegmenter = null;
    }
  }
}
