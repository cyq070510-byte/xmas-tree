/**
 * 主线程性能与手势链路遥测器（零每帧对象分配，固定环形缓冲）：
 * - 渲染 FPS、帧时间 p95（ms）、单帧主线程活跃耗时 p95（ms）
 * - 识别 FPS、单次推理耗时（ms）
 * - 手势输入到画面首次反馈延迟（ms）
 * - 主线程 longtask（>50ms）计数（优先 PerformanceObserver('longtask')，不支持时按帧间隔 >50ms 兜底）
 */
export class PerfMetrics {
  constructor() {
    this._frameBuf = new Float32Array(240);
    this._workBuf = new Float32Array(240);
    this._sortScratch = new Float32Array(240);
    this._frameIdx = 0;
    this._frameCount = 0;

    this._inferBuf = new Float32Array(90);
    this._inferScratch = new Float32Array(90);
    this._inferIdx = 0;
    this._inferCount = 0;
    this._recogTimestamps = new Float64Array(90);
    this._recogTsIdx = 0;
    this._recogTsCount = 0;

    this.renderFps = 60;
    this.frameP95Ms = 16.7;
    this.workP95Ms = 4.0;
    this.recogFps = 0;
    this.inferMs = 0;
    this.inferP95Ms = 0;
    this.inputToFeedbackMs = 0;
    this.lastCursorLatencyMs = 0;
    this.lastGestureFeedbackMs = 0;
    this.longTaskCount = 0;
    this.maxLongTaskMs = 0;

    this._lastComputeMs = 0;
    this._longTaskObserver = null;
    this._usesNativeLongTask = false;
    this._initLongTaskObserver();
  }

