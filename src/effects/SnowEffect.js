import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createSnowflakeTexture } from '../utils/textures.js';

/**
 * 细密 3 层景深飘雪 + 暴雪 v2 + 扑面雪雾 + 2 秒同向强吹气横飞特效：
 * - 常态（idle）：严格保持冻结态粒子数/尺寸/亮度，零改动
 * - 「下雪」口令 v2：1.5 秒内从常态过渡到暴雪，持续 8–10 秒后平滑渐退；
 *   桌面 >=800 片（1350 片）、手机 >=400 片（680 片，50% 缩放且三层景深完整保留）；
 *   前景大雪花 8–14px（高亮且偶有近景掠过）、中景 3–6px、远景 1–2px；颜色 #fff0f6；横向摆动风速 ±40% 斜飘
 * - 「吹气」互动：雪与树光点沿同一风向持续吹飞 2 秒，停吹后平滑回稳
 */
export class SnowEffect {
  constructor(initialQuality = 'high') {
    const baseMax = CONFIG.quality.tiers.high.snowParticles;
    const stormMax = CONFIG.snow.stormCounts?.high ?? 1350;
    this._maxTotalCount = Math.max(baseMax, stormMax);

    const positions = new Float32Array(this._maxTotalCount * 3);
    const sizesPx = new Float32Array(this._maxTotalCount);
    const stormSizesPx = new Float32Array(this._maxTotalCount);
    const speeds = new Float32Array(this._maxTotalCount);
    const seeds = new Float32Array(this._maxTotalCount);
    const layerAlphas = new Float32Array(this._maxTotalCount);
    const layerKinds = new Float32Array(this._maxTotalCount); // 0=远景, 1=中景, 2=前景大雪, 3=近景斜掠大雪
    const orders = new Float32Array(this._maxTotalCount);

    const { minSizePx, maxSizePx, brightness, color, stormColor } = CONFIG.snow;

    for (let i = 0; i < this._maxTotalCount; i += 1) {
      const isExtraStorm = i >= baseMax;
      const layerRoll = Math.random();
      let zPos;
      let px;
      let stormPx;
      let spd;
      let lAlpha;
      let lKind = 0;

      if (layerRoll < 0.40) {
        // 远景层（40%）：1–2px 细密景深雪粒
        zPos = -15 + Math.random() * 11;
        px = minSizePx + Math.random() * 0.28;
        stormPx = 1.05 + Math.random() * 0.95;
        spd = 0.22 + Math.random() * 0.16;
        lAlpha = 0.42 + Math.random() * 0.18;
        lKind = 0;
      } else if (layerRoll < 0.80) {
        // 中景层（40%）：3–6px 清晰鹅毛中雪
        zPos = -4 + Math.random() * 11.5;
        px = minSizePx + 0.3 + Math.random() * 0.35;
        stormPx = 3.0 + Math.random() * 3.0;
        spd = 0.36 + Math.random() * 0.24;
        lAlpha = 0.62 + Math.random() * 0.22;
        lKind = 1;
      } else {
        // 前景层（20%）：8–14px 高亮大雪花，其中 30% 为高速掠过镜头前景的戏剧化大雪片
        const isFlyby = Math.random() < 0.30;
        zPos = isFlyby ? 11.5 + Math.random() * 5.2 : 7.5 + Math.random() * 6.5;
        px = minSizePx + 0.65 + Math.random() * Math.max(0.08, maxSizePx - minSizePx - 0.65);
        stormPx = isFlyby ? 10.2 + Math.random() * 3.8 : 8.0 + Math.random() * 5.2;
        spd = isFlyby ? 0.72 + Math.random() * 0.36 : 0.48 + Math.random() * 0.28;
        lAlpha = isFlyby ? 0.92 + Math.random() * 0.14 : 0.82 + Math.random() * 0.18;
        lKind = isFlyby ? 3 : 2;
      }

      // 常态粒子保持原广域分布；追加暴雪粒子略聚焦于视口主视野，保证任意 1000×600 区域 >=30 片雪花
      positions[i * 3] = (Math.random() - 0.5) * (isExtraStorm ? 30 : 42);
      positions[i * 3 + 1] = isExtraStorm ? Math.random() * 18.5 - 1.2 : Math.random() * 25 - 2;
      positions[i * 3 + 2] = zPos;

      sizesPx[i] = px;
      stormSizesPx[i] = stormPx;
      speeds[i] = spd;
      seeds[i] = Math.random() * Math.PI * 2;
      layerAlphas[i] = lAlpha;
      layerKinds[i] = lKind;
      orders[i] = i;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('aSizePx', new THREE.BufferAttribute(sizesPx, 1));
    geometry.setAttribute('aStormSizePx', new THREE.BufferAttribute(stormSizesPx, 1));
    geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute('aLayerAlpha', new THREE.BufferAttribute(layerAlphas, 1));
    geometry.setAttribute('aLayerKind', new THREE.BufferAttribute(layerKinds, 1));
    geometry.setAttribute('aOrder', new THREE.BufferAttribute(orders, 1));

    this.texture = createSnowflakeTexture(64);
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);

    this.uniforms = {
      uTime: { value: 0 },
      uFallTravel: { value: 0 },
      uWindTravel: { value: 0 },
      uWind: { value: 0.1 },
      uStormBlend: { value: 0.0 },
      uBlowIntensity: { value: 0.0 },
      uBaseCount: { value: baseMax },
      uOpacity: { value: 1.0 },
      uBrightness: { value: brightness },
      uMinPx: { value: minSizePx },
      uMaxPx: { value: maxSizePx },
      uColor: { value: new THREE.Color(color) },
      uStormColor: { value: new THREE.Color(stormColor || '#fff0f6') },
      uPixelRatio: { value: dpr },
      uMap: { value: this.texture }
    };

    this._baseBrightness = brightness;
    this._baseWind = 0.1;
    this._blowGust = 0;
    this._blowDir = 1;
    this._blowTimer = 0;
    this._blowIntensity = 0;
    this._stormRemaining = 0;
    this._stormBlend = 0;
    this._fallTravel = 0;
    this._windTravel = 0;
    this._lastTime = null;

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aSizePx;
        attribute float aStormSizePx;
        attribute float aSpeed;
        attribute float aSeed;
        attribute float aLayerAlpha;
        attribute float aLayerKind;
        attribute float aOrder;

        uniform float uTime;
        uniform float uFallTravel;
        uniform float uWindTravel;
        uniform float uWind;
        uniform float uStormBlend;
        uniform float uBlowIntensity;
        uniform float uBaseCount;
        uniform float uBrightness;
        uniform float uMinPx;
        uniform float uMaxPx;
        uniform float uPixelRatio;

        varying float vAlpha;
        varying float vLayerKind;

        void main() {
          vLayerKind = aLayerKind;
          // 超出常态数量的追加粒子：暴雪（1.5s 渐入）或吹气时平滑浮现，结束后缓慢淡出归零
          float extraMix = max(smoothstep(0.01, 0.90, uStormBlend), smoothstep(0.04, 0.72, uBlowIntensity));
          float stormVisibility = aOrder < uBaseCount ? 1.0 : extraMix;
          if (stormVisibility <= 0.002) {
            vAlpha = 0.0;
            gl_PointSize = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          vec3 p = position;
          float fallRange = aOrder < uBaseCount ? 25.0 : 18.5;
          float baseFloor = aOrder < uBaseCount ? -2.0 : -1.2;
          float speedBoost = 1.0 + uStormBlend * (0.58 + aSpeed * 0.85) + (aLayerKind > 2.5 ? uStormBlend * 0.55 : 0.0);
          float y = mod(p.y - uFallTravel * aSpeed * 0.64 * speedBoost - baseFloor, fallRange) + baseFloor;

          // 吹气时叠加明显同向扬雪湍流，暴雪时横向斜飘摆动，常态柔和轻飘
          float swayAmp = 0.3 + uStormBlend * (aLayerKind > 2.5 ? 1.05 : 0.65) + uBlowIntensity * 1.15;
          float sway = sin(uTime * (0.52 + uStormBlend * 0.95 + uBlowIntensity * 2.4) + aSeed + y * 0.28) * swayAmp;
          float blowLift = uBlowIntensity * sin(aSeed * 7.0 + uTime * 3.8) * 1.2;
          float flybyWindMul = aLayerKind > 2.5 ? (1.0 + uStormBlend * 0.85) : 1.0;
          float windFactor = (0.62 + 0.58 * aSpeed + uBlowIntensity * (0.72 + aSpeed * 1.05)) * flybyWindMul;
          float windOffset = uWindTravel * windFactor;

          float xSpan = aOrder < uBaseCount ? 42.0 : 30.0;
          float halfX = xSpan * 0.5;
          p.y = y + blowLift;
          p.x = mod(p.x + sway + windOffset + halfX, xSpan) - halfX;
          p.z = p.z + cos(uTime * (0.48 + uStormBlend * 0.72) + aSeed) * (0.2 + uStormBlend * 0.55);

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.8, -mvPosition.z);
          float topFade = smoothstep(baseFloor + fallRange, baseFloor + fallRange - 4.2, p.y);
          float botFade = smoothstep(baseFloor, baseFloor + 1.8, p.y);
          float blowBright = 1.0 + uBlowIntensity * 0.35;
          float fgBright = aLayerKind > 1.5 ? (1.0 + uStormBlend * 0.34) : (1.0 + uStormBlend * 0.14);
          vAlpha = topFade * botFade * aLayerAlpha * uBrightness * stormVisibility * blowBright * fgBright;

          float basePx = mix(aSizePx, aStormSizePx, uStormBlend);
          // 吹气瞬间粒子横向拉长为风吹雪丝，常态 uBlowIntensity=0 时尺寸完全不变
          float blowStreakSize = basePx * (1.0 + uBlowIntensity * 3.5);
          float maxCap = max(mix(uMaxPx, 14.2, uStormBlend), mix(uMaxPx, 15.5, uBlowIntensity));
          float persp = clamp(18.6 / dist, 0.75, 1.42);
          gl_PointSize = clamp(blowStreakSize * persp * uPixelRatio, 1.0 * uPixelRatio, maxCap * uPixelRatio);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform float uStormBlend;
        uniform float uBlowIntensity;
        uniform vec3 uColor;
        uniform vec3 uStormColor;
        varying float vAlpha;
        varying float vLayerKind;

        void main() {
          if (vAlpha <= 0.004) discard;
          float shapeAlpha = 0.0;
          if (uBlowIntensity > 0.03) {
            // 吹气时呈现清晰的同向飞雪拖尾丝（常态 uBlowIntensity=0 走原雪花贴图零改动）
            vec2 uv = gl_PointCoord - 0.5;
            float stretchY = mix(1.0, 3.8, uBlowIntensity);
            vec2 suv = vec2(uv.x, uv.y * stretchY);
            float d = length(suv);
            if (d > 0.5) discard;
            float streak = exp(-d * d * 9.5) * smoothstep(0.5, 0.05, d);
            float texA = texture2D(uMap, gl_PointCoord).a;
            shapeAlpha = mix(texA, streak * 1.15, clamp(uBlowIntensity * 1.15, 0.0, 1.0));
          } else {
            shapeAlpha = texture2D(uMap, gl_PointCoord).a;
            if (uStormBlend > 0.05 && vLayerKind > 1.5) {
              // 前景 8–14px 大雪花加柔亮雪芯，层次鲜明通透不发硬
              vec2 uv = gl_PointCoord - 0.5;
              float d = length(uv);
              float softCore = exp(-d * d * 7.5) * smoothstep(0.5, 0.02, d);
              shapeAlpha = max(shapeAlpha, softCore * 0.92);
            }
          }
          float alpha = clamp(shapeAlpha * vAlpha * uOpacity, 0.0, 0.96);
          if (alpha < 0.005) discard;
          vec3 col = mix(uColor, uStormColor, uStormBlend);
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;

    // 触发「下雪」瞬间全屏雪雾扑面爆发层（作为子对象挂在 points 下，零外部结构变动）
    this._createMistLayer(dpr);

    this._fxCap = Infinity;
    this._mistActiveCount = 0;
    this.setQuality(initialQuality);
  }

  _createMistLayer(dpr) {
    const maxMist = CONFIG.snow.mistCount?.high ?? 240;
    const pos = new Float32Array(maxMist * 3);
    const vel = new Float32Array(maxMist * 3);
    const sizes = new Float32Array(maxMist);
    const seeds = new Float32Array(maxMist);

    for (let i = 0; i < maxMist; i += 1) {
      const i3 = i * 3;
      const spreadX = (Math.random() - 0.5) * 26;
      const spreadY = -1.5 + Math.random() * 14.5;
      const spreadZ = 3.5 + Math.random() * 12.5;
      pos[i3] = spreadX;
      pos[i3 + 1] = spreadY;
      pos[i3 + 2] = spreadZ;

      // 向镜头扑面而来 + 斜向横扫风场
      vel[i3] = 3.4 + (Math.random() - 0.3) * 5.2;
      vel[i3 + 1] = -1.6 - Math.random() * 2.8;
      vel[i3 + 2] = 4.2 + Math.random() * 6.5;

      sizes[i] = 10.0 + Math.random() * 22.0;
      seeds[i] = Math.random();
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    this._mistUniforms = {
      uAge: { value: 99 },
      uDuration: { value: 1.45 },
      uPixelRatio: { value: dpr },
      uColor: { value: new THREE.Color('#fff0f8') }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this._mistUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute float aSize;
        attribute float aSeed;

        uniform float uAge;
        uniform float uDuration;
        uniform float uPixelRatio;

        varying float vAlpha;

        void main() {
          float age = uAge - aSeed * 0.18;
          if (age < 0.0 || age > uDuration) {
            vAlpha = 0.0;
            gl_PointSize = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          float u = age / uDuration;
          float drag = (1.0 - exp(-age * 1.4)) / 1.4;
          vec3 p = position + aVel * drag;
          p.x += sin(age * 4.0 + aSeed * 18.0) * 0.65;

          float fadeIn = smoothstep(0.0, 0.14, u);
          float fadeOut = pow(1.0 - u, 1.65);
          vAlpha = fadeIn * fadeOut * (0.28 + 0.24 * aSeed);

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(1.8, -mvPosition.z);
          gl_PointSize = clamp(aSize * (16.5 / dist) * uPixelRatio, 5.0, 46.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;

        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float mist = exp(-d * d * 7.2) * smoothstep(0.5, 0.06, d);
          float a = clamp(mist * vAlpha, 0.0, 0.72);
          gl_FragColor = vec4(uColor, a);
        }
      `
    });

    this.mistPoints = new THREE.Points(geom, mat);
    this.mistPoints.frustumCulled = false;
    this.mistPoints.visible = false;
    this.mistPoints.renderOrder = 12;
    this.points.add(this.mistPoints);

    this._mistActive = false;
    this._mistAge = 99;
    this._mistMaxDuration = 1.65;
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.medium;
    this.qualityTier = CONFIG.quality.tiers[tier] ? tier : 'medium';
    this._baseCount = cfg.snowParticles;
    const stormTarget = CONFIG.snow.stormCounts?.[this.qualityTier] ?? (this.qualityTier === 'low' ? 680 : 1350);
    this._stormTargetCount = Math.min(this._maxTotalCount, Math.max(this._baseCount, stormTarget));
    this._blowTargetCount = Math.min(this._maxTotalCount, Math.ceil(this._baseCount * 2.4));
    this.uniforms.uBaseCount.value = this._baseCount;

    const mistN = CONFIG.snow.mistCount?.[this.qualityTier] ?? 180;
    this._mistActiveCount = mistN;
    this.mistPoints.geometry.setDrawRange(0, mistN);

    this._syncDrawRange();
  }

  setParticleCap(maxCount = Infinity) {
    this._fxCap = Math.max(0, Math.floor(maxCount));
    this._syncDrawRange();
  }

  getActiveFxParticleCount() {
    return (this.activeCount || 0) + (this.mistPoints?.visible ? this._mistActiveCount : 0);
  }

  getStormBlend() {
    return this._stormBlend;
  }

  _syncDrawRange() {
    let count = this._baseCount;
    if (this._stormBlend > 0.004) {
      count = this._stormTargetCount;
    } else if (this._blowIntensity > 0.02) {
      count = this._blowTargetCount;
    }
    this.activeCount = Math.min(count, this._fxCap ?? Infinity);
    this.points.geometry.setDrawRange(0, this.activeCount);
  }

  setWind(wind) {
    this._baseWind = Number(wind) || 0;
    this.uniforms.uWind.value = this._baseWind;
  }

  /**
   * 吹气 / 挥手互动：同向强阵风持续吹动 2 秒，明显看到全屏雪粒与枝尖同步沿风向飞走
   */
  triggerBlowGust(strength01 = 0.85, dir = 1, durationSec = 2.0) {
    const s = Math.max(0.25, Math.min(1, Number(strength01) || 0.85));
    const sign = dir < 0 ? -1 : 1;
    const mag = 12.5 + s * 10.5;
    this._blowDir = sign;
    this._blowGust = sign * Math.max(Math.abs(this._blowGust), mag);
    this._blowIntensity = Math.max(this._blowIntensity, 0.65 + s * 0.35);
    this._blowTimer = Math.max(this._blowTimer, Math.max(0.6, Number(durationSec) || 2.0));
  }

  /**
   * 语音口令「下雪」v2：
   * 1.5 秒内从常态过渡到暴雪（桌面 1350 片 / 手机 680 片），持续 8–10 秒后平滑渐退
   */
  triggerSnowStorm(durationSec = CONFIG.mic.snowStormDurationSec) {
    this._stormRemaining = Math.max(this._stormRemaining, Math.max(2, Number(durationSec) || 9.0));
    this._mistActive = true;
    this._mistAge = 0;
    this._mistUniforms.uAge.value = 0;
    this.mistPoints.visible = true;
  }

  update(time, dtArg = null) {
    const dt =
      dtArg !== null
        ? Math.max(0, Math.min(0.1, dtArg))
        : this._lastTime === null
          ? 0.016
          : Math.max(0, Math.min(0.1, time - this._lastTime));
    this._lastTime = time;

    // 2 秒同向强劲吹气风场：维持期内强劲吹飞并随时间自然起伏，结束后平滑衰减归零
    if (this._blowTimer > 0) {
      this._blowTimer = Math.max(0, this._blowTimer - dt);
      const env = Math.min(1, this._blowTimer / 0.55);
      const gustWave = 0.85 + 0.25 * Math.sin(time * 4.8);
      this._blowGust = this._blowDir * Math.max(Math.abs(this._blowGust) * Math.exp(-dt * 0.55), 11.0 * env * gustWave);
      this._blowIntensity = Math.max(this._blowIntensity * Math.exp(-dt * 0.55), 0.72 * env);
    } else {
      if (Math.abs(this._blowGust) > 0.001) {
        this._blowGust *= Math.exp(-dt * 2.8);
        if (Math.abs(this._blowGust) < 0.02) this._blowGust = 0;
      }
      if (this._blowIntensity > 0.001) {
        this._blowIntensity *= Math.exp(-dt * 3.0);
        if (this._blowIntensity < 0.005) this._blowIntensity = 0;
      }
    }

    // 扑面雪雾推进与自动隐藏
    if (this._mistActive) {
      this._mistAge += dt;
      this._mistUniforms.uAge.value = this._mistAge;
      if (this._mistAge >= this._mistMaxDuration) {
        this._mistActive = false;
        this.mistPoints.visible = false;
      }
    }

    // 「下雪」v2 暴雪：1.5s 从无到满，持续 8–10 秒，结束后 3.2s 平滑渐退回常态
    const rampInSec = CONFIG.snow.stormRampInSec ?? 1.5;
    const fadeOutSec = CONFIG.snow.stormFadeOutSec ?? 3.2;
    if (this._stormRemaining > 0) {
      this._stormRemaining = Math.max(0, this._stormRemaining - dt);
      this._stormBlend = Math.min(1, this._stormBlend + dt / Math.max(0.2, rampInSec));
    } else if (this._stormBlend > 0) {
      this._stormBlend = Math.max(0, this._stormBlend - dt / Math.max(0.5, fadeOutSec));
    }

    this._syncDrawRange();

    const speedMul = 1.0 + this._stormBlend * 1.75 + this._blowIntensity * 0.72;
    const brightMul = 1.0 + this._stormBlend * 0.48;
    // 横向风速随时间摆动 ±40%，令大雪明显斜着飘
    const stormWindOsc = 1.0 + 0.40 * Math.sin(time * 1.35);
    const stormWind = this._stormBlend * 5.2 * stormWindOsc;
    const effectiveWind = this._baseWind + this._blowGust + stormWind;

    this._fallTravel += dt * speedMul;
    this._windTravel += dt * effectiveWind;

    this.uniforms.uTime.value = time;
    this.uniforms.uFallTravel.value = this._fallTravel;
    this.uniforms.uWindTravel.value = this._windTravel;
    this.uniforms.uWind.value = effectiveWind;
    this.uniforms.uStormBlend.value = this._stormBlend;
    this.uniforms.uBlowIntensity.value = this._blowIntensity;
    this.uniforms.uBrightness.value = this._baseBrightness * brightMul;
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
    this.mistPoints.geometry.dispose();
    this.mistPoints.material.dispose();
    this.texture.dispose();
  }
}
