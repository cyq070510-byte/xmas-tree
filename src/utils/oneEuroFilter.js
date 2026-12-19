/**
 * One Euro Filter（Casiez et al., CHI 2012）— 零每帧对象分配实现：
 * - 低速时强滤波消抖（minCutoff = 1.2），高速时自适应放宽截止频率降低延迟（beta = 0.02）
 * - 同时输出平滑后坐标与平滑后速度（dx/dt），供 40ms 速度外推补偿端到端延迟
 */
const TWO_PI = Math.PI * 2;

function smoothingFactor(te, cutoff) {
  const r = TWO_PI * cutoff * te;
  return r / (r + 1);
}

export class OneEuroFilter {
  constructor(minCutoff = 1.2, beta = 0.02, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.initialized = false;
    this.xPrev = 0;
    this.dxPrev = 0;
  }

  reset() {
    this.initialized = false;
    this.xPrev = 0;
    this.dxPrev = 0;
  }

  filter(x, dtSec) {
    if (!this.initialized) {
      this.initialized = true;
      this.xPrev = x;
      this.dxPrev = 0;
      return x;
    }
    const te = Math.max(0.004, Math.min(0.2, dtSec || 0.033));
    const aD = smoothingFactor(te, this.dCutoff);
    const dx = (x - this.xPrev) / te;
    const dxHat = aD * dx + (1 - aD) * this.dxPrev;
    const cutoff = this.minCutoff + this.beta * Math.abs(dxHat);
    const a = smoothingFactor(te, cutoff);
    const xHat = a * x + (1 - a) * this.xPrev;
    this.xPrev = xHat;
    this.dxPrev = dxHat;
    return xHat;
  }

  get velocity() {
    return this.dxPrev;
  }
}

/**
 * 预分配双手 21 关键点（2 × 21 × 3）One Euro 滤波池与输出坐标池（零每帧 GC 分配）
 */
export class HandLandmarkFilterPool {
  constructor(maxHands = 2, minCutoff = 1.2, beta = 0.02, dCutoff = 1.0) {
    this.maxHands = maxHands;
    this._slots = [];
    this._outputHands = [];
    this._usedFlags = new Uint8Array(maxHands);

    for (let h = 0; h < maxHands; h += 1) {
      const filters = [];
      const points = [];
      for (let i = 0; i < 21; i += 1) {
        filters.push({
          x: new OneEuroFilter(minCutoff, beta, dCutoff),
          y: new OneEuroFilter(minCutoff, beta, dCutoff),
          z: new OneEuroFilter(minCutoff, beta, dCutoff)
        });
        points.push({ x: 0, y: 0, z: 0 });
      }
      this._slots.push({ active: false, filters, points });
    }
  }

  reset() {
    for (let h = 0; h < this.maxHands; h += 1) {
      const slot = this._slots[h];
      slot.active = false;
      for (let i = 0; i < 21; i += 1) {
        slot.filters[i].x.reset();
        slot.filters[i].y.reset();
        slot.filters[i].z.reset();
      }
    }
    this._outputHands.length = 0;
  }

  /**
   * 镜像 X 并按最近腕部匹配槽位，执行 One Euro 滤波；直接复用内部对象池，零新对象分配
   */
  filterHands(rawHands, dtSec) {
    this._outputHands.length = 0;
    if (!rawHands || rawHands.length === 0) {
      this.reset();
      return this._outputHands;
    }

    this._usedFlags.fill(0);
    const count = Math.min(this.maxHands, rawHands.length);

    for (let r = 0; r < count; r += 1) {
      const raw = rawHands[r];
      if (!raw || raw.length < 21) continue;

      const wristX = 1 - (raw[0].x || 0);
      const wristY = raw[0].y || 0;

      // 优先匹配最近已激活槽位，否则分配一个空闲槽位并重置滤波器
      let chosen = -1;
      let bestDist = 0.36;
      for (let s = 0; s < this.maxHands; s += 1) {
        if (this._usedFlags[s] || !this._slots[s].active) continue;
        const p0 = this._slots[s].points[0];
        const d = Math.hypot(wristX - p0.x, wristY - p0.y);
        if (d < bestDist) {
          bestDist = d;
          chosen = s;
        }
      }

      let isFreshSlot = false;
      if (chosen < 0) {
        for (let s = 0; s < this.maxHands; s += 1) {
          if (!this._usedFlags[s]) {
            chosen = s;
            isFreshSlot = true;
            break;
          }
        }
      }
      if (chosen < 0) continue;

      this._usedFlags[chosen] = 1;
      const slot = this._slots[chosen];
      if (isFreshSlot || !slot.active) {
        slot.active = true;
        for (let i = 0; i < 21; i += 1) {
          slot.filters[i].x.reset();
          slot.filters[i].y.reset();
          slot.filters[i].z.reset();
        }
      }

      for (let i = 0; i < 21; i += 1) {
        const pt = raw[i];
        const mx = 1 - (pt.x || 0);
        const my = pt.y || 0;
        const mz = pt.z || 0;
        const f = slot.filters[i];
        const outPt = slot.points[i];
        outPt.x = f.x.filter(mx, dtSec);
        outPt.y = f.y.filter(my, dtSec);
        outPt.z = f.z.filter(mz, dtSec);
      }

      this._outputHands.push(slot.points);
    }

    // 释放本帧未匹配到的槽位
    for (let s = 0; s < this.maxHands; s += 1) {
      if (!this._usedFlags[s] && this._slots[s].active) {
        this._slots[s].active = false;
        for (let i = 0; i < 21; i += 1) {
          this._slots[s].filters[i].x.reset();
          this._slots[s].filters[i].y.reset();
          this._slots[s].filters[i].z.reset();
        }
      }
    }

    return this._outputHands;
  }

  /**
   * 读取主手指定关键点（如 8 = 食指尖，9 = 掌心）的 One Euro 内部滤波速度（归一化坐标/秒）
   */
  getPrimaryPointVelocity(landmarkIdx, outVec) {
    for (let s = 0; s < this.maxHands; s += 1) {
      const slot = this._slots[s];
      if (slot.active && slot.points === this._outputHands[0]) {
        const f = slot.filters[landmarkIdx];
        outVec.x = f.x.velocity;
        outVec.y = f.y.velocity;
        return outVec;
      }
    }
    outVec.x = 0;
    outVec.y = 0;
    return outVec;
  }
}
