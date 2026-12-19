import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createHaloSpriteTexture } from '../utils/textures.js';
import { Easings } from '../utils/timeline.js';

/**
 * 粉白发光粒子圣诞树（v2 精确几何与色彩校准版）
 * - 轮廓：总高 H，底半径 R = 0.38H（底宽 0.76H），r(h) = R * (1 - h)^0.8，h=0.9 处半径 >= 0.06H
 * - 结构：9 层 3D 三次贝塞尔曲线枝条（底层 36 条 -> 顶层 10 条），下垂量约为层间距 1.4 倍，层层重叠无缝，绝无水平圆环
 * - 粒子：桌面 100k / 手机 35k；70% 沿贝塞尔枝垂直高斯散布（枝根密、枝尖稀且羽化），25% 内部暗粉体积填充，5% 树外漂浮星尘
 * - 尺寸与质感：主体 1.5-3px；仅 2% 亮点 5-8px 带十字星芒；亮度由「离枝中心线距离 + 随机闪烁 + 自上而下闪光波」决定
 * - 颜色：#ff9fc2 -> #ffc7dc -> 枝尖 #fff0f6，纯白粒子 <= 3%
 */

function smooth01(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Box-Muller 二维标准正态随机数（截断在 [-2.7, 2.7] 避免极端离群噪点）
 */
function gaussian2D() {
  const u1 = Math.max(1e-6, Math.random());
  const u2 = Math.random() * Math.PI * 2;
  const r = Math.min(2.7, Math.sqrt(-2.0 * Math.log(u1)));
  return [r * Math.cos(u2), r * Math.sin(u2)];
}

/**
 * 树包络半径 r(h) = R * (1 - h)^0.8（顶部保留 >= 0.04H 圆润树冠，避免针状尖刺）
 */
export function getTreeEnvelopeRadius(hNorm) {
  const h = Math.max(0, Math.min(1, hNorm));
  const effective = Math.max(0.058, 1.0 - h * 0.942);
  return CONFIG.tree.baseRadius * Math.pow(effective, 0.8);
}

/**
 * 7–9 道柔和下垂裙摆波浪调制（返回值 0=层间柔谷，1=垂枝外缘波峰）：
 * 在不改树体总外包络（底宽 0.76H）的前提下，让两侧轮廓呈现自然饱满的垂枝波浪层次
 */
function getSkirtWaveFactor(hNorm) {
  const h = Math.max(0, Math.min(1, hNorm));
  const waves = 8.0;
  const phase = (h - 0.02) * waves;
  const frac = ((phase % 1) + 1) % 1;
  // 非对称垂枝波：每层下沿（frac ~ 0.16）舒展外扬，上方衔接处（frac ~ 0.78）柔和内收
  const angle = (frac - 0.16) * Math.PI * 2;
  const raw = 0.5 + 0.5 * Math.cos(angle);
  const topFade = 1.0 - smooth01(0.84, 0.96, h);
  return 0.5 + (raw - 0.5) * topFade;
}

/**
 * 三次贝塞尔曲线求值与切线
 */
function evalCubicBezier(p0, p1, p2, p3, t, outPos, outTan) {
  const inv = 1 - t;
  const inv2 = inv * inv;
  const t2 = t * t;

  const b0 = inv2 * inv;
  const b1 = 3 * inv2 * t;
  const b2 = 3 * inv * t2;
  const b3 = t2 * t;

  outPos.set(
    b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
    b0 * p0.z + b1 * p1.z + b2 * p2.z + b3 * p3.z
  );

  const d0 = -3 * inv2;
  const d1 = 3 * inv2 - 6 * inv * t;
  const d2 = 6 * inv * t - 3 * t2;
  const d3 = 3 * t2;

  outTan.set(
    d0 * p0.x + d1 * p1.x + d2 * p2.x + d3 * p3.x,
    d0 * p0.y + d1 * p1.y + d2 * p2.y + d3 * p3.y,
    d0 * p0.z + d1 * p1.z + d2 * p2.z + d3 * p3.z
  );
  if (outTan.lengthSq() > 1e-8) {
    outTan.normalize();
  } else {
    outTan.set(1, 0, 0);
  }
}

export class TreeScene {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.group.visible = false;

    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);

    const maxTreeCount = CONFIG.quality.tiers.high.treeParticles;
    const data = this._generateTreeParticles(maxTreeCount);

    // 预计算宇宙炸开后的三层视差粉紫旋臂星云坐标（直径约占屏宽 70%，3 层深度视差 + 缓慢自转，100% 静态 VBO 零 CPU 遍历开销）
    const cosmicPositions = new Float32Array(maxTreeCount * 3);
    const cosmicDirs = new Float32Array(maxTreeCount * 3);
    const cosmicMeta = new Float32Array(maxTreeCount * 3); // x: depthLayer(0/1/2), y: spinSpeed, z: violetMix
    const spreadR = Number(CONFIG.gestures.explode?.spreadRadiusXZ ?? 10.5);
    const spreadH = Number(CONFIG.gestures.explode?.spreadHeightY ?? 7.4);
    const galaxyCenterY = 5.4;
    const tiltCos = Math.cos(0.46); // ~26° 朝向镜头的银河倾角，正面层次饱满立体
    const tiltSin = Math.sin(0.46);

    for (let i = 0; i < maxTreeCount; i += 1) {
      const i3 = i * 3;
      const dsX = data.dustSeeds[i3];
      const dsY = data.dustSeeds[i3 + 1];
      const dsZ = data.dustSeeds[i3 + 2];
      const seed = data.seeds[i];

      let cx = 0;
      let cy = 0;
      let cz = 0;
      let layerId = 0;
      let spinSpeed = 0.085;
      let violetMix = 0.5;

      const role = (i * 0.6180339887) % 1;
      if (role < 0.46) {
        // 第 1 层（核心主星云盘）：三旋臂粉紫银河盘，直径 ~70% 屏宽，层次浓密梦幻
        layerId = 0;
        const arm = i % 3;
        const radFrac = Math.pow(Math.max(0.0001, dsZ), 0.64);
        const r = 0.45 + radFrac * (spreadR * 0.86);
        const armAngle = arm * ((Math.PI * 2) / 3) + radFrac * 4.4 + (dsX - 0.5) * (0.95 + radFrac * 0.85);
        const flatX = Math.cos(armAngle) * r;
        const flatZ = Math.sin(armAngle) * r;
        const thickY = (dsY - 0.5) * (1.55 * (1.0 - 0.45 * radFrac) + 0.55);
        // 倾角旋转，让星云旋臂正面优雅面向镜头
        cx = flatX;
        cy = thickY * tiltCos - flatZ * tiltSin * 0.68;
        cz = thickY * tiltSin + flatZ * tiltCos;
        spinSpeed = 0.095 - radFrac * 0.03;
        violetMix = 0.22 + radFrac * 0.68;
      } else if (role < 0.80) {
        // 第 2 层（中景星云光壳）：错角度立体粉紫星尘穹顶，产生第二层深度视差
        layerId = 1;
        const theta = dsX * Math.PI * 2 + seed * 12.566;
        const cosPhi = Math.max(-1, Math.min(1, dsY * 2 - 1));
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        const r = 2.6 + Math.pow(Math.max(0.0001, dsZ), 0.58) * (spreadR * 0.96);
        cx = sinPhi * Math.cos(theta) * r;
        cy = cosPhi * (spreadH * 0.66) * (0.65 + 0.35 * dsZ);
        cz = sinPhi * Math.sin(theta) * r * 0.78 - 1.1;
        spinSpeed = -0.055;
        violetMix = 0.45 + 0.48 * dsY;
      } else {
        // 第 3 层（前景/外围视差星尘）：前中远大纵深慢漂，滑动星空时视差极强
        layerId = 2;
        const theta = dsX * Math.PI * 2 + seed * 18.84955;
        const cosPhi = Math.max(-1, Math.min(1, dsY * 2 - 1));
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        const r = 4.2 + Math.pow(Math.max(0.0001, dsZ), 0.52) * (spreadR * 1.18);
        cx = sinPhi * Math.cos(theta) * r;
        cy = cosPhi * (spreadH * 0.86);
        cz = sinPhi * Math.sin(theta) * r * 0.88 + (seed - 0.45) * 3.8;
        spinSpeed = 0.042;
        violetMix = 0.32 + 0.62 * seed;
      }

      const invLen = 1 / Math.max(0.0001, Math.hypot(cx, cy, cz));
      cosmicDirs[i3] = cx * invLen;
      cosmicDirs[i3 + 1] = cy * invLen;
      cosmicDirs[i3 + 2] = cz * invLen;
      cosmicPositions[i3] = cx;
      cosmicPositions[i3 + 1] = galaxyCenterY + cy;
      cosmicPositions[i3 + 2] = 0.25 + cz;
      cosmicMeta[i3] = layerId;
      cosmicMeta[i3 + 1] = spinSpeed;
      cosmicMeta[i3 + 2] = violetMix;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(data.seeds, 1));
    geometry.setAttribute('aDustSeed', new THREE.BufferAttribute(data.dustSeeds, 3));
    geometry.setAttribute('aCosmicPos', new THREE.BufferAttribute(cosmicPositions, 3));
    geometry.setAttribute('aCosmicDir', new THREE.BufferAttribute(cosmicDirs, 3));
    geometry.setAttribute('aCosmicMeta', new THREE.BufferAttribute(cosmicMeta, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(data.colors, 3));
    geometry.setAttribute('aSizePx', new THREE.BufferAttribute(data.sizesPx, 1));
    geometry.setAttribute('aTwinkle', new THREE.BufferAttribute(data.twinkles, 1));
    geometry.setAttribute('aStar', new THREE.BufferAttribute(data.starFlags, 1));
    geometry.setAttribute('aHeightNorm', new THREE.BufferAttribute(data.heightsNorm, 1));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(data.alphas, 1));
    geometry.setAttribute('aFloat', new THREE.BufferAttribute(data.floats, 1));
    geometry.setAttribute('aBranchT', new THREE.BufferAttribute(data.branchTs, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uIdleTime: { value: 0 },
      uForm: { value: 1 },
      uDiscExpand: { value: 1 },
      uLight: { value: 1 },
      uLightBoost: { value: 1.0 },
      uTierReveal: { value: 1.0 },
      uLightWavePos: { value: -1.0 },
      uLightWaveAmp: { value: 0.0 },
      uSnowSparkle: { value: 0.0 },
      uBlowTrail: { value: 0.0 },
      uHueTint: { value: new THREE.Color('#ffffff') },
      uHueMix: { value: 0.0 },
      uWind: { value: 0.0 },
      uBloomOrigin: { value: new THREE.Vector3(0, 5.2, 2.2) },
      uBloomProgress: { value: 0.0 },
      uPrayerGather: { value: 0.0 },
      uExplode: { value: 0.0 },
      uExplodeVel: { value: 0.0 },
      uExplodeDir: { value: 1.0 },
      uChargeProgress: { value: 0.0 },
      uChargeCenter: { value: new THREE.Vector3(0, 5.2, 0) },
      uFingerPos: { value: new THREE.Vector3(0, 5.4, 2.0) },
      uFingerPush: { value: new THREE.Vector3(0, 0, 0) },
      uFingerRadius: { value: 4.4 },
      uIdleMaxDisp: { value: CONFIG.tree.idleMaxDisplacement ?? 0.011 },
      uIdleHaloMaxDisp: { value: CONFIG.tree.idleHaloMaxDisplacement ?? 0.012 },
      uStarHaloBoost: { value: 1.0 },
      uLinearToSrgb: { value: 0.0 },
      uDensityScale: { value: 1.0 },
      uPixelRatio: { value: dpr },
      uViewport: { value: new THREE.Vector2(window.innerWidth || 1280, window.innerHeight || 800) }
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aSeed;
        attribute vec3 aDustSeed;
        attribute vec3 aCosmicPos;
        attribute vec3 aCosmicDir;
        attribute vec3 aCosmicMeta;
        attribute vec3 aColor;
        attribute float aSizePx;
        attribute float aTwinkle;
        attribute float aStar;
        attribute float aHeightNorm;
        attribute float aAlpha;
        attribute float aFloat;
        attribute float aBranchT;

        uniform float uTime;
        uniform float uIdleTime;
        uniform float uForm;
        uniform float uDiscExpand;
        uniform float uLight;
        uniform float uLightBoost;
        uniform float uTierReveal;
        uniform float uLightWavePos;
        uniform float uLightWaveAmp;
        uniform float uSnowSparkle;
        uniform float uBlowTrail;
        uniform float uWind;
        uniform vec3 uBloomOrigin;
        uniform float uBloomProgress;
        uniform float uPrayerGather;
        uniform float uExplode;
        uniform float uExplodeVel;
        uniform float uExplodeDir;
        uniform float uChargeProgress;
        uniform vec3 uChargeCenter;
        uniform vec3 uFingerPos;
        uniform vec3 uFingerPush;
        uniform float uFingerRadius;
        uniform float uIdleMaxDisp;
        uniform float uIdleHaloMaxDisp;
        uniform float uDensityScale;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vAlpha;
        varying float vStar;

        void main() {
          vStar = aStar;

          // 严格锁定原始裙摆坐标 position：待机仅允许围绕原位做有界零均值呼吸微动（位移 <= 粒子间距 20%），
          // 使用 120s 精确整周期谐波频率；完全炸开时跳过呼吸计算节省 GPU 顶点算力
          const float OMEGA = 0.0523598776; // 2*PI / 120.0s
          vec3 treePos = position;
          if (uExplode < 0.995) {
            float p1 = uIdleTime * (OMEGA * 16.0) + aSeed * 6.2831853 + position.y * 0.55;
            float p2 = uIdleTime * (OMEGA * 13.0) + aSeed * 12.56637 + position.x * 0.65;
            float p3 = uIdleTime * (OMEGA * 19.0) + aSeed * 9.424778 + position.z * 0.65;

            float maxDisp = mix(uIdleMaxDisp, uIdleHaloMaxDisp, aFloat);
            vec3 rawBreath = vec3(
              sin(p1) * 0.72 + cos(p3) * 0.28,
              sin(p2) * 0.62,
              cos(p1) * 0.72 + sin(p2) * 0.28
            ) * (maxDisp * (0.42 + 0.58 * aBranchT));
            float breathLen = length(rawBreath);
            vec3 clampedBreath = breathLen > maxDisp ? rawBreath * (maxDisp / breathLen) : rawBreath;

            float windShift = clamp(uWind, -2.0, 2.0) * (0.28 * aHeightNorm + abs(uBlowTrail) * 0.42 * aBranchT);
            float blowTipPull = uBlowTrail * smoothstep(0.55, 1.0, aBranchT) * (0.45 + 0.55 * aSeed);
            vec3 windOffset = vec3(windShift + blowTipPull, abs(blowTipPull) * 0.14 * sin(uTime * 7.0 + aSeed * 18.0), 0.0);
            treePos = position + clampedBreath + windOffset;
          }

          // 阶段 3 合手祈祷「收拢再生」：仅在 uPrayerGather > 0 时向树中轴螺旋收拢，结束后严格回 0 锁回原裙摆
          if (uPrayerGather > 0.001) {
            float gAmt = clamp(uPrayerGather, 0.0, 1.0);
            float radXZ = length(treePos.xz);
            float ang = atan(treePos.z, treePos.x);
            float twist = gAmt * (2.6 + (1.0 - aHeightNorm) * 1.4);
            float shrunkR = mix(radXZ, max(0.05, radXZ * 0.14), gAmt);
            treePos.x = cos(ang + twist) * shrunkR;
            treePos.z = sin(ang + twist) * shrunkR;
            treePos.y += gAmt * sin(aHeightNorm * 3.14159265) * 0.42;
          }

          // 阶段 3 张开手「绽放」：仅在 uBloomProgress ∈ (0, 1) 时从手心投影处向外轻盈波动再回位
          float bloomGlow = 0.0;
          if (uBloomProgress > 0.001 && uBloomProgress < 0.999) {
            vec3 fromOrigin = treePos - uBloomOrigin;
            float distO = length(fromOrigin);
            float waveRadius = uBloomProgress * 12.5;
            float shell = exp(-pow((distO - waveRadius) / 1.45, 2.0));
            float env = sin(uBloomProgress * 3.14159265);
            bloomGlow = shell * env;
            vec3 pushDir = distO > 0.01 ? (fromOrigin / distO) : vec3(0.0, 1.0, 0.0);
            treePos += pushDir * (bloomGlow * 0.24);
          }

          // 一次性手势 0.35s 充能预反馈（手势成立 <100ms 立刻显现星尘轻微涌动 + 中心微光聚拢）
          float chargeGlow = 0.0;
          if (uChargeProgress > 0.005) {
            float cp = clamp(uChargeProgress, 0.0, 1.0);
            vec3 toCharge = treePos - uChargeCenter;
            float dC = length(toCharge);
            float falloff = exp(-(dC * dC) / 26.0);
            float ripple = 0.55 + 0.45 * sin(dC * 2.2 - uTime * 9.5 + aSeed * 6.28318);
            chargeGlow = cp * (0.28 + 0.72 * falloff) * ripple;
            vec3 radialDir = dC > 0.05 ? (toCharge / dC) : vec3(0.0, 1.0, 0.0);
            treePos += radialDir * (cp * 0.16 * falloff * sin(uTime * 11.0 + aSeed * 12.0));
          }

          // 阶段 3 宇宙星云炸开 / 内吸凝聚（常驻三层视差粉紫旋臂星云 + 保持 >=60% 稳态亮度 + 手指滑动推开回弹）
          float explodeGlow = 0.0;
          float nebulaVioletMix = 0.0;
          if (uExplode > 0.0005) {
            float ex = clamp(uExplode, 0.0, 1.0);
            // 三层深度各自缓慢绕中心自转，营造梦幻宇宙银河感
            vec3 rel = aCosmicPos - vec3(0.0, 5.4, 0.25);
            float rotAng = uTime * aCosmicMeta.y;
            float rc = cos(rotAng);
            float rs = sin(rotAng);
            vec3 rotatedRel = vec3(rel.x * rc - rel.z * rs, rel.y, rel.x * rs + rel.z * rc);

            vec3 cosmosPos = vec3(0.0, 5.4, 0.25) + rotatedRel + vec3(
              sin(uIdleTime * (OMEGA * 6.0) + aSeed * 31.4) * 0.42,
              cos(uIdleTime * (OMEGA * 5.0) + aDustSeed.x * 24.0) * 0.34,
              sin(uIdleTime * (OMEGA * 4.0) + aDustSeed.y * 19.0) * 0.42
            ) * ex;

            // 手指滑动拨动星空：滑动方向上的星点被柔和推开并随阻尼弹性回弹
            float pushLen = length(uFingerPush);
            if (pushLen > 0.002) {
              vec3 toPt = cosmosPos - uFingerPos;
              float distF = length(toPt.xy);
              float pushFalloff = exp(-(distF * distF) / max(1.0, uFingerRadius * uFingerRadius));
              float zParallax = 0.72 + 0.28 * aCosmicMeta.x;
              vec3 radialPart = distF > 0.05 ? normalize(vec3(toPt.xy, 0.0)) * (pushLen * 0.42) : vec3(0.0);
              cosmosPos += (uFingerPush * 1.15 + radialPart) * (pushFalloff * ex * zParallax);
            }

            if (uExplodeDir < 0.0) {
              // 握拳收回：粒子沿顺滑螺旋向树的圆润锥形/椭球包络收拢，严禁出现直边或长方体轮廓
              float rCos = length(cosmosPos.xz);
              float thCos = atan(cosmosPos.z, cosmosPos.x);
              float rTree = length(treePos.xz);
              float thTree = atan(treePos.z, treePos.x);

              float curY = mix(treePos.y, cosmosPos.y, ex);
              float dTh = mod(thCos - thTree + 3.14159265, 6.2831853) - 3.14159265;
              float sinEx = sin(ex * 3.14159265);
              float spiralTwist = (2.35 + (1.0 - aHeightNorm) * 1.15) * sinEx;
              float curTh = thTree + dTh * ex + spiralTwist;

              // 构造随高度自然收束的「椭球 -> 树锥」连续圆润包络，确保途中任何瞬间外轮廓都光滑收窄、绝无竖直侧边
              float hCur = clamp((curY - ${CONFIG.tree.baseY.toFixed(2)}) / ${CONFIG.tree.height.toFixed(2)}, 0.0, 1.0);
              float coneR = ${CONFIG.tree.baseRadius.toFixed(2)} * pow(max(0.058, 1.0 - hCur * 0.942), 0.8);
              float dyNorm = clamp((curY - 5.4) / 6.0, -0.96, 0.96);
              float ellipShape = sqrt(max(0.05, 1.0 - dyNorm * dyNorm));
              float ellipR = 10.6 * ellipShape;
              float maxEnvR = mix(coneR * 1.14, ellipR, smoothstep(0.0, 0.92, ex));

              float rawR = mix(rTree, rCos, pow(ex, 0.84));
              float softBase = maxEnvR * 0.68;
              float excess = max(0.0, rawR - softBase);
              float softR = softBase + (maxEnvR * 0.36) * (excess / (excess + maxEnvR * 0.42));
              float curR = mix(rawR, min(rawR, softR), sinEx);

              treePos = vec3(cos(curTh) * curR, curY, sin(curTh) * curR);
            } else {
              vec3 mixed = mix(treePos, cosmosPos, ex);
              if (uExplodeVel > 0.001) {
                float sinEx = sin(ex * 3.14159265);
                float swirl = uExplodeVel * 1.65 * sinEx;
                float ca = cos(swirl);
                float sa = sin(swirl);
                vec2 rotXZ = vec2(mixed.x * ca - mixed.z * sa, mixed.x * sa + mixed.z * ca);
                mixed.x = rotXZ.x;
                mixed.z = rotXZ.y;
                mixed += aCosmicDir * (uExplodeVel * 1.35 * sinEx);
              }
              treePos = mixed;
            }
            // 稳态亮度保持在炸开瞬间的 >=65%（绝不随时间衰减成黑屏）
            explodeGlow = uExplodeVel * 0.85 + ex * 0.92;
            nebulaVioletMix = ex * aCosmicMeta.z;
          }

          vec3 finalPos = treePos;
          float revealAlpha = 1.0;
          vec3 col = aColor;

          // 阶段2补丁重构生长动画（总长 3.6 秒 >= 3 秒）：
          // - uForm ∈ [0.00, 0.20]：旋转三旋臂大星尘盘（直径 1.3× 树底直径，0.1 圈/秒）
          // - 细螺旋光柱：粒子沿细螺旋上升（半径 <= 0.12，直径 <= 树底直径 4%），高度严禁超过树顶，树长到顶前完全消散
          // - 树体生长：由下而上直接使用最终下垂枝叶坐标 treePos 逐枝舒展绽放，绝不先出现水平叠盘再变形
          if (uForm < 0.999) {
            float maxDiscR = ${CONFIG.tree.baseRadius.toFixed(2)} * 1.30;
            float armId = floor(aDustSeed.z * 3.0);
            float expand = clamp(uDiscExpand, 0.0, 1.0);
            float discR = (0.08 + pow(max(0.0001, aDustSeed.x), 0.72) * maxDiscR) * mix(0.04, 1.0, expand);
            float discTheta = armId * 2.09439 + discR * 0.75 + (aDustSeed.y - 0.5) * 1.5 - uTime * 0.6283185;
            float discY = 0.34 + (aDustSeed.y - 0.5) * 0.32 * exp(-discR * 0.18) * expand;
            vec3 discPos = vec3(cos(discTheta) * discR, discY, sin(discTheta) * discR);

            // 归一化生长进度 g ∈ [0, 1]（对应 5.2s - 8.8s 完整 3.6 秒）
            float g = clamp((uForm - 0.20) / 0.80, 0.0, 1.0);

            // 1) 细螺旋上升光柱（粗度 <= 树底直径 7.60 的 4% 即半径 <= 0.15；严禁超出树顶 baseY + 0.95*H）
            float cappedH = min(aHeightNorm, 0.94);
            float spiralTargetY = ${CONFIG.tree.baseY.toFixed(2)} + cappedH * ${CONFIG.tree.height.toFixed(2)};
            float spiralStart = cappedH * 0.42 + aDustSeed.x * 0.04;
            float spiralRaw = clamp((g - spiralStart) / 0.22, 0.0, 1.0);
            float spiralEase = spiralRaw < 0.5
              ? 4.0 * spiralRaw * spiralRaw * spiralRaw
              : 1.0 - pow(max(0.0001, -2.0 * spiralRaw + 2.0), 3.0) * 0.5;

            // 细窄双股螺旋丝（总直径 ~0.22-0.28，约树底直径 3.0%-3.7% <= 4%）
            float strandOffset = floor(aDustSeed.z * 2.0) * 3.14159265;
            float helixCenterR = 0.042 + 0.056 * (1.0 - cappedH * 0.65);
            float tubeJitter = (aDustSeed.x - 0.5) * 0.048;
            float helixR = max(0.015, helixCenterR + tubeJitter);
            float helixTheta = cappedH * 30.0 + strandOffset - uTime * 3.6 + (aDustSeed.y - 0.5) * 0.45;
            float curSpiralR = mix(discR, helixR, spiralEase);
            float curSpiralTheta = mix(discTheta, helixTheta, spiralEase);
            float curSpiralY = mix(discY, spiralTargetY, spiralEase);
            vec3 spiralPos = vec3(cos(curSpiralTheta) * curSpiralR, curSpiralY, sin(curSpiralTheta) * curSpiralR);

            // 2) 直接以最终下垂形态自下而上有机绽放（按枝条方位波浪与枝根->枝尖顺序呈现，绝无水平圆盘叠层）
            float treeAngle = atan(treePos.z, treePos.x);
            float azOrganic = sin(treeAngle * 5.0 + aHeightNorm * 8.0) * 0.028 + cos(treeAngle * 3.0 - aHeightNorm * 5.0) * 0.018;
            float emergeStart = clamp(0.16 + aHeightNorm * 0.52 + aBranchT * 0.11 + azOrganic + aSeed * 0.045, 0.08, 0.78);
            float emergeRaw = clamp((g - emergeStart) / 0.22, 0.0, 1.0);
            float emergeEase = emergeRaw < 0.5
              ? 4.0 * emergeRaw * emergeRaw * emergeRaw
              : 1.0 - pow(max(0.0001, -2.0 * emergeRaw + 2.0), 3.0) * 0.5;

            // 粒子脱离细螺旋后直接落向其最终下垂坐标 treePos（只保留轻微顺垂弧度，不做水平缩放扁盘）
            vec3 dropPos = mix(spiralPos, treePos, emergeEase);
            dropPos.y = min(dropPos.y, ${CONFIG.tree.baseY.toFixed(2)} + ${CONFIG.tree.height.toFixed(2)} * 0.985);
            finalPos = dropPos;

            // 光柱寿命：树长到顶前（g >= 0.85）光柱粒子完全归位消散，绝不残留或伸出树顶
            float pillarLife = 1.0 - smoothstep(0.62, 0.85, g);
            float isSpiralFilament = aSeed < 0.22 ? 1.0 : 0.0;
            float discVis = aSeed < 0.14 ? 0.90 : 0.08;
            float spiralVis = isSpiralFilament * spiralEase * (1.0 - emergeEase) * pillarLife * 1.15;
            float branchVis = smoothstep(0.05, 0.92, emergeEase);
            float tipGlow = 1.0 + 0.38 * sin(emergeEase * 3.14159265) * aBranchT;

            float combinedVis = max(discVis * (1.0 - spiralEase) * (1.0 - smoothstep(0.0, 0.35, g)), max(spiralVis, branchVis * tipGlow));
            revealAlpha = smoothstep(0.0, 0.06, uForm) * combinedVis;
          }

          vColor = col;

          // 锁定粒子尺寸与亮度上限：零累积放大、微幅闪光波、稳定粉白层次
          float twinkleFreq = OMEGA * (24.0 + floor(aTwinkle * 48.0));
          float twinkle = 0.84 + 0.22 * sin(uIdleTime * twinkleFreq + aSeed * 62.83185);
          float waveCoord = fract(aHeightNorm * 1.35 + uIdleTime * (30.0 / 120.0) + aSeed * 0.06);
          float waveDist = (waveCoord - 0.5) * 3.5;
          float downWave = 0.94 + 0.20 * exp(-(waveDist * waveDist));

          float starFreq = OMEGA * (32.0 + floor(aTwinkle * 44.0));
          float starWave = 0.5 + 0.5 * sin(uIdleTime * starFreq + aSeed * 41.2);
          float starWaveSq = starWave * starWave;
          float isFlare = step(0.25, aStar);
          float starPulse = isFlare > 0.5 ? (0.64 + 0.56 * starWaveSq) : 1.0;

          // 逐层开关灯与自下而上点亮光波（关灯保留 20% 底亮 + 星点微光；常态 uTierReveal=1.0 严格为 1.0）
          float tieredH = mix(aHeightNorm, (floor(aHeightNorm * 9.0) + 0.5) / 9.0, 0.52);
          float sweepEdge = uTierReveal * 1.16 - 0.08;
          float tierLit = smoothstep(tieredH - 0.06, tieredH + 0.06, sweepEdge);
          float offFloor = isFlare > 0.5 ? 0.46 : 0.20;
          float layerLightFactor = mix(offFloor, 1.0, tierLit);
          float waveDistH = (aHeightNorm - uLightWavePos) / 0.105;
          float ignitionWave = uLightWaveAmp * exp(-(waveDistH * waveDistH));

          // 下雪期间枝尖积雪闪光 + 吹气枝尖拖光（常态严格为 0，零影响）
          float snowFrost = uSnowSparkle * smoothstep(0.62, 1.0, aBranchT) * pow(max(0.0, sin(uTime * 5.8 + aSeed * 51.0)), 4.0);
          float blowTipGlow = abs(uBlowTrail) * smoothstep(0.65, 1.0, aBranchT) * 0.52;

          // 炸开态柔和渲染粉紫星云色谱（内粉 #ff8ad0 -> 外淡紫 #b67eff）
          if (nebulaVioletMix > 0.005) {
            vec3 nebulaPink = vec3(1.0, 0.56, 0.84);
            vec3 nebulaViolet = vec3(0.72, 0.48, 1.0);
            vec3 nebCol = mix(nebulaPink, nebulaViolet, clamp(nebulaVioletMix, 0.0, 1.0));
            col = mix(col, nebCol, clamp(uExplode * 0.58, 0.0, 0.58));
          }

          // 点亮光波、张开手绽放、充能预反馈、积雪闪光与星云炸开微染高亮，常态严格保持原色
          col = mix(col, vec3(1.0, 0.90, 0.78), clamp((ignitionWave + bloomGlow * 0.85 + chargeGlow * 0.55 + blowTipGlow * 0.6) * 0.58, 0.0, 0.65));
          col = mix(col, vec3(1.0, 0.95, 0.98), clamp(snowFrost * 0.92, 0.0, 0.92));
          vColor = col;

          float lightScale = mix(offFloor, 1.0, uLight);
          // 常驻树体呼吸：整体亮度 ±8%，严格 5 秒一周期（零均值不累积）
          float breath5s = 1.0 + 0.08 * sin(uIdleTime * 1.25663706);
          float prayerGlow = uPrayerGather * 0.35;
          vAlpha = aAlpha * revealAlpha * twinkle * downWave * starPulse * lightScale * breath5s * (layerLightFactor * uLightBoost + ignitionWave * 1.25 + bloomGlow * 0.95 + chargeGlow * 0.55 + prayerGlow + explodeGlow * 0.85 + snowFrost * 1.15 + blowTipGlow) * uDensityScale;

          vec4 mvPosition = modelViewMatrix * vec4(finalPos, 1.0);
          float dist = max(2.5, -mvPosition.z);
          // 严格锁定树态粒子像素尺寸上限，不随时间/闪烁/缩放膨胀成大白块；炸开稳态保持通透璀璨星云点径
          float persp = clamp(20.1 / dist, 0.85, 1.12);
          float minPx = mix(1.05, 4.0, isFlare) * uPixelRatio;
          float maxPx = mix(3.1, 8.8, isFlare) * uPixelRatio;
          float basePtPx = clamp(aSizePx * persp * uPixelRatio, minPx, maxPx);
          float explodePtBoost = uExplode > 0.0005 ? (1.0 + clamp(uExplode, 0.0, 1.0) * 0.34 + clamp(uExplodeVel, 0.0, 1.5) * 0.36) : 1.0;
          float snowPtBoost = 1.0 + snowFrost * 0.55;
          gl_PointSize = basePtPx * explodePtBoost * snowPtBoost;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uStarHaloBoost;
        uniform float uLinearToSrgb;
        uniform float uLightBoost;
        uniform float uLightWaveAmp;
        uniform vec3 uHueTint;
        uniform float uHueMix;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vStar;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d2 = dot(uv, uv);
          if (d2 > 0.25) discard;
          float d = sqrt(d2);

          float feather = smoothstep(0.5, 0.02, d);
          // 细腻清晰粉白光点（无糊成一片的大雾晕；复用 d2 省去重复平方开销）
          float core = exp(-d2 * 9.2);
          float shape = core * feather;
          vec3 col = vColor;
          float maxAlphaCap = 0.64;

          if (vStar >= 0.25) {
            float strength = clamp((vStar - 0.25) / 0.75, 0.0, 1.0);
            float pinCore = exp(-d2 * 52.0);
            float tightHalo = exp(-d2 * 13.0) * (0.08 + 0.06 * strength) * uStarHaloBoost;

            // 精致针尖十字星芒，尺寸与亮度受控不过曝
            float armSharp = mix(30.0, 42.0, strength);
            float armLen = mix(6.8, 4.0, strength);
            float armX = exp(-abs(uv.y) * armSharp) * exp(-abs(uv.x) * armLen);
            float armY = exp(-abs(uv.x) * armSharp) * exp(-abs(uv.y) * armLen);

            float diagMask = smoothstep(0.45, 0.90, strength);
            vec2 ruv = vec2(
              uv.x * 0.70710678 - uv.y * 0.70710678,
              uv.x * 0.70710678 + uv.y * 0.70710678
            );
            float diagX = exp(-abs(ruv.y) * 44.0) * exp(-abs(ruv.x) * 9.0);
            float diagY = exp(-abs(ruv.x) * 44.0) * exp(-abs(ruv.y) * 9.0);

            float spikes = (armX + armY) * (0.88 + 0.30 * strength) + (diagX + diagY) * 0.34 * diagMask;
            shape = pinCore * 1.0 + tightHalo + spikes * smoothstep(0.5, 0.02, d);
            // 芒尖严守粉白/香槟原色，仅最中心针孔核微提亮到柔粉白，控制纯白饱和 <= 3%
            col = mix(vColor, vec3(1.0, 0.91, 0.96), clamp(pinCore * 0.70, 0.0, 0.70));
            maxAlphaCap = 0.90;
          }

          // 瞬时拍手/烟花/点亮光波期间适度放宽单粒高光封顶，静默常态 uLightBoost=1.0 时严格回锁原封顶
          float dynamicCapLift = max(0.0, uLightBoost - 1.0) * 0.42 + uLightWaveAmp * 0.35;
          float alpha = min(clamp(shape, 0.0, 1.15) * vAlpha, maxAlphaCap + dynamicCapLift);
          if (uHueMix > 0.001) {
            // 哼唱音高色相明显流转（低音深蓝紫 / 高音亮暖金），静默时 uHueMix=0 严格回归粉白原色
            float lum = dot(col, vec3(0.299, 0.587, 0.114));
            vec3 tinted = uHueTint * (0.48 + lum * 0.94);
            col = mix(col, tinted, clamp(uHueMix, 0.0, 0.86));
          }
          if (uLinearToSrgb > 0.5) {
            col = pow(max(vec3(0.0), col), vec3(1.0 / 2.2));
            // 凹形伽马曲线补偿无 OutputPass 直出：提亮柔和暗粉粒子，同时压住高光上限绝不炸白
            alpha = min(pow(max(0.0001, alpha), 0.58) * 0.92, vStar >= 0.25 ? 0.88 : 0.60);
          }
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.points = new THREE.Points(geometry, material);
    this.points.frustumCulled = false;
    this.group.add(this.points);

    // 精修 B 第 1 项：在现有圆点之外增加 30%「针叶刀片」粒子（5:1 细长菱形，8–16px，沿枝条切线 ±25° 偏转，白热核心 + 粉色外缘）
    const maxNeedleCount = Math.round(maxTreeCount * (CONFIG.tree.needleBladeRatio ?? 0.30));
    this.needleMesh = this._createNeedleBladesMesh(data.branches, maxNeedleCount);
    this.group.add(this.needleMesh);

    // 树心极柔和暗粉体积晕（主要给无 Bloom 的手机流畅档补充柔和中心粉韵，不泛橙不泛白）
    this.haloTexture = createHaloSpriteTexture(256);
    this.coreGlowGroup = this._createCoreGlowSprites();
    this.group.add(this.coreGlowGroup);

    // 第 3 项的螺旋光带与树顶爱心结构保留，由 CONFIG.tree.showRibbon / showTopper 控制开关
    this.ribbonPoints = this._createSpiralRibbon(dpr);
    this.group.add(this.ribbonPoints);

    // 点灯触发时的 3D 扩散光波环（常态完全隐藏，仅在「点灯/开灯」逐层点亮时向外绽放一圈粉金光波）
    this._igniteRingMesh = this._createIgniteRingWave();
    this.group.add(this._igniteRingMesh);
    this._igniteRingElapsed = -1;
    this._igniteRingDuration = CONFIG.crystalShards?.implodeRippleDurationSec ?? 0.8;

    this.topperPoints = this._createTopperPoints(dpr);
    this.group.add(this.topperPoints);

    // 炸开态专属：低分辨率离屏场景（0.5× 离屏渲染再加色上采样，降低全屏星云与远景星点填充负载 4×，常态隐藏零开销）
    this.lowResCosmosScene = new THREE.Scene();
    this.lowResCosmosScene.visible = false;
    this._lowResCosmosPivot = new THREE.Group();
    this.lowResCosmosScene.add(this._lowResCosmosPivot);

    this._cosmosStarsPoints = this._createCosmosDistantStars(0.75);
    this._lowResCosmosPivot.add(this._cosmosStarsPoints);
    this._cosmosNebulaGroup = this._createCosmosNebulaSprites();
    this._lowResCosmosPivot.add(this._cosmosNebulaGroup);

    this._ribbonPhase = 0;
    this._ribbonFlowScale = 1.0;
    this._ribbonTargetFlowScale = 1.0;
    this._fingerPushVel = new THREE.Vector3();
    this._tmpLocalVec = new THREE.Vector3();
    this._chargeTarget = 0;

    this._formAnim = null;
    this._coreRevealFactor = 1.0;
    this._glowFactor = 0.7;
    this._particleRatio = 1.0;
    this._explodeDrawRatio = 1.0;
    this.ornaments = null;
    this.setQuality(initialQuality);
  }

  /**
   * 炸开态专属 2000 远景闪烁小星点（桌面 2000 / 均衡 1450 / 手机 1000，常态不可见）
   */
  _createCosmosDistantStars(dpr) {
    const maxN = CONFIG.gestures.explode?.distantStarCount?.high ?? 2000;
    const positions = new Float32Array(maxN * 3);
    const colors = new Float32Array(maxN * 3);
    const sizes = new Float32Array(maxN);
    const seeds = new Float32Array(maxN);

    const cPink = new THREE.Color('#ffd8ee');
    const cViolet = new THREE.Color('#c8a8ff');
    const cWhite = new THREE.Color('#ffffff');
    const cGold = new THREE.Color('#ffe9b8');
    const tmp = new THREE.Color();

    for (let i = 0; i < maxN; i += 1) {
      const i3 = i * 3;
      const u = Math.random() * 2 - 1;
      const theta = Math.random() * Math.PI * 2;
      const sinP = Math.sqrt(Math.max(0, 1 - u * u));
      const r = 14.5 + Math.random() * 24.0;
      positions[i3] = sinP * Math.cos(theta) * r;
      positions[i3 + 1] = 5.4 + u * r * 0.72;
      positions[i3 + 2] = sinP * Math.sin(theta) * r;

      const roll = Math.random();
      if (roll < 0.42) tmp.copy(cWhite);
      else if (roll < 0.72) tmp.copy(cPink);
      else if (roll < 0.90) tmp.copy(cViolet);
      else tmp.copy(cGold);
      colors[i3] = tmp.r;
      colors[i3 + 1] = tmp.g;
      colors[i3 + 2] = tmp.b;

      sizes[i] = Math.random() < 0.14 ? 3.2 + Math.random() * 2.2 : 1.2 + Math.random() * 1.4;
      seeds[i] = Math.random();
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));

    this._cosmosStarsUniforms = {
      uTime: { value: 0 },
      uExplode: { value: 0 },
      uLight: { value: 1.0 },
      uPixelRatio: { value: dpr }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this._cosmosStarsUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aSeed;
        uniform float uTime;
        uniform float uExplode;
        uniform float uLight;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          float ang = uTime * 0.018;
          float c = cos(ang);
          float s = sin(ang);
          vec3 p = vec3(position.x * c - position.z * s, position.y, position.x * s + position.z * c);
          float twinkle = 0.42 + 0.58 * pow(0.5 + 0.5 * sin(uTime * (1.8 + aSeed * 4.5) + aSeed * 62.83), 2.0);
          vColor = aColor;
          vAlpha = smoothstep(0.05, 0.85, uExplode) * twinkle * 0.88 * mix(0.28, 1.0, uLight);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float dist = max(6.0, -mv.z);
          gl_PointSize = clamp(aSize * (24.0 / dist) * uPixelRatio, 1.1 * uPixelRatio, 5.5 * uPixelRatio);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          if (vAlpha <= 0.004) discard;
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = exp(-d * d * 18.0) * smoothstep(0.5, 0.02, d);
          float a = clamp(core * vAlpha, 0.0, 0.95);
          gl_FragColor = vec4(vColor, a);
        }
      `
    });

    const pts = new THREE.Points(geom, mat);
    pts.frustumCulled = false;
    pts.visible = false;
    pts.renderOrder = -4;
    return pts;
  }

  /**
   * 炸开态专属 3 层粉紫星云体积云晕精灵（撑起饱满宇宙氛围，常态隐藏零开销）
   */
  _createCosmosNebulaSprites() {
    const group = new THREE.Group();
    const layers = [
      { pos: [0, 5.4, -1.2], scale: [18.5, 11.2], color: '#c458b8', baseOpacity: 0.24 },
      { pos: [-2.4, 6.1, -2.6], scale: [15.0, 9.6], color: '#7a54e8', baseOpacity: 0.20 },
      { pos: [2.6, 4.7, -0.4], scale: [13.8, 8.8], color: '#ff7cc4', baseOpacity: 0.18 }
    ];
    this._cosmosNebulaSprites = [];
    for (const cfg of layers) {
      const mat = new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color(cfg.color),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const sp = new THREE.Sprite(mat);
      sp.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      sp.scale.set(cfg.scale[0], cfg.scale[1], 1);
      sp.renderOrder = -3;
      group.add(sp);
      this._cosmosNebulaSprites.push({ sprite: sp, basePos: cfg.pos, baseOpacity: cfg.baseOpacity });
    }
    group.visible = false;
    return group;
  }

  _createCoreGlowSprites() {
    const group = new THREE.Group();
    const { baseY, height } = CONFIG.tree;
    // 控制同时绘制的大尺寸加色精灵数量上限 <= 6（树心 3 个温暖液态柔粉体量晕，消除暗洞）
    const spots = [
      { y: baseY + height * 0.18, scale: 6.4, color: '#ee74a8', baseOpacity: 0.118 },
      { y: baseY + height * 0.48, scale: 5.1, color: '#f486b4', baseOpacity: 0.104 },
      { y: baseY + height * 0.76, scale: 3.5, color: '#fa9ec6', baseOpacity: 0.082 }
    ];
    this._coreSprites = [];
    for (const spot of spots) {
      const mat = new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color(spot.color),
        transparent: true,
        opacity: spot.baseOpacity,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const sprite = new THREE.Sprite(mat);
      sprite.position.set(0, spot.y, 0);
      sprite.scale.set(spot.scale, spot.scale, 1);
      group.add(sprite);
      this._coreSprites.push({ sprite, baseOpacity: spot.baseOpacity });
    }
    return group;
  }

  /**
   * 生成 9 层优雅下垂连续松枝（底层 36 条 -> 顶层 10 条）：
   * - 每层枝尖明显向下弯曲，下垂量约为层高的 20-25%，并加 ±15% 随机下垂量打破整齐台阶感
   * - 层间凹陷克制在 2-3% 半径，层层紧密垂覆相连，绝无水平黑缝
   */
  _buildBezierBranches() {
    const { height, baseY, layers, branchesBottom, branchesTop } = CONFIG.tree;
    const allBranches = [];

    const minTipH = 0.02;
    const maxTipH = 0.895;
    const stepH = (maxTipH - minTipH) / Math.max(1, layers - 1);
    const stepY = stepH * height;

    for (let i = 0; i < layers; i += 1) {
      const layerFrac = i / Math.max(1, layers - 1);
      const count = Math.round(branchesBottom - (branchesBottom - branchesTop) * layerFrac);
      const petalTipH = minTipH + i * stepH;
      // 枝根深埋入上一层内部（约 1.38 倍层高之上），保证层与层完全垂覆衔接无黑缝
      const totalDrop = stepY * (1.38 - 0.16 * layerFrac);
      const dTheta = (Math.PI * 2) / count;
      const phaseOffset = i * 2.39996;

      for (let b = 0; b < count; b += 1) {
        const theta0 = phaseOffset + b * dTheta + (Math.random() - 0.5) * dTheta * 0.34;
        // 每条枝加 ±15% 随机下垂量，既保留 7–9 道清晰裙摆波浪又打破呆板台阶感
        const droopJitter = 0.85 + Math.random() * 0.30; // ±15%
        // 枝尖外段优雅向下垂弯，形成饱满柔和的裙摆外缘波峰
        const tipCurveDroop = stepY * 0.285 * droopJitter;
        const tipHJitter = (Math.random() - 0.5) * stepH * 0.12;
        const tipH = Math.max(0.01, Math.min(0.94, petalTipH + tipHJitter));

        const tipY = baseY + tipH * height;
        const rootY = Math.min(baseY + height * 0.995, tipY + totalDrop * droopJitter);
        const spanY = Math.max(tipCurveDroop * 1.45, rootY - tipY);

        // 不改树体整体外包络（底宽仍为 0.76H），仅让各层垂枝外缘略舒展扬出、上段柔和内收，做出 7–9 道清晰下垂波浪
        const envTipR = getTreeEnvelopeRadius(tipH) * (1.03 + 0.058 * (1.0 - layerFrac * 0.25) + Math.random() * 0.025);
        const bend = (Math.random() - 0.5) * 0.18;

        const r0 = Math.min(0.24, envTipR * 0.07);
        const p0 = new THREE.Vector3(Math.cos(theta0) * r0, rootY, Math.sin(theta0) * r0);

        // P1：上段柔和内收，勾勒层间自然波谷弧度
        const r1 = envTipR * 0.43;
        const th1 = theta0 + bend * 0.28;
        const p1 = new THREE.Vector3(Math.cos(th1) * r1, rootY - spanY * 0.44, Math.sin(th1) * r1);

        // P2：中后段高于枝尖并外舒，形成丰盈下垂裙弧
        const r2 = envTipR * 0.80;
        const th2 = theta0 + bend * 0.72;
        const p2 = new THREE.Vector3(Math.cos(th2) * r2, tipY + tipCurveDroop * 1.42, Math.sin(th2) * r2);

        // P3：明显向下垂弯的柔软枝尖，自然垂搭到下一层之上
        const th3 = theta0 + bend;
        const p3 = new THREE.Vector3(Math.cos(th3) * envTipR, tipY, Math.sin(th3) * envTipR);

        const approxLen = Math.hypot(envTipR, spanY);
        allBranches.push({
          layerIdx: i,
          p0,
          p1,
          p2,
          p3,
          tipR: envTipR,
          drop: spanY,
          weight: approxLen * (0.52 + 0.48 * (envTipR / CONFIG.tree.baseRadius))
        });
      }
    }

    // 底层内裙填充枝：封实树底空间并让最底缘自然垂散，消除平直切边与空心感
    const underCount = 26;
    for (let u = 0; u < underCount; u += 1) {
      const th0 = (u / underCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.22;
      const radialFrac = 0.28 + (u % 3) * 0.24 + Math.random() * 0.1;
      const tipR = CONFIG.tree.baseRadius * Math.min(0.88, radialFrac);
      const tipY = baseY + (0.012 + Math.random() * 0.045) * height;
      const rootY = tipY + (0.065 + Math.random() * 0.07) * height;
      const spanY = rootY - tipY;
      const bend = (Math.random() - 0.5) * 0.14;

      const p0 = new THREE.Vector3(Math.cos(th0) * 0.14, rootY, Math.sin(th0) * 0.14);
      const p1 = new THREE.Vector3(Math.cos(th0 + bend * 0.3) * tipR * 0.44, rootY - spanY * 0.44, Math.sin(th0 + bend * 0.3) * tipR * 0.44);
      const p2 = new THREE.Vector3(Math.cos(th0 + bend * 0.7) * tipR * 0.8, tipY + spanY * 0.28, Math.sin(th0 + bend * 0.7) * tipR * 0.8);
      const p3 = new THREE.Vector3(Math.cos(th0 + bend) * tipR, tipY, Math.sin(th0 + bend) * tipR);

      allBranches.push({
        layerIdx: 0,
        p0,
        p1,
        p2,
        p3,
        tipR,
        drop: spanY,
        weight: Math.hypot(tipR, spanY) * 0.62
      });
    }

    // 树冠顶部（h = 0.91..0.995）补充 12 条垂弯短冠枝，保证顶冠圆润饱满非细针
    const crownCount = 12;
    for (let c = 0; c < crownCount; c += 1) {
      const th0 = (c / crownCount) * Math.PI * 2 + Math.random() * 0.3;
      const tipH = 0.915 + (c / crownCount) * 0.07;
      const rootH = Math.min(1.0, tipH + 0.07);
      const envR = getTreeEnvelopeRadius(tipH) * (0.94 + Math.random() * 0.1);
      const rootY = baseY + rootH * height;
      const tipY = baseY + tipH * height;
      const drop = rootY - tipY;
      const bend = (Math.random() - 0.5) * 0.14;

      const p0 = new THREE.Vector3(Math.cos(th0) * 0.03, rootY, Math.sin(th0) * 0.03);
      const p1 = new THREE.Vector3(Math.cos(th0 + bend * 0.3) * envR * 0.45, rootY - drop * 0.25, Math.sin(th0 + bend * 0.3) * envR * 0.45);
      const p2 = new THREE.Vector3(Math.cos(th0 + bend * 0.7) * envR * 0.82, tipY + drop * 0.3, Math.sin(th0 + bend * 0.7) * envR * 0.82);
      const p3 = new THREE.Vector3(Math.cos(th0 + bend) * envR, tipY, Math.sin(th0 + bend) * envR);

      allBranches.push({
        layerIdx: layers,
        p0,
        p1,
        p2,
        p3,
        tipR: envR,
        drop,
        weight: Math.hypot(envR, drop) * 0.7
      });
    }

    return allBranches;
  }

  _generateTreeParticles(count) {
    const { height, baseY, baseRadius, starGlintRatio, champagneRatio = 0.075, whiteRatio } = CONFIG.tree;
    const branches = this._buildBezierBranches();

    // 构建前缀权重和，支持二分查找高速按枝条长度采样
    const cumWeights = new Float64Array(branches.length);
    let totalW = 0;
    for (let i = 0; i < branches.length; i += 1) {
      totalW += branches[i].weight;
      cumWeights[i] = totalW;
    }

    const pickBranch = () => {
      const r = Math.random() * totalW;
      let lo = 0;
      let hi = branches.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cumWeights[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return branches[lo];
    };

    const colBasePink = new THREE.Color(CONFIG.palette.treeBasePink); // #ff9fc2
    const colMidPink = new THREE.Color(CONFIG.palette.treeMidPink); // #ffc7dc
    const colTipPink = new THREE.Color(CONFIG.palette.treeTipPink); // #fff0f6
    const colInnerPink = new THREE.Color(CONFIG.palette.treeInnerPink); // #e06397
    const colNebulaRose = new THREE.Color('#c84488');
    const colDeepPink = new THREE.Color('#ff72b4');
    const colChampagne = new THREE.Color(CONFIG.palette.champagneGold); // #ffe9b8
    const colWhite = new THREE.Color('#fff4fb');

    const posTmp = new THREE.Vector3();
    const tanTmp = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);
    const uVec = new THREE.Vector3();
    const vVec = new THREE.Vector3();
    const tmpCol = new THREE.Color();

    const raw = new Array(count);

    for (let i = 0; i < count; i += 1) {
      const roleRoll = Math.random();
      let x = 0;
      let y = 0;
      let z = 0;
      let sizePx = 2.0;
      let alpha = 0.28;
      let isFloating = 0.0;
      let branchT = 0.5;
      let isInner = false;
      let isTipTrail = false;

      if (roleRoll < 0.56) {
        // 56% 沿 9 层垂弯贝塞尔枝条细腻混排采样（细星尘 68% + 中光点 27% + 珠光微粒 5%），
        // 粒子细小且亮度受控，粉色层次（#ff9fc2 -> #ffc7dc -> #fff0f6）清澈分明绝不过曝拉白
        const br = pickBranch();
        const t = Math.min(1.0, Math.pow(Math.random(), 0.76));
        branchT = t;
        evalCubicBezier(br.p0, br.p1, br.p2, br.p3, t, posTmp, tanTmp);

        uVec.crossVectors(tanTmp, upVec);
        if (uVec.lengthSq() < 1e-6) {
          uVec.set(1, 0, 0);
        } else {
          uVec.normalize();
        }
        vVec.crossVectors(uVec, tanTmp).normalize();

        const [gU, gV] = gaussian2D();
        const radiusScale = 0.38 + 0.62 * (br.tipR / baseRadius);
        const sigmaU = (0.075 + 0.25 * Math.pow(t, 0.72)) * radiusScale;
        const sigmaV = (0.122 * (1.0 - 0.28 * t) + 0.05) * (0.62 + 0.38 * radiusScale);

        x = posTmp.x + uVec.x * gU * sigmaU + vVec.x * gV * sigmaV;
        y = posTmp.y + uVec.y * gU * sigmaU + vVec.y * gV * sigmaV;
        z = posTmp.z + uVec.z * gU * sigmaU + vVec.z * gV * sigmaV;

        if (y < baseY - 0.05) {
          y = baseY - 0.05 + Math.random() * 0.2;
        }

        const axisDistSq = gU * gU + gV * gV;
        const centerProximity = Math.exp(-0.26 * axisDistSq);
        const trunkTaper = 0.68 + 0.32 * smooth01(0.02, 0.30, t);
        const tipLift = 1.0 + 0.10 * smooth01(0.75, 1.0, t);

        const sizeTier = Math.random();
        if (sizeTier < 0.68) {
          // 细腻星云尘埃（1.1–1.85px）
          sizePx = 1.1 + Math.random() * 0.75;
          alpha = (0.21 + 0.11 * centerProximity) * trunkTaper * tipLift;
        } else if (sizeTier < 0.95) {
          // 轻盈中粒星砂（1.85–2.45px）
          sizePx = 1.85 + Math.random() * 0.60;
          alpha = (0.25 + 0.13 * centerProximity) * trunkTaper * tipLift;
        } else {
          // 精致珠光微粒（2.45–3.0px）
          sizePx = 2.45 + Math.random() * 0.55;
          alpha = (0.30 + 0.15 * centerProximity) * trunkTaper * tipLift;
        }
      } else if (roleRoll < 0.66) {
        // 10% 枝尖星云顺垂拖尾：沿枝尖切线轻柔微喷 0..0.095 单位，保留干脆优雅的裙摆边缘
        isTipTrail = true;
        const br = pickBranch();
        const t = 0.75 + Math.random() * 0.25;
        branchT = Math.min(1.0, 0.80 + (t - 0.75) * 0.8);
        evalCubicBezier(br.p0, br.p1, br.p2, br.p3, t, posTmp, tanTmp);

        uVec.crossVectors(tanTmp, upVec);
        if (uVec.lengthSq() < 1e-6) {
          uVec.set(1, 0, 0);
        } else {
          uVec.normalize();
        }
        vVec.crossVectors(uVec, tanTmp).normalize();

        const [gU, gV] = gaussian2D();
        const trailFrac = Math.pow(Math.random(), 1.5);
        const trailDist = trailFrac * 0.095;
        const spread = (0.036 + 0.056 * trailFrac) * (0.45 + 0.55 * (br.tipR / baseRadius));

        x = posTmp.x + tanTmp.x * trailDist + uVec.x * gU * spread + vVec.x * gV * spread * 0.85;
        y = posTmp.y + tanTmp.y * trailDist + uVec.y * gU * spread + vVec.y * gV * spread * 0.85;
        z = posTmp.z + tanTmp.z * trailDist + uVec.z * gU * spread + vVec.z * gV * spread * 0.85;

        if (y < baseY - 0.04) {
          y = baseY - 0.04 + Math.random() * 0.15;
        }

        const trailFade = 1.0 - 0.62 * trailFrac;
        sizePx = 1.15 + Math.random() * 1.1 * (1.0 - 0.3 * trailFrac);
        alpha = (0.21 + 0.17 * trailFade) * (0.78 + 0.22 * Math.random());
      } else if (roleRoll < 0.965) {
        // 30.5% 内部液态玫瑰星云厚核（精修 B 提亮 15%+ 消除暗洞，同时贴合 8 道裙摆波谷不把两侧填平）
        isInner = true;
        const h = Math.pow(Math.random(), 1.02) * 0.975;
        const wave = getSkirtWaveFactor(h);
        const envR = getTreeEnvelopeRadius(h) * (0.85 + 0.14 * wave);
        const isRecessBridge = Math.random() < 0.48;
        const rr = isRecessBridge
          ? (0.68 + Math.random() * 0.25) * envR
          : (0.04 + 0.72 * Math.sqrt(Math.random())) * envR;
        const th = Math.random() * Math.PI * 2;
        x = Math.cos(th) * rr;
        z = Math.sin(th) * rr;
        y = Math.max(baseY + 0.01, baseY + h * height + (Math.random() - 0.5) * 0.15);
        branchT = (rr / Math.max(0.1, envR)) * 0.72;
        alpha = isRecessBridge ? 0.172 + Math.random() * 0.075 : 0.142 + Math.random() * 0.070;
        sizePx = 1.35 + Math.random() * 0.92;
      } else {
        // 3.5% 贴合裙摆波浪轮廓的轻盈星尘（严控半径范围，绝不填平波浪也不扩散漂远）
        isFloating = 1.0;
        const h = Math.pow(Math.random(), 0.92) * 0.98;
        const wave = getSkirtWaveFactor(h);
        const envR = getTreeEnvelopeRadius(h) * (0.91 + 0.13 * wave);
        const rr = envR * (0.95 + Math.random() * 0.06);
        const th = Math.random() * Math.PI * 2;
        x = Math.cos(th) * rr;
        z = Math.sin(th) * rr;
        y = baseY + h * height + (Math.random() - 0.5) * 0.14;
        branchT = 0.92;
        alpha = 0.17 + Math.random() * 0.10;
        sizePx = 1.15 + Math.random() * 0.90;
      }

      const hNorm = Math.max(0, Math.min(1, (y - baseY) / height));
      // 底层裙摆枝条较密，轻微平衡 14% 亮度避免底缘白化粘连，保持层层粉色通透感
      const bottomBalance = 0.86 + 0.14 * smooth01(0.0, 0.30, hNorm);
      alpha *= bottomBalance;

      // 精致克制星芒亮点（约 3.5% 总粒子）：小十字 + 中号锐利八芒（最大 <= 8.5px，绝不变大白斑）
      const starChance = isInner
        ? 0.0
        : isTipTrail
          ? starGlintRatio * 1.75
          : starGlintRatio * (0.82 + 0.55 * branchT);
      let starStrength = 0.0;
      if (Math.random() < starChance) {
        const tierRoll = Math.random();
        if (tierRoll < 0.70) {
          // 精致小十字星芒（4.2–5.8px）
          starStrength = 0.35 + Math.random() * 0.17;
          sizePx = 4.2 + Math.random() * 1.6;
          alpha = (0.40 + Math.random() * 0.16) * bottomBalance;
        } else {
          // 璀璨主星芒（6.2–8.5px，精致细长针尖）
          starStrength = 0.62 + Math.random() * 0.30;
          sizePx = 6.2 + Math.random() * 2.3;
          alpha = (0.50 + Math.random() * 0.18) * bottomBalance;
        }
      }

      const isStar = starStrength >= 0.25;
      const isChampagne = !isInner && (isStar ? Math.random() < 0.14 : Math.random() < champagneRatio);
      const isPureWhite = !isInner && !isChampagne && (isStar ? Math.random() < 0.12 : Math.random() < whiteRatio * 0.25);

      if (isPureWhite) {
        tmpCol.copy(colWhite);
      } else if (isChampagne) {
        tmpCol.copy(colChampagne).lerp(colTipPink, Math.random() * 0.35);
      } else if (isInner) {
        tmpCol.copy(colNebulaRose).lerp(colInnerPink, 0.35 + Math.random() * 0.65);
      } else if (isTipTrail) {
        tmpCol.copy(colMidPink).lerp(colTipPink, 0.35 + Math.random() * 0.65);
      } else if (branchT < 0.48) {
        tmpCol.copy(colDeepPink).lerp(colBasePink, 0.35 + (branchT / 0.48) * 0.65);
      } else if (branchT < 0.82) {
        const k = (branchT - 0.48) / 0.34;
        tmpCol.copy(colBasePink).lerp(colMidPink, k);
      } else {
        const k = Math.min(1, (branchT - 0.82) / 0.18);
        tmpCol.copy(colMidPink).lerp(colTipPink, k * 0.9);
      }

      raw[i] = {
        x,
        y,
        z,
        hNorm,
        r: tmpCol.r,
        g: tmpCol.g,
        b: tmpCol.b,
        sizePx,
        alpha,
        star: starStrength,
        floatFlag: isFloating,
        branchT,
        seed: Math.random(),
        twinkle: Math.random(),
        dx: Math.random(),
        dy: Math.random(),
        dz: Math.random()
      };
    }

    // Fisher-Yates 打乱：桌面 100k 与手机 35k 共用同一份随机前缀，保证视觉完全一致只差密度
    for (let i = raw.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = raw[i];
      raw[i] = raw[j];
      raw[j] = tmp;
    }

    const positions = new Float32Array(count * 3);
    const dustSeeds = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const sizesPx = new Float32Array(count);
    const seeds = new Float32Array(count);
    const twinkles = new Float32Array(count);
    const starFlags = new Float32Array(count);
    const heightsNorm = new Float32Array(count);
    const alphas = new Float32Array(count);
    const floats = new Float32Array(count);
    const branchTs = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
      const p = raw[i];
      positions[i * 3] = p.x;
      positions[i * 3 + 1] = p.y;
      positions[i * 3 + 2] = p.z;

      dustSeeds[i * 3] = p.dx;
      dustSeeds[i * 3 + 1] = p.dy;
      dustSeeds[i * 3 + 2] = p.dz;

      colors[i * 3] = p.r;
      colors[i * 3 + 1] = p.g;
      colors[i * 3 + 2] = p.b;

      sizesPx[i] = p.sizePx;
      alphas[i] = p.alpha;
      seeds[i] = p.seed;
      twinkles[i] = p.twinkle;
      starFlags[i] = p.star;
      heightsNorm[i] = p.hNorm;
      floats[i] = p.floatFlag;
      branchTs[i] = p.branchT;
    }

    return {
      branches,
      positions,
      seeds,
      dustSeeds,
      colors,
      sizesPx,
      twinkles,
      starFlags,
      heightsNorm,
      alphas,
      floats,
      branchTs
    };
  }

  /**
   * 精修 B 第 1 项：30%「针叶刀片」实例化粒子层（5:1 细长菱形、屏幕长 8–16px、沿枝条切线 ±25° 偏转）：
   * - 与圆点层共享同一套 this.uniforms，严格同步锁定呼吸、开关灯、风吹、炸开与螺旋收回
   * - 亮点带白热细芯 + 柔和粉色外缘，配合双层辉光营造“液态发光松针”高级质感，严控纯白饱和 <= 3%
   */
  _createNeedleBladesMesh(branches, maxCount) {
    const { height, baseY, baseRadius } = CONFIG.tree;
    const lenMin = CONFIG.tree.needleBladeLengthPx?.[0] ?? 8.0;
    const lenMax = CONFIG.tree.needleBladeLengthPx?.[1] ?? 16.0;

    const cumWeights = new Float64Array(branches.length);
    let totalW = 0;
    for (let i = 0; i < branches.length; i += 1) {
      totalW += branches[i].weight;
      cumWeights[i] = totalW;
    }
    const pickBranch = () => {
      const r = Math.random() * totalW;
      let lo = 0;
      let hi = branches.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cumWeights[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return branches[lo];
    };

    const colInnerPink = new THREE.Color('#e0649e');
    const colBasePink = new THREE.Color(CONFIG.palette.treeBasePink); // #ff9fc2
    const colMidPink = new THREE.Color(CONFIG.palette.treeMidPink); // #ffc7dc
    const colTipPink = new THREE.Color(CONFIG.palette.treeTipPink); // #fff0f6
    const colChampagne = new THREE.Color(CONFIG.palette.champagneGold);

    const posTmp = new THREE.Vector3();
    const tanTmp = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);
    const uVec = new THREE.Vector3();
    const vVec = new THREE.Vector3();
    const dirTmp = new THREE.Vector3();
    const tmpCol = new THREE.Color();

    const raw = new Array(maxCount);
    const maxDeviateRad = (25 * Math.PI) / 180; // 严格 ±25° 切线偏转

    for (let i = 0; i < maxCount; i += 1) {
      const isInnerFill = Math.random() < 0.14;
      let x = 0;
      let y = 0;
      let z = 0;
      let branchT = 0.7;
      let bladeLenPx = lenMin + Math.random() * (lenMax - lenMin);
      let alpha = 0.24;
      let hotCore = 0.35;

      if (!isInnerFill) {
        const br = pickBranch();
        // 偏向枝条中后段与垂尖，清晰呈现向外垂洒的松针刀片层次与 7–9 道裙摆轮廓
        const t = 0.16 + Math.pow(Math.random(), 0.72) * 0.84;
        branchT = t;
        evalCubicBezier(br.p0, br.p1, br.p2, br.p3, t, posTmp, tanTmp);

        uVec.crossVectors(tanTmp, upVec);
        if (uVec.lengthSq() < 1e-6) uVec.set(1, 0, 0);
        else uVec.normalize();
        vVec.crossVectors(uVec, tanTmp).normalize();

        const [gU, gV] = gaussian2D();
        const radiusScale = 0.36 + 0.64 * (br.tipR / baseRadius);
        const sigmaU = (0.055 + 0.19 * Math.pow(t, 0.74)) * radiusScale;
        const sigmaV = (0.092 * (1.0 - 0.26 * t) + 0.04) * (0.6 + 0.4 * radiusScale);

        x = posTmp.x + uVec.x * gU * sigmaU + vVec.x * gV * sigmaV;
        y = posTmp.y + uVec.y * gU * sigmaU + vVec.y * gV * sigmaV;
        z = posTmp.z + uVec.z * gU * sigmaU + vVec.z * gV * sigmaV;
        if (y < baseY - 0.04) y = baseY - 0.04 + Math.random() * 0.16;

        // 沿枝条切线并在垂直平面内随机偏转 ±25°
        const devAngle = (Math.random() * 2 - 1) * maxDeviateRad;
        const rollAngle = Math.random() * Math.PI * 2;
        const sinDev = Math.sin(devAngle);
        const cosDev = Math.cos(devAngle);
        const perpX = uVec.x * Math.cos(rollAngle) + vVec.x * Math.sin(rollAngle);
        const perpY = uVec.y * Math.cos(rollAngle) + vVec.y * Math.sin(rollAngle);
        const perpZ = uVec.z * Math.cos(rollAngle) + vVec.z * Math.sin(rollAngle);
        dirTmp.set(
          tanTmp.x * cosDev + perpX * sinDev,
          tanTmp.y * cosDev + perpY * sinDev,
          tanTmp.z * cosDev + perpZ * sinDev
        ).normalize();

        const isHighlightBlade = Math.random() < (0.14 + 0.14 * smooth01(0.55, 1.0, t));
        if (isHighlightBlade) {
          // 枝尖高光针叶：稍长（11–16px），白热核心 + 粉色外缘，激发窄层液态辉光
          bladeLenPx = (lenMin + 3.0) + Math.random() * Math.max(1.0, lenMax - lenMin - 3.0);
          hotCore = 0.74 + Math.random() * 0.24;
          alpha = 0.26 + Math.random() * 0.13;
        } else {
          // 细密松针本体（8–13.5px）
          bladeLenPx = lenMin + Math.random() * Math.max(1.0, (lenMax - lenMin) * 0.72);
          hotCore = 0.24 + Math.random() * 0.28;
          alpha = 0.16 + Math.random() * 0.10;
        }

        if (Math.random() < 0.035) {
          tmpCol.copy(colChampagne).lerp(colTipPink, 0.45);
        } else if (t < 0.5) {
          tmpCol.copy(colInnerPink).lerp(colBasePink, t / 0.5);
        } else if (t < 0.84) {
          tmpCol.copy(colBasePink).lerp(colMidPink, (t - 0.5) / 0.34);
        } else {
          tmpCol.copy(colMidPink).lerp(colTipPink, Math.min(1, (t - 0.84) / 0.16) * 0.85);
        }
      } else {
        // 14% 内部液态玫瑰针叶填充：顺沿垂枝方向消除暗洞，让整棵树饱满通透
        const h = Math.pow(Math.random(), 1.0) * 0.96;
        const wave = getSkirtWaveFactor(h);
        const envR = getTreeEnvelopeRadius(h) * (0.84 + 0.14 * wave);
        const rr = (0.18 + 0.72 * Math.sqrt(Math.random())) * envR;
        const th = Math.random() * Math.PI * 2;
        x = Math.cos(th) * rr;
        z = Math.sin(th) * rr;
        y = Math.max(baseY + 0.02, baseY + h * height + (Math.random() - 0.5) * 0.16);
        branchT = (rr / Math.max(0.1, envR)) * 0.75;
        const droopY = -0.34 + (Math.random() - 0.5) * 0.28;
        const devTh = th + (Math.random() * 2 - 1) * maxDeviateRad;
        dirTmp.set(Math.cos(devTh), droopY, Math.sin(devTh)).normalize();
        bladeLenPx = lenMin + Math.random() * Math.max(1.0, (lenMax - lenMin) * 0.6);
        hotCore = 0.16 + Math.random() * 0.2;
        alpha = 0.13 + Math.random() * 0.07;
        tmpCol.copy(colInnerPink).lerp(colBasePink, 0.3 + Math.random() * 0.55);
      }

      const hNorm = Math.max(0, Math.min(1, (y - baseY) / height));
      const bottomBalance = 0.86 + 0.14 * smooth01(0.0, 0.30, hNorm);
      alpha *= bottomBalance;

      raw[i] = {
        x,
        y,
        z,
        tx: dirTmp.x,
        ty: dirTmp.y,
        tz: dirTmp.z,
        r: tmpCol.r,
        g: tmpCol.g,
        b: tmpCol.b,
        lenPx: bladeLenPx,
        alpha,
        hotCore,
        hNorm,
        branchT,
        seed: Math.random(),
        twinkle: Math.random(),
        dx: Math.random(),
        dy: Math.random(),
        dz: Math.random()
      };
    }

    // Fisher-Yates 打乱：高/中/低三档共用相同前缀分布
    for (let i = raw.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = raw[i];
      raw[i] = raw[j];
      raw[j] = tmp;
    }

    const centers = new Float32Array(maxCount * 3);
    const tangents = new Float32Array(maxCount * 3);
    const cosmicPos = new Float32Array(maxCount * 3);
    const cosmicDir = new Float32Array(maxCount * 3);
    const cosmicMeta = new Float32Array(maxCount * 3);
    const dustSeeds = new Float32Array(maxCount * 3);
    const colors = new Float32Array(maxCount * 3);
    // 打包进两个 vec4（aBladeStyle / aBladeAnim），将总顶点属性压到 10 个，严格满足全平台 WebGL <=16 上限
    const bladeStyle = new Float32Array(maxCount * 4); // x: lenPx, y: alpha, z: hotCore, w: branchT
    const bladeAnim = new Float32Array(maxCount * 4);  // x: seed, y: twinkle, z: heightNorm, w: 0

    const spreadR = Number(CONFIG.gestures.explode?.spreadRadiusXZ ?? 10.5);
    const spreadH = Number(CONFIG.gestures.explode?.spreadHeightY ?? 7.4);
    const galaxyCenterY = 5.4;
    const tiltCos = Math.cos(0.46);
    const tiltSin = Math.sin(0.46);

    for (let i = 0; i < maxCount; i += 1) {
      const p = raw[i];
      const i3 = i * 3;
      const i4 = i * 4;
      centers[i3] = p.x;
      centers[i3 + 1] = p.y;
      centers[i3 + 2] = p.z;

      tangents[i3] = p.tx;
      tangents[i3 + 1] = p.ty;
      tangents[i3 + 2] = p.tz;

      dustSeeds[i3] = p.dx;
      dustSeeds[i3 + 1] = p.dy;
      dustSeeds[i3 + 2] = p.dz;

      colors[i3] = p.r;
      colors[i3 + 1] = p.g;
      colors[i3 + 2] = p.b;

      bladeStyle[i4] = p.lenPx;
      bladeStyle[i4 + 1] = p.alpha;
      bladeStyle[i4 + 2] = p.hotCore;
      bladeStyle[i4 + 3] = p.branchT;

      bladeAnim[i4] = p.seed;
      bladeAnim[i4 + 1] = p.twinkle;
      bladeAnim[i4 + 2] = p.hNorm;
      bladeAnim[i4 + 3] = 0;

      // 预计算与圆点层完全一致的宇宙旋臂星云坐标，保证炸开/收回一体连贯
      const role = (i * 0.6180339887) % 1;
      let cx = 0;
      let cy = 0;
      let cz = 0;
      let layerId = 0;
      let spinSpeed = 0.085;
      let violetMix = 0.45;
      if (role < 0.50) {
        layerId = 0;
        const arm = i % 3;
        const radFrac = Math.pow(Math.max(0.0001, p.dz), 0.64);
        const rad = 0.5 + radFrac * (spreadR * 0.86);
        const armAng = arm * ((Math.PI * 2) / 3) + radFrac * 4.4 + (p.dx - 0.5) * (0.95 + radFrac * 0.85);
        const flatX = Math.cos(armAng) * rad;
        const flatZ = Math.sin(armAng) * rad;
        const thickY = (p.dy - 0.5) * (1.55 * (1.0 - 0.45 * radFrac) + 0.55);
        cx = flatX;
        cy = thickY * tiltCos - flatZ * tiltSin * 0.68;
        cz = thickY * tiltSin + flatZ * tiltCos;
        spinSpeed = 0.095 - radFrac * 0.03;
        violetMix = 0.22 + radFrac * 0.68;
      } else {
        layerId = role < 0.82 ? 1 : 2;
        const theta = p.dx * Math.PI * 2 + p.seed * 12.566;
        const cosPhi = Math.max(-1, Math.min(1, p.dy * 2 - 1));
        const sinPhi = Math.sqrt(Math.max(0, 1 - cosPhi * cosPhi));
        const rad = 2.6 + Math.pow(Math.max(0.0001, p.dz), 0.56) * (spreadR * 1.04);
        cx = sinPhi * Math.cos(theta) * rad;
        cy = cosPhi * (spreadH * 0.72);
        cz = sinPhi * Math.sin(theta) * rad * 0.82 - 0.6;
        spinSpeed = layerId === 1 ? -0.055 : 0.042;
        violetMix = 0.40 + 0.52 * p.dy;
      }
      const invL = 1 / Math.max(0.0001, Math.hypot(cx, cy, cz));
      cosmicDir[i3] = cx * invL;
      cosmicDir[i3 + 1] = cy * invL;
      cosmicDir[i3 + 2] = cz * invL;
      cosmicPos[i3] = cx;
      cosmicPos[i3 + 1] = galaxyCenterY + cy;
      cosmicPos[i3 + 2] = 0.25 + cz;
      cosmicMeta[i3] = layerId;
      cosmicMeta[i3 + 1] = spinSpeed;
      cosmicMeta[i3 + 2] = violetMix;
    }

    const geom = new THREE.InstancedBufferGeometry();
    const quadVerts = new Float32Array([
      -0.5, -0.5, 0,
       0.5, -0.5, 0,
       0.5,  0.5, 0,
      -0.5,  0.5, 0
    ]);
    geom.setAttribute('position', new THREE.BufferAttribute(quadVerts, 3));
    geom.setIndex([0, 1, 2, 0, 2, 3]);
    geom.setAttribute('aCenter', new THREE.InstancedBufferAttribute(centers, 3));
    geom.setAttribute('aTangent', new THREE.InstancedBufferAttribute(tangents, 3));
    geom.setAttribute('aCosmicPos', new THREE.InstancedBufferAttribute(cosmicPos, 3));
    geom.setAttribute('aCosmicDir', new THREE.InstancedBufferAttribute(cosmicDir, 3));
    geom.setAttribute('aCosmicMeta', new THREE.InstancedBufferAttribute(cosmicMeta, 3));
    geom.setAttribute('aDustSeed', new THREE.InstancedBufferAttribute(dustSeeds, 3));
    geom.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors, 3));
    geom.setAttribute('aBladeStyle', new THREE.InstancedBufferAttribute(bladeStyle, 4));
    geom.setAttribute('aBladeAnim', new THREE.InstancedBufferAttribute(bladeAnim, 4));
    geom.instanceCount = maxCount;

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aCenter;
        attribute vec3 aTangent;
        attribute vec3 aCosmicPos;
        attribute vec3 aCosmicDir;
        attribute vec3 aCosmicMeta;
        attribute vec3 aDustSeed;
        attribute vec3 aColor;
        attribute vec4 aBladeStyle; // x: lenPx, y: alpha, z: hotCore, w: branchT
        attribute vec4 aBladeAnim;  // x: seed, y: twinkle, z: heightNorm

        uniform float uTime;
        uniform float uIdleTime;
        uniform float uForm;
        uniform float uDiscExpand;
        uniform float uLight;
        uniform float uLightBoost;
        uniform float uTierReveal;
        uniform float uLightWavePos;
        uniform float uLightWaveAmp;
        uniform float uSnowSparkle;
        uniform float uBlowTrail;
        uniform float uWind;
        uniform vec3 uBloomOrigin;
        uniform float uBloomProgress;
        uniform float uPrayerGather;
        uniform float uExplode;
        uniform float uExplodeVel;
        uniform float uExplodeDir;
        uniform float uChargeProgress;
        uniform vec3 uChargeCenter;
        uniform vec3 uFingerPos;
        uniform vec3 uFingerPush;
        uniform float uFingerRadius;
        uniform float uIdleMaxDisp;
        uniform float uDensityScale;
        uniform vec2 uViewport;

        varying vec2 vBladeUv;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vHotCore;

        void main() {
          float aBladeLenPx = aBladeStyle.x;
          float aAlpha = aBladeStyle.y;
          float aHotCore = aBladeStyle.z;
          float aBranchT = aBladeStyle.w;
          float aSeed = aBladeAnim.x;
          float aTwinkle = aBladeAnim.y;
          float aHeightNorm = aBladeAnim.z;

          vBladeUv = position.xy * 2.0; // [-1, 1] 沿长轴与短轴
          vHotCore = aHotCore;

          const float OMEGA = 0.0523598776; // 2*PI / 120.0s，严格整周期零累积
          vec3 treePos = aCenter;
          vec3 bladeDir = aTangent;

          if (uExplode < 0.995) {
            float p1 = uIdleTime * (OMEGA * 16.0) + aSeed * 6.2831853 + aCenter.y * 0.55;
            float p2 = uIdleTime * (OMEGA * 13.0) + aSeed * 12.56637 + aCenter.x * 0.65;
            float p3 = uIdleTime * (OMEGA * 19.0) + aSeed * 9.424778 + aCenter.z * 0.65;

            vec3 rawBreath = vec3(
              sin(p1) * 0.72 + cos(p3) * 0.28,
              sin(p2) * 0.62,
              cos(p1) * 0.72 + sin(p2) * 0.28
            ) * (uIdleMaxDisp * (0.42 + 0.58 * aBranchT));
            float breathLen = length(rawBreath);
            vec3 clampedBreath = breathLen > uIdleMaxDisp ? rawBreath * (uIdleMaxDisp / breathLen) : rawBreath;

            float windShift = clamp(uWind, -2.0, 2.0) * (0.28 * aHeightNorm + abs(uBlowTrail) * 0.42 * aBranchT);
            float blowTipPull = uBlowTrail * smoothstep(0.55, 1.0, aBranchT) * (0.45 + 0.55 * aSeed);
            vec3 windOffset = vec3(windShift + blowTipPull, abs(blowTipPull) * 0.14 * sin(uTime * 7.0 + aSeed * 18.0), 0.0);
            treePos = aCenter + clampedBreath + windOffset;
          }

          if (uPrayerGather > 0.001) {
            float gAmt = clamp(uPrayerGather, 0.0, 1.0);
            float radXZ = length(treePos.xz);
            float ang = atan(treePos.z, treePos.x);
            float twist = gAmt * (2.6 + (1.0 - aHeightNorm) * 1.4);
            float shrunkR = mix(radXZ, max(0.05, radXZ * 0.14), gAmt);
            treePos.x = cos(ang + twist) * shrunkR;
            treePos.z = sin(ang + twist) * shrunkR;
            treePos.y += gAmt * sin(aHeightNorm * 3.14159265) * 0.42;
          }

          float bloomGlow = 0.0;
          if (uBloomProgress > 0.001 && uBloomProgress < 0.999) {
            vec3 fromOrigin = treePos - uBloomOrigin;
            float distO = length(fromOrigin);
            float waveRadius = uBloomProgress * 12.5;
            float shell = exp(-pow((distO - waveRadius) / 1.45, 2.0));
            float env = sin(uBloomProgress * 3.14159265);
            bloomGlow = shell * env;
            vec3 pushDir = distO > 0.01 ? (fromOrigin / distO) : vec3(0.0, 1.0, 0.0);
            treePos += pushDir * (bloomGlow * 0.24);
          }

          float chargeGlow = 0.0;
          if (uChargeProgress > 0.005) {
            float cp = clamp(uChargeProgress, 0.0, 1.0);
            vec3 toCharge = treePos - uChargeCenter;
            float dC = length(toCharge);
            float falloff = exp(-(dC * dC) / 26.0);
            float ripple = 0.55 + 0.45 * sin(dC * 2.2 - uTime * 9.5 + aSeed * 6.28318);
            chargeGlow = cp * (0.28 + 0.72 * falloff) * ripple;
            vec3 radialDir = dC > 0.05 ? (toCharge / dC) : vec3(0.0, 1.0, 0.0);
            treePos += radialDir * (cp * 0.16 * falloff * sin(uTime * 11.0 + aSeed * 12.0));
          }

          float explodeGlow = 0.0;
          float nebulaVioletMix = 0.0;
          if (uExplode > 0.0005) {
            float ex = clamp(uExplode, 0.0, 1.0);
            vec3 rel = aCosmicPos - vec3(0.0, 5.4, 0.25);
            float rotAng = uTime * aCosmicMeta.y;
            float rc = cos(rotAng);
            float rs = sin(rotAng);
            vec3 rotatedRel = vec3(rel.x * rc - rel.z * rs, rel.y, rel.x * rs + rel.z * rc);

            vec3 cosmosPos = vec3(0.0, 5.4, 0.25) + rotatedRel + vec3(
              sin(uIdleTime * (OMEGA * 6.0) + aSeed * 31.4) * 0.42,
              cos(uIdleTime * (OMEGA * 5.0) + aDustSeed.x * 24.0) * 0.34,
              sin(uIdleTime * (OMEGA * 4.0) + aDustSeed.y * 19.0) * 0.42
            ) * ex;

            float pushLen = length(uFingerPush);
            if (pushLen > 0.002) {
              vec3 toPt = cosmosPos - uFingerPos;
              float distF = length(toPt.xy);
              float pushFalloff = exp(-(distF * distF) / max(1.0, uFingerRadius * uFingerRadius));
              float zParallax = 0.72 + 0.28 * aCosmicMeta.x;
              vec3 radialPart = distF > 0.05 ? normalize(vec3(toPt.xy, 0.0)) * (pushLen * 0.42) : vec3(0.0);
              cosmosPos += (uFingerPush * 1.15 + radialPart) * (pushFalloff * ex * zParallax);
            }

            if (uExplodeDir < 0.0) {
              float rCos = length(cosmosPos.xz);
              float thCos = atan(cosmosPos.z, cosmosPos.x);
              float rTree = length(treePos.xz);
              float thTree = atan(treePos.z, treePos.x);
              float curY = mix(treePos.y, cosmosPos.y, ex);
              float dTh = mod(thCos - thTree + 3.14159265, 6.2831853) - 3.14159265;
              float sinEx = sin(ex * 3.14159265);
              float spiralTwist = (2.35 + (1.0 - aHeightNorm) * 1.15) * sinEx;
              float curTh = thTree + dTh * ex + spiralTwist;

              float hCur = clamp((curY - ${CONFIG.tree.baseY.toFixed(2)}) / ${CONFIG.tree.height.toFixed(2)}, 0.0, 1.0);
              float coneR = ${CONFIG.tree.baseRadius.toFixed(2)} * pow(max(0.058, 1.0 - hCur * 0.942), 0.8);
              float dyNorm = clamp((curY - 5.4) / 6.0, -0.96, 0.96);
              float ellipR = 10.6 * sqrt(max(0.05, 1.0 - dyNorm * dyNorm));
              float maxEnvR = mix(coneR * 1.14, ellipR, smoothstep(0.0, 0.92, ex));

              float rawR = mix(rTree, rCos, pow(ex, 0.84));
              float softBase = maxEnvR * 0.68;
              float excess = max(0.0, rawR - softBase);
              float softR = softBase + (maxEnvR * 0.36) * (excess / (excess + maxEnvR * 0.42));
              float curR = mix(rawR, min(rawR, softR), sinEx);
              treePos = vec3(cos(curTh) * curR, curY, sin(curTh) * curR);
              // 收回途中刀片朝向切线方向随螺旋旋转
              bladeDir = normalize(mix(aTangent, vec3(-sin(curTh), 0.25, cos(curTh)), sinEx * 0.8));
            } else {
              vec3 mixed = mix(treePos, cosmosPos, ex);
              if (uExplodeVel > 0.001) {
                float sinEx = sin(ex * 3.14159265);
                float swirl = uExplodeVel * 1.65 * sinEx;
                float ca = cos(swirl);
                float sa = sin(swirl);
                vec2 rotXZ = vec2(mixed.x * ca - mixed.z * sa, mixed.x * sa + mixed.z * ca);
                mixed.x = rotXZ.x;
                mixed.z = rotXZ.y;
                mixed += aCosmicDir * (uExplodeVel * 1.35 * sinEx);
              }
              treePos = mixed;
              bladeDir = normalize(mix(aTangent, aCosmicDir, ex * 0.72));
            }
            explodeGlow = uExplodeVel * 0.72 + ex * 0.76;
            nebulaVioletMix = ex * aCosmicMeta.z;
          }

          vec3 finalPos = treePos;
          float revealAlpha = 1.0;

          if (uForm < 0.999) {
            float g = clamp((uForm - 0.20) / 0.80, 0.0, 1.0);
            float treeAngle = atan(treePos.z, treePos.x);
            float azOrganic = sin(treeAngle * 5.0 + aHeightNorm * 8.0) * 0.028 + cos(treeAngle * 3.0 - aHeightNorm * 5.0) * 0.018;
            float emergeStart = clamp(0.18 + aHeightNorm * 0.52 + aBranchT * 0.11 + azOrganic + aSeed * 0.045, 0.10, 0.80);
            float emergeRaw = clamp((g - emergeStart) / 0.20, 0.0, 1.0);
            float emergeEase = emergeRaw < 0.5
              ? 4.0 * emergeRaw * emergeRaw * emergeRaw
              : 1.0 - pow(max(0.0001, -2.0 * emergeRaw + 2.0), 3.0) * 0.5;
            revealAlpha = smoothstep(0.08, 0.95, emergeEase);
          }

          vec3 col = aColor;
          if (nebulaVioletMix > 0.005) {
            vec3 nebulaPink = vec3(1.0, 0.56, 0.84);
            vec3 nebulaViolet = vec3(0.72, 0.48, 1.0);
            col = mix(col, mix(nebulaPink, nebulaViolet, clamp(nebulaVioletMix, 0.0, 1.0)), clamp(uExplode * 0.55, 0.0, 0.55));
          }

          float twinkleFreq = OMEGA * (24.0 + floor(aTwinkle * 48.0));
          float twinkle = 0.84 + 0.22 * sin(uIdleTime * twinkleFreq + aSeed * 62.83185);
          float waveCoord = fract(aHeightNorm * 1.35 + uIdleTime * (30.0 / 120.0) + aSeed * 0.06);
          float waveDist = (waveCoord - 0.5) * 3.5;
          float downWave = 0.94 + 0.22 * exp(-(waveDist * waveDist));

          float tieredH = mix(aHeightNorm, (floor(aHeightNorm * 9.0) + 0.5) / 9.0, 0.52);
          float sweepEdge = uTierReveal * 1.16 - 0.08;
          float tierLit = smoothstep(tieredH - 0.06, tieredH + 0.06, sweepEdge);
          float offFloor = aHotCore > 0.65 ? 0.34 : 0.18;
          float layerLightFactor = mix(offFloor, 1.0, tierLit);
          float waveDistH = (aHeightNorm - uLightWavePos) / 0.105;
          float ignitionWave = uLightWaveAmp * exp(-(waveDistH * waveDistH));

          float snowFrost = uSnowSparkle * smoothstep(0.60, 1.0, aBranchT) * pow(max(0.0, sin(uTime * 5.8 + aSeed * 51.0)), 4.0);
          float blowTipGlow = abs(uBlowTrail) * smoothstep(0.62, 1.0, aBranchT) * 0.48;

          col = mix(col, vec3(1.0, 0.91, 0.80), clamp((ignitionWave + bloomGlow * 0.8 + chargeGlow * 0.5 + blowTipGlow * 0.55) * 0.52, 0.0, 0.60));
          col = mix(col, vec3(1.0, 0.96, 0.99), clamp(snowFrost * 0.90, 0.0, 0.90));
          vColor = col;

          float lightScale = mix(offFloor, 1.0, uLight);
          float breath5s = 1.0 + 0.08 * sin(uIdleTime * 1.25663706);
          float prayerGlow = uPrayerGather * 0.32;
          vAlpha =
            aAlpha *
            revealAlpha *
            twinkle *
            downWave *
            lightScale *
            breath5s *
            (layerLightFactor * uLightBoost + ignitionWave * 1.15 + bloomGlow * 0.85 + chargeGlow * 0.45 + prayerGlow + explodeGlow * 0.68 + snowFrost * 1.05 + blowTipGlow) *
            uDensityScale;

          if (vAlpha < 0.004) {
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          vec4 mvCenter = modelViewMatrix * vec4(finalPos, 1.0);
          if (mvCenter.z >= -0.3) {
            vAlpha = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }
          vec4 clip0 = projectionMatrix * mvCenter;
          vec4 mvTip = modelViewMatrix * vec4(finalPos + bladeDir * 0.16, 1.0);
          vec4 clip1 = projectionMatrix * mvTip;

          vec2 scr0 = (clip0.xy / max(0.001, clip0.w)) * 0.5 * uViewport;
          vec2 scr1 = (clip1.xy / max(0.001, clip1.w)) * 0.5 * uViewport;
          vec2 diff = scr1 - scr0;
          float projLen = length(diff);
          vec2 dir2D;
          if (projLen > 0.001) {
            dir2D = diff / projLen;
          } else {
            float fa = aSeed * 6.2831853;
            dir2D = vec2(cos(fa), sin(fa));
          }
          vec2 perp2D = vec2(-dir2D.y, dir2D.x);

          // 严格锁定针叶屏幕长度 8–16px、长宽比 5:1，旋转或待机绝不累积变大
          float dist = max(2.5, -mvCenter.z);
          float persp = clamp(20.1 / dist, 0.85, 1.12);
          float refProj = max(1.0, (0.16 * uViewport.y * 0.72) / dist);
          float viewFactor = clamp(projLen / refProj, 0.60, 1.0);
          float lenPx = clamp(aBladeLenPx * persp * viewFactor, 6.8, 16.0);
          float widPx = lenPx * 0.20;

          vec2 pxOffset = dir2D * (position.x * lenPx) + perp2D * (position.y * widPx);
          vec2 ndcOffset = (pxOffset / max(vec2(1.0), uViewport)) * 2.0;
          gl_Position = clip0 + vec4(ndcOffset * clip0.w, 0.0, 0.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uLinearToSrgb;
        uniform float uLightBoost;
        uniform float uLightWaveAmp;
        uniform vec3 uHueTint;
        uniform float uHueMix;

        varying vec2 vBladeUv;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vHotCore;

        void main() {
          float ax = abs(vBladeUv.x);
          float ay = abs(vBladeUv.y);
          // 5:1 细长菱形刀片轮廓：两头平滑收尖
          float halfW = max(0.001, 1.0 - ax);
          float across = ay / halfW;
          if (ax >= 1.0 || across >= 1.0) discard;

          float edgeFeather = smoothstep(1.0, 0.18, across) * smoothstep(1.0, 0.08, ax);
          float pinkBody = exp(-across * across * 2.1) * (1.0 - ax * 0.68) * edgeFeather;
          float hotCore = exp(-across * across * 11.5) * exp(-ax * ax * 3.8);

          // 亮点带白热细芯 + 柔和粉色外缘，激发窄辉光但严格不拉白成块
          vec3 col = mix(vColor, vec3(1.0, 0.94, 0.98), clamp(hotCore * vHotCore, 0.0, 0.86));
          float shape = pinkBody * 0.82 + hotCore * (0.44 + 0.48 * vHotCore);

          float dynamicCapLift = max(0.0, uLightBoost - 1.0) * 0.32 + uLightWaveAmp * 0.28;
          float maxCap = mix(0.42, 0.62, vHotCore);
          float alpha = min(shape * vAlpha, maxCap + dynamicCapLift);

          if (uHueMix > 0.001) {
            float lum = dot(col, vec3(0.299, 0.587, 0.114));
            vec3 tinted = uHueTint * (0.48 + lum * 0.94);
            col = mix(col, tinted, clamp(uHueMix, 0.0, 0.86));
          }
          if (uLinearToSrgb > 0.5) {
            col = pow(max(vec3(0.0), col), vec3(1.0 / 2.2));
            alpha = min(pow(max(0.0001, alpha), 0.62) * 0.88, 0.60);
          }
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    return mesh;
  }

  /**
   * 螺旋光带（宇宙彗尾强化版）：
   * - 桌面 22k / 均衡 13.5k / 手机 8k，粉色 #ff6fa8 -> #ffc2dc 配香槟金/珠白领火星芒
   * - 50% 粒子组成 8 段式高速流动星云彗尾（领头十字星芒 + 羽化长尾喷流），50% 构成连续柔和发光丝带主体
   * - 位置严格锚定在树表面外侧 5.5% 半径螺旋线上，绝不随时间径向漂移
   */
  _createSpiralRibbon(dpr) {
    const maxCount = CONFIG.quality.tiers.high.ribbonParticles;
    const uArr = new Float32Array(maxCount);
    const crossArr = new Float32Array(maxCount * 2);
    const sizeArr = new Float32Array(maxCount);
    const starArr = new Float32Array(maxCount);
    const seedArr = new Float32Array(maxCount * 3); // x: phase, y: speedMul, z: trailOffset
    const colorArr = new Float32Array(maxCount * 3);

    const colDeepPink = new THREE.Color('#ff559a');
    const colHotPink = new THREE.Color('#ff72ae');
    const colSoftPink = new THREE.Color('#ffcbe2');
    const colPearl = new THREE.Color('#fff2f8');
    const colChampagne = new THREE.Color(CONFIG.palette.champagneGold);

    const streamLen = 8;
    for (let i = 0; i < maxCount; i += 1) {
      // 50% 粒子组成 8 节点流星辉光拖尾（领头星芒 + 7 节渐隐粉星尘尾迹），50% 构成丝绒主光带
      const isStream = i % 16 < streamLen;
      if (isStream) {
        const groupIdx = Math.floor(i / 16);
        const tailSlot = i % streamLen; // 0 = 领头星芒，1..7 = 顺轨星尘彗尾
        uArr[i] = (groupIdx * 0.6180339887) % 1;
        const [g1, g2] = gaussian2D();
        const tailFrac = tailSlot / (streamLen - 1);
        const spread = 0.12 + tailFrac * 0.52;
        crossArr[i * 2] = g1 * spread;
        crossArr[i * 2 + 1] = g2 * spread * 0.68;

        let c;
        if (tailSlot === 0) {
          c = groupIdx % 3 === 0 ? colChampagne.clone().lerp(colPearl, 0.5) : colPearl.clone().lerp(colSoftPink, 0.35);
          sizeArr[i] = 5.4 + Math.random() * 2.6;
          starArr[i] = 0.78 + Math.random() * 0.2;
        } else if (tailSlot <= 2) {
          c = colHotPink.clone().lerp(colSoftPink, 0.62 - tailSlot * 0.12);
          sizeArr[i] = 3.0 + (3 - tailSlot) * 0.7 + Math.random() * 0.8;
          starArr[i] = tailSlot === 1 && groupIdx % 2 === 0 ? 0.42 : 0.0;
        } else {
          c = colDeepPink.clone().lerp(colHotPink, 0.65 - tailFrac * 0.35);
          sizeArr[i] = 1.6 + (1.0 - tailFrac) * 1.9 + Math.random() * 0.7;
          starArr[i] = 0.0;
        }

        colorArr[i * 3] = c.r;
        colorArr[i * 3 + 1] = c.g;
        colorArr[i * 3 + 2] = c.b;

        seedArr[i * 3] = Math.random();
        // 统一谐波倍速 1.0，使彗尾严格跟随领头星芒且 280s 周期精确闭合无跳变
        seedArr[i * 3 + 1] = 1.0;
        seedArr[i * 3 + 2] = tailSlot * 0.0085;
      } else {
        uArr[i] = Math.random();
        const [g1, g2] = gaussian2D();
        crossArr[i * 2] = g1 * 0.50;
        crossArr[i * 2 + 1] = g2 * 0.36;

        const edgeDist = Math.min(1, Math.hypot(g1, g2) / 2.2);
        const c = colHotPink
          .clone()
          .lerp(colSoftPink, (1.0 - edgeDist) * 0.56)
          .lerp(colDeepPink, edgeDist * 0.45);
        colorArr[i * 3] = c.r;
        colorArr[i * 3 + 1] = c.g;
        colorArr[i * 3 + 2] = c.b;

        const isBandSpark = Math.random() < 0.045;
        sizeArr[i] = isBandSpark ? 4.4 + Math.random() * 2.2 : 1.7 + Math.random() * 2.2;
        starArr[i] = isBandSpark ? 0.45 + Math.random() * 0.25 : 0.0;
        seedArr[i * 3] = Math.random();
        seedArr[i * 3 + 1] = 1.0;
        seedArr[i * 3 + 2] = 0.0;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxCount * 3), 3));
    geom.setAttribute('aU', new THREE.BufferAttribute(uArr, 1));
    geom.setAttribute('aCross', new THREE.BufferAttribute(crossArr, 2));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizeArr, 1));
    geom.setAttribute('aStar', new THREE.BufferAttribute(starArr, 1));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seedArr, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colorArr, 3));

    const { baseY, height, baseRadius, ribbon } = CONFIG.tree;
    this.ribbonUniforms = {
      uTime: { value: 0 },
      uRibbonPhase: { value: 0 },
      uReveal: { value: 1 },
      uLight: { value: 1 },
      uLightBoost: { value: 1.0 },
      uTierReveal: { value: 1.0 },
      uLightWavePos: { value: -1.0 },
      uLightWaveAmp: { value: 0.0 },
      uSnowSparkle: { value: 0.0 },
      uHueTint: { value: new THREE.Color('#ffffff') },
      uHueMix: { value: 0.0 },
      uHeartBurst: { value: 0.0 },
      uExplode: { value: 0.0 },
      uExplodeDir: { value: 1.0 },
      uDensityScale: { value: 1 },
      uStarHaloBoost: { value: 1.0 },
      uLinearToSrgb: { value: 0.0 },
      uPixelRatio: { value: dpr },
      uBaseY: { value: baseY },
      uHeight: { value: height },
      uBaseRadius: { value: baseRadius },
      uTurns: { value: ribbon.turns },
      uStartH: { value: ribbon.startH },
      uEndH: { value: ribbon.endH },
      uRadiusOffset: { value: ribbon.radiusOffset ?? 1.055 },
      uWidthBottom: { value: ribbon.widthBottom ?? 0.31 },
      uWidthTop: { value: ribbon.widthTop ?? 0.11 },
      uFlowSpeed: { value: ribbon.flowSpeed },
      uBrightness: { value: ribbon.brightness }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.ribbonUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aU;
        attribute vec2 aCross;
        attribute float aSize;
        attribute float aStar;
        attribute vec3 aSeed;
        attribute vec3 aColor;

        uniform float uTime;
        uniform float uRibbonPhase;
        uniform float uReveal;
        uniform float uLight;
        uniform float uLightBoost;
        uniform float uTierReveal;
        uniform float uLightWavePos;
        uniform float uLightWaveAmp;
        uniform float uSnowSparkle;
        uniform float uExplode;
        uniform float uExplodeDir;
        uniform float uDensityScale;
        uniform float uPixelRatio;
        uniform float uBaseY;
        uniform float uHeight;
        uniform float uBaseRadius;
        uniform float uTurns;
        uniform float uStartH;
        uniform float uEndH;
        uniform float uRadiusOffset;
        uniform float uWidthBottom;
        uniform float uWidthTop;
        uniform float uFlowSpeed;
        uniform float uBrightness;

        varying vec3 vColor;
        varying float vAlpha;
        varying float vStar;

        float envelopeR(float h) {
          float eff = max(0.058, 1.0 - h * 0.942);
          return uBaseRadius * pow(eff, 0.8);
        }

        void main() {
          vColor = aColor;
          vStar = aStar;

          // 粒子沿固定螺旋轨道顺流运行（使用累积相位 uRibbonPhase，哼唱改变流速时绝不跳变）
          float flow = (uRibbonPhase * uFlowSpeed / max(1.0, uTurns)) * aSeed.y;
          float u = fract(aU + flow - aSeed.z);
          float h = mix(uStartH, uEndH, u);
          float theta = -u * uTurns * 6.2831853 + 2.85;
          float baseR = envelopeR(h) * uRadiusOffset;

          float w = mix(uWidthBottom, uWidthTop, u);
          float y = uBaseY + h * uHeight + aCross.x * w;
          float r = max(0.06, baseR + aCross.y * w * 0.42);

          vec3 localPos = vec3(cos(theta) * r, y, sin(theta) * r);
          float ribbonExplodeFade = 1.0;
          if (uExplode > 0.0005) {
            float ex = clamp(uExplode, 0.0, 1.0);
            // 沿锥形包络随高度自然收窄，杜绝等半径圆柱在收回途中产生竖直长方形直边
            float coneScale = mix(0.24, 1.0, pow(max(0.04, 1.0 - h * 0.90), 0.78));
            float sinEx = sin(ex * 3.14159265);
            float eAng = theta + aSeed.x * 6.2831853 + uTime * 0.14 + (uExplodeDir < 0.0 ? sinEx * 2.5 : 0.0);
            float eRad = r + ex * (2.2 + aSeed.x * 4.4) * coneScale;
            localPos = vec3(
              cos(eAng) * eRad,
              y + (aSeed.y - 0.5) * ex * 2.8 * coneScale + sin(uTime * 0.4 + aSeed.x * 16.0) * 0.35 * ex,
              sin(eAng) * eRad
            );
            ribbonExplodeFade = smoothstep(0.92, 0.20, ex);
          }
          vec4 mvPosition = modelViewMatrix * vec4(localPos, 1.0);
          vec4 mvCenter = modelViewMatrix * vec4(0.0, y, 0.0, 1.0);

          float frontness = (mvPosition.z - mvCenter.z) / max(0.18, baseR);
          float depthMask = mix(0.12, 1.0, smoothstep(-0.26, 0.24, frontness));
          float centerFill = 1.0 + 0.56 * smoothstep(0.14, 0.92, frontness);
          float edgeSoft = 1.0 - 0.30 * exp(-frontness * frontness * 10.0);

          float endFade = smoothstep(0.0, 0.035, u) * smoothstep(1.0, 0.955, u);
          float revealMask = smoothstep(u - 0.06, u + 0.015, uReveal * 1.08);
          // 螺旋光带自底向上「书写」时的柔亮笔尖高光（仅在 uReveal 推进途中生效，主场景 uReveal=1.0 时严格为 0）
          float writeActive = smoothstep(0.005, 0.04, uReveal) * smoothstep(0.995, 0.90, uReveal);
          float writeDist = (u - uReveal) / 0.048;
          float writeTip = writeActive * exp(-(writeDist * writeDist));
          float crossFade = exp(-dot(aCross, aCross) * 0.92);
          float trailFade = exp(-aSeed.z * 28.0);
          float shimmer = 0.84 + 0.24 * sin(uTime * 2.69279 + aSeed.x * 42.0 + u * 24.0);
          float densityNorm = mix(0.58, 1.0, clamp(baseR / uBaseRadius, 0.0, 1.0));
          float headBoost = aStar >= 0.25 ? 1.28 : 1.0;

          float rTieredH = mix(h, (floor(h * 9.0) + 0.5) / 9.0, 0.52);
          float rSweepEdge = uTierReveal * 1.16 - 0.08;
          float rTierLit = smoothstep(rTieredH - 0.06, rTieredH + 0.06, rSweepEdge);
          float rLayerLight = mix(0.18, 1.0, rTierLit);
          float rWaveDist = (h - uLightWavePos) / 0.11;
          float rWave = uLightWaveAmp * exp(-(rWaveDist * rWaveDist));
          float rSnowGlint = uSnowSparkle * pow(max(0.0, sin(uTime * 6.2 + aSeed.x * 46.0 + u * 30.0)), 4.0);

          // 常驻呼吸（±8%，5 秒周期）+ 螺旋光带每 6 秒一束香槟粉亮光自底流向顶端
          float rBreath5s = 1.0 + 0.08 * sin(uTime * 1.25663706);
          float pulseCycle = mod(uTime, 6.0);
          float pulseProgress = clamp(pulseCycle / 2.25, 0.0, 1.0);
          float pulseDist = (u - pulseProgress) / 0.078;
          float pulseEnv = step(pulseCycle, 2.30) * smoothstep(0.0, 0.12, pulseProgress) * smoothstep(1.0, 0.86, pulseProgress);
          float ribbonBeam = pulseEnv * exp(-(pulseDist * pulseDist));

          vec3 baseCol = mix(aColor, vec3(1.0, 0.94, 0.84), clamp(ribbonBeam * 0.78 + writeTip * 0.65, 0.0, 0.85));
          vColor = mix(baseCol, vec3(1.0, 0.95, 0.99), clamp(rSnowGlint * 0.90, 0.0, 0.90));

          vAlpha =
            endFade *
            revealMask *
            crossFade *
            max(0.20, trailFade) *
            shimmer *
            depthMask *
            centerFill *
            edgeSoft *
            densityNorm *
            headBoost *
            0.28 *
            uBrightness *
            (0.2 + 0.8 * uLight) *
            rBreath5s *
            (rLayerLight * uLightBoost + rWave * 1.15 + rSnowGlint * 1.25 + ribbonBeam * 1.65 + writeTip * 1.45) *
            ribbonExplodeFade *
            uDensityScale;

          float dist = max(2.2, -mvPosition.z);
          float isStar = step(0.25, aStar);
          float perspR = clamp(20.1 / dist, 0.85, 1.12);
          float maxPx = mix(3.6, 7.2, isStar) * uPixelRatio;
          gl_PointSize = clamp(aSize * perspR * uPixelRatio * (1.0 + ribbonBeam * 0.34), 1.2 * uPixelRatio, maxPx * 1.18);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uStarHaloBoost;
        uniform float uLinearToSrgb;
        uniform float uLightBoost;
        uniform float uLightWaveAmp;
        uniform vec3 uHueTint;
        uniform float uHueMix;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vStar;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;

          float shape = (exp(-d * d * 9.0) * 0.90 + exp(-d * d * 4.5) * 0.10) * smoothstep(0.5, 0.02, d);
          vec3 col = vColor;
          float cap = 0.76;

          if (vStar >= 0.25) {
            float strength = clamp((vStar - 0.25) / 0.75, 0.0, 1.0);
            float pinCore = exp(-d * d * 46.0);
            float tightHalo = exp(-d * d * 12.0) * 0.12 * uStarHaloBoost;
            float armX = exp(-abs(uv.y) * 34.0) * exp(-abs(uv.x) * 4.6);
            float armY = exp(-abs(uv.x) * 34.0) * exp(-abs(uv.y) * 4.6);
            shape = pinCore * 0.96 + tightHalo + (armX + armY) * (0.88 + 0.28 * strength) * smoothstep(0.5, 0.02, d);
            col = mix(vColor, vec3(1.0, 0.90, 0.96), clamp(pinCore * 0.72, 0.0, 0.72));
            cap = 0.96;
          }

          float alpha = min(clamp(shape, 0.0, 1.12) * vAlpha, cap);
          if (uHueMix > 0.001) {
            float lum = dot(col, vec3(0.299, 0.587, 0.114));
            vec3 tinted = uHueTint * (0.48 + lum * 0.94);
            col = mix(col, tinted, clamp(uHueMix * 0.85, 0.0, 0.78));
          }
          if (uLinearToSrgb > 0.5) {
            col = pow(max(vec3(0.0), col), vec3(1.0 / 2.2));
            alpha = min(pow(max(0.0001, alpha), 0.62) * 0.90, vStar >= 0.25 ? 0.88 : 0.66);
          }
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    const pts = new THREE.Points(geom, mat);
    pts.frustumCulled = false;
    pts.visible = Boolean(CONFIG.tree.showRibbon);
    return pts;
  }

  /**
   * 树顶星尘爱心（v2 第 3 项校准版）：
   * - 参数方程 x = 16 sin^3(t), y = 13 cos(t) - 5 cos(2t) - 2 cos(3t) - cos(4t)
   * - 约 2000-2400 粒子（边缘密、内部稀）+ 周围 26 个环绕微光点
   * - 高度约 7% H，悬于树尖上方，粉色渐变，每 1.6 秒轻柔心跳（1 -> 1.08），无文字无白刺
   * - config.tree.topper.type 可切换 'heart' / 'star'，默认 'heart'
   */
  _createTopperPoints(dpr) {
    const bodyCount = CONFIG.quality.tiers.high.topperParticles;
    const orbitCount = CONFIG.tree.topper.orbitDotCount ?? 26;
    const maxCount = bodyCount + orbitCount;
    const { baseY, height, topper } = CONFIG.tree;

    const positions = new Float32Array(maxCount * 3);
    const colors = new Float32Array(maxCount * 3);
    const sizes = new Float32Array(maxCount);
    const alphas = new Float32Array(maxCount);
    const seeds = new Float32Array(maxCount);
    const stars = new Float32Array(maxCount);
    const orbitData = new Float32Array(maxCount * 4); // x: isOrbit, y: radius, z: angle0, w: tilt

    const colHotPink = new THREE.Color('#ff6aa6');
    const colMidPink = new THREE.Color('#ff9ec8');
    const colSoftPink = new THREE.Color('#ffd6e8');

    const anchorY = baseY + height + topper.offsetY;
    const halfW = topper.width * 0.5;
    const fullH = topper.height;
    const isStarType = topper.type === 'star';

    for (let i = 0; i < bodyCount; i += 1) {
      let bx = 0;
      let by = 0;

      if (isStarType) {
        const idx = Math.floor(Math.random() * 5);
        const a0 = -Math.PI / 2 + (idx * Math.PI * 2) / 5;
        const a1 = a0 + Math.PI / 5;
        const a2 = a0 + (Math.PI * 2) / 5;
        const edgeRoll = Math.random();
        const rOuter = halfW * 0.95;
        const rInner = halfW * 0.42;
        if (edgeRoll < 0.5) {
          const k = Math.random();
          bx = Math.cos(a0) * rOuter * (1 - k) + Math.cos(a1) * rInner * k;
          by = fullH * 0.5 + (Math.sin(a0) * rOuter * (1 - k) + Math.sin(a1) * rInner * k);
        } else {
          const k = Math.random();
          bx = Math.cos(a1) * rInner * (1 - k) + Math.cos(a2) * rOuter * k;
          by = fullH * 0.5 + (Math.sin(a1) * rInner * (1 - k) + Math.sin(a2) * rOuter * k);
        }
      } else {
        const t = Math.random() * Math.PI * 2;
        const sinT = Math.sin(t);
        const hx = 16.0 * sinT * sinT * sinT;
        const hy =
          13.0 * Math.cos(t) -
          5.0 * Math.cos(2.0 * t) -
          2.0 * Math.cos(3.0 * t) -
          Math.cos(4.0 * t);
        // hy 范围 [-17, 11.9]，归一化到 [0, 1] 使底尖精准落在 anchorY
        const normX = hx / 16.0;
        const normY = (hy + 17.0) / 28.9;
        bx = normX * halfW;
        by = normY * fullH;
      }

      const centerY = fullH * 0.56;
      // 60% 密布轮廓（带星尘羽化散度）+ 40% 轻盈稀疏织满心形内部，避免空心硬线或实心色块（对标 ref4 蕾丝星尘爱心）
      const isEdge = Math.random() < 0.6;
      const radialScale = isEdge
        ? 0.86 + Math.random() * 0.16
        : 0.12 + Math.pow(Math.random(), 0.72) * 0.78;

      const jitter = isEdge ? 0.034 : 0.045;
      const px = bx * radialScale + (Math.random() - 0.5) * jitter;
      const py = anchorY + centerY + (by - centerY) * radialScale + (Math.random() - 0.5) * jitter;
      const pz = (Math.random() - 0.5) * (isEdge ? 0.11 : 0.15);

      positions[i * 3] = px;
      positions[i * 3 + 1] = py;
      positions[i * 3 + 2] = pz;

      const hGrad = Math.max(0, Math.min(1, (py - anchorY) / Math.max(0.1, fullH)));
      const c = isEdge
        ? colHotPink.clone().lerp(colSoftPink, 0.24 + hGrad * 0.44)
        : colHotPink.clone().lerp(colMidPink, 0.35 + Math.random() * 0.5);

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;

      const isTopperStar = isEdge && Math.random() < 0.055;
      sizes[i] = isTopperStar ? 4.4 + Math.random() * 2.2 : isEdge ? 1.75 + Math.random() * 1.35 : 1.4 + Math.random() * 1.15;
      alphas[i] = (isTopperStar ? 0.62 + Math.random() * 0.2 : isEdge ? 0.38 + Math.random() * 0.16 : 0.25 + Math.random() * 0.13) * topper.brightness;
      seeds[i] = Math.random();
      stars[i] = isTopperStar ? 0.48 + Math.random() * 0.25 : 0.0;
    }

    // 周围 28 个环绕微光点（20-30 个规范区间）
    const heartCenterY = anchorY + fullH * 0.54;
    for (let j = 0; j < orbitCount; j += 1) {
      const idx = bodyCount + j;
      const angle0 = (j / orbitCount) * Math.PI * 2 + Math.random() * 0.3;
      const orbitR = halfW * (1.28 + Math.random() * 0.72);
      const tilt = (Math.random() - 0.5) * 0.85;

      positions[idx * 3] = 0;
      positions[idx * 3 + 1] = heartCenterY + (Math.random() - 0.5) * fullH * 0.92;
      positions[idx * 3 + 2] = 0;

      const c = colMidPink.clone().lerp(colSoftPink, Math.random() * 0.85);
      colors[idx * 3] = c.r;
      colors[idx * 3 + 1] = c.g;
      colors[idx * 3 + 2] = c.b;

      const orbitStar = j % 4 === 0;
      sizes[idx] = orbitStar ? 4.8 + Math.random() * 1.8 : 1.7 + Math.random() * 1.6;
      alphas[idx] = orbitStar ? 0.68 + Math.random() * 0.22 : 0.46 + Math.random() * 0.24;
      seeds[idx] = Math.random();
      stars[idx] = orbitStar ? 0.52 : 0.0;

      orbitData[idx * 4] = 1.0;
      orbitData[idx * 4 + 1] = orbitR;
      orbitData[idx * 4 + 2] = angle0;
      orbitData[idx * 4 + 3] = tilt;
    }

    // 只打乱主体粒子前缀（保留末尾环绕光点或整体打乱），确保手机 2000 档也完整保留环绕微光点
    const shuffleIndices = (from, to) => {
      for (let i = to - 1; i > from; i -= 1) {
        const k = from + Math.floor(Math.random() * (i - from + 1));
        for (let c = 0; c < 3; c += 1) {
          const tp = positions[i * 3 + c];
          positions[i * 3 + c] = positions[k * 3 + c];
          positions[k * 3 + c] = tp;
          const tc = colors[i * 3 + c];
          colors[i * 3 + c] = colors[k * 3 + c];
          colors[k * 3 + c] = tc;
        }
        const ts = sizes[i]; sizes[i] = sizes[k]; sizes[k] = ts;
        const ta = alphas[i]; alphas[i] = alphas[k]; alphas[k] = ta;
        const td = seeds[i]; seeds[i] = seeds[k]; seeds[k] = td;
        const tr = stars[i]; stars[i] = stars[k]; stars[k] = tr;
      }
    };
    shuffleIndices(0, bodyCount);

    // 将环绕点前置到 [0..orbitCount-1]，确保任何画质档位 setDrawRange 都包含全部环绕微光点
    for (let j = 0; j < orbitCount; j += 1) {
      const src = bodyCount + j;
      for (let c = 0; c < 3; c += 1) {
        const tp = positions[j * 3 + c]; positions[j * 3 + c] = positions[src * 3 + c]; positions[src * 3 + c] = tp;
        const tc = colors[j * 3 + c]; colors[j * 3 + c] = colors[src * 3 + c]; colors[src * 3 + c] = tc;
      }
      const ts = sizes[j]; sizes[j] = sizes[src]; sizes[src] = ts;
      const ta = alphas[j]; alphas[j] = alphas[src]; alphas[src] = ta;
      const td = seeds[j]; seeds[j] = seeds[src]; seeds[src] = td;
      const tr = stars[j]; stars[j] = stars[src]; stars[src] = tr;
      for (let c = 0; c < 4; c += 1) {
        const to = orbitData[j * 4 + c]; orbitData[j * 4 + c] = orbitData[src * 4 + c]; orbitData[src * 4 + c] = to;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
    geom.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geom.setAttribute('aStar', new THREE.BufferAttribute(stars, 1));
    geom.setAttribute('aOrbit', new THREE.BufferAttribute(orbitData, 4));

    this.topperUniforms = {
      uTime: { value: 0 },
      uReveal: { value: 1 },
      uIntroBeat: { value: -1 },
      uLight: { value: 1 },
      uLightBoost: { value: 1.0 },
      uTierReveal: { value: 1.0 },
      uHueTint: { value: new THREE.Color('#ffffff') },
      uHueMix: { value: 0.0 },
      uHeartBurst: { value: 0.0 },
      uExplode: { value: 0.0 },
      uExplodeDir: { value: 1.0 },
      uDensityScale: { value: 1 },
      uLinearToSrgb: { value: 0.0 },
      uPixelRatio: { value: dpr },
      uCenterY: { value: heartCenterY },
      uBeatPeriod: { value: topper.heartbeatPeriodSec ?? 1.6 }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.topperUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aAlpha;
        attribute float aSeed;
        attribute float aStar;
        attribute vec4 aOrbit;

        uniform float uTime;
        uniform float uReveal;
        uniform float uIntroBeat;
        uniform float uLight;
        uniform float uLightBoost;
        uniform float uTierReveal;
        uniform float uHeartBurst;
        uniform float uExplode;
        uniform float uExplodeDir;
        uniform float uDensityScale;
        uniform float uPixelRatio;
        uniform float uCenterY;
        uniform float uBeatPeriod;

        varying vec3 vColor;
        varying float vAlpha;
        varying float vStar;

        void main() {
          vColor = aColor;
          vStar = aStar;
          vec3 p = position;

          const float OMEGA = 0.0523598776; // 2*PI / 120.0s，确保 120s 周期无缝闭合零精度漂移
          if (aOrbit.x > 0.5) {
            float ang = aOrbit.z + uTime * (OMEGA * (10.0 + floor(aSeed * 8.0)));
            float rad = aOrbit.y * (0.94 + 0.06 * sin(uTime * (OMEGA * 24.0) + aSeed * 15.0));
            p.x = cos(ang) * rad;
            p.z = sin(ang) * rad * 0.72;
            p.y += sin(ang + aSeed * 6.2831853) * 0.12 * aOrbit.w + sin(uTime * (OMEGA * 30.0) + aSeed * 12.0) * 0.032;
          } else {
            // 爱心位置严格锁定在树顶，只做 1.6s 周期性轻柔心跳缩放（1.0 -> 1.075）及竖大拇指临时爆闪后弹簧回位
            float beatWave = uIntroBeat >= 0.0
              ? sin(clamp(uIntroBeat, 0.0, 1.0) * 3.14159265)
              : sin(fract(uTime / max(0.2, uBeatPeriod)) * 3.14159265);
            float beat = beatWave * beatWave * beatWave;
            float s = 1.0 + 0.075 * beat + uHeartBurst * 0.36;
            p.x *= s;
            p.y = uCenterY + (p.y - uCenterY) * s;
            p.z *= s;
          }

          float twinkle = 0.78 + 0.26 * sin(uTime * (OMEGA * (36.0 + floor(aSeed * 24.0))) + aSeed * 40.0);
          float topperExplodeFade = 1.0;
          if (uExplode > 0.0005) {
            float ex = clamp(uExplode, 0.0, 1.0);
            float ang = aSeed * 6.2831853 * 3.0 + uTime * 0.25 + (uExplodeDir < 0.0 ? sin(ex * 3.14159265) * 2.2 : 0.0);
            float rad = ex * (1.1 + aSeed * 2.6);
            p.x += cos(ang) * rad;
            p.y += (sin(ang * 1.3) * 1.4 - 1.2) * ex;
            p.z += sin(ang) * rad;
            topperExplodeFade = smoothstep(0.90, 0.18, ex);
          }
          // 关灯时树顶爱心保留 >=60% 柔亮微光，呼应夜空星点
          float topperLit = mix(0.62, 1.0, smoothstep(0.75, 0.99, uTierReveal));
          vColor = mix(aColor, vec3(1.0, 0.94, 0.78), clamp(uHeartBurst * 0.75, 0.0, 0.75));
          vAlpha = aAlpha * smoothstep(0.0, 0.25, uReveal) * twinkle * mix(0.58, 1.0, uLight) * topperLit * (uLightBoost + uHeartBurst * 1.15) * topperExplodeFade * uDensityScale;

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(2.0, -mvPosition.z);
          float maxPx = (aStar >= 0.25 ? 7.6 : 4.4) * uPixelRatio;
          gl_PointSize = clamp(aSize * (20.1 / dist) * uPixelRatio, 1.4 * uPixelRatio, maxPx);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uLinearToSrgb;
        uniform vec3 uHueTint;
        uniform float uHueMix;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vStar;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float shape = exp(-d * d * 6.4) * smoothstep(0.5, 0.02, d);
          vec3 col = vColor;
          if (vStar >= 0.25) {
            float pinCore = exp(-d * d * 32.0);
            float armX = exp(-abs(uv.y) * 26.0) * exp(-abs(uv.x) * 5.0);
            float armY = exp(-abs(uv.x) * 26.0) * exp(-abs(uv.y) * 5.0);
            shape = pinCore * 0.85 + (armX + armY) * 0.95 * smoothstep(0.5, 0.02, d);
            col = mix(vColor, vec3(1.0, 0.92, 0.97), pinCore * 0.72);
          }
          if (uHueMix > 0.001) {
            float lum = dot(col, vec3(0.299, 0.587, 0.114));
            vec3 tinted = uHueTint * (0.50 + lum * 0.92);
            col = mix(col, tinted, clamp(uHueMix * 0.82, 0.0, 0.76));
          }
          float alpha = clamp(shape, 0.0, 1.1) * vAlpha;
          if (uLinearToSrgb > 0.5) {
            col = pow(max(vec3(0.0), col), vec3(1.0 / 2.2));
            alpha = min(pow(max(0.0001, alpha), 0.64) * 0.92, 0.85);
          }
          if (alpha < 0.004) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    const pts = new THREE.Points(geom, mat);
    pts.frustumCulled = false;
    pts.visible = Boolean(CONFIG.tree.showTopper);
    return pts;
  }

  /**
   * 精修 B 第 2 项：收回成树落地 / 点灯时向外扩散的更粗、更柔、半透明星尘涟漪（0.8 秒扩散并淡出，彻底告别生硬细亮椭圆）
   */
  _createIgniteRingWave() {
    const geom = new THREE.PlaneGeometry(16.5, 16.5);
    geom.rotateX(-Math.PI / 2);

    this._igniteRingUniforms = {
      uProgress: { value: 1.0 },
      uTime: { value: 0.0 }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this._igniteRingUniforms,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uProgress;
        uniform float uTime;
        varying vec2 vUv;

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        void main() {
          if (uProgress <= 0.0 || uProgress >= 1.0) discard;
          vec2 centered = (vUv - 0.5) * 2.0;
          float r = length(centered);
          if (r > 1.0) discard;

          float ang = atan(centered.y, centered.x);
          float easeOut = 1.0 - pow(1.0 - uProgress, 2.2);
          float waveR = mix(0.10, 0.86, easeOut);

          // 更粗、更柔的多层羽化粉白涟漪带（主带 sigma=0.145 + 外柔雾 sigma=0.24，绝不生硬过亮）
          float broadBand = exp(-pow((r - waveR) / 0.145, 2.0));
          float softAura = exp(-pow((r - waveR * 0.88) / 0.24, 2.0)) * 0.42;

          // 涟漪带内的细碎流动星尘颗粒感（像散开的粉金星尘云雾，而非几何实心环）
          float swirlAng = ang - uProgress * 1.15;
          vec2 dustCell = floor(vec2(swirlAng * 38.0, (r - waveR) * 42.0));
          vec2 dustFrac = fract(vec2(swirlAng * 38.0, (r - waveR) * 42.0)) - 0.5;
          float rnd = hash12(dustCell + floor(uTime * 1.5));
          float dustDot = exp(-dot(dustFrac, dustFrac) * 18.0) * smoothstep(0.45, 0.98, rnd);
          float radialSoft = smoothstep(1.0, 0.72, r) * smoothstep(0.02, 0.16, r);

          float fade = smoothstep(0.0, 0.14, uProgress) * pow(1.0 - uProgress, 1.65);
          float density = (broadBand * 0.48 + softAura * 0.34 + dustDot * broadBand * 0.85) * radialSoft;
          float alpha = clamp(density * fade * 0.56, 0.0, 0.44);
          if (alpha < 0.004) discard;

          vec3 pinkMist = vec3(1.0, 0.68, 0.86);
          vec3 pearlGold = vec3(1.0, 0.91, 0.84);
          vec3 col = mix(pinkMist, pearlGold, clamp(dustDot * 0.75 + broadBand * 0.25, 0.0, 1.0));
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    const mesh = new THREE.Mesh(geom, mat);
    mesh.position.set(0, CONFIG.tree.baseY - 0.45, 0);
    mesh.visible = false;
    mesh.renderOrder = 4;
    return mesh;
  }

  /**
   * 逐层开关灯状态同步：tierReveal ∈ [0, 1]（1=全亮，0=自顶向下熄灭），wavePos/waveAmp 驱动点灯上行光波
   */
  setTierLightState(tierReveal = 1.0, wavePos = -1.0, waveAmp = 0.0) {
    const rev = Math.max(0, Math.min(1, Number(tierReveal)));
    const wAmp = Math.max(0, Math.min(1.5, Number(waveAmp) || 0));
    this.uniforms.uTierReveal.value = rev;
    this.uniforms.uLightWavePos.value = wavePos;
    this.uniforms.uLightWaveAmp.value = wAmp;
    this.ribbonUniforms.uTierReveal.value = rev;
    this.ribbonUniforms.uLightWavePos.value = wavePos;
    this.ribbonUniforms.uLightWaveAmp.value = wAmp;
    this.topperUniforms.uTierReveal.value = rev;

    if (this.ornaments) {
      this.ornaments.setLightLevel(0.18 + 0.82 * rev);
    }
    if (this._coreSprites) {
      const gf = this._glowFactor ?? 0.7;
      const cf = this._coreRevealFactor ?? 1.0;
      const coreScale = 0.12 + 0.88 * rev;
      for (const item of this._coreSprites) {
        item.sprite.material.opacity = item.baseOpacity * gf * cf * coreScale;
      }
    }
  }

  /**
   * 触发收回落地 / 点灯伴随的柔和星尘涟漪（默认 0.8 秒内扩散并淡出）
   */
  triggerIgniteRingWave(durationSec = CONFIG.crystalShards?.implodeRippleDurationSec ?? 0.8) {
    this._igniteRingDuration = Math.max(0.4, Number(durationSec) || 0.8);
    this._igniteRingElapsed = 0;
    this._igniteRingUniforms.uProgress.value = 0.001;
    this._igniteRingMesh.visible = true;
  }

  /**
   * 阶段 3 张开手「绽放」：以手心投影点为圆心向外辐射柔和粉金星尘波，结束后归零
   */
  triggerGestureBloom(worldOrigin = null, durationSec = CONFIG.gestures?.openPalm?.bloomDurationSec ?? 1.45) {
    if (worldOrigin) {
      this._tmpLocalVec.copy(worldOrigin);
      this.group.worldToLocal(this._tmpLocalVec);
      this.uniforms.uBloomOrigin.value.copy(this._tmpLocalVec);
    } else {
      this.uniforms.uBloomOrigin.value.set(0, CONFIG.tree.baseY + CONFIG.tree.height * 0.52, 2.2);
    }
    this._bloomWaveAnim = {
      elapsed: 0,
      duration: Math.max(0.4, Number(durationSec) || 1.45)
    };
    this.uniforms.uBloomProgress.value = 0.001;
  }

  /**
   * 一次性手势 0.35s 充能预反馈（<100ms 触发树体星尘轻微涌动 + 聚拢微光，松开或完成瞬间归零）
   */
  setGestureCharge(progress01 = 0, worldPos = null) {
    const p = Math.max(0, Math.min(1, Number(progress01) || 0));
    this._chargeTarget = p;
    this.uniforms.uChargeProgress.value = p;
    if (worldPos && p > 0.005) {
      this._tmpLocalVec.copy(worldPos);
      this.group.worldToLocal(this._tmpLocalVec);
      this.uniforms.uChargeCenter.value.copy(this._tmpLocalVec);
    }
  }

  /**
   * 动态分辨率回调同步实时像素比，保证 gl_PointSize 始终等比不发糊
   */
  setPixelRatio(dpr) {
    const v = Math.max(0.75, Math.min(CONFIG.quality.dprMax ?? 1.5, Number(dpr) || 1));
    this.uniforms.uPixelRatio.value = v;
    this.ribbonUniforms.uPixelRatio.value = v;
    this.topperUniforms.uPixelRatio.value = v;
  }

  /**
   * 阶段 3 合手祈祷：粒子先向树轴收拢，再螺旋舒展「重新生成」，最终 100% 回归锁定裙摆
   */
  triggerPrayerRegrow() {
    const gDur = CONFIG.gestures?.prayer?.gatherDurationSec ?? 0.78;
    const rDur = CONFIG.gestures?.prayer?.regrowDurationSec ?? 1.45;
    this._prayerAnim = {
      elapsed: 0,
      gatherDur: gDur,
      regrowDur: rDur
    };
  }

  /**
   * 阶段 3 竖大拇指：树顶粒子爱心爆闪（仅作用在树顶爱心，绝不新增树顶星星），随后弹簧回位
   */
  triggerTopperHeartBurst() {
    this._heartBurstAnim = {
      elapsed: 0,
      duration: 1.25
    };
    this.topperUniforms.uHeartBurst.value = 1.0;
  }

  /**
   * 阶段 3 宇宙星云炸开/凝聚状态（explode01=0 时严格归零锁定；炸开态常驻粉紫三层视差星云 + 2000 远景闪烁星点）
   * @param {number} explode01 0=树形, 1=宇宙星云
   * @param {number} velocity01 瞬时动量
   * @param {number} explodeDir +1=炸开/星云稳态, -1=握拳螺旋收回
   */
  setExplodeState(explode01 = 0, velocity01 = 0, explodeDir = 1) {
    const ex = Math.max(0, Math.min(1, Number(explode01) || 0));
    const vel = Math.max(0, Math.min(1.5, Number(velocity01) || 0));
    const dir = explodeDir < 0 ? -1.0 : 1.0;
    this.uniforms.uExplode.value = ex;
    this.uniforms.uExplodeVel.value = vel;
    this.uniforms.uExplodeDir.value = dir;
    this.ribbonUniforms.uExplode.value = ex;
    this.ribbonUniforms.uExplodeDir.value = dir;
    this.topperUniforms.uExplode.value = ex;
    this.topperUniforms.uExplodeDir.value = dir;

    const showCosmos = ex > 0.004;
    if (this.lowResCosmosScene) {
      this.lowResCosmosScene.visible = showCosmos;
    }
    if (this._cosmosStarsUniforms && this._cosmosStarsPoints) {
      this._cosmosStarsUniforms.uExplode.value = ex;
      this._cosmosStarsPoints.visible = showCosmos;
    }
    if (this._cosmosNebulaGroup && this._cosmosNebulaSprites) {
      this._cosmosNebulaGroup.visible = showCosmos;
      const nebVis = Math.max(0, Math.min(1, (ex - 0.05) / 0.75));
      const lightScale = 0.25 + 0.75 * (this.uniforms.uLight.value ?? 1.0);
      for (const item of this._cosmosNebulaSprites) {
        item.sprite.material.opacity = item.baseOpacity * nebVis * lightScale;
      }
    }

    // 炸开稳态暂停树体上不可见的高成本子层（螺旋光带、树顶爱心、树心精灵），收回时立即恢复
    const hideTreeExtras = ex >= 0.96;
    if (this.ribbonPoints) {
      this.ribbonPoints.visible = Boolean(CONFIG.tree.showRibbon) && !hideTreeExtras;
    }
    if (this.topperPoints) {
      this.topperPoints.visible = Boolean(CONFIG.tree.showTopper) && !hideTreeExtras;
    }
    if (this.coreGlowGroup) {
      this.coreGlowGroup.visible = !hideTreeExtras;
    }

    if (this._coreSprites) {
      const gf = this._glowFactor ?? 0.7;
      const cf = this._coreRevealFactor ?? 1.0;
      const visScale = Math.max(0, 1.0 - ex * 1.15);
      for (const item of this._coreSprites) {
        item.sprite.material.opacity = item.baseOpacity * gf * cf * visScale;
      }
    }
  }

  /**
   * 炸开态挥手扫开星尘：给中心区域星云施加一记定向横扫冲量，随后平滑弹性回弹
   */
  triggerCosmicWaveSweep(direction = 1, speed01 = 0.85, camera = null) {
    const dir = direction < 0 ? -1 : 1;
    const strength = Math.max(0.55, Math.min(1.4, Number(speed01) || 0.85));
    this.uniforms.uFingerRadius.value = 9.2;
    this.uniforms.uFingerPos.value.set(0, 5.4, 0.4);
    if (camera) {
      camera.updateMatrixWorld();
      this._tmpLocalVec.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
      // 转到树局部坐标系保证始终朝屏幕挥手方向横扫
      const yaw = -this.group.rotation.y;
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      const lx = this._tmpLocalVec.x * c - this._tmpLocalVec.z * s;
      const lz = this._tmpLocalVec.x * s + this._tmpLocalVec.z * c;
      this._fingerPushVel.set(lx * dir * 3.1 * strength, 0.55 * strength, lz * dir * 3.1 * strength);
    } else {
      this._fingerPushVel.set(dir * 3.1 * strength, 0.55 * strength, 0);
    }
    this.uniforms.uFingerPush.value.copy(this._fingerPushVel);
  }

  /**
   * 炸开态手指/触摸滑动拨动星空：推开滑动路径上的星云粒子并随弹性阻尼回弹（零新对象分配）
   */
  applyCosmicFingerPush(worldPos, pushWorldVel) {
    if (!worldPos || !pushWorldVel) return;
    this.uniforms.uFingerRadius.value = 4.4;
    this.group.updateWorldMatrix(true, false);
    this._tmpLocalVec.copy(worldPos);
    this.group.worldToLocal(this._tmpLocalVec);
    this.uniforms.uFingerPos.value.copy(this._tmpLocalVec);
    this._fingerPushVel.lerp(pushWorldVel, 0.65);
    const maxLen = 2.6;
    if (this._fingerPushVel.length() > maxLen) {
      this._fingerPushVel.setLength(maxLen);
    }
    this.uniforms.uFingerPush.value.copy(this._fingerPushVel);
  }

  /**
   * 暴雪期间枝尖与螺旋光带积雪闪光（常态 0）
   */
  setSnowSparkle(amount01 = 0) {
    const v = Math.max(0, Math.min(1, Number(amount01) || 0));
    this.uniforms.uSnowSparkle.value = v;
    this.ribbonUniforms.uSnowSparkle.value = v;
  }

  /**
   * 吹气期间枝尖顺风拉伸与光尾（常态 0）
   */
  setBlowTrail(signedStrength = 0) {
    const v = Math.max(-1.6, Math.min(1.6, Number(signedStrength) || 0));
    this.uniforms.uBlowTrail.value = v;
  }

  /**
   * 哼唱音高控制螺旋光带流速倍率（常态 1.0，低音缓流 ~0.55× / 高音疾流 ~2.6×）
   */
  setRibbonFlowScale(scale = 1.0) {
    this._ribbonTargetFlowScale = Math.max(0.45, Math.min(2.8, Number(scale) || 1.0));
  }

  /**
   * 每次炸开前彻底复位粒子位置、速度、透明度、尺寸与可见性到初始满亮状态，
   * 确保第 2、3、4、5 次及之后任意次炸开的粒子数与亮度 100% 一致、绝不递减或消失
   */
  resetForCosmicExplode() {
    this._formAnim = null;
    this._prayerAnim = null;
    this._bloomWaveAnim = null;
    this._heartBurstAnim = null;

    this.group.visible = true;
    this.points.visible = true;
    if (this.needleMesh) this.needleMesh.visible = true;
    this.ribbonPoints.visible = Boolean(CONFIG.tree.showRibbon);
    this.topperPoints.visible = Boolean(CONFIG.tree.showTopper);
    if (this.coreGlowGroup) this.coreGlowGroup.visible = true;
    if (this.lowResCosmosScene) this.lowResCosmosScene.visible = false;
    this._chargeTarget = 0;
    this.uniforms.uChargeProgress.value = 0.0;

    this.uniforms.uForm.value = 1.0;
    this.uniforms.uDiscExpand.value = 1.0;
    this.uniforms.uLight.value = 1.0;
    this.uniforms.uLightBoost.value = 1.0;
    this.uniforms.uTierReveal.value = 1.0;
    this.uniforms.uLightWavePos.value = -1.0;
    this.uniforms.uLightWaveAmp.value = 0.0;
    this.uniforms.uWind.value = 0.0;
    this.uniforms.uBloomProgress.value = 0.0;
    this.uniforms.uPrayerGather.value = 0.0;
    this.uniforms.uHueMix.value = 0.0;
    this.uniforms.uExplode.value = 0.0;
    this.uniforms.uExplodeVel.value = 0.0;
    this.uniforms.uExplodeDir.value = 1.0;
    this.uniforms.uFingerPush.value.set(0, 0, 0);
    if (this._fingerPushVel) this._fingerPushVel.set(0, 0, 0);
    if (this._cosmosStarsUniforms && this._cosmosStarsPoints) {
      this._cosmosStarsUniforms.uExplode.value = 0.0;
      this._cosmosStarsPoints.visible = false;
    }
    if (this._cosmosNebulaGroup && this._cosmosNebulaSprites) {
      this._cosmosNebulaGroup.visible = false;
      for (const item of this._cosmosNebulaSprites) {
        item.sprite.material.opacity = 0;
      }
    }

    this.ribbonUniforms.uReveal.value = 1.0;
    this.ribbonUniforms.uLight.value = 1.0;
    this.ribbonUniforms.uLightBoost.value = 1.0;
    this.ribbonUniforms.uTierReveal.value = 1.0;
    this.ribbonUniforms.uLightWaveAmp.value = 0.0;
    this.ribbonUniforms.uHueMix.value = 0.0;
    this.ribbonUniforms.uExplode.value = 0.0;
    this.ribbonUniforms.uExplodeDir.value = 1.0;

    this.topperUniforms.uReveal.value = 1.0;
    this.topperUniforms.uIntroBeat.value = -1.0;
    this.topperUniforms.uLight.value = 1.0;
    this.topperUniforms.uLightBoost.value = 1.0;
    this.topperUniforms.uTierReveal.value = 1.0;
    this.topperUniforms.uHeartBurst.value = 0.0;
    this.topperUniforms.uHueMix.value = 0.0;
    this.topperUniforms.uExplode.value = 0.0;
    this.topperUniforms.uExplodeDir.value = 1.0;

    this._particleRatio = 1.0;
    this._explodeDrawRatio = 1.0;
    this._applyParticleDrawRange();
    this.enforceCanonicalShape();
  }

  /**
   * 收回成树完成后完整复位粒子状态与 100% 绘制数量，严格回归锁定裙摆形态
   */
  resetAfterCosmicImplode() {
    this.resetForCosmicExplode();
    if (this._coreSprites) {
      const gf = this._glowFactor ?? 0.7;
      const cf = this._coreRevealFactor ?? 1.0;
      for (const item of this._coreSprites) {
        item.sprite.material.opacity = item.baseOpacity * gf * cf;
      }
    }
    if (this.ornaments) {
      this.ornaments.setLightLevel(1.0);
    }
  }

  getTopperWorldPosition(out = new THREE.Vector3()) {
    const centerY = CONFIG.tree.baseY + CONFIG.tree.height + (CONFIG.tree.topper.heightRatio ?? 0.072) * CONFIG.tree.height * 0.56;
    out.set(0, centerY, 0);
    this.group.updateWorldMatrix(true, false);
    return out.applyMatrix4(this.group.matrixWorld);
  }

  setViewportSize(width, height) {
    if (this.uniforms?.uViewport) {
      this.uniforms.uViewport.value.set(Math.max(1, Number(width) || 1280), Math.max(1, Number(height) || 800));
    }
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.high;
    const orbitCount = CONFIG.tree.topper.orbitDotCount ?? 26;
    this._baseActiveCount = cfg.treeParticles;
    this._baseNeedleCount = Math.round(cfg.treeParticles * (CONFIG.tree.needleBladeRatio ?? 0.30));
    this._baseRibbonCount = CONFIG.tree.showRibbon ? cfg.ribbonParticles : 0;
    this._baseTopperCount = CONFIG.tree.showTopper ? cfg.topperParticles + orbitCount : 0;
    this._cosmosStarCount =
      CONFIG.gestures.explode?.distantStarCount?.[tier] ?? (tier === 'low' ? 1000 : tier === 'medium' ? 1450 : 2000);
    if (this._cosmosStarsPoints) {
      this._cosmosStarsPoints.geometry.setDrawRange(0, this._cosmosStarCount);
    }
    this._explodeDrawRatio = 1.0;
    this._applyParticleDrawRange();

    // 同步当前画质档位的实际 DPR，避免降档缩 DPR 时 gl_PointSize 失真偏大
    const tierDpr = Math.min(window.devicePixelRatio || 1, cfg.dprMax ?? CONFIG.quality.dprMax);
    this.uniforms.uPixelRatio.value = tierDpr;
    this.ribbonUniforms.uPixelRatio.value = tierDpr;
    this.topperUniforms.uPixelRatio.value = tierDpr;
    // 远景星点渲染到 0.5× 离屏目标（像素比独立于主屏 DPR），保持精致星点观感
    if (this._cosmosStarsUniforms) {
      this._cosmosStarsUniforms.uPixelRatio.value = 0.75;
    }

    // 按粒子数反比精准能量守恒补偿，确保高/中/低三档树体亮度一致性严格落在 ±3% 内，降档绝不发暗变稀
    const highTree = CONFIG.quality.tiers.high.treeParticles ?? 95000;
    const highRibbon = CONFIG.quality.tiers.high.ribbonParticles ?? 12000;
    const densityScale = Math.min(1.68, Math.pow(highTree / Math.max(1, cfg.treeParticles), 0.98));
    const ribbonDensityScale = Math.min(1.68, Math.pow(highRibbon / Math.max(1, cfg.ribbonParticles), 0.98));
    const starHaloBoost = 1.0;
    const linearToSrgb = cfg.useBloom ? 0.0 : 1.0;
    this.uniforms.uDensityScale.value = densityScale;
    this.uniforms.uStarHaloBoost.value = starHaloBoost;
    this.uniforms.uLinearToSrgb.value = linearToSrgb;
    this.ribbonUniforms.uDensityScale.value = ribbonDensityScale;
    this.ribbonUniforms.uStarHaloBoost.value = starHaloBoost;
    this.ribbonUniforms.uLinearToSrgb.value = linearToSrgb;
    this.topperUniforms.uDensityScale.value = tier === 'low' ? 1.18 : tier === 'medium' ? 1.08 : 1.0;
    this.topperUniforms.uLinearToSrgb.value = linearToSrgb;

    const glowFactor = cfg.useBloom ? 0.55 : 0.78;
    this._glowFactor = glowFactor;
    if (this._coreSprites) {
      for (const item of this._coreSprites) {
        item.sprite.material.opacity = item.baseOpacity * glowFactor * this._coreRevealFactor;
      }
    }
  }

  _applyParticleDrawRange() {
    const ratio = (this._particleRatio ?? 1.0) * (this._explodeDrawRatio ?? 1.0);
    this.activeCount = Math.max(0, Math.round((this._baseActiveCount || 0) * ratio));
    this.activeNeedleCount = Math.max(0, Math.round((this._baseNeedleCount || 0) * ratio));
    this.activeRibbonCount = Math.max(0, Math.round((this._baseRibbonCount || 0) * ratio));
    this.activeTopperCount = this._baseTopperCount || 0;

    this.points.geometry.setDrawRange(0, this.activeCount);
    if (this.needleMesh) {
      this.needleMesh.geometry.instanceCount = this.activeNeedleCount;
    }
    this.ribbonPoints.geometry.setDrawRange(0, this.activeRibbonCount);
    this.topperPoints.geometry.setDrawRange(0, this.activeTopperCount);
  }

  /**
   * 照片大图浮层打开时降低背景树体粒子数（默认 25%）保障流畅，关闭后瞬间恢复
   */
  setBackgroundDimmed(dimmed) {
    const nextRatio = dimmed ? (CONFIG.photos.lightboxParticleRatio ?? 0.25) : 1.0;
    if (this._particleRatio === nextRatio) return;
    this._particleRatio = nextRatio;
    this._applyParticleDrawRange();
  }

  attachOrnaments(ornaments) {
    this.ornaments = ornaments;
  }

  attachWishSystem(wishSystem) {
    this.wishSystem = wishSystem;
  }

  /**
   * 预留接口：在世界坐标处挂一个带弹出动画的玻璃球
   */
  addOrnament(worldPos) {
    if (this.ornaments) {
      return this.ornaments.addOrnament(worldPos);
    }
    return null;
  }

  /**
   * 预留接口：在树冠添加一颗许愿星（阶段 4 许愿互动接入 WishSystem）
   */
  addWishStar(text, options = {}) {
    if (this.wishSystem) {
      return this.wishSystem.addWishStar(text, options);
    }
    if (this.ornaments) {
      return this.ornaments.addWishStar(text);
    }
    return null;
  }

  getActiveParticleCount() {
    return (this.activeCount || 0) + (this.activeNeedleCount || 0) + (this.activeRibbonCount || 0) + (this.activeTopperCount || 0);
  }

  getCosmosStarsActiveCount() {
    return this._cosmosStarsPoints?.visible ? (this._cosmosStarActiveCount ?? this._cosmosStarCount ?? 0) : 0;
  }

  setCosmosStarsCap(maxCount = Infinity) {
    const target = Math.min(this._cosmosStarCount || 0, Math.max(0, Math.floor(maxCount)));
    this._cosmosStarActiveCount = target;
    if (this._cosmosStarsPoints) {
      this._cosmosStarsPoints.geometry.setDrawRange(0, target);
    }
  }

  setFormProgress(v, { discExpand = 1.0, autoDecorations = true } = {}) {
    const clamped = Math.max(0, Math.min(1, v));
    this.uniforms.uForm.value = clamped;
    this.uniforms.uDiscExpand.value = Math.max(0, Math.min(1, discExpand));
    this.group.visible = clamped > 0.004;

    this._coreRevealFactor = smooth01(0.55, 0.95, clamped);
    const gf = this._glowFactor ?? 0.7;
    if (this._coreSprites) {
      for (const item of this._coreSprites) {
        item.sprite.material.opacity = item.baseOpacity * gf * this._coreRevealFactor;
      }
    }
    if (autoDecorations) {
      this.setRibbonReveal(smooth01(0.68, 0.98, clamped));
      this.setTopperReveal(smooth01(0.78, 1.0, clamped), -1);
    }
  }

  setRibbonReveal(v) {
    this.ribbonUniforms.uReveal.value = Math.max(0, Math.min(1, v));
    this.ribbonPoints.visible = Boolean(CONFIG.tree.showRibbon) && v > 0.005;
  }

  setTopperReveal(v, introBeat = -1) {
    this.topperUniforms.uReveal.value = Math.max(0, Math.min(1, v));
    this.topperUniforms.uIntroBeat.value = introBeat;
    this.topperPoints.visible = Boolean(CONFIG.tree.showTopper) && v > 0.005;
  }

  formFromDust(durationSec = 3.5) {
    this.group.visible = true;
    this._formAnim = {
      elapsed: 0,
      duration: Math.max(0.1, durationSec)
    };
    this.setFormProgress(0);
  }

  setLightLevel(v) {
    const clamped = Math.max(0, Math.min(1, v));
    this.uniforms.uLight.value = clamped;
    this.ribbonUniforms.uLight.value = clamped;
    this.topperUniforms.uLight.value = clamped;
    if (this._cosmosStarsUniforms) {
      this._cosmosStarsUniforms.uLight.value = clamped;
    }
    if (this._cosmosNebulaGroup?.visible && this._cosmosNebulaSprites) {
      const ex = this.uniforms.uExplode.value ?? 0;
      const nebVis = Math.max(0, Math.min(1, (ex - 0.05) / 0.75));
      const lightScale = 0.25 + 0.75 * clamped;
      for (const item of this._cosmosNebulaSprites) {
        item.sprite.material.opacity = item.baseOpacity * nebVis * lightScale;
      }
    }
    if (this.ornaments) {
      this.ornaments.setLightLevel(clamped);
    }
  }

  /**
   * 短暂亮度脉动倍率（重拍 ×1.8 / 点灯 1.6 过冲 / 吹气 ±40% / 哼唱 ±60%），静默回归 1.0 绝不累积
   */
  setLightBoost(mul = 1.0) {
    const clamped = Math.max(0.35, Math.min(1.92, Number(mul) || 1.0));
    this.uniforms.uLightBoost.value = clamped;
    this.ribbonUniforms.uLightBoost.value = clamped;
    this.topperUniforms.uLightBoost.value = Math.max(0.55, Math.min(1.75, clamped));
  }

  /**
   * 哼唱音高色相明显流转（低音深蓝紫、高音亮暖金；静默时 mix=0 彻底回归原粉白）
   */
  setHueTint(colorHexOrRgb, mix01 = 0) {
    const m = Math.max(0, Math.min(0.86, Number(mix01) || 0));
    if (colorHexOrRgb) {
      this.uniforms.uHueTint.value.set(colorHexOrRgb);
      this.ribbonUniforms.uHueTint.value.set(colorHexOrRgb);
      this.topperUniforms.uHueTint.value.set(colorHexOrRgb);
    }
    this.uniforms.uHueMix.value = m;
    this.ribbonUniforms.uHueMix.value = m;
    this.topperUniforms.uHueMix.value = m;
  }

  setWind(v) {
    this.uniforms.uWind.value = Math.max(-1.6, Math.min(1.6, Number(v) || 0));
  }

  /**
   * 刚体形态锁定：主场景任意交互（拖动/缩放/点击相框/待机）后强制维持原始裙摆坐标、比例与显隐，
   * 杜绝树体、光带、爱心出现任何平移、缩放或倾斜漂移
   */
  enforceCanonicalShape() {
    this.group.position.set(0, 0, 0);
    this.group.scale.set(1, 1, 1);
    this.group.rotation.x = 0;
    this.group.rotation.z = 0;

    this.points.position.set(0, 0, 0);
    this.points.scale.set(1, 1, 1);
    this.points.rotation.set(0, 0, 0);

    if (this.needleMesh) {
      this.needleMesh.position.set(0, 0, 0);
      this.needleMesh.scale.set(1, 1, 1);
      this.needleMesh.rotation.set(0, 0, 0);
    }

    this.ribbonPoints.position.set(0, 0, 0);
    this.ribbonPoints.scale.set(1, 1, 1);
    this.ribbonPoints.rotation.set(0, 0, 0);

    this.topperPoints.position.set(0, 0, 0);
    this.topperPoints.scale.set(1, 1, 1);
    this.topperPoints.rotation.x = 0;
    this.topperPoints.rotation.z = 0;

    if (!this._formAnim) {
      this.uniforms.uForm.value = 1.0;
      this.uniforms.uDiscExpand.value = 1.0;
      this.ribbonUniforms.uReveal.value = 1.0;
      this.topperUniforms.uReveal.value = 1.0;
    }
  }

  rotateBy(dx) {
    const TAU = Math.PI * 2;
    this.group.rotation.y = ((this.group.rotation.y + dx) % TAU + TAU) % TAU;
    if (this._lowResCosmosPivot) {
      this._lowResCosmosPivot.rotation.y = this.group.rotation.y;
    }
  }

  update(time, dt, camera = null) {
    // 精确整周期时间回绕：树体与爱心 120s 周期（75 次精确心跳），螺旋光带 280s 周期（16 圈精确闭合），
    // 确保待机静置或连续拖动数圈后无任何浮点精度衰减或形变
    const idleTime = ((time % 120.0) + 120.0) % 120.0;
    const ribbonTime = ((time % 280.0) + 280.0) % 280.0;

    this.uniforms.uTime.value = time;
    this.uniforms.uIdleTime.value = idleTime;
    this.ribbonUniforms.uTime.value = ribbonTime;
    this._ribbonFlowScale += (this._ribbonTargetFlowScale - this._ribbonFlowScale) * Math.min(1, dt * 5.0);
    this._ribbonPhase = (this._ribbonPhase + dt * this._ribbonFlowScale) % 280.0;
    this.ribbonUniforms.uRibbonPhase.value = this._ribbonPhase;
    this.topperUniforms.uTime.value = idleTime;

    if (this._lowResCosmosPivot) {
      this._lowResCosmosPivot.rotation.y = this.group.rotation.y;
    }
    if (this._cosmosStarsUniforms && this._cosmosStarsPoints?.visible) {
      this._cosmosStarsUniforms.uTime.value = time;
    }
    if (this._cosmosNebulaGroup?.visible && this._cosmosNebulaSprites) {
      for (let i = 0; i < this._cosmosNebulaSprites.length; i += 1) {
        const item = this._cosmosNebulaSprites[i];
        const ang = time * (0.06 + i * 0.025) * (i % 2 === 0 ? 1 : -1);
        item.sprite.position.set(
          item.basePos[0] + Math.sin(ang) * 0.65,
          item.basePos[1] + Math.cos(ang * 0.8) * 0.35,
          item.basePos[2]
        );
      }
    }

    // 手指滑动推开的星云弹性回弹
    if (this._fingerPushVel && this._fingerPushVel.lengthSq() > 1e-5) {
      this._fingerPushVel.multiplyScalar(Math.exp(-dt * 4.2));
      if (this._fingerPushVel.lengthSq() <= 1e-5) {
        this._fingerPushVel.set(0, 0, 0);
      }
      this.uniforms.uFingerPush.value.copy(this._fingerPushVel);
    }

    // 吹气枝尖拖光与风力自然弹性衰减回 0
    if (Math.abs(this.uniforms.uBlowTrail.value) > 1e-4) {
      this.uniforms.uBlowTrail.value *= Math.exp(-dt * 2.2);
      if (Math.abs(this.uniforms.uBlowTrail.value) <= 1e-4) {
        this.uniforms.uBlowTrail.value = 0;
      }
    }
    if (Math.abs(this.uniforms.uWind.value) > 1e-4) {
      this.uniforms.uWind.value *= Math.exp(-dt * 1.9);
      if (Math.abs(this.uniforms.uWind.value) <= 1e-4) {
        this.uniforms.uWind.value = 0;
      }
    }

    // 树顶爱心位置锁定且始终正对镜头，不随树体自转侧身
    if (camera && this.topperPoints) {
      const camYaw = Math.atan2(camera.position.x, camera.position.z);
      this.topperPoints.rotation.y = camYaw - this.group.rotation.y;
    }

    if (this._igniteRingElapsed >= 0 && this._igniteRingMesh) {
      this._igniteRingElapsed += dt;
      const p = Math.min(1, this._igniteRingElapsed / this._igniteRingDuration);
      this._igniteRingUniforms.uProgress.value = p;
      this._igniteRingUniforms.uTime.value = time;
      this._igniteRingMesh.position.y = CONFIG.tree.baseY - 0.42 + p * 0.36;
      if (p >= 1) {
        this._igniteRingElapsed = -1;
        this._igniteRingMesh.visible = false;
      }
    }

    if (this._bloomWaveAnim) {
      this._bloomWaveAnim.elapsed += dt;
      const p = Math.min(1, this._bloomWaveAnim.elapsed / this._bloomWaveAnim.duration);
      this.uniforms.uBloomProgress.value = p;
      if (p >= 1) {
        this._bloomWaveAnim = null;
        this.uniforms.uBloomProgress.value = 0.0;
      }
    }

    if (this._prayerAnim) {
      const pa = this._prayerAnim;
      pa.elapsed += dt;
      if (pa.elapsed < pa.gatherDur) {
        const t = Easings.easeInOutCubic(pa.elapsed / pa.gatherDur);
        this.uniforms.uPrayerGather.value = t;
      } else if (pa.elapsed < pa.gatherDur + pa.regrowDur) {
        const t = Easings.easeInOutCubic((pa.elapsed - pa.gatherDur) / pa.regrowDur);
        this.uniforms.uPrayerGather.value = 1.0 - t;
      } else {
        this.uniforms.uPrayerGather.value = 0.0;
        this._prayerAnim = null;
      }
    }

    if (this._heartBurstAnim) {
      this._heartBurstAnim.elapsed += dt;
      const p = Math.min(1, this._heartBurstAnim.elapsed / this._heartBurstAnim.duration);
      const env = p < 0.2 ? Easings.easeOutCubic(p / 0.2) : Math.pow(1 - (p - 0.2) / 0.8, 1.8);
      this.topperUniforms.uHeartBurst.value = Math.max(0, env);
      if (p >= 1) {
        this.topperUniforms.uHeartBurst.value = 0.0;
        this._heartBurstAnim = null;
      }
    }

    if (this._formAnim) {
      this._formAnim.elapsed += dt;
      const raw = Math.min(1, this._formAnim.elapsed / this._formAnim.duration);
      this.setFormProgress(Easings.easeInOutCubic(raw));
      if (raw >= 1) {
        this._formAnim = null;
      }
    }
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
    if (this.needleMesh) {
      this.needleMesh.geometry.dispose();
      this.needleMesh.material.dispose();
    }
    this.ribbonPoints.geometry.dispose();
    this.ribbonPoints.material.dispose();
    this.topperPoints.geometry.dispose();
    this.topperPoints.material.dispose();
    if (this._igniteRingMesh) {
      this._igniteRingMesh.geometry.dispose();
      this._igniteRingMesh.material.dispose();
    }
    if (this._cosmosStarsPoints) {
      this._cosmosStarsPoints.geometry.dispose();
      this._cosmosStarsPoints.material.dispose();
    }
    if (this._cosmosNebulaSprites) {
      for (const item of this._cosmosNebulaSprites) {
        item.sprite.material.dispose();
      }
    }
    this.haloTexture.dispose();
  }
}
