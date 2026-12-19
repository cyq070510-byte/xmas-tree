import { CONFIG } from '../config.js';
import { HandLandmarkFilterPool } from '../utils/oneEuroFilter.js';

function dist2D(a, b) {
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0));
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

const CLOSED_FINGERTIP_INDICES = [8, 12, 16, 20];

/**
 * 10 种手势识别与优先级状态机（全手势回归修复 + 实时诊断遥测版）：
 * - 使用 One Euro Filter（minCutoff=1.2, beta=0.02）平滑坐标并供 40ms 光标外推；
 *   同时独立计算响应灵敏的掌心横向速度 _waveVx（不受 One Euro 1Hz 微分低通衰减），确保挥手在树态与炸开态均轻松触发
 * - 双手比心严格按配置判定（两拇指尖 <0.08、两食指尖 <0.10、食指在拇指上方、保持 0.30s），树态与炸开态均生效
 * - 比耶 / 竖拇指 / 合十 / 比心仅校验合理掌长下限并配几何兜底 + 0.10s 单帧丢检容错，不再被张开手防误触的严格朝向/高阈值误杀
 * - 实时输出零分配 telemetry（手数、分类、挥手速度、比心间距、合十间距、掌大/朝向、拦截原因）供 ?debug=1 面板直显
 */
export class GestureClassifier {
  constructor() {
    const minCutoff = CONFIG.gestures.oneEuroMinCutoff ?? 1.2;
    const beta = CONFIG.gestures.oneEuroBeta ?? 0.02;
    this._filterPool = new HandLandmarkFilterPool(2, minCutoff, beta, 1.0);

    // 预分配每帧复用对象池（零 GC 分配）
    this._tmpTipVel = { x: 0, y: 0 };
    this._tmpPalmVel = { x: 0, y: 0 };
    this._tmpPalmCenter = { x: 0, y: 0 };
    this._tmpPinch = { active: false, span: 0, norm: 0 };
    this._tmpCat = { score: 0, handIdx: -1 };
    this._lastFiredAt = new Map();

    this._outEvent = { type: '', palmX: 0.5, palmY: 0.5, direction: 1, speed01: 0 };
    this._outCharge = { type: '', progress: 0, palmX: 0.5, palmY: 0.5, started: false };
    this._outCont = {
      type: '',
      isPointingPose: false,
      tipX: 0.5,
      tipY: 0.5,
      dx: 0,
      dy: 0,
      vx: 0,
      vy: 0,
      speed: 0,
      zoomNorm: 0,
      span: 0,
      deltaX: 0
    };
    this._outTelemetry = {
      mode: 'tree',
      hands: 0,
      mpTop: '—',
      palmSize: 0,
      facingRatio: 0,
      waveVx: 0,
      waveThreshold: 0.78,
      openPalmNow: false,
      heartThumbDist: -1,
      heartIndexDist: -1,
      heartVGap: 0,
      prayerWristDist: -1,
      prayerPalmDist: -1,
      candidate: '—',
      holdPct: 0,
      reason: '无手部'
    };
    this._outObj = {
      handCount: 0,
      smoothedHands: null,
      handHeight01: 0,
      activeGesture: null,
      triggeredEvent: null,
      charge: null,
      continuous: null,
      telemetry: this._outTelemetry,
      _meta: null
    };

    this.reset();
  }

  reset() {
    this._filterPool.reset();
    this._handHeight01 = 0;

    this._candidate = null;
    this._candidateHoldSec = 0;
    this._candidateDropSec = 0;
    this._latchedGroup = null;
    this._latchReleaseSec = 0;
    this._lastFiredAt.clear();

    this._pinchHoldSec = 0;
    this._pinchActive = false;
    this._pinchSmoothedSpan = null;
    this._pinchLastSpan = null;

    this._prevPalmX = null;
    this._prevPalmTime = 0;
    this._smoothedVx = 0;
    this._waveVx = 0;
    this._waveBurstSec = 0;
    this._waveDir = 0;

    this._prevTipX = null;
    this._prevTipY = null;
    this._prevTipTime = 0;
    this._smoothedTipVx = 0;
    this._smoothedTipVy = 0;
  }

  clearMotionBuffers() {
    this._pinchHoldSec = 0;
    this._pinchActive = false;
    this._prevTipX = null;
    this._prevTipY = null;
    this._smoothedTipVx = 0;
    this._smoothedTipVy = 0;
    this._waveBurstSec = 0;
  }

  resetLightboxCloseCandidate() {
    if (this._candidate === 'lightboxClose') {
      this._candidate = null;
      this._candidateHoldSec = 0;
      this._candidateDropSec = 0;
    }
  }

  _latchGroupFor(gestureName) {
    if (gestureName === 'fist' || gestureName === 'implode' || gestureName === 'lightboxClose') {
      return 'closedHand';
    }
    return gestureName || null;
  }

  _updateLatchRelease(currentGroup, dt) {
    if (!this._latchedGroup) {
      this._latchReleaseSec = 0;
      return;
    }
    if (currentGroup === this._latchedGroup) {
      this._latchReleaseSec = 0;
      return;
    }
    this._latchReleaseSec += dt;
    const grace = CONFIG.gestures.releaseGraceSec ?? 0.12;
    if (this._latchReleaseSec >= grace) {
      this._latchedGroup = null;
      this._latchReleaseSec = 0;
    }
  }

