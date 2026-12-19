import * as THREE from 'three';
import { CONFIG } from '../config.js';

const MAX_FIREWORK_SLOTS = 10;
const MAX_CLAP_SLOTS = 4;
const MAX_AUX_SLOTS = 3; // 复用于点灯迸射星尘与吹气枝尖光尾

/**
 * GPU 粒子烟花 & 拍手金色火花 & 吹气光尾 / 点灯星尘系统（声音特效强化 v2）：
 * - 烟花：5–8 朵连发（间隔 0.15–0.3s），每朵 400–800 粒子（手机 50%），爆炸半径 18%–30% 屏高，4 节丝滑长拖尾，粉/金/青绿三色，余烬飘落 2s+
 * - 拍手：轻/中/重三档，重击 300–600 金色火花从树上沿径向迸出，受重力下落 1.2s（手机 50%）
 * - 点灯星尘迸射 + 吹气枝尖顺风拖出光尾
 */
export class FireworksEffect {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.time = 0;
    this.qualityTier = initialQuality;

    this._maxBurstParticles = CONFIG.fireworks.particlesPerBurst.high;
    this._maxClapParticles = CONFIG.fireworks.clapSparkCount.high;
    this._maxAuxParticles = Math.max(
      CONFIG.fireworks.igniteSparkCount?.high ?? 280,
      CONFIG.fireworks.blowTrailCount?.high ?? 200
    );
    this._totalParticles =
      MAX_FIREWORK_SLOTS * this._maxBurstParticles +
      MAX_CLAP_SLOTS * this._maxClapParticles +
      MAX_AUX_SLOTS * this._maxAuxParticles;

    this._fwCursor = 0;
    this._clapCursor = 0;
    this._auxCursor = 0;
    this._activeBatches = [];
    this._palette = CONFIG.fireworks.colors.map((hex) => new THREE.Color(hex));

    const positions = new Float32Array(this._totalParticles * 3);
    const velocities = new Float32Array(this._totalParticles * 3);
    const colors = new Float32Array(this._totalParticles * 3);
    const startTimes = new Float32Array(this._totalParticles);
    const durations = new Float32Array(this._totalParticles);
    const sizes = new Float32Array(this._totalParticles);
    const seeds = new Float32Array(this._totalParticles);
    // kind: 0 = 烟花主爆粒/拖尾, 1 = 烟花升空光尾, 2 = 拍手星光, 3 = 烟花爆心强闪光
    const kinds = new Float32Array(this._totalParticles);

