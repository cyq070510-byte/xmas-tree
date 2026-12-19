/**
 * 轻量零依赖时间轴与缓动动画工具
 */

export const Easings = {
  linear: (t) => t,
  easeInQuad: (t) => t * t,
  easeOutQuad: (t) => 1 - (1 - t) * (1 - t),
  easeInOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  easeInCubic: (t) => t * t * t,
  easeOutCubic: (t) => 1 - Math.pow(1 - t, 3),
  easeInOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  easeOutExpo: (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t)),
  easeInOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  easeOutBack: (t) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
  smoothstep: (t) => t * t * (3 - 2 * t)
};

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export class Timeline {
  constructor() {
    this.tracks = [];
    this.cues = [];
    this.totalDuration = 0;
    this.elapsed = 0;
    this.isPlaying = false;
    this._completed = false;
    this._onComplete = null;
  }

  /**
   * 添加连续区段动画
   * @param {number} start 开始秒数
   * @param {number} duration 持续秒数
   * @param {(eased: number, raw: number) => void} onUpdate 每帧回调
   * @param {(t: number) => number} easing 缓动函数
   */
  add(start, duration, onUpdate, easing = Easings.linear) {
    const safeDur = Math.max(0.0001, duration);
    this.tracks.push({ start, duration: safeDur, onUpdate, easing, lastProgress: -1 });
    this.totalDuration = Math.max(this.totalDuration, start + safeDur);
    return this;
  }

  /**
   * 添加时间点一次性触发回调
   * @param {number} time 触发秒数
   * @param {() => void} fn 回调
   */
  at(time, fn) {
    this.cues.push({ time, fn, fired: false });
    this.totalDuration = Math.max(this.totalDuration, time);
    return this;
  }

  onComplete(fn) {
    this._onComplete = fn;
    return this;
  }

  play() {
    this.elapsed = 0;
    this._completed = false;
    this.isPlaying = true;
    for (const track of this.tracks) {
      track.lastProgress = -1;
    }
    for (const cue of this.cues) {
      cue.fired = false;
    }
    this._evaluate(0);
    return this;
  }

  pause() {
    this.isPlaying = false;
    return this;
  }

  resume() {
    if (!this._completed) {
      this.isPlaying = true;
    }
    return this;
  }

  stop() {
    this.isPlaying = false;
    this.elapsed = 0;
    this._completed = false;
    return this;
  }

  reset() {
    this.elapsed = 0;
    this._completed = false;
    for (const track of this.tracks) {
      track.lastProgress = -1;
    }
    for (const cue of this.cues) {
      cue.fired = false;
    }
    return this;
  }

  seek(timeSec) {
    const target = Math.max(0, Math.min(timeSec, this.totalDuration));
    this.elapsed = target;
    this._completed = target >= this.totalDuration;
    for (const track of this.tracks) {
      track.lastProgress = -1;
    }
    for (const cue of this.cues) {
      cue.fired = cue.time <= target;
      if (cue.fired) {
        cue.fn();
      }
    }
    this._evaluate(target, true);
    return this;
  }

  update(dt) {
    if (!this.isPlaying || this._completed) {
      return;
    }
    this.elapsed = Math.min(this.totalDuration, this.elapsed + Math.max(0, dt));
    this._evaluate(this.elapsed, false);

    if (this.elapsed >= this.totalDuration && !this._completed) {
      this._completed = true;
      this.isPlaying = false;
      if (this._onComplete) {
        this._onComplete();
      }
    }
  }

  _evaluate(t, forceAll = false) {
    for (const cue of this.cues) {
      if (!cue.fired && t >= cue.time) {
        cue.fired = true;
        cue.fn();
      }
    }

    for (const track of this.tracks) {
      if (t < track.start) continue;
      const raw = clamp01((t - track.start) / track.duration);
      if (forceAll || raw !== track.lastProgress) {
        track.lastProgress = raw;
        track.onUpdate(track.easing(raw), raw);
      }
    }
  }
}

export class TweenManager {
  constructor() {
    this.active = [];
  }

  to({ duration = 0.4, easing = Easings.easeOutCubic, onUpdate, onComplete }) {
    const tween = {
      duration: Math.max(0.0001, duration),
      elapsed: 0,
      easing,
      onUpdate,
      onComplete,
      cancelled: false
    };
    this.active.push(tween);
    return {
      cancel: () => {
        tween.cancelled = true;
      }
    };
  }

  clear() {
    this.active.length = 0;
  }

  update(dt) {
    if (this.active.length === 0) return;
    const remaining = [];
    for (const tween of this.active) {
      if (tween.cancelled) continue;
      tween.elapsed += Math.max(0, dt);
      const raw = clamp01(tween.elapsed / tween.duration);
      const eased = tween.easing(raw);
      if (tween.onUpdate) {
        tween.onUpdate(eased, raw);
      }
      if (raw >= 1) {
        if (tween.onComplete) tween.onComplete();
      } else {
        remaining.push(tween);
      }
    }
    this.active = remaining;
  }
}
