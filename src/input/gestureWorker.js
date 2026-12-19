/**
 * MediaPipe 手势识别专用 Web Worker（稳定 CPU XNNPACK 路径，彻底移出主线程）：
 * - 通过 ES Module WASM（FilesetResolver.forVisionTasks(wasmUrl, true)）在 Module Worker 内运行
 * - 全程锁定稳定 CPU delegate（避免热切 GPU 重置 numHands=1 或与 Three.js WebGL 抢占集成显卡导致识别无响应/卡顿）
 * - 调优检测置信度（0.38）适配室内弱光与普通笔记本摄像头距离，支持完整双手 21 点识别（numHands=2）
 * - 接收零拷贝转移的 256×192 ImageBitmap，执行 recognizeForVideo 后立即 bitmap.close() 防显存泄漏
 */

// 兜底：Module Worker 中不暴露 importScripts，MediaPipe 内部遇到非 function 会误判为主线程并访问 document；
// 提供抛出 TypeError 的桩函数即可触发 MediaPipe 原生 ES dynamic import(wasmLoaderPath) 分支
if (typeof self.importScripts !== 'function') {
  self.importScripts = () => {
    throw new TypeError('Module worker: fallback to ES import()');
  };
}

let visionModule = null;
let filesetResolver = null;
let cachedModelUrl = '';
let cachedModuleFactory = null;
let gestureRecognizer = null;
let activeDelegate = 'CPU';
let lastTimestampMs = 0;
let initializing = false;
let consecutiveErrors = 0;

async function ensureModuleFactory() {
  if (self.ModuleFactory) {
    cachedModuleFactory = self.ModuleFactory;
    return;
  }
  if (cachedModuleFactory) {
    self.ModuleFactory = cachedModuleFactory;
    return;
  }
  if (filesetResolver?.wasmLoaderPath) {
    const mod = await import(/* @vite-ignore */ filesetResolver.wasmLoaderPath);
    const fn = mod?.default || self.ModuleFactory;
    if (typeof fn === 'function') {
      cachedModuleFactory = fn;
      self.ModuleFactory = fn;
    }
  }
}

async function createRecognizer(delegate = 'CPU') {
  await ensureModuleFactory();
  return visionModule.GestureRecognizer.createFromOptions(filesetResolver, {
    baseOptions: {
      modelAssetPath: cachedModelUrl,
      delegate
    },
    runningMode: 'VIDEO',
    numHands: 2,
    minHandDetectionConfidence: 0.36,
    minHandPresenceConfidence: 0.36,
    minTrackingConfidence: 0.36
  });
}

async function handleInit({ wasmUrl, modelUrl }) {
  if (gestureRecognizer) {
    self.postMessage({ type: 'ready', delegate: activeDelegate });
    return;
  }
  if (initializing) return;
  initializing = true;
  cachedModelUrl = modelUrl;

  try {
    self.postMessage({ type: 'progress', pct: 20, stage: '加载手势引擎…' });
    visionModule = await import('@mediapipe/tasks-vision');

    self.postMessage({ type: 'progress', pct: 52, stage: '初始化 WASM 运行时…' });
    // 第二个参数 true 启用 vision_wasm_module_internal.js（ES Module 版 WASM 加载器）
    filesetResolver = await visionModule.FilesetResolver.forVisionTasks(wasmUrl, true);
    await ensureModuleFactory();

    self.postMessage({ type: 'progress', pct: 78, stage: '加载手势模型…' });
    // Worker 内固定使用稳定 CPU XNNPACK delegate（零 GPU 抢占、完整保留 numHands=2、绝不因热切 GPU 失效）
    try {
      gestureRecognizer = await createRecognizer('CPU');
      activeDelegate = 'CPU';
    } catch {
      gestureRecognizer = await createRecognizer('GPU');
      activeDelegate = 'GPU-Worker';
    }

    lastTimestampMs = 0;
    consecutiveErrors = 0;
    self.postMessage({ type: 'progress', pct: 100, stage: '手势引擎就绪' });
    self.postMessage({ type: 'ready', delegate: activeDelegate });
  } catch (err) {
    self.postMessage({
      type: 'init-error',
      message: err?.message || String(err || 'Worker MediaPipe init failed')
    });
  } finally {
    initializing = false;
  }
}

function handleFrame({ bitmap, timestampMs, captureMs }) {
  if (!bitmap) {
    self.postMessage({ type: 'dropped' });
    return;
  }

  if (!gestureRecognizer) {
    try {
      bitmap.close();
    } catch {
      // ignore
    }
    self.postMessage({ type: 'dropped' });
    return;
  }

  const ts = Math.max(lastTimestampMs + 1, Math.round(Number(timestampMs) || performance.now()));
  lastTimestampMs = ts;

  const t0 = performance.now();
  let res = null;
  let frameErr = null;
  try {
    res = gestureRecognizer.recognizeForVideo(bitmap, ts);
    consecutiveErrors = 0;
  } catch (err) {
    res = null;
    frameErr = err?.message || String(err || 'recognizeForVideo error');
    consecutiveErrors += 1;
  } finally {
    try {
      bitmap.close();
    } catch {
      // ignore
    }
  }
  const inferMs = performance.now() - t0;

  if (frameErr && consecutiveErrors >= 3) {
    self.postMessage({
      type: 'frame-error',
      message: frameErr,
      consecutiveErrors
    });
    return;
  }

  const landmarks = res?.landmarks || [];
  const gestures = res?.gestures || [];
  const handednesses = res?.handednesses || [];

  self.postMessage({
    type: 'result',
    landmarks,
    gestures,
    handednesses,
    inferMs,
    captureMs,
    delegate: activeDelegate
  });
}

self.onmessage = (event) => {
  const data = event.data;
  if (!data || !data.type) return;

  if (data.type === 'init') {
    handleInit(data);
  } else if (data.type === 'frame') {
    handleFrame(data);
  } else if (data.type === 'dispose') {
    if (gestureRecognizer) {
      try {
        gestureRecognizer.close();
      } catch {
        // ignore
      }
      gestureRecognizer = null;
    }
    self.close();
  }
};
