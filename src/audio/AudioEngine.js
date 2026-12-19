import { CONFIG } from '../config.js';

/**
 * Web Audio API 纯程序合成核心音频引擎（零外部音频文件）：
 * - 首次用户手势时延迟创建/恢复 AudioContext，并在支持时设置 navigator.audioSession.type = 'playback'（iPhone 静音键下仍可发声）
 * - 主链路：musicBus / sfxBus -> masterGain -> DynamicsCompressorNode -> destination，并联程序生成短混响 ConvolverNode
 * - 音色：音乐盒/钟琴（基音 + 2/3 倍泛音指数衰减）、铃铛（非谐泛音 1 / 2.76 / 5.4 / 8.93）、柔和铺底（微失谐三角波 + 低通）、风声（滤波噪声）
 * - 页面切到后台自动暂停，返回前台自动恢复
 */
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.musicBus = null;
    this.sfxBus = null;
    this.compressor = null;
    this.convolver = null;
    this.reverbSend = null;
    this.reverbReturn = null;
    this.noiseBuffer = null;

    this.musicEnabled = false;
    this.sfxEnabled = true;
    this._bgSuspended = false;
    this._disposed = false;
  }

  get soundEnabled() {
    return this.musicEnabled || this.sfxEnabled;
  }

  static isSupported() {
    if (typeof window === 'undefined') return false;
    return Boolean(window.AudioContext || window.webkitAudioContext);
  }

  /**
   * 尝试配置 iOS Safari 17+ AudioSession 为 playback（特性检测安全降级）
   */
  _configureAudioSession() {
    try {
      if (typeof navigator !== 'undefined' && navigator.audioSession) {
        navigator.audioSession.type = 'playback';
      }
    } catch {
      // 非支持环境或只读实现时静默忽略
    }
  }

  /**
   * 仅在用户点击等交互手势内调用：懒创建并恢复 AudioContext
   */
  unlock() {
    if (this._disposed || !AudioEngine.isSupported()) return null;
    this._configureAudioSession();

    if (!this.ctx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx();

      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.setValueAtTime(-16, this.ctx.currentTime);
      this.compressor.knee.setValueAtTime(18, this.ctx.currentTime);
      this.compressor.ratio.setValueAtTime(4, this.ctx.currentTime);
      this.compressor.attack.setValueAtTime(0.005, this.ctx.currentTime);
      this.compressor.release.setValueAtTime(0.18, this.ctx.currentTime);

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(CONFIG.audio.masterVolume, this.ctx.currentTime);

      this.musicBus = this.ctx.createGain();
      this.musicBus.gain.setValueAtTime(
        this.musicEnabled ? CONFIG.audio.musicVolume : 0.0001,
        this.ctx.currentTime
      );

      this.sfxBus = this.ctx.createGain();
      this.sfxBus.gain.setValueAtTime(
        this.sfxEnabled ? CONFIG.audio.sfxVolume : 0.0001,
        this.ctx.currentTime
      );

      // 程序生成立体声柔雾短混响脉冲（ConvolverNode）
      this.convolver = this.ctx.createConvolver();
      this.convolver.buffer = this._createReverbImpulse(
        CONFIG.audio.reverbDurationSec,
        CONFIG.audio.reverbDecay
      );

      this.reverbSend = this.ctx.createGain();
      this.reverbSend.gain.setValueAtTime(CONFIG.audio.reverbWet, this.ctx.currentTime);

      this.reverbReturn = this.ctx.createGain();
      this.reverbReturn.gain.setValueAtTime(0.95, this.ctx.currentTime);

      this.noiseBuffer = this._createNoiseBuffer(2.0);

      // 干湿并联汇入主音量 -> 压缩器 -> 输出
      this.musicBus.connect(this.masterGain);
      this.sfxBus.connect(this.masterGain);

      this.musicBus.connect(this.reverbSend);
      this.sfxBus.connect(this.reverbSend);
      this.reverbSend.connect(this.convolver);
      this.convolver.connect(this.reverbReturn);
      this.reverbReturn.connect(this.masterGain);

      this.masterGain.connect(this.compressor);
      this.compressor.connect(this.ctx.destination);
    }

    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }

    // 兼容 iOS Safari 15.4–16：首次点击播放一帧极短静音采样，确保硬件音频通道真正解锁
    if (!this._iosUnlocked) {
      this._iosUnlocked = true;
      try {
        const silentBuf = this.ctx.createBuffer(1, 1, 22050);
        const src = this.ctx.createBufferSource();
        src.buffer = silentBuf;
        src.connect(this.ctx.destination);
        src.start(0);
      } catch {
        // 忽略旧浏览器异常
      }
    }
    return this.ctx;
  }

  _createReverbImpulse(durationSec = 1.45, decay = 2.6) {
    const rate = this.ctx.sampleRate;
    const len = Math.max(1, Math.floor(rate * durationSec));
    const impulse = this.ctx.createBuffer(2, len, rate);

    for (let ch = 0; ch < 2; ch += 1) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i += 1) {
        const t = i / len;
        const env = Math.pow(1 - t, decay) * Math.min(1, i / (rate * 0.015));
        const white = Math.random() * 2 - 1;
        // 轻度一阶低通让混响尾音温暖梦幻、不刺耳
        lp = lp * 0.62 + white * 0.38;
        data[i] = lp * env * 0.55;
      }
    }
    return impulse;
  }

  _createNoiseBuffer(durationSec = 2.0) {
    const rate = this.ctx.sampleRate;
    const len = Math.max(1, Math.floor(rate * durationSec));
    const buf = this.ctx.createBuffer(1, len, rate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buf;
  }

  /**
   * 仅控制背景音乐通道（musicBus），平滑 0.6s 淡入淡出，绝不影响交互音效（sfxBus）
   */
  setMusicEnabled(enabled, fadeSec = CONFIG.audio.fadeDurationSec) {
    this.musicEnabled = Boolean(enabled);
    if (this.musicEnabled) {
      this.unlock();
    }
    if (!this.ctx || !this.musicBus) return;

    const now = this.ctx.currentTime;
    const target = this.musicEnabled ? CONFIG.audio.musicVolume : 0.0001;
    const dur = Math.max(0.02, Number(fadeSec) || 0.6);

    this.musicBus.gain.cancelScheduledValues(now);
    const current = Math.max(0.0001, this.musicBus.gain.value);
    this.musicBus.gain.setValueAtTime(current, now);
    this.musicBus.gain.linearRampToValueAtTime(target, now + dur);

    if (this.musicEnabled && this.ctx.state === 'suspended' && !this._bgSuspended) {
      this.ctx.resume().catch(() => {});
    }
  }

  /**
   * 独立控制手势与特效音效通道（sfxBus），默认开启，与背景音乐完全解绑
   */
  setSfxEnabled(enabled, fadeSec = 0.12) {
    this.sfxEnabled = Boolean(enabled);
    if (!this.ctx || !this.sfxBus) return;

    const now = this.ctx.currentTime;
    const target = this.sfxEnabled ? CONFIG.audio.sfxVolume : 0.0001;
    const dur = Math.max(0.02, Number(fadeSec) || 0.12);

    this.sfxBus.gain.cancelScheduledValues(now);
    const current = Math.max(0.0001, this.sfxBus.gain.value);
    this.sfxBus.gain.setValueAtTime(current, now);
    this.sfxBus.gain.linearRampToValueAtTime(target, now + dur);

    if (this.sfxEnabled && this.ctx.state === 'suspended' && !this._bgSuspended) {
      this.ctx.resume().catch(() => {});
    }
  }

  /**
   * 兼容旧接口：委托给背景音乐开关，不再静音交互音效
   */
  setSoundEnabled(enabled, fadeSec = CONFIG.audio.fadeDurationSec) {
    this.setMusicEnabled(enabled, fadeSec);
  }

  /**
   * 页面切后台自动暂停 AudioContext，切回前台自动恢复
   */
  setBackgroundPaused(paused) {
    this._bgSuspended = Boolean(paused);
    if (!this.ctx) return;
    if (paused) {
      if (this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else if ((this.musicEnabled || this.sfxEnabled) && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  get currentTime() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /**
   * 音色 1：音乐盒 / 钟琴（正弦基音 + 2 倍、3 倍泛音，指数衰减）
   */
  playMusicBox(freq, startTime, duration = 0.7, velocity = 0.8, bus = 'music') {
    if (!this.ctx || !freq || freq <= 0) return;
    const dest = bus === 'sfx' ? this.sfxBus : this.musicBus;
    const t0 = Math.max(this.ctx.currentTime + 0.002, startTime);
    const decayDur = Math.max(0.28, Math.min(2.6, duration * 1.35 + 0.35));

    const voiceGain = this.ctx.createGain();
    voiceGain.gain.setValueAtTime(0.0001, t0);
    voiceGain.gain.linearRampToValueAtTime(0.26 * velocity, t0 + 0.005);
    voiceGain.gain.exponentialRampToValueAtTime(0.0001, t0 + decayDur);
    voiceGain.connect(dest);

    const harmonics = [
      { mult: 1.0, amp: 1.0, tail: 1.0 },
      { mult: 2.0, amp: 0.30, tail: 0.72 },
      { mult: 3.0, amp: 0.11, tail: 0.45 }
    ];

    for (const h of harmonics) {
      const f = freq * h.mult;
      if (f > 11000) continue;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t0);

      const hDur = Math.max(0.14, decayDur * h.tail);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(h.amp, t0 + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + hDur);

      osc.connect(g);
      g.connect(voiceGain);
      osc.start(t0);
      osc.stop(t0 + hDur + 0.03);
    }
  }

  /**
   * 音色 2：清脆金属铃铛（非谐泛音，频率比 1 : 2.76 : 5.4 : 8.93）
   */
  playBellTone(baseFreq = 1046.5, startTime = this.currentTime, velocity = 0.85, bus = 'sfx') {
    if (!this.ctx) return;
    const dest = bus === 'music' ? this.musicBus : this.sfxBus;
    const t0 = Math.max(this.ctx.currentTime + 0.002, startTime);

    const partials = [
      { ratio: 1.0, amp: 0.34, decay: 1.55 },
      { ratio: 2.76, amp: 0.19, decay: 0.92 },
      { ratio: 5.4, amp: 0.095, decay: 0.52 },
      { ratio: 8.93, amp: 0.045, decay: 0.28 }
    ];

    for (const p of partials) {
      const f = baseFreq * p.ratio;
      if (f > 14000) continue;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, t0);

      gain.gain.setValueAtTime(0.0001, t0);
      gain.gain.linearRampToValueAtTime(p.amp * velocity, t0 + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + p.decay);

      osc.connect(gain);
      gain.connect(dest);
      osc.start(t0);
      osc.stop(t0 + p.decay + 0.03);
    }
  }

  /**
   * 音色 3：柔和铺底和弦（微失谐三角波 + 低通滤波）
   */
  playPadChord(freqs, startTime, duration = 2.0, velocity = 0.28, bus = 'music') {
    if (!this.ctx || !Array.isArray(freqs) || freqs.length === 0) return;
    const dest = bus === 'sfx' ? this.sfxBus : this.musicBus;
    const t0 = Math.max(this.ctx.currentTime + 0.002, startTime);
    const dur = Math.max(0.4, duration);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(860, t0);
    filter.Q.setValueAtTime(0.7, t0);

    const env = this.ctx.createGain();
    const atk = Math.min(0.45, dur * 0.28);
    const rel = Math.min(0.65, dur * 0.38);
    const peak = (0.15 * velocity) / Math.sqrt(freqs.length);

    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peak, t0 + atk);
    env.gain.setValueAtTime(peak * 0.85, t0 + Math.max(atk, dur - rel));
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur + 0.12);

    filter.connect(env);
    env.connect(dest);

    const detunes = [-6.5, 6.5];
    for (const freq of freqs) {
      for (const detune of detunes) {
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t0);
        osc.detune.setValueAtTime(detune, t0);
        osc.connect(filter);
        osc.start(t0);
        osc.stop(t0 + dur + 0.16);
      }
    }
  }

  /**
   * 音色 4：风声（带通滤波白噪声，频率与音量随挥动/吹气速度变化）
   */
  playWindNoise(speed01 = 0.5, startTime = this.currentTime, duration = 0.55, bus = 'sfx') {
    if (!this.ctx || !this.noiseBuffer) return;
    const dest = bus === 'music' ? this.musicBus : this.sfxBus;
    const t0 = Math.max(this.ctx.currentTime + 0.002, startTime);
    const spd = Math.max(0.08, Math.min(1, Number(speed01) || 0.5));
    const dur = Math.max(0.22, duration);

    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    const startFreq = 260 + spd * 340;
    const peakFreq = 460 + spd * 1050;
    filter.frequency.setValueAtTime(startFreq, t0);
    filter.frequency.exponentialRampToValueAtTime(peakFreq, t0 + dur * 0.42);
    filter.frequency.exponentialRampToValueAtTime(Math.max(180, startFreq * 0.72), t0 + dur);
    filter.Q.setValueAtTime(1.8 + spd * 1.4, t0);

    const gain = this.ctx.createGain();
    const peak = 0.14 + spd * 0.24;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + dur * 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);

    src.start(t0, Math.random() * 0.8);
    src.stop(t0 + dur + 0.04);
  }

  dispose() {
    this._disposed = true;
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
