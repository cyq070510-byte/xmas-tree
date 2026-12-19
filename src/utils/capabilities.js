/**
 * 浏览器能力与硬件接口特性检测（缺失时安全降级）
 */

export function hasWebGL2() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance'
    });
    if (!gl) return false;
    const loseExt = gl.getExtension('WEBGL_lose_context');
    if (loseExt) loseExt.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function detectCapabilities() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const win = typeof window !== 'undefined' ? window : {};

  return {
    webgl2: hasWebGL2(),
    camera: Boolean(nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function'),
    microphone: Boolean(nav.mediaDevices && typeof nav.mediaDevices.getUserMedia === 'function'),
    speechRecognition: Boolean(win.SpeechRecognition || win.webkitSpeechRecognition),
    wakeLock: Boolean(nav.wakeLock && typeof nav.wakeLock.request === 'function'),
    share: Boolean(typeof nav.share === 'function'),
    audioSession: Boolean('audioSession' in nav)
  };
}
