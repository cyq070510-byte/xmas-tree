import * as THREE from 'three';
import { CONFIG } from '../config.js';

/**
 * 极光（单 Shader 层零实例化版本）+ 三层远近山脉剪影 + 底部梅紫氛围雾：
 * - 用单个全屏 Shader 平面（仅 2 个三角形、1 次 DrawCall）替代 4200 个重叠实例射线，彻底消除过度绘制
 * - 精准保留精修 A 视觉风格：3 层缓慢视差漂移的竖向光束帘幕、上升细微光粒、底边粉紫 #ff9ad0 渐起 -> 主体 #4ae8b8 -> 顶部淡紫 #8e6bff
 * - 树正后方亮度压低至 40%，整体峰值克制在树体亮点的 ~30% 以内，下半屏立即 discard 零片元开销
 * - 底部梅紫雾（#2a0f2a，alpha 0.25）将地面、山脉与树底柔润融为一体
 */
export class AuroraEffect {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.mesh = this.group;

    this._width = window.innerWidth;
    this._height = window.innerHeight;
    this._dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax ?? 1.5);
    this._lastRawYaw = null;
    this._unwrappedYaw = 0;

    this.uniforms = {
      uTime: { value: 0 },
      uBrightness: { value: CONFIG.aurora.defaultBrightness },
      uLinearToSrgb: { value: 0.0 },
      uCamYaw: { value: 0 },
      uResolution: { value: new THREE.Vector2(this._width, this._height) },
      uEnableGrain: { value: 1.0 },
      uLayerCount: { value: 3.0 },
      uMountainReveal: { value: 1.0 },
      uBaseLight: { value: 1.0 },
      uGreen: { value: new THREE.Color(CONFIG.palette.auroraGreen) },
      uCyan: { value: new THREE.Color(CONFIG.palette.auroraCyan) },
      uMagenta: { value: new THREE.Color(CONFIG.palette.auroraMagenta) },
      uViolet: { value: new THREE.Color(CONFIG.palette.auroraViolet) },
      uMtFar: { value: new THREE.Color(CONFIG.palette.mountainFar) },
      uMtMid: { value: new THREE.Color(CONFIG.palette.mountainMid) },
      uMtNear: { value: new THREE.Color(CONFIG.palette.mountainNear) },
      uBottomMistAlpha: { value: CONFIG.aurora.bottomMistAlpha ?? 0.25 }
    };

    this.raysMesh = this._createSingleShaderAurora();
    this.mountainsMesh = this._createMountainSilhouettes();
    this.bottomMistMesh = this._createBottomPlumMist();

    this.group.add(this.raysMesh);
    this.group.add(this.mountainsMesh);
    this.group.add(this.bottomMistMesh);

    this.setQuality(initialQuality);
    this._syncVisible();
  }

  /**
   * 单 Shader 层程序化竖向极光帘幕（仅 1 个 PlaneGeometry(2,2)，彻底告别数千个实例化四边形）
   */
  _createSingleShaderAurora() {
    const geom = new THREE.PlaneGeometry(2, 2, 1, 1);

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = position.xy * 0.5 + 0.5;
          gl_Position = vec4(position.xy, 0.9995, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uBrightness;
        uniform float uLinearToSrgb;
        uniform float uCamYaw;
        uniform float uEnableGrain;
        uniform float uLayerCount;
        uniform vec3 uGreen;
        uniform vec3 uCyan;
        uniform vec3 uMagenta;
        uniform vec3 uViolet;

        varying vec2 vUv;

        float hash1(float n) {
          return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
        }

        float noise1D(float x) {
          float i = floor(x);
          float f = fract(x);
          float u = f * f * (3.0 - 2.0 * f);
          return mix(hash1(i), hash1(i + 1.0), u);
        }

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        float fbmAlpine(float x, float seed) {
          float sum = 0.0;
          float amp = 0.54;
          float freq = 1.0;
          for (int i = 0; i < 6; i++) {
            float n = noise1D(x * freq + seed + float(i) * 19.37);
            float ridge = 1.0 - abs(n * 2.0 - 1.0);
            sum += amp * (ridge * ridge * 0.78 + n * 0.22);
            freq *= 2.15;
            amp *= 0.49;
          }
          return sum;
        }

        float evalFarRidge(float xNorm, float camYaw) {
          float cx = xNorm - 0.5;
          float valleyScale = 1.0 - 0.26 * exp(-(cx * cx) * 10.0);
          float xFar = xNorm * 3.4 + camYaw * 0.028;
          float farHeight = (0.205 + 0.145 * fbmAlpine(xFar, 3.17)) * valleyScale;
          return 0.575 - farHeight;
        }

        // 评估单层竖向射线极光帘幕（连续高频细丝 + 成簇波峰 + 独立微闪 + 上升微粒）
        vec3 evalAuroraLayer(float layerIdx, float xNorm, float screenY, float ridgeY) {
          float driftSpeed = layerIdx < 0.5 ? 0.019 : (layerIdx < 1.5 ? -0.016 : 0.022);
          float parallax = layerIdx < 0.5 ? 0.024 : (layerIdx < 1.5 ? 0.032 : 0.040);
          float phaseL = layerIdx * 2.15 + 0.4;

          // 每道极光帘幕在远山脊后方自然起伏淡出（避免被山脊线水平硬切）
          float ridgeWave = sin(xNorm * 11.5 + phaseL + uCamYaw * 0.25) * 0.011;
          float baseScreenY = clamp(ridgeY + 0.010 + layerIdx * 0.005 + ridgeWave, 0.18, 0.47);
          if (screenY > baseScreenY + 0.018) return vec3(0.0);

          // 扇形微外扩：越高越略向两侧舒展
          float riseRaw = max(0.0, baseScreenY - screenY);
          float fanShift = (xNorm - 0.5) * riseRaw * 0.22;
          float lx = xNorm - fanShift + uTime * driftSpeed + uCamYaw * parallax;

          // 低频波浪成簇包络（2–3 个波峰，簇间自然留黑空隙）
          float cluster1 = 0.5 + 0.5 * sin(lx * 6.2831853 * (2.1 + layerIdx * 0.45) + uTime * 0.20 + phaseL);
          float cluster2 = 0.5 + 0.5 * sin(lx * 6.2831853 * (4.2 + layerIdx * 0.8) - uTime * 0.14 - phaseL * 1.4);
          float clusterEnv = pow(smoothstep(0.14, 0.90, cluster1), 1.5) * (0.42 + 0.58 * cluster2);
          if (clusterEnv < 0.02) return vec3(0.0);

          // 高频细密竖向射线纤维（多频率叠加做出类似数千根竖线的锐利颗粒质感）
          float freqA = 148.0 + layerIdx * 34.0;
          float freqB = 290.0 + layerIdx * 52.0;
          float cellA = floor(lx * freqA);
          float fracA = fract(lx * freqA) - 0.5;
          float rndA = hash1(cellA + layerIdx * 131.7);
          float strandA = exp(-(fracA * fracA) * mix(16.0, 28.0, rndA)) * smoothstep(0.24, 0.96, rndA);

          float cellB = floor(lx * freqB + 17.3);
          float fracB = fract(lx * freqB + 17.3) - 0.5;
          float rndB = hash1(cellB + layerIdx * 257.3);
          float strandB = exp(-(fracB * fracB) * 24.0) * smoothstep(0.36, 0.98, rndB);

          // 每条射线在山脊后错落起脚，根部在大气薄雾中柔润消融，彻底消除山脊线水平硬截断
          float strandFoot = (rndA - 0.5) * 0.032;
          float riseEff = riseRaw + strandFoot;
          if (riseEff <= 0.0) return vec3(0.0);

          // 每条细射线独立高度（屏高 14%–34%）与 3–8 秒独立闪烁
          float lenFrac = 0.14 + (0.28 + 0.72 * clusterEnv) * (0.10 + 0.12 * rndA);
          float y = riseEff / max(0.08, lenFrac);
          if (y < 0.0 || y > 1.0) return vec3(0.0);

          float period = 3.0 + rndA * 5.0;
          float blink = 1.0 + 0.25 * sin(uTime * (6.2831853 / period) + rndA * 62.8318);

          // 纵向渐变：底端 28% 在山脊后柔和渐起 + 轻微空气透视羽化 + 中段保持绿色极光原亮度 + 顶部指数消散
          float bottomFade = smoothstep(0.0, 0.28, y);
          float ridgeAtmosphere = smoothstep(-0.012, 0.052, ridgeY - screenY);
          float expDecay = exp(-max(0.0, y - 0.16) * 2.95) * smoothstep(1.0, 0.64, y);
          float ridgePeak = 1.0 + 0.40 * exp(-max(0.0, y - 0.20) * 7.2);
          float glowCenter = (y - 0.18) / 0.085;
          float baseGlow = exp(-(glowCenter * glowCenter)) * smoothstep(0.0, 0.08, y) * 0.34;
          float vertical = (bottomFade * expDecay * ridgePeak + baseGlow) * mix(0.28, 1.0, ridgeAtmosphere) * 1.12;

          // 上升细微光点颗粒（高档开启）
          float grain = 1.0;
          if (uEnableGrain > 0.5) {
            float gCoord = y * 30.0 - uTime * (1.4 + rndA * 1.4);
            float gCell = floor(gCoord);
            float gFrac = fract(gCoord) - 0.5;
            float gRnd = hash12(vec2(gCell + layerIdx * 53.0, cellA * 0.73));
            float bead = exp(-(gFrac * gFrac) * 18.0) * smoothstep(0.34, 0.96, gRnd);
            grain = 0.55 + 0.78 * bead;
          }

          // 精修 A 色阶：底边粉紫 #ff9ad0 渐起 -> 中段克制清冷青绿 #4ae8b8 -> 顶部淡紫 #8e6bff
          vec3 col = mix(uMagenta, uGreen, smoothstep(0.06, 0.40, y));
          col = mix(col, uCyan, smoothstep(0.36, 0.62, y) * 0.48);
          col = mix(col, uViolet, smoothstep(0.56, 0.94, y) * 0.90);
          float pinkRoot = exp(-max(0.0, y - 0.09) * 9.5) * smoothstep(0.0, 0.05, y);
          col = mix(col, uMagenta, pinkRoot * 0.62);

          float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(col, vec3(luma), 0.14);

          float layerWeight = layerIdx < 0.5 ? 1.0 : (layerIdx < 1.5 ? 0.80 : 0.62);
          float strands = (strandA * 0.88 + strandB * 0.52 + 0.12 * clusterEnv);
          return col * (strands * clusterEnv * vertical * grain * blink * layerWeight);
        }

        void main() {
          if (uBrightness <= 0.001) discard;
          float screenY = 1.0 - vUv.y;
          // 仅渲染屏幕上半区（<= 52% 屏高），下半屏直接丢弃零开销
          if (screenY > 0.52) discard;

          float xNorm = vUv.x;
          float topMargin = smoothstep(0.0, 0.055, screenY);
          float edgeFade = smoothstep(0.0, 0.035, xNorm) * smoothstep(1.0, 0.965, xNorm);

          // 树正后方 30% 宽度亮度 ×0.40，保证树体永远是画面主角
          float cx = abs(xNorm - 0.5);
          float treeDuck = mix(0.40, 1.0, smoothstep(0.11, 0.22, cx));

          float ridgeY = evalFarRidge(xNorm, uCamYaw);
          vec3 acc = evalAuroraLayer(0.0, xNorm, screenY, ridgeY);
          acc += evalAuroraLayer(1.0, xNorm, screenY, ridgeY);
          if (uLayerCount > 2.5) {
            acc += evalAuroraLayer(2.0, xNorm, screenY, ridgeY);
          }

          vec3 finalCol = acc * topMargin * edgeFade * treeDuck * uBrightness * 0.64;
          if (finalCol.r + finalCol.g + finalCol.b < 0.002) discard;
          if (uLinearToSrgb > 0.5) {
            finalCol = pow(max(vec3(0.0), finalCol), vec3(1.0 / 2.2));
          }
          gl_FragColor = vec4(finalCol, 1.0);
        }
      `
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -48;
    return mesh;
  }

  _createMountainSilhouettes() {
    const geom = new THREE.PlaneGeometry(2, 2, 1, 1);

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = position.xy * 0.5 + 0.5;
          gl_Position = vec4(position.xy, 0.9994, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uCamYaw;
        uniform float uBrightness;
        uniform float uMountainReveal;
        uniform float uBaseLight;
        uniform float uLinearToSrgb;
        uniform vec3 uMtFar;
        uniform vec3 uMtMid;
        uniform vec3 uMtNear;

        varying vec2 vUv;

        float hash1(float n) {
          return fract(sin(n * 127.1 + 311.7) * 43758.5453123);
        }

        float noise1D(float x) {
          float i = floor(x);
          float f = fract(x);
          float u = f * f * (3.0 - 2.0 * f);
          return mix(hash1(i), hash1(i + 1.0), u);
        }

        float fbmAlpine(float x, float seed) {
          float sum = 0.0;
          float amp = 0.54;
          float freq = 1.0;
          for (int i = 0; i < 6; i++) {
            float n = noise1D(x * freq + seed + float(i) * 19.37);
            float ridge = 1.0 - abs(n * 2.0 - 1.0);
            sum += amp * (ridge * ridge * 0.78 + n * 0.22);
            freq *= 2.15;
            amp *= 0.49;
          }
          return sum;
        }

        void main() {
          if (uMountainReveal <= 0.002) discard;

          float screenY = 1.0 - vUv.y;
          if (screenY < 0.16 || screenY > 0.64) discard;

          float x = vUv.x;
          float cx = x - 0.5;
          float valleyScaleFar = 1.0 - 0.26 * exp(-(cx * cx) * 10.0);
          float valleyScaleMid = 1.0 - 0.20 * exp(-(cx * cx) * 8.5);
          float valleyScaleNear = 1.0 - 0.16 * exp(-(cx * cx) * 7.5);

          float xFar = x * 3.4 + uCamYaw * 0.028;
          float xMid = x * 4.5 + uCamYaw * 0.052 + 19.7;
          float xNear = x * 5.8 + uCamYaw * 0.082 + 43.3;

          float baseHorizon = 0.575;
          float farHeight = (0.205 + 0.145 * fbmAlpine(xFar, 3.17)) * valleyScaleFar;
          float farRidge = baseHorizon - farHeight;

          float midHeightRaw = (0.162 + 0.112 * fbmAlpine(xMid, 47.93)) * valleyScaleMid;
          float midRidge = max(baseHorizon - midHeightRaw, farRidge + 0.044);

          float nearHeightRaw = (0.118 + 0.082 * fbmAlpine(xNear, 113.61)) * valleyScaleNear;
          float nearRidge = max(baseHorizon - nearHeightRaw, midRidge + 0.042);

          float aa = 0.0016;
          float maskFar = smoothstep(farRidge - aa, farRidge + aa, screenY);
          float maskMid = smoothstep(midRidge - aa, midRidge + aa, screenY);
          float maskNear = smoothstep(nearRidge - aa, nearRidge + aa, screenY);

          float totalMask = max(maskFar, max(maskMid, maskNear));
          if (totalMask < 0.004) discard;

          // 精修 B 第 4 项：三层山整体压暗 30%（并降低层间雾提亮），最上层严格暗于极光底部，绝不喧宾夺主
          vec3 srgbFar = (vec3(26.0, 16.0, 48.0) / 255.0) * 0.68;   // 较原 #1a1030 压暗 ~32%
          vec3 srgbMid = (vec3(15.0, 10.0, 31.0) / 255.0) * 0.70;   // 较原 #0f0a1f 压暗 30%
          vec3 srgbNear = (vec3(7.0, 5.0, 15.0) / 255.0) * 0.70;    // 较原 #07050f 压暗 30%
          vec3 mistTint = vec3(0.42, 0.36, 0.56);

          float rimStrength = clamp(uBrightness / 0.30, 0.0, 1.2) * mix(0.35, 1.0, smoothstep(0.10, 0.25, abs(cx)));
          vec3 rimSrgb = vec3(0.24, 0.74, 0.66);
          float distFar = max(0.0, screenY - farRidge);
          float rimFar = exp(-distFar * 300.0) * smoothstep(0.008, 0.0, distFar) * 0.030 * rimStrength;

          float mistFarToMid = exp(-max(0.0, midRidge - screenY) * 19.0) * smoothstep(farRidge, farRidge + 0.022, screenY);
          vec3 colFarSrgb = mix(srgbFar, mistTint, 0.030 * mistFarToMid) + rimSrgb * rimFar;

          float mistMidToNear = exp(-max(0.0, nearRidge - screenY) * 21.0) * smoothstep(midRidge, midRidge + 0.020, screenY);
          vec3 colMidSrgb = mix(srgbMid, mistTint, 0.028 * mistMidToNear);

          float horizonBlack = smoothstep(0.54, 0.62, screenY);
          vec3 colNearSrgb = mix(srgbNear, vec3(0.0), horizonBlack);

          vec3 colSrgb = colFarSrgb;
          colSrgb = mix(colSrgb, colMidSrgb, maskMid);
          colSrgb = mix(colSrgb, colNearSrgb, maskNear);

          float mtLightScale = mix(0.28, 1.0, clamp((uBaseLight - 0.20) / 0.80, 0.0, 1.0));
          colSrgb *= (1.0 - smoothstep(0.55, 0.63, screenY)) * mtLightScale;

          vec3 finalCol = uLinearToSrgb > 0.5 ? colSrgb : pow(max(vec3(0.0), colSrgb), vec3(2.2));
          gl_FragColor = vec4(finalCol, totalMask * uMountainReveal);
        }
      `
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -46;
    return mesh;
  }

  _createBottomPlumMist() {
    const geom = new THREE.PlaneGeometry(2, 2, 1, 1);
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.NormalBlending,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = position.xy * 0.5 + 0.5;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uMountainReveal;
        uniform float uBaseLight;
        uniform float uLinearToSrgb;
        uniform float uBottomMistAlpha;
        varying vec2 vUv;

        void main() {
          float h = vUv.y;
          if (h > 0.46) discard;
          float fade = pow(1.0 - smoothstep(0.0, 0.44, h), 1.45);
          float lightScale = mix(0.35, 1.0, clamp((uBaseLight - 0.20) / 0.80, 0.0, 1.0));
          float alpha = fade * uBottomMistAlpha * uMountainReveal * lightScale;
          if (alpha < 0.002) discard;

          vec3 plumSrgb = vec3(42.0, 15.0, 42.0) / 255.0; // #2a0f2a
          vec3 col = uLinearToSrgb > 0.5 ? plumSrgb : pow(plumSrgb, vec3(2.2));
          gl_FragColor = vec4(col, alpha);
        }
      `
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = -44;
    return mesh;
  }

  _syncVisible() {
    const auroraOn = this.uniforms.uBrightness.value > 0.001;
    this.raysMesh.visible = auroraOn;
    const envOn = this.uniforms.uMountainReveal.value > 0.002;
    this.mountainsMesh.visible = envOn;
    if (this.bottomMistMesh) this.bottomMistMesh.visible = envOn;
    this.group.visible = this.raysMesh.visible || this.mountainsMesh.visible;
  }

  setAuroraBrightness(value) {
    const clamped = Math.max(0, Math.min(1, Number(value) || 0));
    this.uniforms.uBrightness.value = clamped;
    this._syncVisible();
  }

  setMountainReveal(value) {
    const clamped = Math.max(0, Math.min(1, Number(value) || 0));
    this.uniforms.uMountainReveal.value = clamped;
    this._syncVisible();
  }

  setBaseLight(baseLight01 = 1.0) {
    this.uniforms.uBaseLight.value = Math.max(0.2, Math.min(1, Number(baseLight01) || 0.2));
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.high;
    const grain = cfg.auroraGrain !== undefined ? cfg.auroraGrain : tier === 'high';
    const usesComposerOutputPass = Boolean(cfg.useBloom);
    this.activeRayCount = 1;
    this.uniforms.uEnableGrain.value = grain ? 1.0 : 0.0;
    this.uniforms.uLayerCount.value = tier === 'low' ? 2.0 : 3.0;
    this.uniforms.uLinearToSrgb.value = usesComposerOutputPass ? 0.0 : 1.0;
  }

  resize(width, height) {
    this._width = Math.max(1, width);
    this._height = Math.max(1, height);
    this._dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax ?? 1.5);
    this.uniforms.uResolution.value.set(this._width, this._height);
  }

  preRender() {}

  update(time, camera = null) {
    if (!this.group.visible) return;
    this.uniforms.uTime.value = time;
    if (camera) {
      const rawYaw = Math.atan2(camera.position.x, camera.position.z);
      if (this._lastRawYaw === null) {
        this._lastRawYaw = rawYaw;
        this._unwrappedYaw = rawYaw;
      } else {
        const delta = Math.atan2(Math.sin(rawYaw - this._lastRawYaw), Math.cos(rawYaw - this._lastRawYaw));
        this._unwrappedYaw += delta;
        this._lastRawYaw = rawYaw;
      }
      this.uniforms.uCamYaw.value = this._unwrappedYaw;
    }
  }

  dispose() {
    this.raysMesh.geometry.dispose();
    this.raysMesh.material.dispose();
    this.mountainsMesh.geometry.dispose();
    this.mountainsMesh.material.dispose();
    if (this.bottomMistMesh) {
      this.bottomMistMesh.geometry.dispose();
      this.bottomMistMesh.material.dispose();
    }
  }
}
