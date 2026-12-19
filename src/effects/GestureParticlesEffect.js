import * as THREE from 'three';
import { CONFIG } from '../config.js';

/**
 * 参数心形采样 1000+ 粒子（边缘密集轮廓清晰 + 内部柔粉填充，无任何文字）
 */
function sampleHeartPoints(targetCount) {
  const out = [];
  const rimCount = Math.floor(targetCount * 0.68);

  for (let i = 0; i < targetCount; i += 1) {
    const t = Math.random() * Math.PI * 2;
    const hx = 16 * Math.pow(Math.sin(t), 3);
    const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);

    let rScale;
    let isRim = 1.0;
    if (i < rimCount) {
      // 轮廓星尘带
      rScale = 0.94 + Math.random() * 0.12;
      isRim = 1.0;
    } else {
      // 轻盈内部填充，保证立体星尘质感而非实心块
      rScale = Math.sqrt(Math.random()) * 0.92;
      isRim = 0.35;
    }

    const scale = 0.082;
    const lx = hx * scale * rScale + (Math.random() - 0.5) * 0.04;
    const ly = (hy + 2.0) * scale * rScale + (Math.random() - 0.5) * 0.04;
    const lz = (Math.random() - 0.5) * 0.22;
    out.push([lx, ly, lz, isRim]);
  }
  return out;
}

/**
 * 阶段 3 手势专属 GPU 粒子特效管理器（静默时 0 绘制开销，全部播完自动销毁）：
 * - 双手比心：屏幕中央 1000+ 粉色粒子汇聚成纯爱心（无任何文字），跳动两下后向上飘散成光点
 * - 张开手绽放 / 超新星冲击脉冲（竖大拇指祝福已改为树右侧本地字体手写/打字祝福语）
 */
export class GestureParticlesEffect {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.qualityTier = initialQuality;
    this._effects = [];

    this._tmpFwd = new THREE.Vector3();
    this._tmpRight = new THREE.Vector3();
    this._tmpUp = new THREE.Vector3();
    this._defaultSupernovaCenter = new THREE.Vector3(0, 5.2, 0);