  _decayCandidateOnMiss(dt) {
    if (!this._candidate) return;
    this._candidateDropSec += dt;
    const dropGrace = CONFIG.gestures.holdDropoutGraceSec ?? 0.10;
    if (this._candidateDropSec >= dropGrace) {
      this._candidate = null;
      this._candidateHoldSec = 0;
      this._candidateDropSec = 0;
    }
  }

  _isFingerExtended(hand, tipIdx, pipIdx, mcpIdx, palmSize, ratioMin = 1.18) {
    const dTipWrist = dist2D(hand[0], hand[tipIdx]);
    const dPipWrist = dist2D(hand[0], hand[pipIdx]);
    const dTipMcp = dist2D(hand[mcpIdx], hand[tipIdx]);
    const dPipMcp = dist2D(hand[mcpIdx], hand[pipIdx]);
    return dTipWrist / palmSize >= ratioMin && dTipWrist > dPipWrist * 1.05 && dTipMcp > dPipMcp * 1.10;
  }

  _isFingerCurled(hand, tipIdx, pipIdx, palmSize, maxRatio = 1.28) {
    const dTipWrist = dist2D(hand[0], hand[tipIdx]);
    const dPipWrist = dist2D(hand[0], hand[pipIdx]);
    return dTipWrist <= dPipWrist * 1.08 || dTipWrist / palmSize <= maxRatio;
  }

  _computePalmMetrics(hand) {
    const palmSize = dist2D(hand[0], hand[9]);
    const ax = hand[5].x - hand[0].x;
    const ay = hand[5].y - hand[0].y;
    const bx = hand[17].x - hand[0].x;
    const by = hand[17].y - hand[0].y;
    const crossArea = Math.abs(ax * by - ay * bx);
    const facingRatio = crossArea / Math.max(1e-4, palmSize * palmSize);
    return { palmSize, facingRatio };
  }

  /**
   * 防误触过滤（分层）：
   * - 张开手炸开：严格校验掌长 + 掌面朝向 + 置信度，避免挥手误炸
   * - 其余手势（比耶、竖拇指、握拳）：仅校验宽松掌长下限与各自配置置信度（含几何兜底）
   */
  _passesFilter(hand, confidenceScore, { strictOpenPalm = false, minScore = 0.45, geomStrong = false } = {}) {
    const fCfg = CONFIG.gestures.antiFalseTrigger;
    if (!fCfg || !hand || hand.length < 21) return { ok: true, reason: 'OK' };

    const { palmSize, facingRatio } = this._computePalmMetrics(hand);
    const minSize = strictOpenPalm ? (fCfg.minHandSize ?? 0.085) : (fCfg.generalMinHandSize ?? 0.052);
    if (palmSize < minSize) {
      return { ok: false, reason: `掌小(${palmSize.toFixed(2)}<${minSize})` };
    }

    if (strictOpenPalm) {
      const minFacing = fCfg.minFacingRatio ?? 0.22;
      if (facingRatio < minFacing) {
        return { ok: false, reason: `侧掌(${facingRatio.toFixed(2)}<${minFacing})` };
      }
    }

    const reqConf = strictOpenPalm ? (fCfg.minConfidence ?? 0.52) : minScore;
    if (!geomStrong && confidenceScore < reqConf) {
      return { ok: false, reason: `置信低(${confidenceScore.toFixed(2)}<${reqConf})` };
    }

    return { ok: true, reason: 'OK' };
  }

  /**
   * 几何检测 1：双手比心（严格按规格：两拇指尖 <0.08、两食指尖 <0.10、食指在拇指上方）
   */
  _checkTwoHandHeart(hands, tel) {
    if (hands.length < 2) {
      tel.heartThumbDist = -1;
      tel.heartIndexDist = -1;
      tel.heartVGap = 0;
      return false;
    }
    const cfg = CONFIG.gestures.heart;
    const h0 = hands[0];
    const h1 = hands[1];

    const thumbDist = dist2D(h0[4], h1[4]);
    const indexDist = dist2D(h0[8], h1[8]);
    const avgThumbY = (h0[4].y + h1[4].y) * 0.5;
    const avgIndexY = (h0[8].y + h1[8].y) * 0.5;
    // 归一化坐标系 y 向下：食指在拇指上方 => avgThumbY > avgIndexY
    const verticalGap = avgThumbY - avgIndexY;
    const wristDist = dist2D(h0[0], h1[0]);
    const palmDist = dist2D(h0[9], h1[9]);

    tel.heartThumbDist = thumbDist;
    tel.heartIndexDist = indexDist;
    tel.heartVGap = verticalGap;

    // 区分比心（双手张成心形拱洞，两掌心/手腕间距 >=0.12）与双手合十（双掌紧贴，间距 <0.12）
    const minArch = cfg.minArchWidth ?? 0.12;
    return (
      thumbDist < (cfg.thumbTipMaxDist ?? 0.08) &&
      indexDist < (cfg.indexTipMaxDist ?? 0.10) &&
      verticalGap >= (cfg.minVerticalGap ?? 0.015) &&
      Math.max(wristDist, palmDist) >= minArch
    );
  }

