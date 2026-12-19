import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { getTreeEnvelopeRadius } from '../scenes/TreeScene.js';

/**
 * 构建 3D 旋转薄片菱形冰晶几何（2 个三角面、4 顶点，单 DrawCall 实例化）：
 * - 顶点坐标落在 [-1, +1]×[-1, +1]，片元用 fwidth 精确勾勒 1px 玻璃切面亮边与近透明中空内芯
 * - 避免多层实体三角面在 AdditiveBlending 下互相叠加产生浑浊实心色块
 */
function createGlassShardQuadGeometry() {
  const geom = new THREE.InstancedBufferGeometry();
  const positions = new Float32Array([
    -0.5, -0.5, 0,
     0.5, -0.5, 0,
     0.5,  0.5, 0,
    -0.5,  0.5, 0
  ]);
  const uvs = new Float32Array([
    -1, -1,
     1, -1,
     1,  1,
    -1,  1
  ]);
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('aPolyUv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex([0, 1, 2, 0, 2, 3]);
  return geom;
}

/**
 * 精修 B 补丁：中空玻璃/冰晶晶体碎片系统
 * - 数量克制：开场 40–60 片（桌面 52）随光球彗尾形成细长螺旋流；炸开态 60–100 片（桌面 84）常驻星云，绝不盖住星尘与树光
 * - 尺寸克制：90% 为 6–18px 精致碎晶，仅 10% 为 20–28px 前景散景碎片
 * - 材质：ShaderMaterial + AdditiveBlending + depthWrite:false，内芯近透明（alpha 0.08–0.15），边缘 1px 亮白粉描边（alpha 0.7–0.9）
 * - 瞬闪：按 dot(normal, viewDir) 控制亮度，正对镜头瞬间约 0.1 秒闪 2–3 倍白光，其余角度偏暗
 * - 配色：粉 #ffb3d1 / 暖白 #fff0f5 / 淡紫 #d9b3ff 随机，约 5% 香槟金 #f3d9a4
 * - 运动与景深：离焦平面越远越大越模糊越透明；快速运动沿速度方向拉伸 ×1.5；0.3s 淡入、0.5s 淡出；收回成树先缩小变亮再融入针叶
 */
export class CrystalShardsEffect {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.group.visible = false;

    const maxExploded = CONFIG.crystalShards?.explodedCounts?.high ?? 84;
    const maxIntro = CONFIG.crystalShards?.introCounts?.high ?? 52;
    this._maxCount = Math.max(maxExploded, maxIntro);

    const geom = createGlassShardQuadGeometry();

    // 自定义属性仅 6 个（加上内置 position 共 7 个，远低于 WebGL2 16 上限）
    const cosmicPos = new Float32Array(this._maxCount * 3);
    const treePos = new Float32Array(this._maxCount * 3);
    const trailMeta = new Float32Array(this._maxCount * 4); // x: trailLag, y: radialOffset, z: angleOffset, w: discSpiralAngle
    const rotAxis = new Float32Array(this._maxCount * 4);   // xyz: axis, w: angularSpeed rad/s
    const sizeMeta = new Float32Array(this._maxCount * 4);  // x: basePx(6-18 or 20-28), y: aspectWidth, z: isForeground(0/1), w: seed(0..1)
    const tintAttr = new Float32Array(this._maxCount * 4);  // rgb: color, w: kiteAsymmetry

    const colPink = new THREE.Color('#ffb3d1');
    const colWarmWhite = new THREE.Color('#fff0f5');
    const colLavender = new THREE.Color('#d9b3ff');
    const colChampagne = new THREE.Color('#f3d9a4');

    const { baseY, height } = CONFIG.tree;
    const galaxyCenterY = 5.35;
    const tmpAxis = new THREE.Vector3();

    for (let i = 0; i < this._maxCount; i += 1) {
      const i3 = i * 3;
      const i4 = i * 4;
      const u = (i + 0.5) / this._maxCount;
      const goldenAng = i * 2.3999632297;

      // 10% 前景大一点的碎片（20–28px），90% 极细碎晶（6–18px）
      const isForeground = i % 10 === 0 ? 1.0 : 0.0;

      // 1) 树面针叶融合锚点
      const h = 0.08 + Math.pow(Math.random(), 0.9) * 0.84;
      const envR = getTreeEnvelopeRadius(h) * (0.78 + Math.random() * 0.26);
      const tAng = goldenAng + Math.random() * 0.4;
      treePos[i3] = Math.cos(tAng) * envR;
      treePos[i3 + 1] = baseY + h * height;
      treePos[i3 + 2] = Math.sin(tAng) * envR;

      // 2) 炸开态星云三维分布（焦平面约在 z ≈ 1.5 -> camDist ≈ 18.5；前景更近、远景更远，形成真实散景景深）
      let cx;
      let cy;
      let cz;
      if (isForeground > 0.5) {
        // 10% 前景散景碎片：环绕画面外围较近处，不遮挡中央相框
        const a = goldenAng + (Math.random() - 0.5) * 0.45;
        const rx = 4.6 + Math.random() * 4.4;
        const ry = 2.8 + Math.random() * 2.5;
        cx = Math.cos(a) * rx;
        cy = galaxyCenterY + Math.sin(a) * ry;
        cz = 5.6 + Math.random() * 4.8;
      } else if (i % 3 !== 0) {
        // 焦平面附近锐利碎晶（约 60% 清晰可见 1px 冰晶亮边与瞬间白闪）
        const arm = (i % 3) * ((Math.PI * 2) / 3);
        const r = 1.6 + Math.pow(Math.random(), 0.72) * 8.8;
        const a = arm + r * 0.45 + (Math.random() - 0.5) * 1.35;
        cx = Math.cos(a) * r;
        const rawY = (Math.random() - 0.5) * 5.2;
        const rawZ = Math.sin(a) * r * 0.52;
        cy = galaxyCenterY + rawY * 0.92 - rawZ * 0.36;
        cz = rawY * 0.36 + rawZ * 0.92 + 0.6;
      } else {
        // 远景散景深空碎晶（离焦平面更远，柔和虚化）
        const a = goldenAng + Math.random() * 1.1;
        const r = 2.8 + Math.random() * 9.5;
        cx = Math.cos(a) * r;
        cy = galaxyCenterY + (Math.random() - 0.5) * 7.4;
        cz = -5.2 - Math.random() * 6.5;
      }
      cosmicPos[i3] = cx;
      cosmicPos[i3 + 1] = cy;
      cosmicPos[i3 + 2] = cz;

      // 3) 开场彗尾细长碎片流元数据（沿光球螺旋尾迹拉出细长流，再顺势沿双环旋臂优雅展开）
      const streamSlot = (i % maxIntro) / Math.max(1, maxIntro);
      trailMeta[i4] = 0.018 + Math.pow(streamSlot, 0.92) * 0.36; // 紧随光球后方 0.018..0.38 段形成细长流
      trailMeta[i4 + 1] = 0.06 + Math.pow(Math.random(), 1.15) * (isForeground > 0.5 ? 1.15 : 0.58); // 细流半径
      trailMeta[i4 + 2] = goldenAng;
      trailMeta[i4 + 3] = streamSlot * Math.PI * 3.2 + (Math.random() - 0.5) * 0.38; // 星尘盘单股旋臂角

      // 4) 三维慢转轴与角速度（0.25–0.58 圈/秒，配合窄角镜面反光使每次正对镜头闪烁约 ~0.1 秒）
      tmpAxis.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5);
      if (tmpAxis.lengthSq() < 1e-4) tmpAxis.set(0.35, 0.85, 0.25);
      tmpAxis.normalize();
      const revPerSec = 0.26 + Math.random() * 0.32;
      const dirSign = i % 2 === 0 ? 1 : -1;
      rotAxis[i4] = tmpAxis.x;
      rotAxis[i4 + 1] = tmpAxis.y;
      rotAxis[i4 + 2] = tmpAxis.z;
      rotAxis[i4 + 3] = revPerSec * Math.PI * 2 * dirSign;

      // 5) 尺寸像素标定：90% 为 6–18px，10% 前景为 20–28px；纵横比做尖细切面菱形/斜长冰晶
      const basePx =
        isForeground > 0.5
          ? 20.0 + Math.random() * 8.0
          : 6.0 + Math.pow(Math.random(), 0.85) * 12.0;
      sizeMeta[i4] = basePx;
      sizeMeta[i4 + 1] = 0.32 + Math.random() * 0.26; // 细长菱形宽高比 0.32..0.58
      sizeMeta[i4 + 2] = isForeground;
      sizeMeta[i4 + 3] = u;

      // 6) 配色严格遵守：粉 #ffb3d1 (38%)、暖白 #fff0f5 (32%)、淡紫 #d9b3ff (25%)、香槟金 #f3d9a4 (5%)
      let c;
      if (i % 20 === 3) {
        c = colChampagne;
      } else {
        const rCol = Math.random();
        c = rCol < 0.40 ? colPink : rCol < 0.74 ? colWarmWhite : colLavender;
      }
      tintAttr[i4] = c.r;
      tintAttr[i4 + 1] = c.g;
      tintAttr[i4 + 2] = c.b;
      tintAttr[i4 + 3] = 0.06 + Math.random() * 0.16; // 轻微风筝切面不对称度
    }

    geom.setAttribute('aCosmicPos', new THREE.InstancedBufferAttribute(cosmicPos, 3));
    geom.setAttribute('aTreePos', new THREE.InstancedBufferAttribute(treePos, 3));
    geom.setAttribute('aTrailMeta', new THREE.InstancedBufferAttribute(trailMeta, 4));
    geom.setAttribute('aRotAxis', new THREE.InstancedBufferAttribute(rotAxis, 4));
    geom.setAttribute('aSizeMeta', new THREE.InstancedBufferAttribute(sizeMeta, 4));
    geom.setAttribute('aTint', new THREE.InstancedBufferAttribute(tintAttr, 4));

    const [bx, by, bz] = CONFIG.giftBox.basePosition;

    this.uniforms = {
      uTime: { value: 0 },
      uMode: { value: 0.0 }, // 0 = 隐藏, 1 = 炸开/收回态, 2 = 开场彗尾流/星尘盘/聚树态
      uExplode: { value: 0.0 },
      uExplodeVel: { value: 0.0 },
      uExplodeDir: { value: 1.0 },
      uExplodeAge: { value: 0.0 },
      uImplodeRemain: { value: 1.0 },
      uTransTime: { value: 0.0 },
      uOrbFlight: { value: 0.0 },
      uTransDisc: { value: 0.0 },
      uTransGather: { value: 0.0 },
      uLight: { value: 1.0 },
      uLinearToSrgb: { value: 0.0 },
      uFocalDist: { value: 18.5 },
      uFovRad: { value: (CONFIG.camera.fov * Math.PI) / 180 },
      uViewport: { value: new THREE.Vector2(window.innerWidth, Math.max(1, window.innerHeight)) },
      uGiftOrigin: { value: new THREE.Vector3(bx, by + 0.16, bz) },
      uFingerPos: { value: new THREE.Vector3(0, 5.4, 0) },
      uFingerPush: { value: new THREE.Vector3(0, 0, 0) },
      uFingerRadius: { value: 5.5 }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthTest: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec2 aPolyUv;
        attribute vec3 aCosmicPos;
        attribute vec3 aTreePos;
        attribute vec4 aTrailMeta;
        attribute vec4 aRotAxis;
        attribute vec4 aSizeMeta;
        attribute vec4 aTint;

        uniform float uTime;
        uniform float uMode;
        uniform float uExplode;
        uniform float uExplodeVel;
        uniform float uExplodeDir;
        uniform float uExplodeAge;
        uniform float uImplodeRemain;
        uniform float uTransTime;
        uniform float uOrbFlight;
        uniform float uTransDisc;
        uniform float uTransGather;
        uniform float uFocalDist;
        uniform float uFovRad;
        uniform vec2 uViewport;
        uniform vec3 uGiftOrigin;
        uniform vec3 uFingerPos;
        uniform vec3 uFingerPush;
        uniform float uFingerRadius;

        varying vec2 vPolyUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        varying vec3 vTint;
        varying float vLifeAlpha;
        varying float vDof;
        varying float vImplodeSpark;
        varying float vKiteAsym;

        vec3 rotateAxisAngle(vec3 v, vec3 axis, float angle) {
          float c = cos(angle);
          float s = sin(angle);
          return v * c + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - c);
        }

        // 与 LightOrbEffect._getSpiralPoint 完全一致的 3D 螺旋轨线，确保开场碎片流紧跟光球彗尾
        vec3 evalOrbSpiral(float s) {
          float u = clamp(s, 0.0, 1.0);
          float turns = 1.15;
          float radialEnv = sin(u * 3.14159265);
          float radius = pow(max(0.0, radialEnv), 0.85) * 1.85;
          float angle = -u * turns * 6.2831853 + 1.5707963;
          float archY = sin(pow(u, 0.85) * 3.14159265) * 3.55;
          float baseBlendY = mix(uGiftOrigin.y, 0.38, u);
          float invU2 = (1.0 - u) * (1.0 - u);
          return vec3(
            uGiftOrigin.x * invU2 + cos(angle) * radius,
            baseBlendY + archY,
            uGiftOrigin.z * invU2 + sin(angle) * radius
          );
        }

        void main() {
          float seed = aSizeMeta.w;
          float isFg = aSizeMeta.z;
          vPolyUv = aPolyUv;
          vTint = aTint.rgb;
          vKiteAsym = aTint.w;

          vec3 center = aCosmicPos;
          vec3 velDir = vec3(0.0, 1.0, 0.0);
          float speedFactor = 0.0;
          float lifeAlpha = 0.0;
          float shrinkMul = 1.0;
          float implodeSpark = 0.0;

          if (uMode > 1.5) {
            // 开场模式：紧随光球彗尾形成细长螺旋碎片流（绝不炸满全屏） -> 随星尘盘柔和舒展成细螺旋带 -> 聚拢成树时先缩小变亮融入针叶
            float lag = aTrailMeta.x;
            float sampleS = clamp(uOrbFlight - lag, 0.0, 1.0);
            vec3 sp = evalOrbSpiral(sampleS);
            vec3 spPrev = evalOrbSpiral(max(0.0, sampleS - 0.015));
            vec3 spNext = evalOrbSpiral(min(1.0, sampleS + 0.015));
            vec3 tangent = normalize(spNext - spPrev + vec3(0.0001, 0.001, 0.0));
            vec3 sideA = normalize(cross(tangent, abs(tangent.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0)));
            vec3 sideB = normalize(cross(tangent, sideA));

            // 沿彗尾横向仅作窄带飘散（越靠尾梢略微舒展）
            float streamR = aTrailMeta.y * (0.28 + lag * 1.95);
            float streamAng = aTrailMeta.z + uTime * 0.65;
            vec3 streamPos = sp + sideA * (cos(streamAng) * streamR) + sideB * (sin(streamAng) * streamR);
            streamPos.y -= lag * 0.42;

            // 星尘盘阶段（t ≈ 5.0–6.3s）：细长碎片流顺势沿一条优雅旋臂舒展在星尘盘与粉色双环之间
            float discAng = aTrailMeta.w + uTime * 0.58;
            float discR = mix(1.15, 4.45, fract(seed * 3.7)) * (isFg > 0.5 ? 1.18 : 1.0);
            float discY = 0.35 + (isFg > 0.5 ? 1.45 : 0.45 + fract(seed * 7.3) * 1.15) + sin(uTime * 1.2 + seed * 19.0) * 0.16;
            vec3 discPos = vec3(cos(discAng) * discR, discY, sin(discAng) * discR);

            vec3 preGather = mix(streamPos, discPos, uTransDisc);

            // 聚拢成树：错峰沿螺旋收束，先缩小变亮成星火，再柔和融入针叶（不整片飞进树里）
            float stagger = clamp((uTransGather - seed * 0.34) / 0.66, 0.0, 1.0);
            float gEase = stagger * stagger * (3.0 - 2.0 * stagger);
            float swirl = sin(gEase * 3.14159265) * (2.8 + seed * 1.8);
            vec3 gatherPos = mix(preGather, aTreePos, gEase);
            float sc = cos(swirl);
            float ss = sin(swirl);
            gatherPos.xz = mat2(sc, -ss, ss, sc) * gatherPos.xz;

            center = gatherPos;

            // 运动速度方向与 1.5× 拉伸系数（彗尾飞行和聚拢加速时拉伸，盘面慢漂时恢复原状）
            vec3 gatherDir = normalize(aTreePos - preGather + vec3(0.001, 0.001, 0.0));
            velDir = normalize(mix(tangent, gatherDir, clamp(uTransGather * 2.0, 0.0, 1.0)));
            float flightSpd = smoothstep(0.02, 0.15, uOrbFlight) * (1.0 - uTransDisc) * 0.92;
            float gatherSpd = sin(gEase * 3.14159265) * 0.95;
            speedFactor = clamp(max(flightSpd, gatherSpd), 0.0, 1.0);

            // 生命周期：精确 0.3 秒淡入（从光球经过自身 lag 时刻起算）、0.5 秒淡出（聚拢末段融入针叶前）
            float birthT = 1.78 + lag * 2.55;
            float fadeIn = smoothstep(birthT, birthT + 0.30, uTransTime);
            float endT = 8.45 + seed * 1.05;
            float fadeOut = 1.0 - smoothstep(endT - 0.50, endT, uTransTime);
            lifeAlpha = fadeIn * fadeOut;

            // 聚拢成树先缩小再变亮化作针叶星芒
            shrinkMul = mix(1.0, 0.14, smoothstep(0.18, 0.84, stagger));
            implodeSpark = smoothstep(0.16, 0.65, stagger) * (1.0 - smoothstep(0.84, 1.0, stagger));
          } else if (uMode > 0.5) {
            // 炸开星云常驻态 & 握拳收回态
            float ex = clamp(uExplode, 0.0, 1.0);
            float orbitAng = uTime * (0.048 + seed * 0.028);
            float oc = cos(orbitAng);
            float os = sin(orbitAng);
            vec3 cPos = aCosmicPos;
            cPos.xz = mat2(oc, -os, os, oc) * cPos.xz;
            cPos.y += sin(uTime * 0.68 + seed * 29.0) * 0.24;

            // 响应手指/触摸滑动拨动星空波纹
            vec3 toFinger = cPos - uFingerPos;
            float fDist = length(toFinger);
            float fInfluence = exp(-(fDist * fDist) / max(1.0, uFingerRadius * uFingerRadius));
            cPos += uFingerPush * fInfluence * 0.85 * ex;

            if (uExplodeDir >= 0.0) {
              // 炸开外冲 + 0.3 秒平滑淡入（带轻度错峰，绝不突然冒出）
              float blastEase = smoothstep(0.0, 1.0, ex);
              float outSwirl = (1.0 - blastEase) * (1.6 + seed * 1.2);
              vec3 p = mix(aTreePos, cPos, blastEase);
              float sc = cos(outSwirl);
              float ss = sin(outSwirl);
              p.xz = mat2(sc, -ss, ss, sc) * p.xz;
              center = p;

              velDir = normalize(cPos - aTreePos + vec3(0.001, 0.001, 0.0));
              speedFactor = clamp(uExplodeVel * 0.85, 0.0, 1.0);

              float birthDelay = seed * 0.16;
              lifeAlpha = smoothstep(birthDelay, birthDelay + 0.30, uExplodeAge);
              shrinkMul = mix(0.35, 1.0, smoothstep(0.0, 0.38, ex));
            } else {
              // 握拳收回：先缩小、变亮成针叶星火，再在 0.5 秒内平滑淡出融入树体（绝不整片飞进树里）
              float gatherProgress = 1.0 - ex;
              float stagger = clamp((gatherProgress - seed * 0.26) / 0.74, 0.0, 1.0);
              float gEase = stagger * stagger * (3.0 - 2.0 * stagger);
              float swirl = sin(gEase * 3.14159265) * (3.0 + seed * 2.0);
              vec3 p = mix(cPos, aTreePos, gEase);
              float sc = cos(swirl);
              float ss = sin(swirl);
              p.xz = mat2(sc, -ss, ss, sc) * p.xz;
              center = p;

              velDir = normalize(aTreePos - cPos + vec3(0.001, 0.001, 0.0));
              speedFactor = clamp(uExplodeVel * 0.90, 0.0, 1.0);

              shrinkMul = mix(1.0, 0.14, smoothstep(0.12, 0.78, stagger));
              implodeSpark = smoothstep(0.12, 0.62, stagger) * (1.0 - smoothstep(0.82, 1.0, stagger));
              // 0.5 秒平滑淡出，在抵达树体前彻底化入针叶
              float remainFade = smoothstep(0.0, 0.50, uImplodeRemain - seed * 0.12);
              lifeAlpha = remainFade * (1.0 - smoothstep(0.82, 1.0, stagger));
            }
          }

          vec4 mvCenter = modelViewMatrix * vec4(center, 1.0);
          float camDist = max(1.8, -mvCenter.z);

          // 真实散景景深系数：离焦平面越远 coc 越大 -> 尺寸更大、更模糊、更透明；焦平面附近锐利
          float coc = clamp(abs(camDist - uFocalDist) / 9.2, 0.0, 1.0);
          vDof = coc;

          // 屏幕像素尺寸精确标定（90% 为 6–18px，10% 前景 20–28px），随散景柔和放大，收回时缩小
          float worldPerPx = (2.0 * camDist * tan(0.5 * uFovRad)) / max(1.0, uViewport.y);
          float perspMod = clamp(uFocalDist / camDist, 0.76, 1.24);
          float dofExpand = 1.0 + coc * 0.62;
          float targetPx = aSizeMeta.x * mix(perspMod, 1.0, isFg * 0.45) * dofExpand * shrinkMul;
          float worldLen = max(0.015, targetPx * worldPerPx);
          float worldWid = worldLen * aSizeMeta.y;

          vec3 localV = vec3(position.x * worldWid, position.y * worldLen, 0.0);
          vec3 localN = vec3(0.0, 0.0, 1.0);

          // 三维慢速翻滚旋转（决定正对镜头的 0.1s 瞬间白闪）
          float rotAngle = uTime * aRotAxis.w + seed * 6.2831853;
          vec3 rotV = rotateAxisAngle(localV, aRotAxis.xyz, rotAngle);
          vec3 rotN = normalize(rotateAxisAngle(localN, aRotAxis.xyz, rotAngle));

          // 快速运动时沿速度方向轻微拉伸（长度 ×1.5），慢下来自动恢复 1.0×
          vec3 alongVel = velDir * dot(rotV, velDir);
          rotV += alongVel * (0.50 * speedFactor);

          vec4 mvPos = modelViewMatrix * vec4(center + rotV, 1.0);
          vNormalView = normalize(normalMatrix * rotN);
          vViewDir = normalize(-mvPos.xyz);
          vLifeAlpha = lifeAlpha;
          vImplodeSpark = implodeSpark;

          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uLight;
        uniform float uLinearToSrgb;

        varying vec2 vPolyUv;
        varying vec3 vNormalView;
        varying vec3 vViewDir;
        varying vec3 vTint;
        varying float vLifeAlpha;
        varying float vDof;
        varying float vImplodeSpark;
        varying float vKiteAsym;

        void main() {
          if (vLifeAlpha < 0.004) discard;

          // 锐利尖菱形/风筝冰晶切面轮廓（dPoly = 1.0 为四条几何边缘）
          float yShift = vPolyUv.y - vKiteAsym;
          float topSpan = max(0.25, 1.0 - vKiteAsym);
          float botSpan = 1.0 + vKiteAsym;
          float yNorm = yShift >= 0.0 ? (yShift / topSpan) : (-yShift / botSpan);
          float dPoly = abs(vPolyUv.x) + yNorm;
          float edgeDist = 1.0 - dPoly;
          if (edgeDist < -0.06) discard;

          // 像素级抗锯齿与 1px 描边（焦平面附近锐利 1px，离焦越远散景越模糊）
          float pxStep = max(0.0008, fwidth(edgeDist));
          float signedPx = edgeDist / pxStep;
          float blurSpanPx = mix(1.0, 5.2, vDof);
          float mask = smoothstep(-blurSpanPx * 0.65, blurSpanPx * 0.75, signedPx);
          if (mask < 0.004) discard;

          float edgePx = max(0.0, signedPx);
          // 焦平面 1px 玻璃亮边，离焦时羽化成柔和散景环
          float rimSharpness = mix(1.05, 4.6, vDof);
          float rimLine = exp(-pow(edgePx / rimSharpness, 1.9)) * mask;

          // 极细微的玻璃切面中脊反光（焦平面可见、失焦淡出）
          float centerXpx = abs(vPolyUv.x) / max(0.0008, fwidth(vPolyUv.x));
          float innerCrease = exp(-pow(centerXpx / 1.15, 2.0)) * (1.0 - vDof) * 0.10 * mask;

          // 朝向镜头的方向性闪光：转到正对镜头瞬间（~0.1s 窄窗）闪出 2–3× 白光，其余时间克制偏暗
          vec3 N = normalize(vNormalView);
          vec3 V = normalize(vViewDir);
          float facing = abs(dot(N, V));
          float glint = pow(facing, 56.0);
          float quietLevel = 0.36 + 0.14 * facing;
          float flashBoost = quietLevel + glint * 2.45 + vImplodeSpark * 1.85;

          // 中间几乎透明（alpha 0.08–0.15），边缘 1px 亮白粉描边（alpha 0.70–0.90），离焦更透明
          float centerAlpha = mix(0.12, 0.08, vDof) * mask;
          float rimAlpha = mix(0.84, 0.34, vDof) * rimLine;
          // 收回成树缩小变亮时，内芯凝聚成一颗极小高亮点融入针叶
          float sparkCore = vImplodeSpark * exp(-dPoly * dPoly * 4.5) * 0.72 * mask;
          float baseAlpha = clamp(centerAlpha + rimAlpha + innerCrease + sparkCore, 0.0, 0.92);

          // 景深越远越透明
          float dofFade = mix(1.0, 0.42, vDof);
          float lightScale = 0.25 + 0.75 * uLight;
          float finalAlpha = baseAlpha * dofFade * vLifeAlpha * lightScale;
          if (finalAlpha < 0.004) discard;

          // 边缘亮白粉，内芯淡染四色，正对镜头瞬闪拉向纯白粉闪光
          vec3 rimWhitePink = mix(vTint, vec3(1.0, 0.94, 0.98), 0.68);
          vec3 col = mix(vTint * 0.72, rimWhitePink, clamp(rimLine * 1.15, 0.0, 1.0));
          col = mix(col, vec3(1.0, 0.98, 1.0), clamp(glint * 0.88 + vImplodeSpark * 0.72, 0.0, 0.94));
          col *= flashBoost * lightScale;

          if (uLinearToSrgb > 0.5) {
            col = pow(max(vec3(0.0), col), vec3(1.0 / 2.2));
          }
          gl_FragColor = vec4(col, finalAlpha);
        }
      `
    });

    this.mesh = new THREE.Mesh(geom, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    this.group.add(this.mesh);

    this._fingerPushVel = new THREE.Vector3();
    this._tmpLocalVec = new THREE.Vector3();
    this.activeCount = 0;
    this._introCount = maxIntro;
    this._explodedCount = maxExploded;
    this._explodeAgeSec = 0;
    this._implodeRemainSec = 0.88;
    this.setQuality(initialQuality);
  }

  setQuality(tier) {
    const ic = CONFIG.crystalShards?.introCounts;
    const ec = CONFIG.crystalShards?.explodedCounts;
    this._introCount = Math.min(this._maxCount, ic?.[tier] ?? (tier === 'low' ? 40 : tier === 'medium' ? 46 : 52));
    this._explodedCount = Math.min(this._maxCount, ec?.[tier] ?? (tier === 'low' ? 60 : tier === 'medium' ? 72 : 84));
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.high;
    this.uniforms.uLinearToSrgb.value = cfg.useBloom ? 0.0 : 1.0;
    this._syncInstanceCount();
  }

  _syncInstanceCount() {
    const mode = this.uniforms.uMode.value;
    const target = mode > 1.5 ? this._introCount : mode > 0.5 ? this._explodedCount : 0;
    this.mesh.geometry.instanceCount = target;
    this.activeCount = this.group.visible ? target : 0;
  }

  setViewportSize(width, height, fovDeg = CONFIG.camera.fov) {
    this.uniforms.uViewport.value.set(Math.max(1, Number(width) || 1280), Math.max(1, Number(height) || 800));
    this.uniforms.uFovRad.value = ((Number(fovDeg) || CONFIG.camera.fov) * Math.PI) / 180;
  }

  setLightLevel(baseLight01 = 1.0) {
    this.uniforms.uLight.value = Math.max(0.2, Math.min(1.0, Number(baseLight01) || 0.2));
  }

  /**
   * 开场转场驱动（40–60 片紧随光球彗尾流 -> 星尘盘旋臂舒展 -> 聚拢成树先缩亮再融入针叶）
   */
  setTransitionState({ transTime = 0, orbFlight = 0, disc = 0, gather = 0, active = false } = {}) {
    const show = Boolean(active);
    this.uniforms.uMode.value = show ? 2.0 : 0.0;
    this.uniforms.uTransTime.value = Number(transTime) || 0;
    this.uniforms.uOrbFlight.value = Math.max(0, Math.min(1, Number(orbFlight) || 0));
    this.uniforms.uTransDisc.value = Math.max(0, Math.min(1, Number(disc) || 0));
    this.uniforms.uTransGather.value = Math.max(0, Math.min(1, Number(gather) || 0));
    this.group.visible = show;
    this._syncInstanceCount();
  }

  /**
   * 主场景炸开星云与握拳收回驱动（60–100 片常驻星云，0.3s 淡入、0.5s 淡出，速度拉伸 ×1.5）
   */
  setExplodeState(explode01, vel = 0, dir = 1, { explodeAgeSec = null, implodeRemainSec = null } = {}) {
    const ex = Math.max(0, Math.min(1, Number(explode01) || 0));
    const show = ex > 0.004;
    this.uniforms.uMode.value = show ? 1.0 : 0.0;
    this.uniforms.uExplode.value = ex;
    this.uniforms.uExplodeVel.value = Math.max(0, Math.min(1.6, Number(vel) || 0));
    this.uniforms.uExplodeDir.value = dir < 0 ? -1.0 : 1.0;

    if (explodeAgeSec !== null && Number.isFinite(explodeAgeSec)) {
      this._explodeAgeSec = Math.max(0, explodeAgeSec);
      this.uniforms.uExplodeAge.value = this._explodeAgeSec;
    } else if (dir >= 0 && ex >= 0.99) {
      this._explodeAgeSec = 2.0;
      this.uniforms.uExplodeAge.value = 2.0;
    }

    if (implodeRemainSec !== null && Number.isFinite(implodeRemainSec)) {
      this._implodeRemainSec = Math.max(0, implodeRemainSec);
      this.uniforms.uImplodeRemain.value = this._implodeRemainSec;
    } else if (dir < 0) {
      this._implodeRemainSec = ex * (CONFIG.gestures.explode?.implodeDurationSec ?? 0.88);
      this.uniforms.uImplodeRemain.value = this._implodeRemainSec;
    } else {
      this._implodeRemainSec = 1.0;
      this.uniforms.uImplodeRemain.value = 1.0;
    }

    this.group.visible = show;
    this._syncInstanceCount();
  }

  applyCosmicFingerPush(worldPos, pushWorldVel) {
    if (!this.group.visible || !worldPos || !pushWorldVel) return;
    this.group.updateWorldMatrix(true, false);
    this._tmpLocalVec.copy(worldPos);
    this.group.worldToLocal(this._tmpLocalVec);
    this.uniforms.uFingerPos.value.copy(this._tmpLocalVec);
    this._fingerPushVel.lerp(pushWorldVel, 0.58);
    if (this._fingerPushVel.length() > 2.4) {
      this._fingerPushVel.setLength(2.4);
    }
    this.uniforms.uFingerPush.value.copy(this._fingerPushVel);
  }

  getActiveCount() {
    return this.group.visible ? this.activeCount : 0;
  }

  update(time, dt, treeYaw = 0) {
    if (!this.group.visible) return;
    this.uniforms.uTime.value = time;
    this.group.rotation.y = treeYaw;
    if (this._fingerPushVel.lengthSq() > 1e-5) {
      this._fingerPushVel.multiplyScalar(Math.exp(-dt * 4.0));
      if (this._fingerPushVel.lengthSq() <= 1e-5) {
        this._fingerPushVel.set(0, 0, 0);
      }
      this.uniforms.uFingerPush.value.copy(this._fingerPushVel);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