  _initLongTaskObserver() {
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      const supported = PerformanceObserver.supportedEntryTypes;
      if (Array.isArray(supported) && !supported.includes('longtask')) return;
      this._longTaskObserver = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        for (let i = 0; i < entries.length; i += 1) {
          const dur = entries[i].duration || 0;
          if (dur > 50) {
            this.longTaskCount += 1;
            if (dur > this.maxLongTaskMs) this.maxLongTaskMs = dur;
          }
        }
      });
      this._longTaskObserver.observe({ entryTypes: ['longtask'] });
      this._usesNativeLongTask = true;
    } catch {
      this._longTaskObserver = null;
      this._usesNativeLongTask = false;
    }
  }

  recordFrame(dtMs, activeWorkMs = 0, nowMs = performance.now()) {
    if (dtMs <= 0 || dtMs > 500) return;
    this._frameBuf[this._frameIdx] = dtMs;
    this._workBuf[this._frameIdx] = Math.max(0, activeWorkMs);
    this._frameIdx = (this._frameIdx + 1) % this._frameBuf.length;
    if (this._frameCount < this._frameBuf.length) this._frameCount += 1;

    if (!this._usesNativeLongTask && dtMs > 50) {
      this.longTaskCount += 1;
      if (dtMs > this.maxLongTaskMs) this.maxLongTaskMs = dtMs;
    }

    if (nowMs - this._lastComputeMs >= 250) {
      this._lastComputeMs = nowMs;
      this._recomputeStats(nowMs);
    }
  }

  recordRecognition(inferMs, nowMs = performance.now()) {
    const val = Math.max(0, Number(inferMs) || 0);
    this._inferBuf[this._inferIdx] = val;
    this._inferIdx = (this._inferIdx + 1) % this._inferBuf.length;
    if (this._inferCount < this._inferBuf.length) this._inferCount += 1;

    this._recogTimestamps[this._recogTsIdx] = nowMs;
    this._recogTsIdx = (this._recogTsIdx + 1) % this._recogTimestamps.length;
    if (this._recogTsCount < this._recogTimestamps.length) this._recogTsCount += 1;

    this.inferMs = this.inferMs > 0 ? this.inferMs * 0.72 + val * 0.28 : val;
  }

  recordCursorLatency(latencyMs) {
    if (!(latencyMs >= 0 && latencyMs < 1000)) return;
    this.lastCursorLatencyMs = latencyMs;
    this.inputToFeedbackMs = this.inputToFeedbackMs > 0 ? this.inputToFeedbackMs * 0.65 + latencyMs * 0.35 : latencyMs;
  }

  recordGestureFirstFeedback(latencyMs) {
    if (!(latencyMs >= 0 && latencyMs < 1000)) return;
    this.lastGestureFeedbackMs = latencyMs;
    this.inputToFeedbackMs = latencyMs;
  }

  clearRecognition() {
    this._inferIdx = 0;
    this._inferCount = 0;
    this._recogTsIdx = 0;
    this._recogTsCount = 0;
    this.recogFps = 0;
    this.inferMs = 0;
    this.inferP95Ms = 0;
  }

  resetWindow() {
    this._frameIdx = 0;
    this._frameCount = 0;
    this._inferIdx = 0;
    this._inferCount = 0;
    this._recogTsIdx = 0;
    this._recogTsCount = 0;
    this.longTaskCount = 0;
    this.maxLongTaskMs = 0;
    this.lastCursorLatencyMs = 0;
    this.lastGestureFeedbackMs = 0;
    this.inputToFeedbackMs = 0;
  }

  _percentile(buf, count, scratch, pct) {
    if (count <= 0) return 0;
    for (let i = 0; i < count; i += 1) {
      scratch[i] = buf[i];
    }
    const sub = scratch.subarray(0, count);
    sub.sort();
    const idx = Math.min(count - 1, Math.max(0, Math.floor((count - 1) * pct)));
    return sub[idx];
  }

  _recomputeStats(nowMs) {
    const n = this._frameCount;
    if (n > 0) {
      let sum = 0;
      for (let i = 0; i < n; i += 1) sum += this._frameBuf[i];
      const avgDt = sum / n;
      this.renderFps = avgDt > 0 ? 1000 / avgDt : 60;
      this.frameP95Ms = this._percentile(this._frameBuf, n, this._sortScratch, 0.95);
      this.workP95Ms = this._percentile(this._workBuf, n, this._sortScratch, 0.95);
    }

    if (this._inferCount > 0) {
      this.inferP95Ms = this._percentile(this._inferBuf, this._inferCount, this._inferScratch, 0.95);
    }

    // 计算近 1.5 秒内的实际识别 FPS
    let recentCount = 0;
    let earliest = nowMs;
    const cutoff = nowMs - 1500;
    for (let i = 0; i < this._recogTsCount; i += 1) {
      const ts = this._recogTimestamps[i];
      if (ts >= cutoff) {
        recentCount += 1;
        if (ts < earliest) earliest = ts;
      }
    }
    if (recentCount >= 2) {
      const spanSec = Math.max(0.25, (nowMs - earliest) / 1000);
      this.recogFps = (recentCount - 1) / spanSec;
    } else if (recentCount === 0) {
      this.recogFps = 0;
    }
  }

  getSnapshot(nowMs = performance.now()) {
    this._recomputeStats(nowMs);
    return {
      renderFps: Number(this.renderFps.toFixed(1)),
      frameP95Ms: Number(this.frameP95Ms.toFixed(1)),
      workP95Ms: Number(this.workP95Ms.toFixed(1)),
      recogFps: Number(this.recogFps.toFixed(1)),
      inferMs: Number(this.inferMs.toFixed(1)),
      inferP95Ms: Number(this.inferP95Ms.toFixed(1)),
      inputToFeedbackMs: Number(this.inputToFeedbackMs.toFixed(1)),
      cursorLatencyMs: Number(this.lastCursorLatencyMs.toFixed(1)),
      gestureFirstFeedbackMs: Number(this.lastGestureFeedbackMs.toFixed(1)),
      longTaskCount: this.longTaskCount,
      maxLongTaskMs: Number(this.maxLongTaskMs.toFixed(1))
    };
  }

  dispose() {
    if (this._longTaskObserver) {
      try {
        this._longTaskObserver.disconnect();
      } catch {
        // ignore
      }
      this._longTaskObserver = null;
    }
  }
}
