import { CONFIG } from '../config.js';

/**
 * 麦克风实时声学分析器（纯 AnalyserNode，零 AudioWorklet，兼容 Safari / iOS / 鸿蒙 / Chrome）：
 * - 仅在用户主动点击后请求 getUserMedia({ echoCancellation: true, noiseSuppression: true, autoGainControl: false })
 * - 启动后前 1 秒自动测量环境噪声底，后续安静时段缓慢自适应噪声底，减少嘈杂环境误触发
 * - 检测：拍手（含 1 秒内连拍两下放烟花）、吹气（持续 >= 0.3s 低频宽带无音高噪声）、哼唱（80–1000Hz 自相关音高估计）
 * - 支持 pause / resume（供音乐播放时自动静音互斥，不释放权限避免重复弹窗）
 */
export class MicAnalyzer {
  constructor({ onClap, onBlow, onHum, onCalibrationStart, onCalibrationDone } = {}) {
    this.onClap = onClap || null;
    this.onBlow = onBlow || null;
    this.onHum = onHum || null;
    this.onCalibrationStart = onCalibrationStart || null;
    this.onCalibrationDone = onCalibrationDone || null;

    this.ctx = null;
    this._ownsCtx = false;
    this.stream = null;
    this.source = null;
    this.analyser = null;

    this.timeData = null;
    this.byteTimeData = null;
    this.freqData = null;

    this.active = false;
    this.paused = false;
    this.calibrating = false;

    this.noiseFloor = CONFIG.mic.noiseFloorMin;
    this._calibStartMs = 0;
    this._calibSamples = [];
    this._resumeSettleUntil = 0;

    this._prevRms = 0;
    this._lastClapMs = 0;
    this._lastClapForDoubleMs = 0;
    this._blowDurationMs = 0;
    this._smoothedFreq = 0;
    this._smoothedVolume = 0;
  }

  static isSupported() {
    if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
    const hasAudioCtx = Boolean(window.AudioContext || window.webkitAudioContext);
    const hasGum = Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    return hasAudioCtx && hasGum;
  }

