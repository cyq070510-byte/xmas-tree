import { CONFIG } from '../config.js';

function getSpeechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

/**
 * 中文语音口令与语音许愿识别器（SpeechRecognition / webkitSpeechRecognition）：
 * - 先做特性检测，不支持的浏览器完全隐藏语音功能且不影响拍手/吹气/哼唱/文字许愿
 * - 连续识别模式：lang='zh-CN'，结束后自动重启，处理 not-allowed / network / service-not-allowed 错误
 * - 支持口令：「圣诞快乐」放烟花、「下雪」雪变大、「点灯/亮灯/开灯」点灯、「关灯/熄灯」熄灯、「许愿」下一句作为愿望
 * - 额外支持面板内的单次语音许愿输入（startSingleWish）
 */
export class VoiceCommands {
  constructor({ onCommand, onWishPrompt, onError, onStateChange } = {}) {
    this.onCommand = onCommand || null;
    this.onWishPrompt = onWishPrompt || null;
    this.onError = onError || null;
    this.onStateChange = onStateChange || null;

    this.recognition = null;
    this.active = false;
    this.paused = false;
    this._running = false;
    this._fatalError = false;
    this._restartTimer = null;
    this._networkErrors = 0;

    this._awaitingWish = false;
    this._awaitingWishTimer = null;
    this._lastCmdStamp = new Map();

    // 单次语音许愿专用实例
    this._singleRec = null;
    this._wasContinuousBeforeSingle = false;
  }

  static isSupported() {
    return Boolean(getSpeechRecognitionCtor());
  }

  start() {
    if (!VoiceCommands.isSupported() || this.active) return false;
    this.active = true;
    this.paused = false;
    this._fatalError = false;
    this._networkErrors = 0;
    this._startContinuousInstance();
    return true;
  }

  _startContinuousInstance() {
    if (!this.active || this.paused || this._fatalError || this._running) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;

    this._clearRestartTimer();
    const rec = new Ctor();
    rec.lang = CONFIG.mic.speechLang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      this._running = true;
      if (this.onStateChange) this.onStateChange('listening');
    };