  /**
   * 几何检测 2：双手合十（两手腕、两掌心、两中指尖靠近且手指大致朝上）
   */
  _checkPrayer(hands, tel) {
    if (hands.length < 2) {
      tel.prayerWristDist = -1;
      tel.prayerPalmDist = -1;
      return false;
    }
    const cfg = CONFIG.gestures.prayer;
    const h0 = hands[0];
    const h1 = hands[1];

    const wristDist = dist2D(h0[0], h1[0]);
    const palmDist = dist2D(h0[9], h1[9]);
    const tipDist = dist2D(h0[12], h1[12]);

    tel.prayerWristDist = wristDist;
    tel.prayerPalmDist = palmDist;

    if (wristDist > cfg.wristMaxDist || palmDist > cfg.palmMaxDist) return false;
    if (tipDist > (cfg.fingerTipMaxDist ?? 0.34)) return false;

    const len0 = Math.max(0.04, dist2D(h0[0], h0[12]));
    const len1 = Math.max(0.04, dist2D(h1[0], h1[12]));
    const up0 = (h0[0].y - h0[12].y) / len0;
    const up1 = (h1[0].y - h1[12].y) / len1;
    return up0 >= cfg.minFingersUpDot && up1 >= cfg.minFingersUpDot;
  }

  /**
   * 几何检测 3：单手张开（至少四指伸直且拇指微展，用于 Open_Palm 兜底与挥手校验）
   */
  _isOpenPalmGeometric(hand, relaxedForWave = false) {
    const palmSize = Math.max(0.04, dist2D(hand[0], hand[9]));
    let ext = 0;
    if (this._isFingerExtended(hand, 8, 6, 5, palmSize, relaxedForWave ? 1.10 : 1.14)) ext += 1;
    if (this._isFingerExtended(hand, 12, 10, 9, palmSize, relaxedForWave ? 1.12 : 1.16)) ext += 1;
    if (this._isFingerExtended(hand, 16, 14, 13, palmSize, relaxedForWave ? 1.06 : 1.10)) ext += 1;
    if (this._isFingerExtended(hand, 20, 18, 17, palmSize, relaxedForWave ? 1.00 : 1.04)) ext += 1;
    if (relaxedForWave) {
      return ext >= 3;
    }
    const thumbSpread = dist2D(hand[4], hand[5]) / palmSize >= 0.28;
    return ext >= 4 && thumbSpread;
  }

  /**
   * 几何检测 4：比耶 Victory 兜底（食指+中指伸直并张开成 V，无名指+小指蜷起）
   */
  _isVictoryGeometric(hand) {
    const palmSize = Math.max(0.04, dist2D(hand[0], hand[9]));
    const idxExt = this._isFingerExtended(hand, 8, 6, 5, palmSize, 1.20);
    const midExt = this._isFingerExtended(hand, 12, 10, 9, palmSize, 1.22);
    if (!idxExt || !midExt) return false;
    const ringCurled = this._isFingerCurled(hand, 16, 14, palmSize, 1.24);
    const pinkyCurled = this._isFingerCurled(hand, 20, 18, palmSize, 1.24);
    const vSpread = dist2D(hand[8], hand[12]) / palmSize >= 0.24;
    return ringCurled && pinkyCurled && vSpread;
  }

  /**
   * 几何检测 5：竖大拇指 Thumb_Up 兜底（拇指尖明显高于拇指根与食指根，其余四指蜷起）
   */
  _isThumbUpGeometric(hand) {
    const palmSize = Math.max(0.04, dist2D(hand[0], hand[9]));
    const thumbUpGap = (hand[2].y - hand[4].y) / palmSize;
    const thumbAboveIndex = (hand[5].y - hand[4].y) / palmSize;
    const thumbLen = dist2D(hand[2], hand[4]) / palmSize;
    if (thumbUpGap < 0.32 || thumbAboveIndex < 0.16 || thumbLen < 0.42) return false;
    const idxCurled = this._isFingerCurled(hand, 8, 6, palmSize, 1.25);
    const midCurled = this._isFingerCurled(hand, 12, 10, palmSize, 1.25);
    const ringCurled = this._isFingerCurled(hand, 16, 14, palmSize, 1.25);
    const pinkyCurled = this._isFingerCurled(hand, 20, 18, palmSize, 1.25);
    return idxCurled && midCurled && ringCurled && pinkyCurled;
  }

  _isHandClosedGeometric(hand) {
    const palmSize = Math.max(0.04, dist2D(hand[0], hand[9]));
    const indexTipWrist = dist2D(hand[0], hand[8]);
    const indexPipWrist = dist2D(hand[0], hand[6]);
    if (indexTipWrist / palmSize >= 1.12 && indexTipWrist > indexPipWrist * 1.05) {
      return false;
    }

    const pc = this._tmpPalmCenter;
    pc.x = (hand[0].x + hand[9].x) * 0.5;
    pc.y = (hand[0].y + hand[9].y) * 0.5;

    let sumRatio = 0;
    let maxRatio = 0;
    let curledCount = 0;
    for (let i = 0; i < CLOSED_FINGERTIP_INDICES.length; i += 1) {
      const ti = CLOSED_FINGERTIP_INDICES[i];
      const r = dist2D(hand[ti], pc) / palmSize;
      sumRatio += r;
      if (r > maxRatio) maxRatio = r;
      if (this._isFingerCurled(hand, ti, ti - 2, palmSize, 1.06)) {
        curledCount += 1;
      }
    }
    const avgRatio = sumRatio * 0.25;
    const gatherThresh = CONFIG.gestures.explode?.closedHandGatherRatio ?? 0.94;
    return curledCount >= 4 && avgRatio <= gatherThresh && maxRatio <= 1.20;
  }

