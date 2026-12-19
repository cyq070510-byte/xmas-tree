import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createHaloSpriteTexture, createSoftGlowTexture } from '../utils/textures.js';

/**
 * 程序绘制两端完全柔和渐隐的短十字星芒贴图（边缘提前归零，绝不产生硬直截断光条）
 */
function createSoftCrossStarTexture(size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const cx = size * 0.5;
  const cy = size * 0.5;

  ctx.clearRect(0, 0, size, size);

  // 水平柔光细芒（两端在 46% 半径内完全渐隐为 0）
  const drawRay = (vertical) => {
    ctx.save();
    ctx.translate(cx, cy);
    if (vertical) ctx.rotate(Math.PI * 0.5);
    ctx.scale(1, 0.14);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, size * 0.46);
    g.addColorStop(0.0, 'rgba(255, 250, 254, 0.92)');
    g.addColorStop(0.18, 'rgba(255, 218, 238, 0.56)');
    g.addColorStop(0.52, 'rgba(255, 178, 216, 0.16)');
    g.addColorStop(0.84, 'rgba(255, 168, 210, 0.02)');
    g.addColorStop(1.0, 'rgba(255, 168, 210, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.46, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawRay(false);
  drawRay(true);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 螺旋彗星光球载体（阶段 1 补丁版，与 SantaSilhouette 接口兼容）：
 * - 核心偏白 (#fffafc)、外晕偏粉 (#ffa8d4 / #f288c2)，绝不偏红
 * - 从礼盒盒口升起，沿 3D 螺旋上升后平滑落向画面中偏下绽开点 (0, 0.35, 0)
 * - 彗尾严格只保留约 0.5 秒（>= 300 粒子，逐渐变细变淡），任何时刻绝不同时看见整条轨迹
 */
export class LightOrbEffect {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.group.visible = false;

    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);
    this.haloTexture = createHaloSpriteTexture(256);
    this.dotTexture = createSoftGlowTexture(64);
    this.crossStarTexture = createSoftCrossStarTexture(128);

    // 1. 光球头部：核心偏白、外晕偏粉（不要偏红）
    this.orbHead = new THREE.Group();
    this.group.add(this.orbHead);

    this.coreSprite = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.dotTexture,
        color: new THREE.Color('#fffafc'),
        transparent: true,
        opacity: 0.98,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.coreSprite.scale.set(0.56, 0.56, 1);

    this.innerHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#ffb4da'),
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.innerHalo.scale.set(1.42, 1.42, 1);

    this.outerHalo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.dotTexture,
        color: new THREE.Color('#f494cb'),
        transparent: true,
        opacity: 0.24,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.outerHalo.scale.set(2.15, 2.15, 1);

    // 很短很柔的十字星芒（投影长度严格 <= 屏宽 15%，两端柔和渐隐，彻底移除旧全屏横向光条）
    this.flareStarburst = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.crossStarTexture,
        color: new THREE.Color('#ffe0f0'),
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.flareStarburst.scale.set(0.28, 0.28, 1);

    this.orbHead.add(this.outerHalo, this.innerHalo, this.flareStarburst, this.coreSprite);

    // 2. 0.5 秒短彗星核心尾迹（逐渐变细变淡，任何时刻不呈现整条螺旋轨迹）
    this._ribbonMax = 600;
    const ribPos = new Float32Array(this._ribbonMax * 3);
    const ribAge = new Float32Array(this._ribbonMax);
    for (let i = 0; i < this._ribbonMax; i += 1) {
      ribAge[i] = i / (this._ribbonMax - 1);
    }

    const ribGeom = new THREE.BufferGeometry();
    ribGeom.setAttribute('position', new THREE.BufferAttribute(ribPos, 3));
    ribGeom.setAttribute('aAge', new THREE.BufferAttribute(ribAge, 1));

    this.ribbonUniforms = {
      uOpacity: { value: 0 },
      uPixelRatio: { value: dpr },
      uWhite: { value: new THREE.Color('#fff8fc') },
      uPink: { value: new THREE.Color('#ffaad6') },
      uSoft: { value: new THREE.Color('#e888c0') }
    };

    const ribMat = new THREE.ShaderMaterial({
      uniforms: this.ribbonUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aAge;
        uniform float uPixelRatio;
        varying float vAge;

        void main() {
          vAge = aAge;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float dist = max(1.0, -mv.z);
          // 靠近光球饱满柔和，向 0.5s 尾梢迅速变细归零
          float taper = pow(max(0.0001, 1.0 - aAge), 0.72);
          float size = mix(0.18, 1.45, taper);
          gl_PointSize = clamp(size * uPixelRatio * (34.0 / dist), 0.9, 9.5);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform vec3 uWhite;
        uniform vec3 uPink;
        uniform vec3 uSoft;
        varying float vAge;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;

          float core = exp(-d * d * 10.0) * smoothstep(0.5, 0.02, d);
          float fade = pow(max(0.0001, 1.0 - vAge), 2.1);
          vec3 col = mix(uWhite, uPink, smoothstep(0.0, 0.42, vAge));
          col = mix(col, uSoft, smoothstep(0.58, 1.0, vAge));

          float alpha = core * fade * uOpacity * 0.9;
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.ribbonTrail = new THREE.Points(ribGeom, ribMat);
    this.ribbonTrail.frustumCulled = false;
    this.group.add(this.ribbonTrail);

    // 3. 彗尾散落星尘微粒（>= 380-700 粒子，0.5 秒尾长，逐渐变细变淡）
    this._wakeMax = CONFIG.quality.tiers.high.santaTrailParticles;
    const wakePos = new Float32Array(this._wakeMax * 3);
    const wakeAge = new Float32Array(this._wakeMax);
    const wakeSize = new Float32Array(this._wakeMax);
    const wakeSeed = new Float32Array(this._wakeMax * 3);

    for (let i = 0; i < this._wakeMax; i += 1) {
      const k = Math.pow(i / this._wakeMax, 1.15);
      wakeAge[i] = k;
      wakeSize[i] = 0.25 + (1.0 - k) * 0.8 * Math.random();
      wakeSeed[i * 3] = Math.random();
      wakeSeed[i * 3 + 1] = Math.random();
      wakeSeed[i * 3 + 2] = Math.random();
    }
    this._wakeSeeds = wakeSeed;
    this._wakeAges = wakeAge;

    const wakeGeom = new THREE.BufferGeometry();
    wakeGeom.setAttribute('position', new THREE.BufferAttribute(wakePos, 3));
    wakeGeom.setAttribute('aAge', new THREE.BufferAttribute(wakeAge, 1));
    wakeGeom.setAttribute('aSize', new THREE.BufferAttribute(wakeSize, 1));

    this.wakeUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uPixelRatio: { value: dpr },
      uPink: { value: new THREE.Color('#ffb8dc') },
      uWhite: { value: new THREE.Color('#fffafc') }
    };

    const wakeMat = new THREE.ShaderMaterial({
      uniforms: this.wakeUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aAge;
        attribute float aSize;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vAlpha;
        varying float vAge;

        void main() {
          vAge = aAge;
          float twinkle = 0.6 + 0.4 * sin(uTime * 7.0 + aAge * 45.0);
          vAlpha = pow(max(0.0001, 1.0 - aAge), 1.9) * twinkle;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (24.0 / max(1.0, -mv.z)), 0.9, 5.4);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        uniform vec3 uPink;
        uniform vec3 uWhite;
        varying float vAlpha;
        varying float vAge;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float shape = exp(-d * d * 9.0) * smoothstep(0.5, 0.02, d);
          float alpha = shape * vAlpha * uOpacity * 0.86;
          if (alpha < 0.005) discard;
          vec3 col = mix(uWhite, uPink, smoothstep(0.0, 0.45, vAge));
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.wakePoints = new THREE.Points(wakeGeom, wakeMat);
    this.wakePoints.frustumCulled = false;
    this.group.add(this.wakePoints);

    // 4. 精修 B 第 3 项：光球飞行 200 条景深速度线（沿飞行方向与穿越感拉成长条星线，带景深虚化）
    this.speedLinesMesh = this._createSpeedLines(200);
    this.group.add(this.speedLinesMesh);

    this._time = 0;
    this._tmpVec = new THREE.Vector3();
    this._tmpNextVec = new THREE.Vector3();
    this._tmpFlightDir = new THREE.Vector3(0, 1, 0);
    this._headPos = new THREE.Vector3();
    this.setQuality(initialQuality);
  }

  /**
   * 200 条穿越景深速度线（GPU 实例化细长条，沿光球飞行切线 + 轻微星门发散拉伸，近远景自动景深柔焦）
   */
  _createSpeedLines(maxLines = 200) {
    this._maxSpeedLines = maxLines;
    const base = new THREE.PlaneGeometry(1, 1, 1, 1);
    const geom = new THREE.InstancedBufferGeometry();
    geom.index = base.index;
    geom.setAttribute('position', base.getAttribute('position'));

    const lineSeeds = new Float32Array(maxLines * 4); // x: phase, y: radialDist, z: angle, w: speedMul
    const lineMeta = new Float32Array(maxLines * 4); // x: lenScale, y: widthPx, z: depthOffset, w: colorMix
    for (let i = 0; i < maxLines; i += 1) {
      const i4 = i * 4;
      const goldenAng = i * 2.3999632297 + (Math.random() - 0.5) * 0.25;
      lineSeeds[i4] = Math.random();
      lineSeeds[i4 + 1] = 1.65 + Math.pow(Math.random(), 0.72) * 8.4; // 避开光球正心，环绕四周视场
      lineSeeds[i4 + 2] = goldenAng;
      lineSeeds[i4 + 3] = 0.65 + Math.random() * 1.15;

      lineMeta[i4] = 0.55 + Math.random() * 1.35; // 长度层次
      lineMeta[i4 + 1] = 1.15 + Math.random() * 1.55; // 1.15–2.7px 基础线宽
      lineMeta[i4 + 2] = (Math.random() - 0.5) * 14.0; // 沿纵深层次分布，形成景深虚化
      lineMeta[i4 + 3] = Math.random(); // 白粉/玫瑰粉/浅紫星线配色
    }
    geom.setAttribute('aLineSeed', new THREE.InstancedBufferAttribute(lineSeeds, 4));
    geom.setAttribute('aLineMeta', new THREE.InstancedBufferAttribute(lineMeta, 4));
    base.dispose();

    this.speedLineUniforms = {
      uTime: { value: 0 },
      uFlight: { value: 0 },
      uOpacity: { value: 0 },
      uOrbPos: { value: new THREE.Vector3(0, 2.2, 0) },
      uFlightDir: { value: new THREE.Vector3(0, 1, 0) },
      uViewport: { value: new THREE.Vector2(window.innerWidth, Math.max(1, window.innerHeight)) }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.speedLineUniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec4 aLineSeed;
        attribute vec4 aLineMeta;

        uniform float uTime;
        uniform float uFlight;
        uniform vec3 uOrbPos;
        uniform vec3 uFlightDir;
        uniform vec2 uViewport;

        varying vec2 vLineUv;
        varying float vAlpha;
        varying float vDof;
        varying float vColMix;

        void main() {
          vLineUv = position.xy * 2.0; // [-1, 1]
          vColMix = aLineMeta.w;

          // 沿飞行通道顺流疾驰，循环穿梭在光球周边三维视场
          float flow = fract(aLineSeed.x + uFlight * 1.75 * aLineSeed.w + uTime * 0.28 * aLineSeed.w);
          float along = (flow - 0.5) * 18.0;
          float ang = aLineSeed.z + flow * 0.35;
          float rad = aLineSeed.y * (0.68 + 0.45 * flow);

          vec3 fwd = normalize(uFlightDir + vec3(0.0001, 0.001, 0.0));
          vec3 refUp = abs(fwd.y) > 0.92 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
          vec3 right = normalize(cross(refUp, fwd));
          vec3 up = normalize(cross(fwd, right));

          vec3 worldCenter =
            uOrbPos * 0.62 +
            vec3(0.0, 2.0, 0.0) * 0.38 +
            right * (cos(ang) * rad) +
            up * (sin(ang) * rad) +
            fwd * (along + aLineMeta.z * 0.45);

          // 末端沿飞行方向延伸（混合少量径向穿梭感，既有清晰方向性又具 ref_a4 穿越星门张力）
          vec3 radialOut = normalize(worldCenter - uOrbPos + vec3(0.001, 0.001, 0.0));
          vec3 streakDir3D = normalize(fwd * 0.72 + radialOut * 0.28);

          vec4 clip0 = projectionMatrix * modelViewMatrix * vec4(worldCenter, 1.0);
          vec4 clip1 = projectionMatrix * modelViewMatrix * vec4(worldCenter + streakDir3D * 0.45, 1.0);

          vec4 mv0 = modelViewMatrix * vec4(worldCenter, 1.0);
          float camDist = max(1.0, -mv0.z);
          // 景深系数：太近或太远的速度线景深虚化（变宽更朦胧），中景清晰锐利
          float dof = clamp(abs(camDist - 12.5) / 8.0, 0.0, 1.0);
          vDof = dof;

          vec2 ndc0 = clip0.xy / max(0.001, clip0.w);
          vec2 ndc1 = clip1.xy / max(0.001, clip1.w);
          vec2 scrVec = (ndc1 - ndc0) * uViewport * 0.5;
          float scrLen = length(scrVec);
          vec2 dir2D = scrLen > 0.001 ? (scrVec / scrLen) : normalize(ndc0 + vec2(0.001, 0.001));
          vec2 perp2D = vec2(-dir2D.y, dir2D.x);

          float persp = clamp(12.5 / camDist, 0.48, 1.85);
          float lenPx = clamp(56.0 * aLineMeta.x * persp, 22.0, 185.0);
          float widPx = clamp(aLineMeta.y * mix(1.0, 2.35, dof) * mix(0.85, 1.35, persp * 0.5), 1.1, 6.2);

          vec2 pxOffset = dir2D * (position.x * lenPx) + perp2D * (position.y * widPx);
          vec2 ndcOffset = (pxOffset / max(vec2(1.0), uViewport)) * 2.0;

          float lifeEnv = smoothstep(0.0, 0.16, flow) * smoothstep(1.0, 0.78, flow);
          float behindFade = smoothstep(1.2, 3.2, -mv0.z);
          vAlpha = lifeEnv * behindFade * mix(0.72, 0.34, dof);

          gl_Position = clip0 + vec4(ndcOffset * clip0.w, 0.0, 0.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec2 vLineUv;
        varying float vAlpha;
        varying float vDof;
        varying float vColMix;

        void main() {
          float ax = abs(vLineUv.x);
          float ay = abs(vLineUv.y);
          if (ax > 1.0 || ay > 1.0) discard;

          // 两端柔和针尖收细 + 景深横截面柔焦
          float alongFade = smoothstep(1.0, 0.08, ax) * (0.45 + 0.55 * exp(-ax * ax * 2.2));
          float crossSharp = mix(5.5, 1.8, vDof);
          float crossFade = exp(-ay * ay * crossSharp) * smoothstep(1.0, 0.12, ay);

          float alpha = alongFade * crossFade * vAlpha * uOpacity;
          if (alpha < 0.005) discard;

          vec3 whitePink = vec3(1.0, 0.94, 0.98);
          vec3 rosePink = vec3(1.0, 0.64, 0.86);
          vec3 lilac = vec3(0.86, 0.70, 1.0);
          vec3 col = mix(whitePink, rosePink, smoothstep(0.25, 0.85, vColMix));
          col = mix(col, lilac, smoothstep(0.78, 1.0, vColMix) * 0.55);
          // 线芯略带珠白提亮，失焦时更偏粉柔
          col = mix(col, whitePink, exp(-ay * ay * 9.0) * (1.0 - vDof * 0.6) * 0.52);

          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 6;
    return mesh;
  }

  getHeadPosition(out = new THREE.Vector3()) {
    return out.copy(this._headPos);
  }

  setViewportSize(width, height) {
    if (this.speedLineUniforms?.uViewport) {
      this.speedLineUniforms.uViewport.value.set(Math.max(1, width), Math.max(1, height));
    }
  }

  /**
   * 3D 螺旋上升轨迹：
   * - u = 0：从盒口 (0, 0.36, 0.42) 优雅升起
   * - 中段：3D 螺旋上升至约 y = 5.4
   * - 尾段 u -> 1：柔和旋降收束至画面中偏下绽开点 (0, 0.38, 0)，准备沿径向绽开成大星尘盘
   */
  _getSpiralPoint(s, target) {
    const u = Math.max(0, Math.min(1, s));
    const [bx, by, bz] = CONFIG.giftBox.basePosition;
    const startY = by + 0.16;

    const turns = 1.15;
    // 起始与结束径向收敛，确保起点精准在盒口、终点精准落入盘心 (0, 0.38, 0)，30fps 帧间位移严格 <= 5% 屏高
    const radialEnv = Math.sin(u * Math.PI);
    const radius = Math.pow(Math.max(0, radialEnv), 0.85) * 1.85;
    const angle = -u * turns * Math.PI * 2 + Math.PI * 0.5;

    // 先 3D 螺旋升起至中空，后半段柔和旋回画面中偏下绽开点
    const archY = Math.sin(Math.pow(u, 0.85) * Math.PI) * 3.55;
    const baseBlendY = THREE.MathUtils.lerp(startY, 0.38, u);
    const zOffset = (1 - u) * (1 - u) * bz;
    const xOffset = (1 - u) * (1 - u) * bx;

    return target.set(
      xOffset + Math.cos(angle) * radius,
      baseBlendY + archY,
      zOffset + Math.sin(angle) * radius
    );
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.medium;
    this.activeCount = tier === 'high' ? 600 : tier === 'medium' ? 460 : 340;
    this.activeTrailCount = cfg.santaTrailParticles;
    this.ribbonTrail.geometry.setDrawRange(0, this.activeCount);
    this.wakePoints.geometry.setDrawRange(0, this.activeTrailCount);
    if (this.speedLinesMesh) {
      this.speedLinesMesh.geometry.instanceCount = tier === 'high' ? 200 : tier === 'medium' ? 150 : 110;
    }
  }

  setFlight(progress, opacity, scatter = 0, camera = null, speedLinesOpacity = 0) {
    const t = Math.max(0, Math.min(1, progress));
    this.group.visible = opacity > 0.008;
    if (!this.group.visible) {
      if (this.speedLinesMesh) this.speedLinesMesh.visible = false;
      return;
    }

    const headPos = this._getSpiralPoint(t, this._headPos);
    this.orbHead.position.copy(headPos);

    // 速度线方向与光球飞行切线对齐
    if (this.speedLinesMesh && this.speedLineUniforms) {
      const sOp = Math.max(0, Math.min(1, Number(speedLinesOpacity) || 0)) * opacity * (1 - scatter * 0.8);
      this.speedLinesMesh.visible = sOp > 0.008;
      if (this.speedLinesMesh.visible) {
        const pPrev = this._getSpiralPoint(Math.max(0, t - 0.014), this._tmpVec);
        const pNext = this._getSpiralPoint(Math.min(1, t + 0.014), this._tmpNextVec);
        this._tmpFlightDir.subVectors(pNext, pPrev);
        if (this._tmpFlightDir.lengthSq() > 1e-6) {
          this._tmpFlightDir.normalize();
        } else {
          this._tmpFlightDir.set(0, 1, 0);
        }
        this.speedLineUniforms.uFlight.value = t;
        this.speedLineUniforms.uOpacity.value = sOp;
        this.speedLineUniforms.uOrbPos.value.copy(headPos);
        this.speedLineUniforms.uFlightDir.value.copy(this._tmpFlightDir);
      }
    }

    // 绽开瞬间柔和膨胀并淡出交接给径向展开的星尘盘
    const headFade = opacity * (1 - scatter * 0.85);
    const pulse = 1 + Math.sin(this._time * 6.0) * 0.05 + scatter * 1.1;
    this.orbHead.scale.setScalar(pulse);
    this.coreSprite.material.opacity = 0.98 * headFade;
    this.innerHalo.material.opacity = 0.76 * headFade;
    this.outerHalo.material.opacity = 0.34 * opacity * (1 - scatter * 0.55);

    // 十字星芒屏幕宽度严格约束 <= 屏宽 12%（远低于 15% 上限），且两端自然渐隐
    let starSpan = 0.28;
    if (camera) {
      const dist = Math.max(1.2, camera.position.distanceTo(headPos));
      const fovRad = ((camera.fov || CONFIG.camera.fov) * Math.PI) / 180;
      const aspect = camera.aspect || window.innerWidth / Math.max(1, window.innerHeight);
      const screenWorldW = 2 * dist * Math.tan(fovRad * 0.5) * aspect;
      starSpan = Math.min(0.88, (screenWorldW * 0.12) / Math.max(0.5, pulse));
    }
    this.flareStarburst.scale.set(starSpan, starSpan * 0.92, 1);
    this.flareStarburst.material.opacity = 0.36 * headFade;

    // 刚起步时（t 很小）限制尾长不超过已飞路径，避免在盒口堆积过亮
    const tailReveal = Math.min(1, t / 0.08);
    this.ribbonUniforms.uOpacity.value = opacity * tailReveal * (1 - scatter * 0.85);
    this.wakeUniforms.uOpacity.value = opacity * tailReveal * (1 - scatter * 0.75);

    // 严格约束彗尾只有约 0.5 秒（2.8 秒飞行中的 0.175 段），绝不同时露出整条轨迹
    const ribSpan = 0.175;
    const ribAttr = this.ribbonTrail.geometry.getAttribute('position');
    const ribArr = ribAttr.array;
    const activeRib = this.activeCount;
    for (let i = 0; i < activeRib; i += 1) {
      const age = i / Math.max(1, activeRib - 1);
      const sampleS = Math.max(0, t - age * ribSpan);
      const p = this._getSpiralPoint(sampleS, this._tmpVec);
      ribArr[i * 3] = p.x;
      ribArr[i * 3 + 1] = p.y;
      ribArr[i * 3 + 2] = p.z;
    }
    ribAttr.needsUpdate = true;

    const wakeSpan = 0.18;
    const wakeAttr = this.wakePoints.geometry.getAttribute('position');
    const wakeArr = wakeAttr.array;
    const activeWake = this.activeTrailCount;
    for (let i = 0; i < activeWake; i += 1) {
      const age = this._wakeAges[i];
      const s0 = this._wakeSeeds[i * 3];
      const s1 = this._wakeSeeds[i * 3 + 1];
      const s2 = this._wakeSeeds[i * 3 + 2];
      const sampleS = Math.max(0, t - age * wakeSpan);
      const p = this._getSpiralPoint(sampleS, this._tmpVec);

      const spread = (0.02 + age * 0.46) * (1 + scatter * 2.2);
      const ang = s0 * Math.PI * 2 + this._time * 1.4;
      wakeArr[i * 3] = p.x + Math.cos(ang) * spread * s1;
      wakeArr[i * 3 + 1] = p.y - age * 0.38 * (0.35 + s2);
      wakeArr[i * 3 + 2] = p.z + Math.sin(ang) * spread * s1;
    }
    wakeAttr.needsUpdate = true;
  }

  update(time) {
    this._time = time;
    this.wakeUniforms.uTime.value = time;
    if (this.speedLineUniforms) {
      this.speedLineUniforms.uTime.value = time;
    }
  }

  dispose() {
    if (this.speedLinesMesh) {
      this.speedLinesMesh.geometry.dispose();
      this.speedLinesMesh.material.dispose();
    }
    this.ribbonTrail.geometry.dispose();
    this.ribbonTrail.material.dispose();
    this.wakePoints.geometry.dispose();
    this.wakePoints.material.dispose();
    this.coreSprite.material.dispose();
    this.innerHalo.material.dispose();
    this.outerHalo.material.dispose();
    this.flareStarburst.material.dispose();
    this.haloTexture.dispose();
    this.dotTexture.dispose();
    this.crossStarTexture.dispose();
  }
}
