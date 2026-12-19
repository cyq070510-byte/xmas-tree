import { CONFIG } from '../config.js';

export const QUALITY_ORDER = ['high', 'medium', 'low'];

/**
 * 桌面端默认极致档（high）；支持 URL 参数 ?quality=high|medium|low 强制指定
 */
export function detectInitialQuality() {
  try {
    const params = new URLSearchParams(window.location.search);
    const forced = params.get('quality');
    if (forced && QUALITY_ORDER.includes(forced)) {
      return forced;
    }
  } catch {
    // 忽略 URL 解析异常
  }
  return 'high';
}

/**
 * 双向滞回画质监测器：
 * - 降档：连续 3 秒 FPS < 35
 * - 升档：连续 5 秒 FPS >= 55
 * - 滞回区 [35, 55) 与切换后冷却期防止反复震荡；永不“只降不升”
 */
export class QualityMonitor {
  constructor(initialTier, onTierChange) {
    this.tier = QUALITY_ORDER.includes(initialTier) ? initialTier : 'high';
    this.onTierChange = onTierChange;
    this.fps = 60;
    this._frames = 0;
    this._sampleElapsed = 0;
    this._lowFpsStreak = 0;
    this._highFpsStreak = 0;
    this._cooldownRemaining = 0;
    this._activeTime = 0;
    this._autoLocked = false;
  }

  setTier(nextTier, lockAuto = false) {
    if (!QUALITY_ORDER.includes(nextTier)) return;
    this.tier = nextTier;
    this._lowFpsStreak = 0;
    this._highFpsStreak = 0;
    this._cooldownRemaining = CONFIG.quality.tierSwitchCooldownSec ?? 2.5;
    if (lockAuto) {
      this._autoLocked = true;
    }
  }

  resetStreak() {
    this._frames = 0;
    this._sampleElapsed = 0;
    this._lowFpsStreak = 0;
    this._highFpsStreak = 0;
  }

  update(dt, isActive = true) {
    if (!isActive || dt <= 0 || dt > 0.25) {
      return;
    }

    this._activeTime += dt;
    if (this._cooldownRemaining > 0) {
      this._cooldownRemaining = Math.max(0, this._cooldownRemaining - dt);
    }
    this._frames += 1;
    this._sampleElapsed += dt;

    if (this._sampleElapsed >= 0.4) {
      const sampleDt = this._sampleElapsed;
      const instantFps = this._frames / sampleDt;
      this.fps = this.fps * 0.45 + instantFps * 0.55;
      this._frames = 0;
      this._sampleElapsed = 0;

      // 跳过刚进入场景的着色器编译预热期与刚切档后的稳定期
      if (this._activeTime < (CONFIG.quality.warmupSec ?? 2.5) || this._cooldownRemaining > 0) {
        return;
      }
      if (this._autoLocked) return;

      const downThresh = CONFIG.quality.downgradeFpsThreshold ?? 35;
      const downDur = CONFIG.quality.downgradeDurationSec ?? 3.0;
      const upThresh = CONFIG.quality.upgradeFpsThreshold ?? 55;
      const upDur = CONFIG.quality.upgradeDurationSec ?? 5.0;

      const idx = QUALITY_ORDER.indexOf(this.tier);

      if (this.fps < downThresh) {
        this._highFpsStreak = 0;
        if (idx < QUALITY_ORDER.length - 1) {
          this._lowFpsStreak += sampleDt;
          if (this._lowFpsStreak >= downDur) {
            this._lowFpsStreak = 0;
            this._cooldownRemaining = CONFIG.quality.tierSwitchCooldownSec ?? 2.5;
            const nextTier = QUALITY_ORDER[idx + 1];
            this.tier = nextTier;
            if (this.onTierChange) {
              this.onTierChange(nextTier, 'downgrade');
            }
          }
        }
      } else if (this.fps >= upThresh) {
        this._lowFpsStreak = 0;
        if (idx > 0) {
          this._highFpsStreak += sampleDt;
          if (this._highFpsStreak >= upDur) {
            this._highFpsStreak = 0;
            this._cooldownRemaining = CONFIG.quality.tierSwitchCooldownSec ?? 2.5;
            const nextTier = QUALITY_ORDER[idx - 1];
            this.tier = nextTier;
            if (this.onTierChange) {
              this.onTierChange(nextTier, 'upgrade');
            }
          }
        }
      } else {
        // 滞回死区 [35, 55)：两侧计时平缓归零，避免抖动
        this._lowFpsStreak = Math.max(0, this._lowFpsStreak - sampleDt * 0.5);
        this._highFpsStreak = Math.max(0, this._highFpsStreak - sampleDt * 0.5);
      }
    }
  }
}