    // 预分配超新星炸开粒子对象池（炸开与收回全程零几何体、材质、纹理新建与 GC 分配）
    this._supernovaActive = false;
    this._supernovaElapsed = 0;
    this._supernovaDuration = 1.25;
    this._supernovaCount = 0;
    this._supernovaPoints = null;
    this._supernovaUniforms = null;
    this._initSupernovaPool();
  }

  setQuality(tier) {
    this.qualityTier = CONFIG.quality.tiers[tier] ? tier : 'medium';
    this._syncSupernovaDrawRange();
  }

  setPixelRatio(dpr) {
    const v = Math.max(0.75, Math.min(CONFIG.quality.dprMax ?? 1.5, Number(dpr) || 1));
    if (this._supernovaUniforms) {
      this._supernovaUniforms.uPixelRatio.value = v;
    }
    for (let i = 0; i < this._effects.length; i += 1) {
      const u = this._effects[i].uniforms;
      if (u && u.uPixelRatio) u.uPixelRatio.value = v;
    }
  }

  _syncSupernovaDrawRange() {
    if (!this._supernovaPoints) return;
    const rayCount = this.qualityTier === 'high' ? 320 : this.qualityTier === 'medium' ? 220 : 140;
    this._supernovaCount = 3 + rayCount * 3;
    this._supernovaPoints.geometry.setDrawRange(0, this._supernovaCount);
  }

  _initSupernovaPool() {
    const maxRayCount = 320;
    const segs = 3;
    const flashN = 3;
    const total = flashN + maxRayCount * segs;

    const offsets = new Float32Array(total * 3);
    const vel = new Float32Array(total * 3);
    const col = new Float32Array(total * 3);
    const sizes = new Float32Array(total);
    const delays = new Float32Array(total);
    const kinds = new Float32Array(total);

    const cPink = new THREE.Color('#ff92c8');
    const cSoft = new THREE.Color('#ffd9ee');
    const cGold = new THREE.Color('#ffe8b6');
    const cWhite = new THREE.Color('#ffffff');
    const palette = [cPink, cSoft, cGold, cWhite];

    for (let i = 0; i < flashN; i += 1) {
      const i3 = i * 3;
      const fc = i === 0 ? cWhite : i === 1 ? cSoft : cGold;
      col[i3] = fc.r;
      col[i3 + 1] = fc.g;
      col[i3 + 2] = fc.b;
      sizes[i] = i === 0 ? 58 : i === 1 ? 96 : 135;
      delays[i] = 0;
      kinds[i] = 1;
    }

    for (let r = 0; r < maxRayCount; r += 1) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const sinP = Math.sqrt(Math.max(0, 1 - u * u));
      const dx = sinP * Math.cos(th);
      const dy = u * 0.78;
      const dz = sinP * Math.sin(th);
      const speed = 11.5 + Math.random() * 14.5;
      const baseC = palette[Math.floor(Math.random() * palette.length)];
      const baseSz = 3.8 + Math.random() * 3.8;

      for (let s = 0; s < segs; s += 1) {
        const idx = flashN + r * segs + s;
        const i3 = idx * 3;
        const lag = s === 0 ? 1.0 : s === 1 ? 0.85 : 0.70;
        offsets[i3] = dx * 0.25;
        offsets[i3 + 1] = dy * 0.25;
        offsets[i3 + 2] = dz * 0.25;
        vel[i3] = dx * speed * lag;
        vel[i3 + 1] = dy * speed * lag;
        vel[i3 + 2] = dz * speed * lag;
        col[i3] = baseC.r;
        col[i3 + 1] = baseC.g;
        col[i3 + 2] = baseC.b;
        sizes[idx] = baseSz * (s === 0 ? 1.0 : s === 1 ? 0.76 : 0.54);
        delays[idx] = s * 0.032;
        kinds[idx] = 0;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(offsets, 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aDelay', new THREE.BufferAttribute(delays, 1));
    geom.setAttribute('aKind', new THREE.BufferAttribute(kinds, 1));

    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax ?? 1.5);
    this._supernovaUniforms = {
      uCenter: { value: this._defaultSupernovaCenter.clone() },
      uElapsed: { value: 0 },
      uDuration: { value: this._supernovaDuration },
      uPixelRatio: { value: dpr }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this._supernovaUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aDelay;
        attribute float aKind;
        uniform vec3 uCenter;
        uniform float uElapsed;
        uniform float uDuration;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vKind;
        void main() {
          float age = uElapsed - aDelay;
          if (age < 0.0) {
            vAlpha = 0.0;
            gl_PointSize = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec3 p = uCenter + position;
          float sz = aSize;
          if (aKind > 0.5) {
            float fu = clamp(age / 0.42, 0.0, 1.0);
            vAlpha = sin(fu * 3.14159265) * pow(1.0 - fu, 0.85) * 1.1;
            sz = aSize * (0.45 + 0.95 * fu);
          } else {
            float u = clamp(age / max(0.2, uDuration - aDelay), 0.0, 1.0);
            float drag = (1.0 - exp(-age * 2.35)) / 2.35;
            p += aVel * drag;
            vAlpha = smoothstep(0.0, 0.05, u) * pow(1.0 - u, 1.45);
            sz = aSize * (1.15 - 0.45 * u);
          }
          vColor = aColor;
          vKind = aKind;
          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(2.2, -mvPosition.z);
          float maxPx = aKind > 0.5 ? 160.0 : 24.0;
          gl_PointSize = clamp(sz * (19.5 / dist) * uPixelRatio, 1.8, maxPx);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        varying float vKind;
        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = exp(-d * d * (vKind > 0.5 ? 14.0 : 22.0));
          float glow = exp(-d * d * 5.2) * 0.65;
          float crossRay = exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 4.0)
                         + exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 4.0);
          vec3 col = mix(vColor, vec3(1.0, 0.98, 1.0), core * 0.65);
          float a = clamp((core + glow + crossRay * (vKind > 0.5 ? 0.6 : 0.3)) * vAlpha, 0.0, 1.0);
          gl_FragColor = vec4(col * a, a);
        }
      `
    });

    this._supernovaPoints = new THREE.Points(geom, mat);
    this._supernovaPoints.frustumCulled = false;
    this._supernovaPoints.renderOrder = 16;
    this._supernovaPoints.visible = false;
    this._syncSupernovaDrawRange();
    this.group.add(this._supernovaPoints);
  }

  /**
   * 双手比心：屏幕中央 1000+ 粉色粒子汇聚成纯爱心（无任何文字），跳动两下后向上飘散成光点
   */
  launchCenterHeart(camera, { onComplete = null } = {}) {
    if (!camera) return;
    this._removeByKind('centerHeart');

    const count = CONFIG.gestures.heart.particles[this.qualityTier] || 1250;
    const sampled = sampleHeartPoints(count);

    camera.updateMatrixWorld();
    camera.getWorldDirection(this._tmpFwd).normalize();
    this._tmpRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    this._tmpUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

    const dist = Math.min(11.0, Math.max(7.0, camera.position.length() * 0.45));
    const center = camera.position.clone().addScaledVector(this._tmpFwd, dist);
    const isNarrow = (camera.aspect || 1.6) < 0.85;
    const heartScale = isNarrow ? 0.82 : 1.22;

    const startPos = new Float32Array(count * 3);
    const targetPos = new Float32Array(count * 3);
    const driftVel = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    const sizes = new Float32Array(count);

    const cDeepPink = new THREE.Color('#ff6db4');
    const cSoftPink = new THREE.Color('#ffc4e2');
    const cWhitePink = new THREE.Color('#fff4fa');
    const tmpC = new THREE.Color();

    for (let i = 0; i < count; i += 1) {
      const [lx, ly, lz, isRim] = sampled[i];
      const i3 = i * 3;

      const wx =
        center.x +
        this._tmpRight.x * (lx * heartScale) +
        this._tmpUp.x * (ly * heartScale) +
        this._tmpFwd.x * (lz * heartScale);
      const wy =
        center.y +
        this._tmpRight.y * (lx * heartScale) +
        this._tmpUp.y * (ly * heartScale) +
        this._tmpFwd.y * (lz * heartScale);
      const wz =
        center.z +
        this._tmpRight.z * (lx * heartScale) +
        this._tmpUp.z * (ly * heartScale) +
        this._tmpFwd.z * (lz * heartScale);

      // 初始从四周温柔聚拢
      const ang = Math.random() * Math.PI * 2;
      const rad = 2.6 + Math.random() * 2.8;
      startPos[i3] = center.x + this._tmpRight.x * Math.cos(ang) * rad + this._tmpUp.x * Math.sin(ang) * rad;
      startPos[i3 + 1] = center.y + this._tmpRight.y * Math.cos(ang) * rad + this._tmpUp.y * Math.sin(ang) * rad;
      startPos[i3 + 2] = center.z + this._tmpRight.z * Math.cos(ang) * rad + this._tmpUp.z * Math.sin(ang) * rad;

      targetPos[i3] = wx;
      targetPos[i3 + 1] = wy;
      targetPos[i3 + 2] = wz;

      // 飘散速度：轻盈向上飘散成星尘光点
      driftVel[i3] = (Math.random() - 0.5) * 1.45;
      driftVel[i3 + 1] = 1.65 + Math.random() * 2.35;
      driftVel[i3 + 2] = (Math.random() - 0.5) * 1.1;

      if (isRim > 0.7) {
        tmpC.copy(cDeepPink).lerp(cWhitePink, Math.random() * 0.55);
      } else {
        tmpC.copy(cDeepPink).lerp(cSoftPink, Math.random() * 0.75);
      }
      colors[i3] = tmpC.r;
      colors[i3 + 1] = tmpC.g;
      colors[i3 + 2] = tmpC.b;

      seeds[i] = Math.random();
      sizes[i] = isRim > 0.7 ? 3.2 + Math.random() * 3.0 : 2.2 + Math.random() * 2.0;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(targetPos, 3));
    geom.setAttribute('aStartPos', new THREE.BufferAttribute(startPos, 3));
    geom.setAttribute('aDriftVel', new THREE.BufferAttribute(driftVel, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const totalSec = 4.6;
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);

    const uniforms = {
      uElapsed: { value: 0 },
      uCenter: { value: center.clone() },
      uTotalSec: { value: totalSec },
      uPixelRatio: { value: dpr }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aStartPos;
        attribute vec3 aDriftVel;
        attribute vec3 aColor;
        attribute float aSeed;
        attribute float aSize;

        uniform float uElapsed;
        uniform vec3 uCenter;
        uniform float uTotalSec;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vAlpha;

        float easeInOutCubic(float t) {
          float x = clamp(t, 0.0, 1.0);
          return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) * 0.5;
        }

        void main() {
          vec3 p = position;
          float alpha = 1.0;

          if (uElapsed < 0.85) {
            // 0.0 - 0.85s：粒子汇聚成屏幕中央粉色爱心
            float f = easeInOutCubic(uElapsed / 0.85);
            p = mix(aStartPos, position, f);
            alpha = smoothstep(0.0, 0.25, f);
          } else if (uElapsed < 2.65) {
            // 0.85 - 2.65s：清晰轻盈地跳动两下（0.95-1.65s 与 1.80-2.50s）
            float b1 = clamp((uElapsed - 0.95) / 0.70, 0.0, 1.0);
            float b2 = clamp((uElapsed - 1.80) / 0.70, 0.0, 1.0);
            float pulse1 = (uElapsed >= 0.95 && uElapsed <= 1.65) ? pow(sin(b1 * 3.14159265), 2.0) : 0.0;
            float pulse2 = (uElapsed >= 1.80 && uElapsed <= 2.50) ? pow(sin(b2 * 3.14159265), 2.0) : 0.0;
            float scale = 1.0 + (pulse1 + pulse2) * 0.16;
            p = uCenter + (position - uCenter) * scale;
            alpha = 0.96 + (pulse1 + pulse2) * 0.14;
          } else {
            // 2.65 - 4.60s：向上飘散成闪烁光点
            float rawF = clamp((uElapsed - 2.65) / (uTotalSec - 2.65), 0.0, 1.0);
            float delay = aSeed * 0.22;
            float f = clamp((rawF - delay) / (1.0 - delay), 0.0, 1.0);
            p = position + aDriftVel * (f * f * 1.9);
            p.x += sin(uElapsed * 3.5 + aSeed * 20.0) * 0.28 * f;
            alpha = pow(1.0 - f, 1.35);
          }

          float shimmer = 0.76 + 0.28 * sin(uElapsed * 10.0 + aSeed * 35.0);
          vAlpha = alpha * shimmer;
          vColor = aColor;

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(2.2, -mvPosition.z);
          gl_PointSize = clamp(aSize * (15.5 / dist) * uPixelRatio, 1.8, 17.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = exp(-d * d * 20.0);
          float glow = exp(-d * d * 5.8) * 0.62;
          float crossRay = exp(-abs(uv.x) * 28.0) * exp(-abs(uv.y) * 5.0)
                         + exp(-abs(uv.y) * 28.0) * exp(-abs(uv.x) * 5.0);
          vec3 col = mix(vColor, vec3(1.0, 0.96, 0.99), core * 0.52);
          float a = clamp((core + glow + crossRay * 0.30) * vAlpha, 0.0, 1.0);
          gl_FragColor = vec4(col * a, a);
        }
      `
    });

    const points = new THREE.Points(geom, mat);
    points.frustumCulled = false;
    points.renderOrder = 16;
    this.group.add(points);

    this._effects.push({
      kind: 'centerHeart',
      points,
      count,
      uniforms,
      elapsed: 0,
      duration: totalSec,
      onComplete
    });
  }

  /**
   * 张开手「绽放」：从手心投影点向外辐射粉金星尘绽放光环
   */
  launchPalmBloomBurst(worldOrigin) {
    if (!worldOrigin) return;
    const count = this.qualityTier === 'high' ? 320 : this.qualityTier === 'medium' ? 220 : 140;
    const pos = new Float32Array(count * 3);
    const vel = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const seeds = new Float32Array(count);

    const palette = [new THREE.Color('#ffd6ea'), new THREE.Color('#ffe8b6'), new THREE.Color('#ff92c4'), new THREE.Color('#ffffff')];

    for (let i = 0; i < count; i += 1) {
      const i3 = i * 3;
      pos[i3] = worldOrigin.x;
      pos[i3 + 1] = worldOrigin.y;
      pos[i3 + 2] = worldOrigin.z;

      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const sinP = Math.sqrt(Math.max(0, 1 - u * u));
      const spd = 2.4 + Math.random() * 4.2;
      vel[i3] = sinP * Math.cos(th) * spd;
      vel[i3 + 1] = u * spd + 0.35;
      vel[i3 + 2] = sinP * Math.sin(th) * spd * 0.7;

      const c = palette[Math.floor(Math.random() * palette.length)];
      col[i3] = c.r;
      col[i3 + 1] = c.g;
      col[i3 + 2] = c.b;

      sizes[i] = 3.2 + Math.random() * 3.4;
      seeds[i] = Math.random();
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(col, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    const duration = 1.45;
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);
    const uniforms = {
      uElapsed: { value: 0 },
      uDuration: { value: duration },
      uPixelRatio: { value: dpr }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aSeed;
        uniform float uElapsed;
        uniform float uDuration;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float u = clamp(uElapsed / uDuration, 0.0, 1.0);
          float drag = (1.0 - exp(-uElapsed * 1.9)) / 1.9;
          vec3 p = position + aVel * drag;
          float fadeIn = smoothstep(0.0, 0.08, u);
          float fadeOut = pow(1.0 - u, 1.45);
          vAlpha = fadeIn * fadeOut * (0.78 + 0.25 * sin(uElapsed * 12.0 + aSeed * 30.0));
          vColor = aColor;
          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(2.2, -mvPosition.z);
          gl_PointSize = clamp(aSize * (1.0 - 0.3 * u) * (18.5 / dist) * uPixelRatio, 1.6, 18.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.005) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = exp(-d * d * 22.0);
          float glow = exp(-d * d * 6.0) * 0.55;
          vec3 col = mix(vColor, vec3(1.0, 0.98, 1.0), core * 0.5);
          float a = clamp((core + glow) * vAlpha, 0.0, 1.0);
          gl_FragColor = vec4(col * a, a);
        }
      `
    });

    const points = new THREE.Points(geom, mat);
    points.frustumCulled = false;
    points.renderOrder = 14;
    this.group.add(points);

    this._effects.push({
      kind: 'palmBloom',
      points,
      uniforms,
      elapsed: 0,
      duration
    });
  }

  /**
   * 宇宙星云炸开瞬间：复用预分配对象池（零几何体、材质、纹理新建与 GC 分配），保证反复炸开丝滑一致
   */
  launchSupernovaBlast(centerWorld = null) {
    if (!this._supernovaPoints || !this._supernovaUniforms) return;
    const c = centerWorld || this._defaultSupernovaCenter;
    this._supernovaUniforms.uCenter.value.copy(c);
    this._supernovaUniforms.uElapsed.value = 0;
    this._syncSupernovaDrawRange();
    this._supernovaElapsed = 0;
    this._supernovaActive = true;
    this._supernovaPoints.visible = true;
  }

  clearSupernova() {
    this._supernovaActive = false;
    this._supernovaElapsed = 0;
    if (this._supernovaPoints) {
      this._supernovaPoints.visible = false;
    }
  }

  _removeByKind(kind) {
    for (let i = this._effects.length - 1; i >= 0; i -= 1) {
      const fx = this._effects[i];
      if (fx.kind === kind) {
        this.group.remove(fx.points);
        fx.points.geometry.dispose();
        fx.points.material.dispose();
        this._effects.splice(i, 1);
      }
    }
  }

  getActiveParticleCount() {
    let sum = this._supernovaActive ? this._supernovaCount : 0;
    for (const fx of this._effects) {
      const n = fx.count || fx.points?.geometry?.attributes?.position?.count || 0;
      sum += n;
    }
    return sum;
  }

  update(dt) {
    if (this._supernovaActive && this._supernovaPoints && this._supernovaUniforms) {
      this._supernovaElapsed += dt;
      this._supernovaUniforms.uElapsed.value = this._supernovaElapsed;
      if (this._supernovaElapsed >= this._supernovaDuration) {
        this.clearSupernova();
      }
    }
    for (let i = this._effects.length - 1; i >= 0; i -= 1) {
      const fx = this._effects[i];
      fx.elapsed += dt;
      fx.uniforms.uElapsed.value = fx.elapsed;
      if (fx.elapsed >= fx.duration) {
        const doneCb = fx.onComplete;
        this.group.remove(fx.points);
        fx.points.geometry.dispose();
        fx.points.material.dispose();
        this._effects.splice(i, 1);
        if (typeof doneCb === 'function') doneCb();
      }
    }
  }

  dispose() {
    if (this._supernovaPoints) {
      this.group.remove(this._supernovaPoints);
      this._supernovaPoints.geometry.dispose();
      this._supernovaPoints.material.dispose();
      this._supernovaPoints = null;
    }
    for (const fx of this._effects) {
      this.group.remove(fx.points);
      fx.points.geometry.dispose();
      fx.points.material.dispose();
    }
    this._effects = [];
  }
}
