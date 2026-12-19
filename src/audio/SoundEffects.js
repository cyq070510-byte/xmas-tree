import { noteToFreq } from './MusicPlayer.js';

/**
 * 7 种程序合成交互音效（全部走独立 sfxBus，默认开启，与背景音乐完全解绑；关掉背景音乐绝不静音音效）：
 * - bell: 点铃铛、挂玻璃球、许愿星落地 — 清脆的一声“叮”
 * - bloom: 张开手“绽放”/ 炸开 / 收回 — 上行梦幻音阶琶音
 * - wind(speed): 挥手/吹气/炸开收回风声 — 滤波噪声风声，随速度变化
 * - firework: 烟花 — 低频“砰” + 碎裂噪声
 * - heart: 比心 — 温柔大七和弦铺底
 * - thumbsUp: 竖拇指 — 明亮三音上扬
 * - shutter: 拍照 — 清脆快门声
 */
export class SoundEffects {
  constructor(audioEngine) {
    this.audio = audioEngine;
    this._lastWindMs = 0;
  }

  _canPlay() {
    if (!this.audio || !this.audio.sfxEnabled) return false;
    if (!this.audio.ctx) {
      this.audio.unlock();
    } else if (this.audio.ctx.state === 'suspended' && !this.audio._bgSuspended) {
      this.audio.ctx.resume().catch(() => {});
    }
    return Boolean(this.audio.ctx && this.audio.ctx.state === 'running');
  }

  /**
   * 1. bell：清脆的一声“叮”（非谐泛音 1 / 2.76 / 5.4 / 8.93）
   */
  playBell(pitchJitter = 1.0) {
    if (!this._canPlay()) return;
    const base = 1046.5 * Math.max(0.85, Math.min(1.25, pitchJitter));
    this.audio.playBellTone(base, this.audio.currentTime, 0.82, 'sfx');
  }

  /**
   * 2. bloom（张开手“绽放”）：上行梦幻大九音阶琶音
   */
  playBloom() {
    if (!this._canPlay()) return;
    const notes = ['C5', 'D5', 'E5', 'G5', 'A5', 'B5', 'D6'];
    const t0 = this.audio.currentTime + 0.01;
    notes.forEach((n, i) => {
      const f = noteToFreq(n);
      this.audio.playMusicBox(f, t0 + i * 0.068, 0.72, 0.65 + i * 0.04, 'sfx');
    });
  }

  /**
   * 3. wind（挥手/吹气）：带通滤波噪声风声，随速度变化（自带节流防高频重叠）
   */
  playWind(speed01 = 0.5) {
    if (!this._canPlay()) return;
    const nowMs = performance.now();
    if (nowMs - this._lastWindMs < 220) return;
    this._lastWindMs = nowMs;
    this.audio.playWindNoise(speed01, this.audio.currentTime, 0.45 + speed01 * 0.28, 'sfx');
  }

  /**
   * 4. firework（烟花）：低频“砰” + 高频碎裂星花噪声
   */
  playFirework(delaySec = 0) {
    if (!this._canPlay()) return;
    const ctx = this.audio.ctx;
    const t0 = ctx.currentTime + Math.max(0, delaySec);

    // 低频“砰”
    const boomOsc = ctx.createOscillator();
    const boomGain = ctx.createGain();
    boomOsc.type = 'sine';
    boomOsc.frequency.setValueAtTime(145, t0);
    boomOsc.frequency.exponentialRampToValueAtTime(36, t0 + 0.34);

    boomGain.gain.setValueAtTime(0.0001, t0);
    boomGain.gain.linearRampToValueAtTime(0.42, t0 + 0.012);
    boomGain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.44);

    boomOsc.connect(boomGain);
    boomGain.connect(this.audio.sfxBus);
    boomOsc.start(t0);
    boomOsc.stop(t0 + 0.46);

    // 噪声碎裂（主爆裂 + 4 颗零散火花噼啪）
    if (this.audio.noiseBuffer) {
      const crackleTimes = [0.02, 0.14, 0.24, 0.36, 0.48];
      crackleTimes.forEach((dt, idx) => {
        const src = ctx.createBufferSource();
        src.buffer = this.audio.noiseBuffer;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(idx === 0 ? 1400 : 2400 + idx * 650, t0 + dt);
        bp.Q.setValueAtTime(idx === 0 ? 0.9 : 2.6, t0 + dt);

        const g = ctx.createGain();
        const peak = idx === 0 ? 0.28 : 0.12 - idx * 0.016;
        const dur = idx === 0 ? 0.42 : 0.16;
        g.gain.setValueAtTime(0.0001, t0 + dt);
        g.gain.linearRampToValueAtTime(Math.max(0.02, peak), t0 + dt + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + dur);

        src.connect(bp);
        bp.connect(g);
        g.connect(this.audio.sfxBus);
        src.start(t0 + dt, Math.random() * 1.1);
        src.stop(t0 + dt + dur + 0.03);
      });
    }
  }

  /**
   * 5. heart（比心）：温柔粉金大七和弦铺底
   */
  playHeartChord() {
    if (!this._canPlay()) return;
    const freqs = ['C4', 'E4', 'G4', 'B4', 'D5'].map(noteToFreq);
    this.audio.playPadChord(freqs, this.audio.currentTime + 0.01, 1.85, 0.62, 'sfx');
  }

  /**
   * 6. thumbsUp（竖拇指）：明亮的三音上扬
   */
  playThumbsUp() {
    if (!this._canPlay()) return;
    const notes = ['C5', 'E5', 'G5'];
    const t0 = this.audio.currentTime + 0.01;
    notes.forEach((n, i) => {
      this.audio.playMusicBox(noteToFreq(n), t0 + i * 0.085, 0.55, 0.72 + i * 0.06, 'sfx');
    });
  }

  /**
   * 7. shutter（拍照）：清脆双段机械快门声
   */
  playShutter() {
    if (!this._canPlay() || !this.audio.noiseBuffer) return;
    const ctx = this.audio.ctx;
    const t0 = ctx.currentTime + 0.005;

    [0, 0.055].forEach((offset, idx) => {
      const src = ctx.createBufferSource();
      src.buffer = this.audio.noiseBuffer;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(idx === 0 ? 1800 : 2600, t0 + offset);

      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0 + offset);
      g.gain.linearRampToValueAtTime(idx === 0 ? 0.32 : 0.24, t0 + offset + 0.003);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + offset + 0.042);

      src.connect(hp);
      hp.connect(g);
      g.connect(this.audio.sfxBus);
      src.start(t0 + offset, Math.random() * 0.6);
      src.stop(t0 + offset + 0.055);
    });
  }
}