  _isIndexPointingGeometric(hand) {
    const cfg = CONFIG.gestures.pointing;
    const palmSize = Math.max(0.04, dist2D(hand[0], hand[9]));

    const indexExtended = this._isFingerExtended(
      hand,
      8,
      6,
      5,
      palmSize,
      cfg.indexExtendedMinRatio ?? 1.16
    );
    if (!indexExtended) return false;

    const curlMax = cfg.curledOthersMaxRatio ?? 1.28;
    const midCurled = this._isFingerCurled(hand, 12, 10, palmSize, curlMax);
    const ringCurled = this._isFingerCurled(hand, 16, 14, palmSize, curlMax);
    const pinkyCurled = this._isFingerCurled(hand, 20, 18, palmSize, curlMax);
    return midCurled && ringCurled && pinkyCurled;
  }

  _detectPinch(hand) {
    const out = this._tmpPinch;
    out.active = false;
    out.span = 0;
    out.norm = 0;

    const cfg = CONFIG.gestures.pinch;
    const palmSize = Math.max(0.04, dist2D(hand[0], hand[9]));

    const idxRatio = dist2D(hand[0], hand[8]) / palmSize;
    const thumbRatio = dist2D(hand[0], hand[4]) / palmSize;
    const midRatio = dist2D(hand[0], hand[12]) / palmSize;
    const ringRatio = dist2D(hand[0], hand[16]) / palmSize;
    const pinkyRatio = dist2D(hand[0], hand[20]) / palmSize;

    const indexExtended = idxRatio >= cfg.extendedMinRatio;
    const thumbExtended = thumbRatio >= 0.84;
    const othersCurled =
      midRatio <= cfg.curledMaxRatio &&
      ringRatio <= cfg.curledMaxRatio &&
      pinkyRatio <= cfg.curledMaxRatio;

    if (!indexExtended || !thumbExtended || !othersCurled) {
      return out;
    }

    const span = dist2D(hand[4], hand[8]);
    const thumbOutFromIndexMcp = dist2D(hand[4], hand[5]) / palmSize;
    if (thumbOutFromIndexMcp < 0.34 || span > cfg.maxSpan * 1.25) {
      return out;
    }

    out.active = true;
    out.span = span;
    out.norm = clamp01((span - cfg.minSpan) / Math.max(0.02, cfg.maxSpan - cfg.minSpan));
    return out;
  }

  _getBestCategory(gesturesList, targetName) {
    let bestScore = 0;
    let bestIdx = -1;
    if (gesturesList && gesturesList.length > 0) {
      for (let i = 0; i < gesturesList.length; i += 1) {
        const list = gesturesList[i];
        if (!Array.isArray(list)) continue;
        for (let k = 0; k < list.length; k += 1) {
          const item = list[k];
          if (item && item.categoryName === targetName && item.score > bestScore) {
            bestScore = item.score;
            bestIdx = i;
          }
        }
      }
    }
    this._tmpCat.score = bestScore;
    this._tmpCat.handIdx = bestIdx;
    return this._tmpCat;
  }

  _isCooldownReady(key, cooldownSec, nowSec) {
    const prev = this._lastFiredAt.get(key) ?? -999;
    return nowSec - prev >= cooldownSec;
  }

  _canFireCooldown(key, cooldownSec, nowSec) {
    if (!this._isCooldownReady(key, cooldownSec, nowSec)) return false;
    this._lastFiredAt.set(key, nowSec);
    return true;
  }

  /**
   * 尝试触发挥手（树态与炸开态共用）：需张开手掌且响应横向速度 |_waveVx| >= waveVelocityThreshold
   */
  _tryDetectWave(isOpenForWave, nowSec, dt, output, tel) {
    const mCfg = CONFIG.gestures.motion;
    const thresh = mCfg.waveVelocityThreshold ?? 0.78;
    const absWaveVx = Math.abs(this._waveVx);
    if (!isOpenForWave || absWaveVx < thresh) {
      this._waveBurstSec = Math.max(0, this._waveBurstSec - dt * 2.5);
      return false;
    }

    const dir = this._waveVx >= 0 ? 1 : -1;
    if (dir === this._waveDir) {
      this._waveBurstSec += dt;
    } else {
      this._waveDir = dir;
      this._waveBurstSec = dt;
    }

    const minBurst = mCfg.waveBurstMinSec ?? 0.045;
    if (this._waveBurstSec >= minBurst) {
      if (this._canFireCooldown('wave', mCfg.waveCooldownSec ?? 0.65, nowSec)) {
        const speed01 = clamp01((absWaveVx - thresh) / 1.45 + 0.42);
        output.activeGesture = 'wave';
        const ev = this._outEvent;
        ev.type = 'wave';
        ev.direction = dir;
        ev.speed01 = speed01;
        output.triggeredEvent = ev;
        this._waveBurstSec = 0;
        // 挥手触发时清空 openPalm 候选，杜绝挥手误触发炸开
        if (this._candidate === 'openPalm') {
          this._candidate = null;
          this._candidateHoldSec = 0;
          this._candidateDropSec = 0;
        }
        tel.reason = '触发挥手';
        return true;
      }
      tel.reason = '挥手冷却中';
    } else {
      tel.reason = `挥手确认中(${absWaveVx.toFixed(2)})`;
    }
    return false;
  }