  async start(sharedAudioCtx = null) {
    if (this.active) return true;
    if (!MicAnalyzer.isSupported()) {
      throw new Error('MIC_UNSUPPORTED');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false
      }
    });

    this.stream = stream;
    if (sharedAudioCtx) {
      this.ctx = sharedAudioCtx;
      this._ownsCtx = false;
    } else {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new Ctx();
      this._ownsCtx = true;
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume().catch(() => {});
    }

    this.source = this.ctx.createMediaStreamSource(stream);
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = CONFIG.mic.fftSize;
    this.analyser.smoothingTimeConstant = 0.25;
    // 仅连接至 analyser，绝不连到 destination 避免回声啸叫
    this.source.connect(this.analyser);

    const fftSize = this.analyser.fftSize;
    this.timeData = new Float32Array(fftSize);
    this.byteTimeData = new Uint8Array(fftSize);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

    this.active = true;
    this.paused = false;
    this._resetDetectors();
    this._startCalibration();
    return true;
  }

  _resetDetectors() {
    this._prevRms = 0;
    this._lastClapMs = 0;
    this._lastClapForDoubleMs = 0;
    this._blowDurationMs = 0;
    this._smoothedFreq = 0;
    this._smoothedVolume = 0;
  }

  _startCalibration() {
    this.calibrating = true;
    this._calibStartMs = performance.now();
    this._calibSamples = [];
    this.noiseFloor = CONFIG.mic.noiseFloorMin;
    if (this.onCalibrationStart) this.onCalibrationStart();
  }

  pause() {
    if (!this.active || this.paused) return;
    this.paused = true;
    this._resetDetectors();
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = false;
      }
    }
  }

  resume() {
    if (!this.active || !this.paused) return;
    this.paused = false;
    this._resetDetectors();
    this._resumeSettleUntil = performance.now() + 260;
    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = true;
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  stop() {
    this.active = false;
    this.paused = false;
    this.calibrating = false;
    this._resetDetectors();

    if (this.source) {
      try {
        this.source.disconnect();
      } catch {
        // ignore
      }
      this.source = null;
    }
    this.analyser = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }

    if (this._ownsCtx && this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this._ownsCtx = false;
    }
  }

  _readTimeDomain() {
    if (typeof this.analyser.getFloatTimeDomainData === 'function') {
      this.analyser.getFloatTimeDomainData(this.timeData);
    } else {
      this.analyser.getByteTimeDomainData(this.byteTimeData);
      for (let i = 0; i < this.byteTimeData.length; i += 1) {
        this.timeData[i] = (this.byteTimeData[i] - 128) / 128;
      }
    }
  }

  /**
   * 归一化自相关音高估计（80–1000Hz），返回 { freqHz, confidence }
   */
  _estimatePitch(buf, sampleRate) {
    const minFreq = CONFIG.mic.humMinFreqHz;
    const maxFreq = CONFIG.mic.humMaxFreqHz;
    const minLag = Math.max(8, Math.floor(sampleRate / maxFreq));
    const maxLag = Math.min(Math.floor(buf.length / 2) - 2, Math.ceil(sampleRate / minFreq));
    const windowLen = Math.min(1024, buf.length - maxLag);
    if (windowLen < 128 || maxLag <= minLag) {
      return { freqHz: 0, confidence: 0 };
    }

    // 去除直流偏置
    let mean = 0;
    for (let i = 0; i < windowLen; i += 1) {
      mean += buf[i];
    }
    mean /= windowLen;

    let baseEnergy = 0;
    for (let i = 0; i < windowLen; i += 1) {
      const v = buf[i] - mean;
      baseEnergy += v * v;
    }
    if (baseEnergy < 1e-6) {
      return { freqHz: 0, confidence: 0 };
    }

    let bestLag = -1;
    let bestCorr = 0;
    const corrAt = new Float32Array(maxLag + 2);

    // 步长 2 采样加速移动端点，仍保留精确周期结构
    for (let lag = minLag; lag <= maxLag; lag += 1) {
      let sum = 0;
      let shiftEnergy = 0;
      for (let i = 0; i < windowLen; i += 2) {
        const a = buf[i] - mean;
        const b = buf[i + lag] - mean;
        sum += a * b;
        shiftEnergy += b * b;
      }
      const denom = Math.sqrt((baseEnergy * 0.5) * shiftEnergy + 1e-8);
      const corr = sum / denom;
      corrAt[lag] = corr;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }

    if (bestLag < 0 || bestCorr < 0.2) {
      return { freqHz: 0, confidence: Math.max(0, bestCorr) };
    }

    // 抛物线插值细化峰值滞后
    let refinedLag = bestLag;
    if (bestLag > minLag && bestLag < maxLag) {
      const y1 = corrAt[bestLag - 1];
      const y2 = corrAt[bestLag];
      const y3 = corrAt[bestLag + 1];
      const d = y1 - 2 * y2 + y3;
      if (Math.abs(d) > 1e-6) {
        const delta = Math.max(-0.5, Math.min(0.5, 0.5 * (y1 - y3) / d));
        refinedLag = bestLag + delta;
      }
    }

    return {
      freqHz: sampleRate / refinedLag,
      confidence: Math.max(0, Math.min(1, bestCorr))
    };
  }

  /**
   * 每帧分析，返回 { volume01, calibrating, rms }
   */
  update(dt) {
    if (!this.active || this.paused || !this.analyser || !this.ctx) {
      this._smoothedVolume = Math.max(0, this._smoothedVolume - dt * 3.5);
      return { volume01: this._smoothedVolume, calibrating: false, rms: 0 };
    }

    if (this.ctx.state !== 'running') {
      return { volume01: 0, calibrating: this.calibrating, rms: 0 };
    }

    const now = performance.now();
    this._readTimeDomain();
    this.analyser.getByteFrequencyData(this.freqData);

    // 1. 计算 RMS
    let sumSq = 0;
    const len = this.timeData.length;
    for (let i = 0; i < len; i += 1) {
      const s = this.timeData[i];
      sumSq += s * s;
    }
    const rms = Math.sqrt(sumSq / len);

    // 2. 启动后 1 秒噪声底校准
    if (this.calibrating) {
      this._calibSamples.push(rms);
      if (now - this._calibStartMs >= CONFIG.mic.calibrationMs) {
        const sorted = [...this._calibSamples].sort((a, b) => a - b);
        const p65 = sorted[Math.floor(sorted.length * 0.65)] || CONFIG.mic.noiseFloorMin;
        this.noiseFloor = Math.max(CONFIG.mic.noiseFloorMin, p65 * 1.2);
        this.calibrating = false;
        if (this.onCalibrationDone) this.onCalibrationDone(this.noiseFloor);
      }
      this._prevRms = rms;
      return { volume01: 0, calibrating: true, rms };
    }

    if (now < this._resumeSettleUntil) {
      this._prevRms = rms;
      return { volume01: 0, calibrating: false, rms };
    }

    // 3. 频段能量分布（低频 60-700Hz，中频 700-1800Hz，高频 1800-8000Hz）
    const sr = this.ctx.sampleRate || 48000;
    const binHz = sr / this.analyser.fftSize;
    const binCount = this.freqData.length;
    let lowSum = 0;
    let midSum = 0;
    let highSum = 0;

    const bLowStart = Math.max(1, Math.floor(60 / binHz));
    const bLowEnd = Math.min(binCount - 1, Math.floor(700 / binHz));
    const bMidEnd = Math.min(binCount - 1, Math.floor(1800 / binHz));
    const bHighEnd = Math.min(binCount - 1, Math.floor(8000 / binHz));

    for (let i = bLowStart; i <= bHighEnd; i += 1) {
      const v = this.freqData[i] / 255;
      const e = v * v;
      if (i <= bLowEnd) lowSum += e;
      else if (i <= bMidEnd) midSum += e;
      else highSum += e;
    }
    const totalEnergy = lowSum + midSum + highSum + 1e-6;
    const lowRatio = lowSum / totalEnergy;
    const highRatio = highSum / totalEnergy;

    // 4. 自适应环境噪声底（仅在安静时段缓慢跟进）
    if (rms < this.noiseFloor * 1.55) {
      const targetFloor = Math.max(CONFIG.mic.noiseFloorMin, rms * 1.12);
      this.noiseFloor += (targetFloor - this.noiseFloor) * CONFIG.mic.noiseFloorAdaptRate;
    }

    // 输出供自动极光使用的平滑相对响度 (0..1)
    const relLevel = Math.max(0, (rms - this.noiseFloor * 1.25) / Math.max(0.06, this.noiseFloor * 6.0));
    const targetVol = Math.min(1, relLevel);
    const volRate = targetVol > this._smoothedVolume ? 10 : 3.5;
    this._smoothedVolume += (targetVol - this._smoothedVolume) * Math.min(1, dt * volRate);

    // 5. 拍手检测（相对噪声底能量突增 + 高频占比高 + 400ms 冷却 + 1s 双拍）
    const clapThresh = Math.max(this.noiseFloor * CONFIG.mic.clapRatioThreshold, CONFIG.mic.clapMinRms);
    const isSharpTransient = rms > clapThresh && rms > this._prevRms * 1.5 && highRatio >= CONFIG.mic.clapHighFreqRatio;
    if (isSharpTransient && now - this._lastClapMs >= CONFIG.mic.clapCooldownMs) {
      this._lastClapMs = now;
      this._blowDurationMs = 0;

      const isDoubleClap =
        this._lastClapForDoubleMs > 0 && now - this._lastClapForDoubleMs <= CONFIG.mic.doubleClapWindowMs;
      this._lastClapForDoubleMs = isDoubleClap ? 0 : now;

      const loudness01 = Math.max(0.22, Math.min(1, (rms / clapThresh - 0.85) * 0.48 + 0.35));
      if (this.onClap) {
        this.onClap({ loudness01, isDoubleClap });
      }
      this._prevRms = rms;
      return { volume01: this._smoothedVolume, calibrating: false, rms };
    }

    // 6. 音高估计（仅高于底噪时计算，节省手机 CPU）
    const minActiveRms = Math.max(this.noiseFloor * 1.55, 0.015);
    let pitch = { freqHz: 0, confidence: 0 };
    if (rms > minActiveRms) {
      pitch = this._estimatePitch(this.timeData, sr);
    }

    // 7. 吹气检测（持续 >= 0.3s 低频宽带噪声 + 无清晰音高）
    const blowThresh = Math.max(this.noiseFloor * CONFIG.mic.blowMinRmsRatio, CONFIG.mic.blowMinRms);
    const isBlowCandidate =
      rms >= blowThresh &&
      lowRatio >= CONFIG.mic.blowLowFreqRatio &&
      pitch.confidence < CONFIG.mic.blowMaxPitchConfidence;

    if (isBlowCandidate) {
      this._blowDurationMs += dt * 1000;
      if (this._blowDurationMs >= CONFIG.mic.blowMinDurationMs) {
        const strength01 = Math.max(0.25, Math.min(1, (rms / blowThresh - 0.7) * 0.52));
        if (this.onBlow) {
          this.onBlow({ strength01, dt });
        }
      }
    } else {
      this._blowDurationMs = Math.max(0, this._blowDurationMs - dt * 1500);
    }

    // 8. 哼唱检测（80-1000Hz 带置信度音高估计，映射到音量与色相）
    const humThresh = Math.max(this.noiseFloor * CONFIG.mic.humMinRmsRatio, CONFIG.mic.humMinRms);
    if (
      this._blowDurationMs < 120 &&
      rms >= humThresh &&
      pitch.confidence >= CONFIG.mic.humMinConfidence &&
      pitch.freqHz >= CONFIG.mic.humMinFreqHz &&
      pitch.freqHz <= CONFIG.mic.humMaxFreqHz
    ) {
      this._smoothedFreq =
        this._smoothedFreq > 0 ? this._smoothedFreq * 0.72 + pitch.freqHz * 0.28 : pitch.freqHz;
      const logMin = Math.log2(100);
      const logMax = Math.log2(880);
      const pitchNorm01 = Math.max(0, Math.min(1, (Math.log2(this._smoothedFreq) - logMin) / (logMax - logMin)));
      const volume01 = Math.max(0.18, Math.min(1, (rms / humThresh - 0.75) * 0.45 + 0.25));
      if (this.onHum) {
        this.onHum({
          freqHz: this._smoothedFreq,
          volume01,
          pitchNorm01,
          confidence: pitch.confidence
        });
      }
    } else {
      this._smoothedFreq *= 0.92;
    }

    this._prevRms = rms;
    return { volume01: this._smoothedVolume, calibrating: false, rms };
  }

  dispose() {
    this.stop();
  }
}
