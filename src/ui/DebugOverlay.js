import { CONFIG } from '../config.js';
import { QUALITY_ORDER } from '../utils/quality.js';

/**
 * ?debug=1 调试面板：
 * - 常显渲染 FPS、帧时间 p95、识别 FPS、单次推理耗时、手势输入到首次反馈延迟、主线程 longtask (>50ms) 计数
 * - 常显画质档位、渲染比例、粒子数、lightLevel、auroraLevel、激活特效与当前手势
 * - 常显手势实时判定遥测（手数/分类、挥手速度 vs 阈值、比心两手指尖距离/高差、合十间距、掌大/朝向、判定/拦截原因），
 *   方便真实摄像头下直观排查阈值与模式屏蔽
 */
export class DebugOverlay {
  constructor(parent, { onSelectTier, onRunGestureRegression = null }) {
    this.onSelectTier = onSelectTier;
    this.el = document.createElement('div');
    this.el.className = 'debug-overlay';

    this.fpsVal = this._addRow('渲染 FPS', '60');
    this.frameP95Val = this._addRow('帧时间 p95', '16.7 ms');
    this.recogFpsVal = this._addRow('识别 FPS', '0.0 Hz');
    this.inferMsVal = this._addRow('单次推理', '—');
    this.latencyVal = this._addRow('输入→反馈延迟', '—');
    this.longTaskVal = this._addRow('longtask(>50ms)', '0');
    this.tierVal = this._addRow('画质档位', '极致');
    this.scaleVal = this._addRow('渲染比例', '100%');
    this.particlesVal = this._addRow('粒子数', '0');
    this.lightVal = this._addRow('lightLevel', '1.00');
    this.auroraVal = this._addRow('auroraLevel', '0.30');
    this.effectsVal = this._addRow('激活特效', '无', true);
    this.gestureVal = this._addRow('当前手势', '—');

    // 真实摄像头手势实时判定数据区块
    const sep = document.createElement('div');
    sep.style.cssText = 'margin:5px 0 4px;border-top:1px solid rgba(255,217,232,0.18);';
    this.el.appendChild(sep);

    this.telMpVal = this._addRow('手部/分类', '0手 · —');
    this.telWaveVal = this._addRow('挥手 |vx|/阈值', '0.00 / 0.78');
    this.telHeartVal = this._addRow('比心(拇/食/Δy)', '—');
    this.telPrayerVal = this._addRow('合十(腕/掌)', '—');
    this.telPalmVal = this._addRow('掌大 / 朝向', '—');
    this.telStateVal = this._addRow('判定状态', '待机', true);

    const tiers = document.createElement('div');
    tiers.className = 'debug-tiers';
    this.tierBtns = {};
    for (const tier of QUALITY_ORDER) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'debug-tier-btn';
      btn.textContent = CONFIG.quality.tiers[tier].label;
      btn.addEventListener('click', () => {
        if (this.onSelectTier) {
          this.onSelectTier(tier);
        }
      });
      tiers.appendChild(btn);
      this.tierBtns[tier] = btn;
    }
    this.el.appendChild(tiers);

    if (typeof onRunGestureRegression === 'function') {
      const regBtn = document.createElement('button');
      regBtn.type = 'button';
      regBtn.className = 'debug-tier-btn';
      regBtn.style.cssText = 'width:100%;margin-top:6px;';
      regBtn.textContent = '运行全手势自动回归';
      regBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onRunGestureRegression();
      });
      this.el.appendChild(regBtn);
    }

    parent.appendChild(this.el);
  }

  _addRow(label, initial, wrap = false) {
    const row = document.createElement('div');
    row.className = wrap ? 'debug-row debug-row-wrap' : 'debug-row';
    const k = document.createElement('span');
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'debug-val';
    v.textContent = initial;
    row.appendChild(k);
    row.appendChild(v);
    this.el.appendChild(row);
    return v;
  }

  update({
    fps,
    frameP95Ms = 0,
    recogFps = 0,
    inferMs = 0,
    inputToFeedbackMs = 0,
    longTaskCount = 0,
    renderScale = 1.0,
    particles,
    fxParticles = 0,
    tier,
    lightLevel = 1.0,
    auroraLevel = 0.30,
    activeEffects = [],
    gesture = '—',
    telemetry = null
  }) {
    const tierCfg = CONFIG.quality.tiers[tier];
    this.fpsVal.textContent = Number(fps).toFixed(1);
    this.frameP95Val.textContent = `${Number(frameP95Ms).toFixed(1)} ms`;
    this.recogFpsVal.textContent = `${Number(recogFps).toFixed(1)} Hz`;
    this.inferMsVal.textContent = inferMs > 0 ? `${Number(inferMs).toFixed(1)} ms` : '—';
    this.latencyVal.textContent = inputToFeedbackMs > 0 ? `${Number(inputToFeedbackMs).toFixed(0)} ms` : '—';
    this.longTaskVal.textContent = String(longTaskCount);
    this.tierVal.textContent = tierCfg ? `${tierCfg.label} (${tier})` : tier;
    this.scaleVal.textContent = `${Math.round((renderScale || 1) * 100)}%`;
    this.particlesVal.textContent =
      fxParticles > 0 ? `${particles.toLocaleString()} (特效 ${fxParticles.toLocaleString()})` : particles.toLocaleString();
    this.lightVal.textContent = Number(lightLevel).toFixed(2);
    this.auroraVal.textContent = Number(auroraLevel).toFixed(2);
    this.effectsVal.textContent = activeEffects && activeEffects.length > 0 ? activeEffects.join('、') : '无';
    this.gestureVal.textContent = gesture;

    if (telemetry) {
      this.telMpVal.textContent = `${telemetry.hands}手 · ${telemetry.mpTop || '—'}`;
      const absVx = Math.abs(telemetry.waveVx || 0);
      const wTh = telemetry.waveThreshold ?? CONFIG.gestures.motion.waveVelocityThreshold ?? 0.78;
      const openTag = telemetry.openPalmNow ? '张' : '闭';
      this.telWaveVal.textContent = `${absVx.toFixed(2)}/${wTh.toFixed(2)} (${openTag})`;
      if (telemetry.heartThumbDist >= 0) {
        this.telHeartVal.textContent =
          `${telemetry.heartThumbDist.toFixed(2)} / ${telemetry.heartIndexDist.toFixed(2)} / ${telemetry.heartVGap.toFixed(2)}`;
      } else {
        this.telHeartVal.textContent = '需双手';
      }
      if (telemetry.prayerWristDist >= 0) {
        this.telPrayerVal.textContent = `${telemetry.prayerWristDist.toFixed(2)} / ${telemetry.prayerPalmDist.toFixed(2)}`;
      } else {
        this.telPrayerVal.textContent = '需双手';
      }
      this.telPalmVal.textContent =
        telemetry.hands > 0
          ? `${telemetry.palmSize.toFixed(2)} / ${telemetry.facingRatio.toFixed(2)}`
          : '—';
      const candStr = telemetry.candidate && telemetry.candidate !== '—'
        ? `${telemetry.candidate} ${telemetry.holdPct}%`
        : '';
      this.telStateVal.textContent = `${telemetry.mode}${candStr ? `·${candStr}` : ''}·${telemetry.reason || '—'}`;
    }

    for (const key of QUALITY_ORDER) {
      this.tierBtns[key].classList.toggle('is-current', key === tier);
    }
  }
}