  /**
   * 处理单帧 MediaPipe 结果，返回本帧事件、充能预反馈、持续光标/滑动状态与实时诊断遥测
   */
  process(result, nowSec, dt, { exploded = false, lightboxOpen = false } = {}) {
    const rawHands = result?.landmarks || [];
    const gestures = result?.gestures || [];
    const hands = this._filterPool.filterHands(rawHands, dt);

    const hAlpha = CONFIG.gestures.handHeightEmaAlpha ?? 0.28;
    if (hands.length > 0) {
      let sumH = 0;
      for (let i = 0; i < hands.length; i += 1) {
        const h = hands[i];
        sumH += clamp01(1.0 - (h[9].y * 0.65 + h[0].y * 0.35));
      }
      const targetH = sumH / hands.length;
      this._handHeight01 += (targetH - this._handHeight01) * hAlpha;
    } else {
      this._handHeight01 *= Math.exp(-dt * 3.5);
      if (this._handHeight01 < 0.005) this._handHeight01 = 0;
    }

    const tel = this._outTelemetry;
    tel.mode = lightboxOpen ? 'lightbox' : exploded ? 'exploded' : 'tree';
    tel.hands = hands.length;
    tel.mpTop = '—';
    tel.palmSize = 0;
    tel.facingRatio = 0;
    tel.waveVx = 0;
    tel.waveThreshold = CONFIG.gestures.motion.waveVelocityThreshold ?? 0.78;
    tel.openPalmNow = false;
    tel.heartThumbDist = -1;
    tel.heartIndexDist = -1;
    tel.heartVGap = 0;
    tel.prayerWristDist = -1;
    tel.prayerPalmDist = -1;
    tel.candidate = '—';
    tel.holdPct = 0;
    tel.reason = '无手部';

    const output = this._outObj;
    output.handCount = hands.length;
    output.smoothedHands = hands;
    output.handHeight01 = this._handHeight01;
    output.activeGesture = null;
    output.triggeredEvent = null;
    output.charge = null;
    output.continuous = null;
    output.telemetry = tel;
    output._meta = null;

    if (hands.length === 0) {
      this._candidate = null;
      this._candidateHoldSec = 0;
      this._candidateDropSec = 0;
      this._latchedGroup = null;
      this._latchReleaseSec = 0;
      this._pinchHoldSec = 0;
      this._pinchActive = false;
      this._pinchSmoothedSpan = null;
      this._pinchLastSpan = null;
      this._prevPalmX = null;
      this._smoothedVx = 0;
      this._waveVx = 0;
      this._waveBurstSec = 0;
      this._prevTipX = null;
      this._prevTipY = null;
      this._smoothedTipVx = 0;
      this._smoothedTipVy = 0;
      return output;
    }

    const gCfg = CONFIG.gestures;
    const primary = hands[0];
    const palmX = primary[9].x;
    const { palmSize: primaryPalmSizeRaw, facingRatio: primaryFacing } = this._computePalmMetrics(primary);
    const primaryPalmSize = Math.max(0.04, primaryPalmSizeRaw);

    const top0 = gestures?.[0]?.[0];
    tel.mpTop = top0 ? `${top0.categoryName} ${top0.score.toFixed(2)}` : 'None';
    tel.palmSize = primaryPalmSizeRaw;
    tel.facingRatio = primaryFacing;

    // 1. 掌心响应速度 _waveVx（独立轻平滑 alpha=0.65，绝不被 One Euro 1Hz 微分衰减吃掉挥手！）
    //    以及食指指尖 One Euro 滤波速度（供 40ms 顺滑光标外推）
    this._filterPool.getPrimaryPointVelocity(9, this._tmpPalmVel);
    this._filterPool.getPrimaryPointVelocity(8, this._tmpTipVel);

    let dx = 0;
    if (this._prevPalmX !== null && nowSec > this._prevPalmTime) {
      const spanT = Math.max(0.014, Math.min(0.20, nowSec - this._prevPalmTime));
      dx = palmX - this._prevPalmX;
      const instVx = dx / spanT;
      this._waveVx = this._waveVx * 0.35 + instVx * 0.65;
    }
    this._smoothedVx = this._waveVx;
    this._prevPalmX = palmX;
    this._prevPalmTime = nowSec;
    tel.waveVx = this._waveVx;

    const tipX = primary[8].x;
    const tipY = primary[8].y;
    let tipDx = 0;
    let tipDy = 0;
    if (this._prevTipX !== null && nowSec > this._prevTipTime) {
      tipDx = tipX - this._prevTipX;
      tipDy = tipY - this._prevTipY;
    }
    this._smoothedTipVx = this._tmpTipVel.x;
    this._smoothedTipVy = this._tmpTipVel.y;
    this._prevTipX = tipX;
    this._prevTipY = tipY;
    this._prevTipTime = nowSec;

    // 实时采样双手几何指标（即使未成立也显示在调试面板，方便排查阈值）
    const isHeartNow = this._checkTwoHandHeart(hands, tel);
    const isPrayerNow = this._checkPrayer(hands, tel);

    const vicCat = this._getBestCategory(gestures, 'Victory');
    const vicScore = vicCat.score;
    const vicIdx = vicCat.handIdx;

    const thumbCat = this._getBestCategory(gestures, 'Thumb_Up');
    const thumbScore = thumbCat.score;
    const thumbIdx = thumbCat.handIdx;

    const pointCat = this._getBestCategory(gestures, 'Pointing_Up');
    const pointScore = pointCat.score;
    const pointIdx = pointCat.handIdx;

    const fistCat = this._getBestCategory(gestures, 'Closed_Fist');
    const fistScore = fistCat.score;

    const openCat = this._getBestCategory(gestures, 'Open_Palm');
    const openScore = openCat.score;
    const openIdx = openCat.handIdx;

    const indexClearlyExtended = this._isFingerExtended(primary, 8, 6, 5, primaryPalmSize, 1.14);
    const pointingNow = this._isIndexPointingGeometric(primary) || pointScore >= gCfg.pointing.minConfidence;

    const openHand = hands[openIdx >= 0 && openIdx < hands.length ? openIdx : 0] || primary;
    const geomOpenStrict = this._isOpenPalmGeometric(openHand, false);
    const geomOpenWave = this._isOpenPalmGeometric(primary, true);
    const openForWave = openScore >= 0.36 || geomOpenWave;
    tel.openPalmNow = openForWave;

    const openRaw = openScore >= gCfg.openPalm.minConfidence || geomOpenStrict;
    const openFilter = openRaw
      ? this._passesFilter(openHand, openScore, {
          strictOpenPalm: true,
          minScore: gCfg.openPalm.minConfidence,
          geomStrong: geomOpenStrict
        })
      : { ok: false, reason: '未张开' };
    const openNow = openRaw && openFilter.ok;

    const vicHand = hands[vicIdx >= 0 && vicIdx < hands.length ? vicIdx : 0] || primary;
    const geomVic = this._isVictoryGeometric(vicHand);
    const vicRaw = vicScore >= gCfg.victory.minConfidence || geomVic;
    const vicFilter = vicRaw
      ? this._passesFilter(vicHand, vicScore, {
          strictOpenPalm: false,
          minScore: gCfg.victory.minConfidence,
          geomStrong: geomVic
        })
      : { ok: false, reason: '非比耶' };
    const vicNow = vicRaw && vicFilter.ok;

    const thumbHand = hands[thumbIdx >= 0 && thumbIdx < hands.length ? thumbIdx : 0] || primary;
    const geomThumb = this._isThumbUpGeometric(thumbHand);
    const thumbRaw = thumbScore >= gCfg.thumbUp.minConfidence || geomThumb;
    const thumbFilter = thumbRaw
      ? this._passesFilter(thumbHand, thumbScore, {
          strictOpenPalm: false,
          minScore: gCfg.thumbUp.minConfidence,
          geomStrong: geomThumb
        })
      : { ok: false, reason: '非竖拇指' };
    const thumbNow = thumbRaw && thumbFilter.ok;

    const geomClosed = this._isHandClosedGeometric(primary);
    const closedRaw =
      !indexClearlyExtended &&
      !pointingNow &&
      (fistScore >= (gCfg.closedFist.minConfidence ?? 0.52) || geomClosed);
    const closedFilter = closedRaw
      ? this._passesFilter(primary, fistScore, {
          strictOpenPalm: false,
          minScore: gCfg.closedFist.minConfidence ?? 0.52,
          geomStrong: geomClosed
        })
      : { ok: false, reason: '非握拳' };
    const closedNow = closedRaw && closedFilter.ok;

    // ====== 大图浮层专用分流 ======
    if (lightboxOpen) {
      if (closedNow) {
        this._updateLatchRelease('closedHand', dt);
        const closeHoldSec = Math.max(0.22, gCfg.explode?.lightboxFistHoldSec ?? 0.22);
        return this._handleStaticEdge('lightboxClose', primary, closeHoldSec, 0.75, nowSec, dt, output, tel);
      }
      this._updateLatchRelease(openNow ? 'openPalm' : null, dt);
      this._decayCandidateOnMiss(dt);
      if (pointingNow || indexClearlyExtended) {
        output.activeGesture = 'lightboxCursor';
        const c = this._outCont;
        c.type = 'lightboxCursor';
        c.isPointingPose = true;
        c.tipX = tipX;
        c.tipY = tipY;
        c.dx = tipDx;
        c.dy = tipDy;
        c.vx = this._smoothedTipVx;
        c.vy = this._smoothedTipVy;
        c.speed = Math.hypot(this._smoothedTipVx, this._smoothedTipVy);
        output.continuous = c;
        tel.reason = '大图指尖光标';
      } else {
        tel.reason = '大图态屏蔽非关闭手势';
      }
      return output;
    }

    // ====== 炸开态专用分流（支持：握拳收回、比心照片排爱心、比耶合照、张开手快速挥手扫星尘卡片、食指滑动与选图） ======
    if (exploded) {
      if (closedNow) {
        this._updateLatchRelease('closedHand', dt);
        return this._handleStaticEdge(
          'implode',
          primary,
          gCfg.holdDurationSec ?? 0.25,
          gCfg.explode.implodeCooldownSec ?? 0.75,
          nowSec,
          dt,
          output,
          tel
        );
      }

      if (isHeartNow) {
        this._updateLatchRelease('heart', dt);
        return this._handleStaticEdge(
          'heart',
          primary,
          gCfg.heart.holdDurationSec ?? 0.30,
          gCfg.heart.cooldownSec,
          nowSec,
          dt,
          output,
          tel
        );
      }

      if (vicNow) {
        this._updateLatchRelease('victory', dt);
        return this._handleStaticEdge(
          'victory',
          vicHand,
          gCfg.victory.holdDurationSec ?? gCfg.holdDurationSec ?? 0.25,
          gCfg.victory.cooldownSec,
          nowSec,
          dt,
          output,
          tel
        );
      }

      // 炸开态支持张开手掌快速横向挥手：把附近星尘与照片卡片扫开再回弹
      if (this._tryDetectWave(openForWave && !pointingNow, nowSec, dt, output, tel)) {
        this._updateLatchRelease('wave', dt);
        return output;
      }

      this._updateLatchRelease(openNow ? 'openPalm' : null, dt);
      this._candidate = 'fingertipCursor';
      this._candidateHoldSec = gCfg.holdDurationSec ?? 0.25;
      this._candidateDropSec = 0;
      output.activeGesture = 'fingertipCursor';
      const c = this._outCont;
      c.type = 'fingertipCursor';
      c.isPointingPose = pointingNow || !openForWave;
      c.tipX = tipX;
      c.tipY = tipY;
      c.dx = tipDx;
      c.dy = tipDy;
      c.vx = this._smoothedTipVx;
      c.vy = this._smoothedTipVy;
      c.speed = Math.hypot(this._smoothedTipVx, this._smoothedTipVy);
      output.continuous = c;
      tel.candidate = 'fingertipCursor';
      tel.reason = '炸开态指尖光标';
      return output;
    }

    // ====== 常规树态 ======
    let rawDetected = null;
    let detectedHand = primary;
    let pinchActive = false;

    if (isHeartNow) {
      rawDetected = 'heart';
    } else if (isPrayerNow) {
      rawDetected = 'prayer';
    } else if (vicNow) {
      rawDetected = 'victory';
      detectedHand = vicHand;
    } else if (thumbNow) {
      rawDetected = 'thumbUp';
      detectedHand = thumbHand;
    } else {
      const isGeomPointing = this._isIndexPointingGeometric(primary);
      const pCheck = this._detectPinch(primary);
      if (pCheck.active && !isGeomPointing) {
        rawDetected = 'pinch';
        pinchActive = true;
      } else if (isGeomPointing || pointScore >= gCfg.pointing.minConfidence) {
        rawDetected = 'pointing';
        detectedHand = hands[pointIdx >= 0 && pointIdx < hands.length ? pointIdx : 0] || primary;
      } else if (closedNow) {
        // 树形下握拳仅维持边沿锁（已取消握拳变暗）
        this._updateLatchRelease('closedHand', dt);
        this._decayCandidateOnMiss(dt);
        tel.reason = '树态握拳无动作';
        return output;
      } else if (openNow) {
        rawDetected = 'openPalm';
        detectedHand = openHand;
      } else if (openRaw && !openFilter.ok) {
        tel.reason = `张开手过滤:${openFilter.reason}`;
      } else if (vicRaw && !vicFilter.ok) {
        tel.reason = `比耶过滤:${vicFilter.reason}`;
      } else if (thumbRaw && !thumbFilter.ok) {
        tel.reason = `竖拇指过滤:${thumbFilter.reason}`;
      } else {
        tel.reason = '待机观察';
      }
    }

    this._updateLatchRelease(this._latchGroupFor(rawDetected), dt);

    // 1. 优先响应张开手快速挥手（先于 openPalm 蓄力，避免挥手误炸树或被蓄力拦截）
    const motionBlocked =
      rawDetected === 'heart' ||
      rawDetected === 'prayer' ||
      rawDetected === 'victory' ||
      rawDetected === 'thumbUp' ||
      rawDetected === 'pinch' ||
      rawDetected === 'pointing';

    if (!motionBlocked && this._tryDetectWave(openForWave, nowSec, dt, output, tel)) {
      return output;
    }

    // 2. 捏合缩放
    if (rawDetected === 'pinch' && pinchActive) {
      this._pinchHoldSec += dt;
      if (this._pinchHoldSec >= gCfg.pinch.enterHoldSec) {
        this._pinchActive = true;
      }
      if (this._pinchActive) {
        const s =
          this._pinchSmoothedSpan === null
            ? this._tmpPinch.norm
            : this._pinchSmoothedSpan * 0.55 + this._tmpPinch.norm * 0.45;
        const delta = this._pinchLastSpan === null ? 0 : s - this._pinchLastSpan;
        this._pinchSmoothedSpan = s;
        if (Math.abs(delta) >= gCfg.pinch.deadzone || this._pinchLastSpan === null) {
          this._pinchLastSpan = s;
        }
        output.activeGesture = 'pinch';
        const c = this._outCont;
        c.type = 'pinch';
        c.zoomNorm = this._pinchLastSpan ?? s;
        c.span = this._tmpPinch.span;
        output.continuous = c;
        this._candidate = 'pinch';
        this._candidateHoldSec = this._pinchHoldSec;
        this._candidateDropSec = 0;
        tel.candidate = 'pinch';
        tel.holdPct = 100;
        tel.reason = '捏合缩放中';
        return output;
      }
    } else {
      this._pinchHoldSec = Math.max(0, this._pinchHoldSec - dt * 3.5);
      if (this._pinchHoldSec <= 0) {
        this._pinchActive = false;
        this._pinchSmoothedSpan = null;
        this._pinchLastSpan = null;
      }
    }

    // 3. 食指指向（0.08s 极速进入指尖光标）
    if (rawDetected === 'pointing') {
      if (this._candidate === 'pointing') {
        this._candidateHoldSec += dt;
        this._candidateDropSec = 0;
      } else {
        this._candidate = 'pointing';
        this._candidateHoldSec = dt;
        this._candidateDropSec = 0;
      }
      tel.candidate = 'pointing';
      tel.holdPct = Math.round(clamp01(this._candidateHoldSec / 0.08) * 100);
      if (this._candidateHoldSec >= 0.08) {
        output.activeGesture = 'fingertipCursor';
        const c = this._outCont;
        c.type = 'fingertipCursor';
        c.isPointingPose = true;
        c.tipX = detectedHand[8].x;
        c.tipY = detectedHand[8].y;
        c.dx = tipDx;
        c.dy = tipDy;
        c.vx = this._smoothedTipVx;
        c.vy = this._smoothedTipVy;
        c.speed = Math.hypot(this._smoothedTipVx, this._smoothedTipVy);
        output.continuous = c;
        tel.reason = '树态指尖光标';
      }
      return output;
    }

    // 4. 静态一次性手势（比心 0.30s / 张开手 0.35s / 合十·比耶·竖拇指 0.25s；首帧 <100ms 立刻出充能预反馈）
    if (rawDetected && rawDetected !== 'pinch') {
      let holdNeeded = gCfg.holdDurationSec ?? 0.25;
      let cdSec = 0.85;
      if (rawDetected === 'heart') {
        holdNeeded = gCfg.heart.holdDurationSec ?? 0.30;
        cdSec = gCfg.heart.cooldownSec;
      } else if (rawDetected === 'prayer') {
        cdSec = gCfg.prayer.cooldownSec;
      } else if (rawDetected === 'victory') {
        holdNeeded = gCfg.victory.holdDurationSec ?? holdNeeded;
        cdSec = gCfg.victory.cooldownSec;
      } else if (rawDetected === 'thumbUp') {
        holdNeeded = gCfg.thumbUp.holdDurationSec ?? holdNeeded;
        cdSec = gCfg.thumbUp.cooldownSec;
      } else if (rawDetected === 'openPalm') {
        holdNeeded = gCfg.openPalm.holdDurationSec ?? 0.35;
        cdSec = gCfg.openPalm.cooldownSec;
      }

      const openMoveSpeed = Math.hypot(this._waveVx, this._smoothedTipVy);
      const isMovingFastForOpen =
        rawDetected === 'openPalm' && openMoveSpeed > (gCfg.openPalm.maxHoldMoveSpeed ?? 0.65);

      if (isMovingFastForOpen) {
        if (this._candidate === 'openPalm') {
          this._candidate = null;
          this._candidateHoldSec = 0;
          this._candidateDropSec = 0;
        }
        tel.reason = `手移动快(${openMoveSpeed.toFixed(2)})等待挥手`;
      } else {
        this._handleStaticEdge(rawDetected, detectedHand, holdNeeded, cdSec, nowSec, dt, output, tel);
      }
    } else {
      this._decayCandidateOnMiss(dt);
    }

    // 5. 手掌缓慢左右移动旋转（非挥手速度区间）
    if (!motionBlocked && !output.triggeredEvent) {
      const absVx = Math.abs(this._waveVx);
      const mCfg = gCfg.motion;
      if (absVx >= mCfg.panMinVelocity && absVx <= (mCfg.panMaxVelocity ?? 0.72) && Math.abs(dx) < 0.28) {
        output.activeGesture = output.activeGesture || 'pan';
        const c = this._outCont;
        c.type = 'pan';
        c.vx = this._waveVx;
        c.deltaX = dx;
        output.continuous = c;
        if (tel.reason === '待机观察') tel.reason = '手掌慢移旋转';
      }
    }

    return output;
  }