    rec.onresult = (event) => {
      this._networkErrors = 0;
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = (res[0]?.transcript || '').trim();
        if (!transcript) continue;
        this.handleTranscript(transcript, Boolean(res.isFinal));
      }
    };

    rec.onerror = (event) => {
      const code = event?.error || 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        this._fatalError = true;
        this.active = false;
        this._running = false;
        if (this.onError) {
          this.onError(code, '语音口令未获权限或被浏览器禁用，其余声音互动仍可用');
        }
        return;
      }

      if (code === 'network') {
        this._networkErrors += 1;
        if (this._networkErrors >= 3) {
          this._fatalError = true;
          this.active = false;
          this._running = false;
          if (this.onError) {
            this.onError(code, '语音口令网络不可用，拍手/吹气/哼唱仍可用');
          }
        }
        return;
      }
      // no-speech / aborted 属于正常静默结束，交给 onend 自动重启
    };

    rec.onend = () => {
      this._running = false;
      if (this.recognition === rec) {
        this.recognition = null;
      }
      if (this.active && !this.paused && !this._fatalError && !this._singleRec) {
        const delay = this._networkErrors > 0 ? 2200 : 360;
        this._restartTimer = setTimeout(() => {
          this._startContinuousInstance();
        }, delay);
      } else if (this.onStateChange) {
        this.onStateChange(this.paused ? 'paused' : 'idle');
      }
    };

    this.recognition = rec;
    try {
      rec.start();
    } catch {
      this._running = false;
      this.recognition = null;
      this._restartTimer = setTimeout(() => {
        this._startContinuousInstance();
      }, 900);
    }
  }

  _clearRestartTimer() {
    if (this._restartTimer) {
      clearTimeout(this._restartTimer);
      this._restartTimer = null;
    }
  }

  _clearWishTimer() {
    if (this._awaitingWishTimer) {
      clearTimeout(this._awaitingWishTimer);
      this._awaitingWishTimer = null;
    }
  }

  _canEmit(key, cooldownMs = 2200) {
    const now = performance.now();
    const prev = this._lastCmdStamp.get(key) || 0;
    if (now - prev < cooldownMs) return false;
    this._lastCmdStamp.set(key, now);
    return true;
  }

  /**
   * 统一口令解析器（实机识别与调试模拟共用）
   */
  handleTranscript(rawText, isFinal = true) {
    const clean = String(rawText || '').trim();
    if (!clean) return false;

    // 1. 正在等待「许愿」后的下一句话
    if (this._awaitingWish) {
      if (!isFinal) return false;
      const wishText = clean.replace(/^[，。！？、,.\s]+|[，。！？、,.\s]+$/g, '').slice(0, CONFIG.wish.maxLength);
      this._awaitingWish = false;
      this._clearWishTimer();
      if (wishText && this.onCommand) {
        this.onCommand({ type: 'wish', text: wishText });
        return true;
      }
      return false;
    }

    // 2. 「许愿」口令（需 final 避免截断紧跟的愿望内容）
    if (isFinal && clean.includes('许愿')) {
      const idx = clean.indexOf('许愿');
      const trailing = clean
        .slice(idx + 2)
        .replace(/^[，。！？、：:,. \t]+|[，。！？、：:,. \t]+$/g, '')
        .slice(0, CONFIG.wish.maxLength);

      if (trailing.length > 0) {
        if (this._canEmit('wish-inline', 1800) && this.onCommand) {
          this.onCommand({ type: 'wish', text: trailing });
          return true;
        }
        return false;
      }

      this._awaitingWish = true;
      this._clearWishTimer();
      this._awaitingWishTimer = setTimeout(() => {
        this._awaitingWish = false;
      }, CONFIG.mic.wishListenTimeoutMs);
      if (this.onWishPrompt) this.onWishPrompt();
      return true;
    }

    // 3. 即时动作口令（支持 final 或清晰 interim，内置防抖冷却）
    if (clean.includes('圣诞快乐')) {
      if (this._canEmit('fireworks', 3000) && this.onCommand) {
        this.onCommand({ type: 'fireworks' });
        return true;
      }
    }

    if (clean.includes('下雪')) {
      if (this._canEmit('snow', 3000) && this.onCommand) {
        this.onCommand({ type: 'snow' });
        return true;
      }
    }

    if (clean.includes('关灯') || clean.includes('熄灯')) {
      if (this._canEmit('lightsOff', 1800) && this.onCommand) {
        this.onCommand({ type: 'lightsOff' });
        return true;
      }
    } else if (clean.includes('点灯') || clean.includes('亮灯') || clean.includes('开灯')) {
      if (this._canEmit('lightsOn', 1800) && this.onCommand) {
        this.onCommand({ type: 'lightsOn' });
        return true;
      }
    }

    return false;
  }

  pause() {
    if (!this.active || this.paused) return;
    this.paused = true;
    this._awaitingWish = false;
    this._clearWishTimer();
    this._clearRestartTimer();
    if (this.recognition) {
      try {
        this.recognition.stop();
      } catch {
        // ignore
      }
    }
    if (this.onStateChange) this.onStateChange('paused');
  }

  resume() {
    if (!this.active || !this.paused || this._fatalError) return;
    this.paused = false;
    if (!this._singleRec) {
      this._startContinuousInstance();
    }
  }

  stop() {
    this.active = false;
    this.paused = false;
    this._awaitingWish = false;
    this._clearWishTimer();
    this._clearRestartTimer();
    if (this.recognition) {
      try {
        this.recognition.abort();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
    this._running = false;
    if (this.onStateChange) this.onStateChange('idle');
  }

  /**
   * 面板「语音许愿」单次识别模式：
   * 若正在连续识别口令，先短暂暂停，识别完愿望后自动恢复
   */
  startSingleWish({ onInterim, onResult, onError, onEnd } = {}) {
    if (!VoiceCommands.isSupported()) {
      if (onError) onError('unsupported', '当前浏览器不支持语音识别');
      return false;
    }

    if (this._singleRec) {
      this.stopSingleWish();
      return false;
    }

    this._wasContinuousBeforeSingle = this.active && !this.paused;
    if (this._wasContinuousBeforeSingle) {
      this.pause();
    }

    const Ctor = getSpeechRecognitionCtor();
    const rec = new Ctor();
    rec.lang = CONFIG.mic.speechLang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let finalText = '';
    rec.onresult = (event) => {
      let text = '';
      for (let i = 0; i < event.results.length; i += 1) {
        text += event.results[i][0]?.transcript || '';
      }
      const trimmed = text.replace(/^[，。！？、,.\s]+|[，。！？、,.\s]+$/g, '').slice(0, CONFIG.wish.maxLength);
      if (onInterim && trimmed) onInterim(trimmed);
      if (event.results[event.results.length - 1]?.isFinal) {
        finalText = trimmed;
      }
    };

    rec.onerror = (event) => {
      const code = event?.error || 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        if (onError) onError(code, '未获得语音输入权限');
      } else if (code === 'network') {
        if (onError) onError(code, '语音识别网络不可用，请直接打字许愿');
      } else if (code !== 'no-speech' && code !== 'aborted') {
        if (onError) onError(code, '语音识别失败，请直接打字许愿');
      }
    };

    rec.onend = () => {
      this._singleRec = null;
      if (finalText && onResult) {
        onResult(finalText);
      }
      if (onEnd) onEnd();
      if (this._wasContinuousBeforeSingle) {
        this._wasContinuousBeforeSingle = false;
        this.resume();
      }
    };

    this._singleRec = rec;
    try {
      rec.start();
      return true;
    } catch {
      this._singleRec = null;
      if (this._wasContinuousBeforeSingle) {
        this._wasContinuousBeforeSingle = false;
        this.resume();
      }
      if (onError) onError('start-failed', '暂时无法开启语音输入');
      return false;
    }
  }

  stopSingleWish() {
    if (this._singleRec) {
      try {
        this._singleRec.stop();
      } catch {
        // ignore
      }
      this._singleRec = null;
    }
  }

  dispose() {
    this.stopSingleWish();
    this.stop();
  }
}