    startTimes.fill(-999);
    durations.fill(1.0);
    sizes.fill(1.0);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aVelocity', new THREE.BufferAttribute(velocities, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aStartTime', new THREE.BufferAttribute(startTimes, 1));
    geometry.setAttribute('aDuration', new THREE.BufferAttribute(durations, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute('aKind', new THREE.BufferAttribute(kinds, 1));

    this._attrs = {
      position: geometry.getAttribute('position'),
      velocity: geometry.getAttribute('aVelocity'),
      color: geometry.getAttribute('aColor'),
      startTime: geometry.getAttribute('aStartTime'),
      duration: geometry.getAttribute('aDuration'),
      size: geometry.getAttribute('aSize'),
      seed: geometry.getAttribute('aSeed'),
      kind: geometry.getAttribute('aKind')
    };

    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);
    this.uniforms = {
      uTime: { value: 0 },
      uPixelRatio: { value: dpr }
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aVelocity;
        attribute vec3 aColor;
        attribute float aStartTime;
        attribute float aDuration;
        attribute float aSize;
        attribute float aSeed;
        attribute float aKind;

        uniform float uTime;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vAlpha;
        varying float vTwinkle;
        varying float vKind;

        void main() {
          float age = uTime - aStartTime;
          if (age < 0.0 || age > aDuration) {
            vAlpha = 0.0;
            vColor = aColor;
            vTwinkle = 0.0;
            vKind = aKind;
            gl_PointSize = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          float u = age / max(0.001, aDuration);
          vec3 p = position;
          float ptScale = 1.0;

          if (aKind > 3.5) {
            // kind = 4：吹气枝尖光尾（顺风强横向飞出，带微弧漂移与柔淡拖尾）
            float dragK = 1.15;
            float drag = (1.0 - exp(-age * dragK)) / dragK;
            p += aVelocity * drag;
            p.y += sin(age * 6.0 + aSeed * 18.0) * 0.16 - 0.14 * age * age;
            float fadeIn = smoothstep(0.0, 0.08, u);
            float fadeOut = pow(1.0 - u, 1.35);
            vAlpha = fadeIn * fadeOut * 0.96;
            ptScale = 1.0 - 0.35 * u;
          } else if (aKind > 2.5) {
            // kind = 3：烟花爆心璀璨闪光球（瞬时绽放后 0.45s 优雅收敛）
            float pop = smoothstep(0.0, 0.14, u);
            float fade = pow(1.0 - u, 2.0);
            vAlpha = pop * fade * 1.25;
            ptScale = 0.60 + 1.05 * sin(u * 3.14159265);
          } else if (aKind > 1.5) {
            // kind = 2：拍手金色火花 / 点灯星尘迸发（径向高速迸出 + 清晰重力下落 1.2s）
            float dragK = 1.35;
            float drag = (1.0 - exp(-age * dragK)) / dragK;
            p += aVelocity * drag;
            p.y -= 2.45 * age * age;
            float fadeIn = smoothstep(0.0, 0.04, u);
            float fadeOut = pow(1.0 - u, 1.18);
            float glint = 0.72 + 0.45 * sin(uTime * (20.0 + aSeed * 14.0) + aSeed * 40.0);
            vAlpha = fadeIn * fadeOut * clamp(glint, 0.4, 1.25);
            ptScale = 1.05 - 0.34 * u;
          } else if (aKind > 0.5) {
            // kind = 1：烟花升空细长金色彗尾
            p += aVelocity * age;
            float fadeIn = smoothstep(0.0, 0.10, u);
            float fadeOut = 1.0 - smoothstep(0.62, 1.0, u);
            vAlpha = fadeIn * fadeOut * 0.98;
            ptScale = 1.0 - 0.22 * u;
          } else {
            // kind = 0：烟花 18%–30% 屏高超大半径绽放 + 4 节拖尾 + 2s 余烬缓缓飘落闪烁
            float dragK = 1.18;
            float dragT = (1.0 - exp(-age * dragK)) / dragK;
            p += aVelocity * dragT;
            p.y -= 0.62 * age * age;
            float fadeIn = smoothstep(0.0, 0.035, u);
            float fadeOut = pow(1.0 - u, 1.22);
            // 尾段余烬持续 2 秒缓缓飘落闪烁
            float crackle = u > 0.45 ? (0.52 + 0.72 * sin(uTime * (20.0 + aSeed * 20.0) + aSeed * 54.0)) : 1.0;
            vAlpha = fadeIn * fadeOut * clamp(crackle, 0.28, 1.32);
            ptScale = 1.08 - 0.36 * u;
          }

          float shimmer = 0.78 + 0.22 * sin(uTime * (13.0 + aSeed * 11.0) + aSeed * 31.4);
          vTwinkle = shimmer;
          vColor = aColor;
          vKind = aKind;

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(3.0, -mvPosition.z);
          float maxPx = (aKind > 2.5 && aKind < 3.5) ? 132.0 : 38.0;
          gl_PointSize = clamp(aSize * ptScale * (27.5 / dist) * uPixelRatio, 1.8, maxPx);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        varying float vTwinkle;
        varying float vKind;

        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;

          if (vKind > 3.5) {
            // 吹气枝尖顺风拉长光尾
            vec2 suv = vec2(uv.x * 0.75, uv.y * 2.5);
            float sd = length(suv);
            if (sd > 0.5) discard;
            float streak = exp(-sd * sd * 11.0) * smoothstep(0.5, 0.04, sd);
            vec3 col = mix(vColor, vec3(1.0, 0.96, 0.99), streak * 0.52);
            float alpha = clamp(streak * vAlpha * 1.15, 0.0, 1.0);
            gl_FragColor = vec4(col * alpha, alpha);
            return;
          }

          if (vKind > 2.5) {
            // 烟花中心强爆闪：白金高光核 + 柔和粉金光晕 + 精致十字芒
            float core = exp(-d * d * 26.0);
            float halo = exp(-d * d * 5.2) * 0.72;
            float crossRay = exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 3.8)
                           + exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 3.8);
            float shape = core * 1.25 + halo + crossRay * 0.65;
            vec3 col = mix(vColor, vec3(1.0, 0.99, 1.0), clamp(core * 0.85, 0.0, 1.0));
            float alpha = clamp(shape * vAlpha, 0.0, 1.0);
            gl_FragColor = vec4(col * alpha, alpha);
            return;
          }

          float core = exp(-d * d * 20.0);
          float halo = exp(-d * d * 5.6) * 0.65;
          float crossRay = exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 4.5)
                         + exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 4.5);
          float shape = core + halo + crossRay * (vKind > 1.5 ? 0.52 : 0.36);

          vec3 col = mix(vColor, vec3(1.0, 0.98, 1.0), core * 0.58);
          float alpha = clamp(shape * vAlpha * vTwinkle, 0.0, 1.0);
          gl_FragColor = vec4(col * alpha, alpha);
        }
      `
    });

    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 8;
    this.group.add(this.points);

    this.setQuality(initialQuality);
  }

  setQuality(tier) {
    this.qualityTier = CONFIG.quality.tiers[tier] ? tier : 'medium';
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);
    this.uniforms.uPixelRatio.value = dpr;
  }

  /**
   * 发射一组 5–8 朵连发烟花（间隔 0.15–0.3s，每朵 400–800 粒子，爆炸半径 18%–30% 屏高，粉/金/青绿三色呼应极光，余烬飘落 2s+）
   */
  launchSalvo({ aspect = 1.6, onBurst = null } = {}) {
    const minCount = CONFIG.fireworks.burstCountMin ?? 5;
    const maxCount = CONFIG.fireworks.burstCountMax ?? 8;
    const count =
      this.qualityTier === 'low'
        ? Math.max(5, minCount)
        : minCount + Math.floor(Math.random() * (maxCount - minCount + 1));

    const gapMin = CONFIG.fireworks.burstIntervalMinSec ?? 0.15;
    const gapMax = CONFIG.fireworks.burstIntervalMaxSec ?? 0.30;

    const isNarrow = aspect < 0.85;
    const xMin = isNarrow ? 2.05 : 4.25;
    const xMax = isNarrow ? 3.95 : 9.45;
    const yMin = isNarrow ? 7.2 : 5.8;
    const ySpan = isNarrow ? 4.9 : 5.2;

    let accDelay = 0.02;
    for (let i = 0; i < count; i += 1) {
      const side = i % 2 === 0 ? -1 : 1;
      const laneFrac = ((i % 3) + Math.random() * 0.82) / 3.0;
      const ox = side * (xMin + laneFrac * (xMax - xMin));
      const oy = yMin + Math.random() * ySpan;
      const oz = -4.2 + Math.random() * 2.4;

      const burstDelay = accDelay;
      // 爆炸半径按 18%–30% 屏高随机梯度变化
      const burstSizeMul = (isNarrow ? 0.84 : 1.0) * (0.86 + Math.random() * 0.44);
      this._spawnSingleFirework(ox, oy, oz, this.time + burstDelay, burstSizeMul, i);
      if (onBurst) {
        onBurst(burstDelay + 0.22, i);
      }
      accDelay += gapMin + Math.random() * (gapMax - gapMin);
    }
    return count;
  }

  _spawnSingleFirework(ox, oy, oz, startTime, radiusScale = 1.0, burstIndex = 0) {
    const slot = this._fwCursor % MAX_FIREWORK_SLOTS;
    this._fwCursor += 1;

    const baseOffset = slot * this._maxBurstParticles;
    const activeN = CONFIG.fireworks.particlesPerBurst[this.qualityTier] || 500;
    const flashN = 2; // 2 颗叠加爆心强闪光
    const trailN = Math.min(34, Math.floor(activeN * 0.06));
    const burstN = Math.max(32, activeN - trailN - flashN);

    const ascentDur = 0.22;
    const burstStart = startTime + ascentDur;
    const baseDur = CONFIG.fireworks.durationSec ?? 2.65;

    // 粉 / 金 / 青绿（呼应极光）三主题循环混搭 + 纯白闪烁星核
    const pinkCol = new THREE.Color(Math.random() < 0.5 ? '#ff74ba' : '#ffc2e0');
    const goldCol = new THREE.Color(Math.random() < 0.5 ? '#ffd25a' : '#ffebb0');
    const cyanCol = new THREE.Color(Math.random() < 0.5 ? '#38f0b0' : '#78ffe0');
    const whiteCol = new THREE.Color('#ffffff');
    const triad = [pinkCol, goldCol, cyanCol];
    const primaryCol = triad[burstIndex % 3];
    const secondaryCol = triad[(burstIndex + 1) % 3];
    const accentCol = triad[(burstIndex + 2) % 3];

    const posArr = this._attrs.position.array;
    const velArr = this._attrs.velocity.array;
    const colArr = this._attrs.color.array;
    const stArr = this._attrs.startTime.array;
    const durArr = this._attrs.duration.array;
    const sizeArr = this._attrs.size.array;
    const seedArr = this._attrs.seed.array;
    const kindArr = this._attrs.kind.array;

    const launchY = Math.max(1.2, oy - 3.8);
    // 每条射线由 4 颗连续递减拖尾粒组成，画出璀璨长拖尾弧线
    const segsPerRay = 4;
    const rayCount = Math.floor(burstN / segsPerRay);

    for (let i = 0; i < this._maxBurstParticles; i += 1) {
      const idx = baseOffset + i;
      const i3 = idx * 3;

      if (i >= activeN) {
        stArr[idx] = -999;
        continue;
      }

      if (i < flashN) {
        posArr[i3] = ox;
        posArr[i3 + 1] = oy;
        posArr[i3 + 2] = oz;
        velArr[i3] = 0;
        velArr[i3 + 1] = 0;
        velArr[i3 + 2] = 0;
        const fc = i === 0 ? whiteCol : primaryCol;
        colArr[i3] = fc.r;
        colArr[i3 + 1] = fc.g;
        colArr[i3 + 2] = fc.b;
        stArr[idx] = burstStart;
        durArr[idx] = i === 0 ? 0.44 : 0.66;
        sizeArr[idx] = (i === 0 ? 44.0 : 72.0) * radiusScale;
        seedArr[idx] = Math.random();
        kindArr[idx] = 3;
      } else if (i < flashN + trailN) {
        const ti = i - flashN;
        const frac = ti / Math.max(1, trailN);
        posArr[i3] = ox + (Math.random() - 0.5) * 0.08;
        posArr[i3 + 1] = launchY + (oy - launchY) * frac * 0.42;
        posArr[i3 + 2] = oz + (Math.random() - 0.5) * 0.08;

        velArr[i3] = (Math.random() - 0.5) * 0.28;
        velArr[i3 + 1] = ((oy - launchY) / ascentDur) * (0.68 + 0.34 * (1 - frac));
        velArr[i3 + 2] = (Math.random() - 0.5) * 0.28;

        colArr[i3] = 1.0;
        colArr[i3 + 1] = 0.92;
        colArr[i3 + 2] = 0.74;

        stArr[idx] = startTime + frac * 0.10;
        durArr[idx] = ascentDur + 0.22;
        sizeArr[idx] = 3.4 + (1 - frac) * 3.0;
        seedArr[idx] = Math.random();
        kindArr[idx] = 1;
      } else {
        const bi = i - flashN - trailN;
        const rayIdx = Math.floor(bi / segsPerRay);
        const segIdx = bi % segsPerRay;

        if (segIdx === 0 || bi === 0) {
          const isInner = rayIdx < rayCount * 0.26;
          const isAccent = rayIdx % 5 === 0;
          const isWhiteSpark = rayIdx % 9 === 0;
          const u = Math.random() * 2 - 1;
          const theta = Math.random() * Math.PI * 2;
          const sinPhi = Math.sqrt(Math.max(0, 1 - u * u));
          const dx = sinPhi * Math.cos(theta);
          const dy = u;
          const dz = sinPhi * Math.sin(theta);

          // 18%–30% 屏高超大爆炸半径（视高约 12.8 单位 -> 半径 2.3–3.9 单位，配合 dragK=1.18 对应速度 3.4–8.2）
          const speed =
            (isInner ? 2.9 + Math.random() * 1.9 : 5.4 + Math.random() * 3.8) * radiusScale;

          posArr[i3] = ox;
          posArr[i3 + 1] = oy;
          posArr[i3 + 2] = oz;

          velArr[i3] = dx * speed;
          velArr[i3 + 1] = dy * speed + 0.55;
          velArr[i3 + 2] = dz * speed * 0.70;

          const baseC = isWhiteSpark ? whiteCol : isAccent ? accentCol : isInner ? secondaryCol : primaryCol;
          colArr[i3] = Math.min(1, baseC.r * 1.06);
          colArr[i3 + 1] = Math.min(1, baseC.g * 1.06);
          colArr[i3 + 2] = Math.min(1, baseC.b * 1.06);

          stArr[idx] = burstStart + Math.random() * 0.03;
          durArr[idx] = baseDur - 0.15 + Math.random() * 0.45;
          sizeArr[idx] = (isInner ? 5.2 : 4.5 + Math.random() * 3.4) * Math.min(1.2, radiusScale);
          seedArr[idx] = Math.random();
          kindArr[idx] = 0;
        } else {
          const headIdx = idx - segIdx;
          const h3 = headIdx * 3;
          const lagScale = segIdx === 1 ? 0.88 : segIdx === 2 ? 0.76 : 0.64;

          posArr[i3] = ox;
          posArr[i3 + 1] = oy;
          posArr[i3 + 2] = oz;

          velArr[i3] = velArr[h3] * lagScale;
          velArr[i3 + 1] = velArr[h3 + 1] * lagScale;
          velArr[i3 + 2] = velArr[h3 + 2] * lagScale;

          colArr[i3] = Math.min(1, colArr[h3] * 0.94 + 0.05);
          colArr[i3 + 1] = colArr[h3 + 1] * 0.90;
          colArr[i3 + 2] = colArr[h3 + 2] * 0.88;

          stArr[idx] = stArr[headIdx] + segIdx * 0.044;
          durArr[idx] = durArr[headIdx] * (1.0 - segIdx * 0.11);
          sizeArr[idx] = sizeArr[headIdx] * (1.0 - segIdx * 0.19);
          seedArr[idx] = seedArr[headIdx] + segIdx * 0.13;
          kindArr[idx] = 0;
        }
      }
    }

    this._activeBatches.push({ count: activeN, endTime: burstStart + baseDur + 0.45 });
    this._markNeedsUpdate();
  }

  /**
   * 拍手金色火花迸发 v2：按轻/中/重三档缩放；重击 300–600 金色火花从树上沿径向迸出，受重力下落 1.2s
   */
  launchClapSparkles(loudness01 = 0.75, tier = 'heavy') {
    const slot = this._clapCursor % MAX_CLAP_SLOTS;
    this._clapCursor += 1;

    const baseOffset = MAX_FIREWORK_SLOTS * this._maxBurstParticles + slot * this._maxClapParticles;
    const maxN = CONFIG.fireworks.clapSparkCount[this.qualityTier] || 390;
    const loud = Math.max(0.15, Math.min(1, Number(loudness01) || 0.75));
    const tierFrac = tier === 'heavy' ? 1.0 : tier === 'medium' ? 0.62 : 0.30;
    const activeN = Math.max(36, Math.round(maxN * tierFrac));
    const speedMul = tier === 'heavy' ? 1.35 + loud * 0.55 : tier === 'medium' ? 0.95 + loud * 0.35 : 0.65 + loud * 0.25;
    const sizeMul = tier === 'heavy' ? 1.25 : tier === 'medium' ? 1.0 : 0.82;
    const sparkDur = CONFIG.fireworks.clapSparkDurationSec ?? 1.2;

    const goldPalette = [
      new THREE.Color('#ffd04e'),
      new THREE.Color('#ffe696'),
      new THREE.Color('#fff5cf'),
      new THREE.Color('#ffb86c')
    ];

    const posArr = this._attrs.position.array;
    const velArr = this._attrs.velocity.array;
    const colArr = this._attrs.color.array;
    const stArr = this._attrs.startTime.array;
    const durArr = this._attrs.duration.array;
    const sizeArr = this._attrs.size.array;
    const seedArr = this._attrs.seed.array;
    const kindArr = this._attrs.kind.array;

    for (let i = 0; i < this._maxClapParticles; i += 1) {
      const idx = baseOffset + i;
      const i3 = idx * 3;
      if (i >= activeN) {
        stArr[idx] = -999;
        continue;
      }

      const hNorm = 0.12 + Math.random() * 0.80;
      const y = CONFIG.tree.baseY + hNorm * CONFIG.tree.height;
      const r = CONFIG.tree.baseRadius * Math.pow(1 - hNorm * 0.88, 0.8) * (0.90 + Math.random() * 0.22);
      const angle = Math.random() * Math.PI * 2;

      posArr[i3] = Math.cos(angle) * r;
      posArr[i3 + 1] = y;
      posArr[i3 + 2] = Math.sin(angle) * r;

      // 沿树体径向有力迸出 + 微微上抛，随后受重力清晰下落 1.2s
      const outSpd = (2.6 + Math.random() * 4.4) * speedMul;
      velArr[i3] = Math.cos(angle) * outSpd + (Math.random() - 0.5) * 0.9;
      velArr[i3 + 1] = (1.1 + Math.random() * 2.5) * speedMul;
      velArr[i3 + 2] = Math.sin(angle) * outSpd + (Math.random() - 0.5) * 0.9;

      const c = goldPalette[Math.floor(Math.random() * goldPalette.length)];
      colArr[i3] = c.r;
      colArr[i3 + 1] = c.g;
      colArr[i3 + 2] = c.b;

      stArr[idx] = this.time + Math.random() * 0.04;
      durArr[idx] = sparkDur * (0.85 + Math.random() * 0.30);
      sizeArr[idx] = (3.8 + Math.random() * 3.8) * sizeMul;
      seedArr[idx] = Math.random();
      kindArr[idx] = 2;
    }

    this._activeBatches.push({ count: activeN, endTime: this.time + sparkDur * 1.2 + 0.1 });
    this._markNeedsUpdate();
  }

  /**
   * 点灯扫亮时的星尘迸射（粉金星尘随光带自下而上顺势绽放迸出）
   */
  launchIgniteSparks() {
    const slot = this._auxCursor % MAX_AUX_SLOTS;
    this._auxCursor += 1;
    const baseOffset =
      MAX_FIREWORK_SLOTS * this._maxBurstParticles +
      MAX_CLAP_SLOTS * this._maxClapParticles +
      slot * this._maxAuxParticles;
    const activeN = Math.min(
      this._maxAuxParticles,
      CONFIG.fireworks.igniteSparkCount?.[this.qualityTier] ?? 200
    );

    const palette = [new THREE.Color('#ffd66e'), new THREE.Color('#ff92ca'), new THREE.Color('#fff4d6')];
    const posArr = this._attrs.position.array;
    const velArr = this._attrs.velocity.array;
    const colArr = this._attrs.color.array;
    const stArr = this._attrs.startTime.array;
    const durArr = this._attrs.duration.array;
    const sizeArr = this._attrs.size.array;
    const seedArr = this._attrs.seed.array;
    const kindArr = this._attrs.kind.array;

    for (let i = 0; i < this._maxAuxParticles; i += 1) {
      const idx = baseOffset + i;
      const i3 = idx * 3;
      if (i >= activeN) {
        stArr[idx] = -999;
        continue;
      }
      const hNorm = Math.random();
      const y = CONFIG.tree.baseY + hNorm * CONFIG.tree.height;
      const r = CONFIG.tree.baseRadius * Math.pow(1 - hNorm * 0.88, 0.8) * (0.98 + Math.random() * 0.14);
      const angle = Math.random() * Math.PI * 2;

      posArr[i3] = Math.cos(angle) * r;
      posArr[i3 + 1] = y;
      posArr[i3 + 2] = Math.sin(angle) * r;

      const outSpd = 1.8 + Math.random() * 3.4;
      velArr[i3] = Math.cos(angle) * outSpd;
      velArr[i3 + 1] = 1.8 + Math.random() * 2.8;
      velArr[i3 + 2] = Math.sin(angle) * outSpd;

      const c = palette[Math.floor(Math.random() * palette.length)];
      colArr[i3] = c.r;
      colArr[i3 + 1] = c.g;
      colArr[i3 + 2] = c.b;

      // 随 1.2s 扫亮高度错峰迸发
      stArr[idx] = this.time + hNorm * 1.05;
      durArr[idx] = 0.95 + Math.random() * 0.45;
      sizeArr[idx] = 3.6 + Math.random() * 3.4;
      seedArr[idx] = Math.random();
      kindArr[idx] = 2;
    }

    this._markNeedsUpdate();
  }

  /**
   * 吹气互动：枝尖沿风向拖出清晰柔粉金光尾，持续随风飘动
   */
  launchBlowTipTrails(dir = 1, strength01 = 0.85) {
    const slot = this._auxCursor % MAX_AUX_SLOTS;
    this._auxCursor += 1;
    const baseOffset =
      MAX_FIREWORK_SLOTS * this._maxBurstParticles +
      MAX_CLAP_SLOTS * this._maxClapParticles +
      slot * this._maxAuxParticles;
    const activeN = Math.min(
      this._maxAuxParticles,
      CONFIG.fireworks.blowTrailCount?.[this.qualityTier] ?? 145
    );
    const sign = dir < 0 ? -1 : 1;
    const s = Math.max(0.3, Math.min(1, Number(strength01) || 0.85));

    const palette = [new THREE.Color('#ffd8ec'), new THREE.Color('#ff9cc8'), new THREE.Color('#ffe8b6')];
    const posArr = this._attrs.position.array;
    const velArr = this._attrs.velocity.array;
    const colArr = this._attrs.color.array;
    const stArr = this._attrs.startTime.array;
    const durArr = this._attrs.duration.array;
    const sizeArr = this._attrs.size.array;
    const seedArr = this._attrs.seed.array;
    const kindArr = this._attrs.kind.array;

    for (let i = 0; i < this._maxAuxParticles; i += 1) {
      const idx = baseOffset + i;
      const i3 = idx * 3;
      if (i >= activeN) {
        stArr[idx] = -999;
        continue;
      }
      const hNorm = 0.08 + Math.random() * 0.88;
      const y = CONFIG.tree.baseY + hNorm * CONFIG.tree.height;
      const r = CONFIG.tree.baseRadius * Math.pow(1 - hNorm * 0.88, 0.8) * (0.94 + Math.random() * 0.14);
      const angle = Math.random() * Math.PI * 2;

      posArr[i3] = Math.cos(angle) * r;
      posArr[i3 + 1] = y;
      posArr[i3 + 2] = Math.sin(angle) * r;

      velArr[i3] = sign * (4.6 + Math.random() * 5.2) * (0.7 + s * 0.5);
      velArr[i3 + 1] = (Math.random() - 0.35) * 1.4;
      velArr[i3 + 2] = (Math.random() - 0.5) * 1.6;

      const c = palette[Math.floor(Math.random() * palette.length)];
      colArr[i3] = c.r;
      colArr[i3 + 1] = c.g;
      colArr[i3 + 2] = c.b;

      stArr[idx] = this.time + Math.random() * 0.85;
      durArr[idx] = 0.95 + Math.random() * 0.65;
      sizeArr[idx] = 4.2 + Math.random() * 3.8;
      seedArr[idx] = Math.random();
      kindArr[idx] = 4;
    }

    this._markNeedsUpdate();
  }

  _markNeedsUpdate() {
    this._attrs.position.needsUpdate = true;
    this._attrs.velocity.needsUpdate = true;
    this._attrs.color.needsUpdate = true;
    this._attrs.startTime.needsUpdate = true;
    this._attrs.duration.needsUpdate = true;
    this._attrs.size.needsUpdate = true;
    this._attrs.seed.needsUpdate = true;
    this._attrs.kind.needsUpdate = true;
  }

  getActiveParticleCount() {
    let total = 0;
    for (const b of this._activeBatches) {
      if (this.time <= b.endTime) total += b.count;
    }
    return total;
  }

  update(time) {
    this.time = time;
    this.uniforms.uTime.value = time;
    if (this._activeBatches.length > 0) {
      for (let i = this._activeBatches.length - 1; i >= 0; i -= 1) {
        if (time > this._activeBatches[i].endTime) {
          this._activeBatches.splice(i, 1);
        }
      }
    }
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