  _handleStaticEdge(gestureName, hand, holdSec, cooldownSec, nowSec, dt, output, tel) {
    const group = this._latchGroupFor(gestureName);
    let isFirstFrame = false;
    if (this._candidate === gestureName) {
      this._candidateHoldSec += dt;
      this._candidateDropSec = 0;
    } else {
      this._candidate = gestureName;
      this._candidateHoldSec = dt;
      this._candidateDropSec = 0;
      isFirstFrame = true;
    }

    const latched = this._latchedGroup === group;
    const cdReady = this._isCooldownReady(group, cooldownSec, nowSec);
    const canFire = !latched && cdReady;

    tel.candidate = gestureName;
    tel.holdPct = Math.round(clamp01(this._candidateHoldSec / Math.max(0.05, holdSec)) * 100);

    if (this._candidateHoldSec >= holdSec) {
      output.activeGesture = gestureName;
      if (canFire && this._canFireCooldown(group, cooldownSec, nowSec)) {
        this._latchedGroup = group;
        this._latchReleaseSec = 0;
        const ev = this._outEvent;
        ev.type = gestureName;
        ev.palmX = hand[9].x;
        ev.palmY = hand[9].y;
        output.triggeredEvent = ev;
        tel.reason = `已触发:${gestureName}`;
      } else {
        tel.reason = latched ? `已锁等待松手:${gestureName}` : `冷却中:${gestureName}`;
      }
    } else if (canFire) {
      // 手势成立首帧（<100ms）立刻发出充能预反馈
      const ch = this._outCharge;
      ch.type = gestureName;
      ch.progress = clamp01(this._candidateHoldSec / Math.max(0.05, holdSec));
      ch.palmX = hand[9].x;
      ch.palmY = hand[9].y;
      ch.started = isFirstFrame;
      output.charge = ch;
      tel.reason = `蓄力中 ${tel.holdPct}%`;
    } else {
      tel.reason = latched ? `已锁:${gestureName}` : `冷却:${gestureName}`;
    }

    return output;
  }
}
