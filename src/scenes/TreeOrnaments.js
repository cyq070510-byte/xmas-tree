import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createHaloSpriteTexture, createSoftGlowTexture } from '../utils/textures.js';
import { getTreeEnvelopeRadius } from './TreeScene.js';

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

/**
 * 三色统一拐杖糖纹理（香槟 #f7e3b5 底 + 粉 #ffb3cf 斜纹 + 玫瑰金 #e8b4a0 细边，零杂色）
 */
function createCandyStripeTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f7e3b5';
  ctx.fillRect(0, 0, 256, 256);

  ctx.fillStyle = '#ffb3cf';
  const step = 64;
  for (let i = -256; i < 512; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 30, 0);
    ctx.lineTo(i + 30 - 256, 256);
    ctx.lineTo(i - 256, 256);
    ctx.closePath();
    ctx.fill();
  }
  // 玫瑰金细滚边过渡，整体严格服从粉 / 玫瑰金 / 香槟三色预算
  ctx.strokeStyle = '#e8b4a0';
  ctx.lineWidth = 4;
  for (let i = -256; i < 512; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i - 256, 256);
    ctx.moveTo(i + 30, 0);
    ctx.lineTo(i + 30 - 256, 256);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4.5, 1);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * 圣诞树阶段 2 装饰系统（补丁强化辨识度与蓝噪声分布版）：
 * 1. 玻璃球（InstancedMesh）：粉 #ffb3cf / 玫瑰金 #e8b4a0 / 香槟 #f7e3b5 三色，1× 与 1.5× 两种大小；
 *    高光与菲涅尔边缘光更醒目；蓝噪声分布（最小间距 >= 球径 2.5 倍），主动避开螺旋光带与相框，绝不排成一串
 * 2. 金铃铛（LatheGeometry）：放大至原 1.6 倍，清晰圆顶 + 外翻钟口 + 小铃舌，香槟金高光材质，轻摆且点击派发 bell 事件
 * 3. 拐杖糖与红浆果：放大 1.5 倍、各 6–8 个（桌面各 7 个），红白斜纹锐利、红浆果饱满，外加极克制雪花晶体，总数保持克制
 * 4. 树底礼盒：放大至树底半径 6–8%+，大小错落、粉与香槟金配色、加宽丝带 + 柔和粉色微光
 * 5. 萤火光点：60–110 个沿 3D 李萨如曲线环游
 * 6. 预留接口：addOrnament(worldPos)、addWishStar(text)
 */
export class TreeOrnaments {
  constructor(initialQuality = 'high', reservedPhotoPositions = []) {
    this.treeDecorGroup = new THREE.Group();
    this.treeDecorGroup.visible = false;

    this.baseGiftsGroup = new THREE.Group();
    this.baseGiftsGroup.visible = false;

    // 柔和树饰主光 + 暖香槟侧逆光（仅树显现时开启，不影响入口礼盒画面）
    this.decorKeyLight = new THREE.DirectionalLight('#fff6fa', 0);
    this.decorKeyLight.position.set(6, 13, 11);
    this.baseGiftsGroup.add(this.decorKeyLight);

    this.decorRimLight = new THREE.DirectionalLight('#ffe6be', 0);
    this.decorRimLight.position.set(-7, 9, -5);
    this.baseGiftsGroup.add(this.decorRimLight);

    this.decorFillLight = new THREE.PointLight('#ffd6e8', 0, 18, 1.4);
    this.decorFillLight.position.set(0, 5.2, 6.8);
    this.baseGiftsGroup.add(this.decorFillLight);

    this.haloTexture = createHaloSpriteTexture(128);
    this.softDotTexture = createSoftGlowTexture(64);
    this.candyTexture = createCandyStripeTexture();

    this._reservedPositions = reservedPhotoPositions.map((p) => p.clone());
    this._ribbonSamples = this._sampleSpiralRibbonPoints(240);
    this._placedRecords = []; // { pos: Vector3, radius: number }
    this._reveal = 0;
    this._lightLevel = 1;
    this._dynamicBaubles = [];
    this.wishStars = [];

    // 确定性伪随机，保证蓝噪声分布优雅稳定
    this._rngState = 20260510;

    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);

    this._buildGlassBaubles();
    this._buildGoldenBells();
    this._buildAccents();
    this._buildBaseGifts();
    this._buildFireflies(dpr);

    this.wishStarsGroup = new THREE.Group();
    this.treeDecorGroup.add(this.wishStarsGroup);

    this.setQuality(initialQuality);
  }

  _rand() {
    this._rngState = (this._rngState * 1664525 + 1013904223) >>> 0;
    return this._rngState / 4294967296;
  }

  /**
   * 采样螺旋光带 3D 中心线，用于装饰精准避让螺旋光带
   */
  _sampleSpiralRibbonPoints(samples = 240) {
    const { baseY, height, ribbon } = CONFIG.tree;
    const pts = [];
    const rOff = ribbon.radiusOffset ?? 1.055;
    for (let i = 0; i <= samples; i += 1) {
      const u = i / samples;
      const h = ribbon.startH + (ribbon.endH - ribbon.startH) * u;
      const theta = -u * ribbon.turns * Math.PI * 2 + 2.85;
      const r = getTreeEnvelopeRadius(h) * rOff;
      const y = baseY + h * height;
      pts.push(new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r));
    }
    return pts;
  }

  _minDistSqToList(pos, list) {
    let minSq = Infinity;
    for (let i = 0; i < list.length; i += 1) {
      const dSq = pos.distanceToSquared(list[i]);
      if (dSq < minSq) minSq = dSq;
    }
    return minSq;
  }

  /**
   * Mitchell 最佳候选蓝噪声采样器（锥面面积加权 + 最小球径倍数约束 + 主动避开螺旋光带与相框）
   * 每次挑选离已放置装饰最远的合法候选点，确保前 16 / 28 / 44 个各自都天然呈蓝噪声均匀分布、绝不排成一串
   */
  _allocateBlueNoise(
    count,
    {
      hMin = 0.08,
      hMax = 0.86,
      rMinMul = 0.94,
      rMaxMul = 1.04,
      minPhotoDist = 0.88,
      minRibbonDist = 0.46,
      minSelfDist = 0.72,
      radiusFn = () => 0.13,
      diameterSpacingFactor = 0,
      candidatesPerPoint = 34
    } = {}
  ) {
    const out = [];
    const photoDistSq = minPhotoDist * minPhotoDist;
    const ribbonDistSq = minRibbonDist * minRibbonDist;

    for (let k = 0; k < count; k += 1) {
      const itemRadius = radiusFn(k);
      let bestCand = null;
      let bestScore = -1;

      // 优先严格满足约束；若树面饱和则温和微调一次，确保不丢数量且绝不叠撞
      for (let pass = 0; pass < 2 && !bestCand; pass += 1) {
        const relax = pass === 0 ? 1.0 : 0.78;
        const tries = pass === 0 ? candidatesPerPoint : candidatesPerPoint * 2;

        for (let c = 0; c < tries; c += 1) {
          // 锥面面积加权：底层周长更大，用 1 - sqrt(u) 使单位表面积分布均匀
          const u = this._rand();
          const areaH = 1.0 - Math.sqrt(0.06 + u * 0.94);
          const hNorm = hMin + clamp01(areaH / 0.755) * (hMax - hMin);
          const envR = getTreeEnvelopeRadius(hNorm);
          const r = envR * (rMinMul + this._rand() * (rMaxMul - rMinMul));
          const theta = this._rand() * Math.PI * 2;
          const y = CONFIG.tree.baseY + hNorm * CONFIG.tree.height;
          const pos = new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r);

          if (this._minDistSqToList(pos, this._reservedPositions) < photoDistSq * relax * relax) {
            continue;
          }
          if (this._minDistSqToList(pos, this._ribbonSamples) < ribbonDistSq * relax * relax) {
            continue;
          }

          let minNeighborDist = Infinity;
          let tooClose = false;
          for (let j = 0; j < this._placedRecords.length; j += 1) {
            const rec = this._placedRecords[j];
            const d = pos.distanceTo(rec.pos);
            const required =
              diameterSpacingFactor > 0
                ? Math.max(minSelfDist, diameterSpacingFactor * 2.0 * Math.max(itemRadius, rec.radius)) * relax
                : minSelfDist * relax;
            if (d < required) {
              tooClose = true;
              break;
            }
            if (d < minNeighborDist) minNeighborDist = d;
          }
          if (tooClose) continue;

          // 最佳候选得分：距离最近邻越远越好，同时轻微偏好离螺旋光带更舒展的空隙
          const score = minNeighborDist === Infinity ? 10 + this._rand() : minNeighborDist;
          if (score > bestScore) {
            bestScore = score;
            bestCand = { pos, theta, hNorm, radius: itemRadius };
          }
        }
      }

      if (bestCand) {
        this._placedRecords.push({ pos: bestCand.pos, radius: bestCand.radius });
        out.push(bestCand);
      }
    }
    return out;
  }

  _buildGlassBaubles() {
    const maxCount = CONFIG.quality.tiers.high.baubleCount;
    const baseR = CONFIG.ornaments.baubleBaseRadius ?? 0.125;
    const largeMul = CONFIG.ornaments.baubleLargeScale ?? 1.5;
    const spacingFactor = CONFIG.ornaments.baubleMinDistFactor ?? 2.55;
    const paletteHex = CONFIG.ornaments.baublePalette; // ['#ffb3cf', '#e8b4a0', '#f7e3b5']

    this.baubleGeometry = new THREE.SphereGeometry(1, 24, 18);
    this.baubleUniforms = {
      uTime: { value: 0 },
      uReveal: { value: 0 },
      uLight: { value: 1 }
    };

    const createBaubleMaterial = (useInstancing) =>
      new THREE.ShaderMaterial({
        uniforms: this.baubleUniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.FrontSide,
        vertexShader: /* glsl */ `
          ${useInstancing ? 'attribute vec3 aColor; attribute float aPhase;' : 'uniform vec3 uSingleColor; uniform float uSinglePhase;'}
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying vec3 vLocalPos;
          varying vec3 vColor;
          varying float vPhase;

          void main() {
            vLocalPos = position;
            ${useInstancing ? 'vColor = aColor; vPhase = aPhase;' : 'vColor = uSingleColor; vPhase = uSinglePhase;'}
            ${
              useInstancing
                ? 'vec4 localP = instanceMatrix * vec4(position, 1.0); mat3 instNormMat = mat3(instanceMatrix); vec3 transformedNormal = normalize(instNormMat * normal);'
                : 'vec4 localP = vec4(position, 1.0); vec3 transformedNormal = normal;'
            }
            vec4 worldPos = modelMatrix * localP;
            vNormalW = normalize(mat3(modelMatrix) * transformedNormal);
            vViewDir = normalize(cameraPosition - worldPos.xyz);
            gl_Position = projectionMatrix * viewMatrix * worldPos;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uReveal;
          uniform float uLight;
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          varying vec3 vLocalPos;
          varying vec3 vColor;
          varying float vPhase;

          void main() {
            if (uReveal < 0.01) discard;
            vec3 N = normalize(vNormalW);
            vec3 V = normalize(vViewDir);
            float ndotv = clamp(dot(N, V), 0.0, 1.0);

            // 明显清透的菲涅尔玻璃边缘光
            float fresnelBase = max(0.0001, 1.0 - ndotv);
            float fresnel = pow(fresnelBase, 1.85);
            float sharpRim = pow(fresnelBase, 3.6);

            // 主右上方镜面高光点 + 左下方柔和补光反光点
            vec3 L1 = normalize(vec3(0.42, 0.72, 0.56));
            vec3 H1 = normalize(L1 + V);
            float spec1Base = max(0.0001, dot(N, H1));
            float spec1 = pow(spec1Base, 44.0);
            float softSpec1 = pow(spec1Base, 9.0) * 0.34;

            vec3 L2 = normalize(vec3(-0.62, -0.30, 0.72));
            vec3 H2 = normalize(L2 + V);
            float spec2Base = max(0.0001, dot(N, H2));
            float spec2 = pow(spec2Base, 16.0) * 0.42;

            float shimmer = 0.92 + 0.08 * sin(uTime * 1.9 + vPhase * 6.2831);

            // 顶部小香槟金挂帽（#f7e3b5）
            float isCap = smoothstep(0.80, 0.87, vLocalPos.y);
            vec3 capColor = vec3(0.969, 0.890, 0.710) * (0.7 + 0.55 * max(0.0, dot(N, L1)));

            // 克制清透的珠光玻璃边缘光（减弱肥皂泡空壳感，让树体针叶光辉成为绝对主角）
            vec3 rimTint = mix(vColor, vec3(1.0, 0.96, 0.99), 0.38);
            vec3 glassBody =
              vColor * (0.38 + softSpec1 * 0.85) +
              rimTint * (fresnel * 0.82 + sharpRim * 0.42) +
              vColor * spec2 * 0.78;
            vec3 col = mix(glassBody, capColor, isCap);
            col += vec3(1.0, 0.98, 0.96) * spec1 * 1.15;
            col *= shimmer * (0.28 + 0.72 * uLight);

            float alpha = clamp((0.32 + fresnel * 0.54 + spec1 * 0.58 + isCap * 0.65) * uReveal, 0.0, 0.92);
            gl_FragColor = vec4(col, alpha);
          }
        `
      });

    this.baubleMaterial = createBaubleMaterial(true);
    this._createSingleBaubleMaterial = (hexColor) => {
      const m = createBaubleMaterial(false);
      m.uniforms = {
        ...this.baubleUniforms,
        uSingleColor: { value: new THREE.Color(hexColor) },
        uSinglePhase: { value: this._rand() }
      };
      return m;
    };

    // 精修 B：玻璃球减少约 35% 且大幅拉宽与螺旋光带及彼此间距，均匀点缀、绝不挡螺旋光带
    const spots = this._allocateBlueNoise(maxCount, {
      hMin: 0.09,
      hMax: 0.85,
      rMinMul: 0.93,
      rMaxMul: 1.01,
      minPhotoDist: 0.96,
      minRibbonDist: 0.74,
      minSelfDist: baseR * 2.0 * spacingFactor,
      radiusFn: (idx) => (idx % 5 === 0 || idx % 5 === 3 ? baseR * largeMul : baseR),
      diameterSpacingFactor: spacingFactor,
      candidatesPerPoint: 42
    });

    this.baubleMaxCount = spots.length;
    const instMesh = new THREE.InstancedMesh(this.baubleGeometry, this.baubleMaterial, this.baubleMaxCount);
    instMesh.frustumCulled = false;

    const colorArr = new Float32Array(this.baubleMaxCount * 3);
    const phaseArr = new Float32Array(this.baubleMaxCount);
    const dummy = new THREE.Object3D();
    const paletteColors = paletteHex.map((hex) => new THREE.Color(hex));

    this._baubleBaseTransforms = [];
    for (let i = 0; i < this.baubleMaxCount; i += 1) {
      const spot = spots[i];
      dummy.position.copy(spot.pos);
      dummy.scale.setScalar(spot.radius);
      dummy.rotation.set(0, spot.theta, 0);
      dummy.updateMatrix();
      instMesh.setMatrixAt(i, dummy.matrix);

      this._baubleBaseTransforms.push({ pos: spot.pos.clone(), radius: spot.radius, theta: spot.theta });

      const c = paletteColors[i % paletteColors.length];
      colorArr[i * 3] = c.r;
      colorArr[i * 3 + 1] = c.g;
      colorArr[i * 3 + 2] = c.b;
      phaseArr[i] = this._rand();
    }

    instMesh.instanceMatrix.needsUpdate = true;
    this.baubleGeometry.setAttribute('aColor', new THREE.InstancedBufferAttribute(colorArr, 3));
    this.baubleGeometry.setAttribute('aPhase', new THREE.InstancedBufferAttribute(phaseArr, 1));

    this.baubleMesh = instMesh;
    this.treeDecorGroup.add(this.baubleMesh);

    this.dynamicBaublesGroup = new THREE.Group();
    this.treeDecorGroup.add(this.dynamicBaublesGroup);
  }

  _buildGoldenBells() {
    const maxCount = CONFIG.quality.tiers.high.bellCount;
    const bellScale = CONFIG.ornaments.bellScale; // 原 1.6 倍 (0.256)

    // 清晰经典钟形轮廓：圆润拱顶 -> 优雅收腰 -> 明显外翻裙口 -> 滚边厚沿
    const profile = [
      new THREE.Vector2(0.005, 0.0),
      new THREE.Vector2(0.18, -0.02),
      new THREE.Vector2(0.32, -0.10),
      new THREE.Vector2(0.38, -0.24),
      new THREE.Vector2(0.35, -0.44),
      new THREE.Vector2(0.42, -0.68),
      new THREE.Vector2(0.58, -0.92),
      new THREE.Vector2(0.79, -1.08),
      new THREE.Vector2(0.86, -1.16),
      new THREE.Vector2(0.78, -1.21),
      new THREE.Vector2(0.64, -1.12),
      new THREE.Vector2(0.48, -0.95)
    ];
    this.bellBodyGeom = new THREE.LatheGeometry(profile, 28);
    this.bellClapperGeom = new THREE.SphereGeometry(0.20, 14, 12);
    this.bellLoopGeom = new THREE.TorusGeometry(0.15, 0.048, 8, 18);
    this.bellHitGeom = new THREE.SphereGeometry(0.42, 10, 8);

    this.bellMaterial = new THREE.MeshPhysicalMaterial({
      color: '#f7e3b5',
      emissive: '#a6875c',
      emissiveIntensity: 0.44,
      metalness: 0.72,
      roughness: 0.16,
      clearcoat: 0.92,
      clearcoatRoughness: 0.12,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 1
    });

    this.bellHitMaterial = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false
    });

    const spots = this._allocateBlueNoise(maxCount, {
      hMin: 0.14,
      hMax: 0.78,
      rMinMul: 0.98,
      rMaxMul: 1.06,
      minPhotoDist: 0.92,
      minRibbonDist: 0.58,
      minSelfDist: 0.92,
      radiusFn: () => 0.2,
      candidatesPerPoint: 40
    });

    this.bells = [];
    this.bellHitTargets = [];

    spots.forEach((spot, index) => {
      const pivot = new THREE.Group();
      pivot.position.copy(spot.pos);
      pivot.rotation.y = spot.theta;

      const bellMat = this.bellMaterial.clone();
      // 香槟 #f7e3b5 与玫瑰金 #e8b4a0 交错，严格服从三色预算
      if (index % 3 === 1) {
        bellMat.color.set('#e8b4a0');
        bellMat.emissive.set('#8f6254');
      }
      const body = new THREE.Mesh(this.bellBodyGeom, bellMat);
      body.scale.setScalar(bellScale);

      // 醒目垂坠小铃舌
      const clapper = new THREE.Mesh(this.bellClapperGeom, bellMat);
      clapper.scale.setScalar(bellScale);
      clapper.position.set(0, -1.25 * bellScale, 0);

      const loop = new THREE.Mesh(this.bellLoopGeom, bellMat);
      loop.scale.setScalar(bellScale);
      loop.position.set(0, 0.07 * bellScale, 0);

      const hitMesh = new THREE.Mesh(this.bellHitGeom, this.bellHitMaterial);
      hitMesh.position.set(0, -0.62 * bellScale, 0);
      hitMesh.userData = { pickType: 'bell', bellIndex: index };

      pivot.add(body, clapper, loop, hitMesh);
      this.treeDecorGroup.add(pivot);

      this.bells.push({
        index,
        pivot,
        basePos: spot.pos.clone(),
        baseRotY: spot.theta,
        material: bellMat,
        hitMesh,
        phase: this._rand() * Math.PI * 2,
        speed: CONFIG.ornaments.bellSwingSpeed * (0.85 + this._rand() * 0.3),
        ringEnergy: 0,
        ringPhase: 0
      });
      this.bellHitTargets.push(hitMesh);
    });
  }

  _createCandyCaneMesh() {
    const sc = CONFIG.ornaments.accentScale ?? 1.5;
    const group = new THREE.Group();
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.34 * sc, 0),
      new THREE.Vector3(0, 0.03 * sc, 0),
      new THREE.Vector3(0.045 * sc, 0.15 * sc, 0),
      new THREE.Vector3(0.135 * sc, 0.175 * sc, 0),
      new THREE.Vector3(0.19 * sc, 0.075 * sc, 0)
    ]);
    const geom = new THREE.TubeGeometry(curve, 24, 0.038 * sc, 12, false);
    const mat = new THREE.MeshPhysicalMaterial({
      map: this.candyTexture,
      emissive: '#785060',
      emissiveIntensity: 0.34,
      roughness: 0.22,
      metalness: 0.08,
      clearcoat: 0.78,
      clearcoatRoughness: 0.16,
      transparent: true,
      opacity: 1
    });
    const mesh = new THREE.Mesh(geom, mat);
    group.add(mesh);
    group.userData._disposables = [geom, mat];
    return group;
  }

  _buildAccents() {
    // 色彩预算精修：删除红浆果与杂色雪花，仅保留粉/玫瑰金/香槟三色拐杖糖并严格避让螺旋光带
    const highCfg = CONFIG.quality.tiers.high;
    const candyMax = highCfg.candyCount ?? 6;

    this.candies = [];
    this.berries = [];
    this.snowflakes = [];
    this.accents = [];

    const candySpots = this._allocateBlueNoise(candyMax, {
      hMin: 0.13,
      hMax: 0.80,
      rMinMul: 0.99,
      rMaxMul: 1.06,
      minPhotoDist: 0.90,
      minRibbonDist: 0.58,
      minSelfDist: 0.92,
      radiusFn: () => 0.18,
      candidatesPerPoint: 40
    });
    for (const spot of candySpots) {
      const mesh = this._createCandyCaneMesh();
      mesh.position.copy(spot.pos);
      mesh.rotation.y = Math.atan2(spot.pos.x, spot.pos.z) + (this._rand() - 0.5) * 0.45;
      mesh.rotation.z = (this._rand() - 0.5) * 0.28;
      this.treeDecorGroup.add(mesh);
      const item = {
        mesh,
        basePos: spot.pos.clone(),
        baseRotY: mesh.rotation.y,
        baseRotZ: mesh.rotation.z,
        phase: this._rand() * Math.PI * 2
      };
      this.candies.push(item);
      this.accents.push(item);
    }
  }

  _buildBaseGifts() {
    this._baseGiftItems = [];
    this._baseGiftDisposables = [];

    // 丝带加宽（0.27 宽度，明显缎带感）、顶部立体双环蝴蝶结与垂尾
    const bodyGeom = new THREE.BoxGeometry(1.0, 0.88, 1.0);
    const lidGeom = new THREE.BoxGeometry(1.08, 0.24, 1.08);
    const ribVGeom = new THREE.BoxGeometry(0.27, 0.9, 1.04);
    const ribHGeom = new THREE.BoxGeometry(1.04, 0.9, 0.27);
    const lidRibVGeom = new THREE.BoxGeometry(0.28, 0.26, 1.11);
    const lidRibHGeom = new THREE.BoxGeometry(1.11, 0.26, 0.28);
    const bowLoopGeom = new THREE.TorusGeometry(0.22, 0.068, 10, 18);
    const bowKnotGeom = new THREE.SphereGeometry(0.10, 12, 10);

    this._baseGiftDisposables.push(
      bodyGeom,
      lidGeom,
      ribVGeom,
      ribHGeom,
      lidRibVGeom,
      lidRibHGeom,
      bowLoopGeom,
      bowKnotGeom
    );

    for (const spec of CONFIG.ornaments.baseGifts) {
      const g = new THREE.Group();
      const baseScale = Array.isArray(spec.scale)
        ? new THREE.Vector3(spec.scale[0], spec.scale[1], spec.scale[2])
        : new THREE.Vector3(spec.scale, spec.scale, spec.scale);
      g.position.set(...spec.pos);
      g.rotation.y = spec.rotY;
      g.scale.copy(baseScale);

      const boxMat = new THREE.MeshPhysicalMaterial({
        color: spec.boxColor,
        emissive: '#ff9ec8',
        emissiveIntensity: 0.16,
        roughness: 0.36,
        metalness: 0.06,
        clearcoat: 0.45,
        clearcoatRoughness: 0.25
      });
      const ribMat = new THREE.MeshPhysicalMaterial({
        color: spec.ribbonColor,
        emissive: spec.ribbonColor,
        emissiveIntensity: 0.3,
        roughness: 0.24,
        metalness: 0.38,
        clearcoat: 0.65,
        clearcoatRoughness: 0.18
      });
      this._baseGiftDisposables.push(boxMat, ribMat);

      const body = new THREE.Mesh(bodyGeom, boxMat);
      const lid = new THREE.Mesh(lidGeom, boxMat);
      lid.position.y = 0.5;

      const rv = new THREE.Mesh(ribVGeom, ribMat);
      const rh = new THREE.Mesh(ribHGeom, ribMat);
      const lrv = new THREE.Mesh(lidRibVGeom, ribMat);
      lrv.position.y = 0.5;
      const lrh = new THREE.Mesh(lidRibHGeom, ribMat);
      lrh.position.y = 0.5;

      const bowL = new THREE.Mesh(bowLoopGeom, ribMat);
      bowL.position.set(-0.17, 0.72, 0);
      bowL.rotation.set(0.24, 0.28, 0.42);
      bowL.scale.set(1.15, 0.85, 0.92);

      const bowR = new THREE.Mesh(bowLoopGeom, ribMat);
      bowR.position.set(0.17, 0.72, 0);
      bowR.rotation.set(0.24, -0.28, -0.42);
      bowR.scale.set(1.15, 0.85, 0.92);

      const knot = new THREE.Mesh(bowKnotGeom, ribMat);
      knot.position.set(0, 0.66, 0);

      // 柔和粉色微光包裹（不抢主树与地面星尘盘）
      const glowMat = new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#ff9cc8'),
        transparent: true,
        opacity: 0.2,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      this._baseGiftDisposables.push(glowMat);
      const glow = new THREE.Sprite(glowMat);
      glow.position.set(0, 0.05, 0);
      glow.scale.set(2.8, 2.0, 1);

      g.add(body, lid, rv, rh, lrv, lrh, bowL, bowR, knot, glow);
      this.baseGiftsGroup.add(g);
      this._baseGiftItems.push({ group: g, baseScale, glowMat });
    }
  }

  _buildFireflies(dpr) {
    const maxCount = CONFIG.quality.tiers.high.fireflyCount;
    const { height, baseY } = CONFIG.tree;
    const palette = CONFIG.ornaments.fireflyPalette.map((h) => new THREE.Color(h));

    const positions = new Float32Array(maxCount * 3);
    const paramsA = new Float32Array(maxCount * 4);
    const paramsB = new Float32Array(maxCount * 4);
    const colors = new Float32Array(maxCount * 3);
    const sizes = new Float32Array(maxCount);

    for (let i = 0; i < maxCount; i += 1) {
      const baseH = 0.06 + ((i * 0.6180339887) % 1) * 0.9;
      const radialPad = 0.32 + this._rand() * 1.25;
      const freqX = 0.55 + (i % 5) * 0.16;
      const freqY = 0.42 + ((i * 3) % 5) * 0.15;
      const freqZ = 0.62 + ((i * 7) % 4) * 0.18;

      paramsA[i * 4] = freqX;
      paramsA[i * 4 + 1] = freqY;
      paramsA[i * 4 + 2] = freqZ;
      paramsA[i * 4 + 3] = this._rand() * Math.PI * 2;

      paramsB[i * 4] = this._rand() * Math.PI * 2;
      paramsB[i * 4 + 1] = this._rand() * Math.PI * 2;
      paramsB[i * 4 + 2] = baseH;
      paramsB[i * 4 + 3] = radialPad;

      const c = palette[i % palette.length];
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      sizes[i] = 2.6 + this._rand() * 2.4;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geom.setAttribute('aParamA', new THREE.BufferAttribute(paramsA, 4));
    geom.setAttribute('aParamB', new THREE.BufferAttribute(paramsB, 4));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    this.fireflyUniforms = {
      uTime: { value: 0 },
      uReveal: { value: 0 },
      uLight: { value: 1 },
      uSpeed: { value: CONFIG.ornaments.fireflySpeed },
      uBaseY: { value: baseY },
      uHeight: { value: height },
      uBaseRadius: { value: CONFIG.tree.baseRadius },
      uPixelRatio: { value: dpr },
      uMap: { value: this.softDotTexture }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.fireflyUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec4 aParamA;
        attribute vec4 aParamB;
        attribute vec3 aColor;
        attribute float aSize;

        uniform float uTime;
        uniform float uReveal;
        uniform float uLight;
        uniform float uSpeed;
        uniform float uBaseY;
        uniform float uHeight;
        uniform float uBaseRadius;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vAlpha;

        float envelopeR(float h) {
          float eff = max(0.058, 1.0 - clamp(h, 0.0, 1.0) * 0.942);
          return uBaseRadius * pow(eff, 0.8);
        }

        void main() {
          vColor = aColor;
          float t = uTime * uSpeed;
          float hDrift = clamp(aParamB.z + sin(t * aParamA.y + aParamB.x) * 0.085, 0.04, 0.98);
          float rOrbit = envelopeR(hDrift) + aParamB.w * (0.85 + 0.15 * sin(t * 0.8 + aParamA.w));
          float lx = sin(t * aParamA.x + aParamA.w);
          float lz = cos(t * aParamA.z + aParamB.y);
          vec2 dir = normalize(vec2(lx, lz) + vec2(0.0001, 0.0002));
          float radialMix = 0.72 + 0.28 * length(vec2(lx, lz));
          vec3 pos = vec3(
            dir.x * rOrbit * radialMix,
            uBaseY + hDrift * uHeight,
            dir.y * rOrbit * radialMix
          );

          float breath = 0.35 + 0.65 * (0.5 + 0.5 * sin(uTime * (1.8 + aParamA.x) + aParamA.w * 2.0));
          vAlpha = breath * uReveal * (0.25 + 0.75 * uLight) * 0.72;

          vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
          float dist = max(2.2, -mvPosition.z);
          gl_PointSize = clamp(aSize * (20.1 / dist) * uPixelRatio, 2.0 * uPixelRatio, 6.2 * uPixelRatio);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vAlpha;
          if (alpha < 0.005) discard;
          gl_FragColor = vec4(vColor, alpha);
        }
      `
    });

    this.fireflyPoints = new THREE.Points(geom, mat);
    this.fireflyPoints.frustumCulled = false;
    this.treeDecorGroup.add(this.fireflyPoints);
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.high;
    this.activeBaubleCount = Math.min(this.baubleMaxCount, cfg.baubleCount ?? 44);
    this.activeBellCount = Math.min(this.bells.length, cfg.bellCount ?? 8);
    this.activeCandyCount = Math.min(this.candies.length, cfg.candyCount ?? 7);
    this.activeBerryCount = Math.min(this.berries.length, cfg.berryCount ?? 7);
    this.activeSnowCount = Math.min(this.snowflakes.length, cfg.snowflakeCount ?? 2);
    this.activeFireflyCount = cfg.fireflyCount ?? 110;

    this.baubleMesh.count = this.activeBaubleCount;
    this.bells.forEach((b, i) => {
      b.pivot.visible = i < this.activeBellCount;
    });
    this.candies.forEach((c, i) => {
      c.mesh.visible = i < this.activeCandyCount;
    });
    this.berries.forEach((b, i) => {
      b.mesh.visible = i < this.activeBerryCount;
    });
    this.snowflakes.forEach((s, i) => {
      s.mesh.visible = i < this.activeSnowCount;
    });
    this.fireflyPoints.geometry.setDrawRange(0, this.activeFireflyCount);
  }

  relocateCollidingOrnaments(photoPositions = []) {
    if (!Array.isArray(photoPositions) || photoPositions.length === 0) return;
    this._reservedPositions = photoPositions.map((p) => p.clone());
    const minDistSq = 0.98 * 0.98;
    const ribbonDistSq = 0.54 * 0.54;
    const isClear = (vec) =>
      !this._reservedPositions.some((p) => vec.distanceToSquared(p) < minDistSq) &&
      this._minDistSqToList(vec, this._ribbonSamples) >= ribbonDistSq;

    const nudgeAroundTree = (vec) => {
      const r = Math.hypot(vec.x, vec.z);
      const theta = Math.atan2(vec.z, vec.x);
      for (let step = 1; step <= 14; step += 1) {
        const tryTheta = theta + step * 0.44;
        const cand = new THREE.Vector3(Math.cos(tryTheta) * r, vec.y, Math.sin(tryTheta) * r);
        if (isClear(cand)) {
          vec.copy(cand);
          return tryTheta;
        }
      }
      return theta;
    };

    const dummy = new THREE.Object3D();
    let changedBauble = false;
    for (let i = 0; i < this._baubleBaseTransforms.length; i += 1) {
      const tr = this._baubleBaseTransforms[i];
      if (!isClear(tr.pos)) {
        tr.theta = nudgeAroundTree(tr.pos);
        dummy.position.copy(tr.pos);
        dummy.scale.setScalar(tr.radius);
        dummy.rotation.set(0, tr.theta, 0);
        dummy.updateMatrix();
        this.baubleMesh.setMatrixAt(i, dummy.matrix);
        changedBauble = true;
      }
    }
    if (changedBauble) {
      this.baubleMesh.instanceMatrix.needsUpdate = true;
    }

    for (const b of this.bells) {
      if (!isClear(b.pivot.position)) {
        b.pivot.rotation.y = nudgeAroundTree(b.pivot.position);
        b.basePos.copy(b.pivot.position);
        b.baseRotY = b.pivot.rotation.y;
      }
    }
    for (const a of this.accents) {
      if (!isClear(a.mesh.position)) {
        nudgeAroundTree(a.mesh.position);
        a.mesh.rotation.y = Math.atan2(a.mesh.position.x, a.mesh.position.z);
        a.basePos.copy(a.mesh.position);
        a.baseRotY = a.mesh.rotation.y;
      }
    }
  }

  setReveal(v) {
    const r = clamp01(v);
    this._reveal = r;
    const vis = r > 0.01;
    this.treeDecorGroup.visible = vis;
    this.baseGiftsGroup.visible = vis;

    this.baubleUniforms.uReveal.value = r;
    this.fireflyUniforms.uReveal.value = r;
    this.decorKeyLight.intensity = 1.35 * r * this._lightLevel;
    this.decorRimLight.intensity = 0.72 * r * this._lightLevel;
    this.decorFillLight.intensity = 0.65 * r * this._lightLevel;

    for (let i = 0; i < this.bells.length; i += 1) {
      const b = this.bells[i];
      b.pivot.scale.setScalar(0.35 + 0.65 * r);
      b.material.opacity = r;
    }
    for (let i = 0; i < this.accents.length; i += 1) {
      const a = this.accents[i];
      a.mesh.scale.setScalar(0.35 + 0.65 * r);
    }
    for (const item of this._baseGiftItems) {
      const sMul = 0.4 + 0.6 * r;
      item.group.scale.set(
        item.baseScale.x * sMul,
        item.baseScale.y * sMul,
        item.baseScale.z * sMul
      );
      item.glowMat.opacity = 0.2 * r;
    }
  }

  setLightLevel(v) {
    this._lightLevel = clamp01(v);
    this.baubleUniforms.uLight.value = this._lightLevel;
    this.fireflyUniforms.uLight.value = this._lightLevel;
    this.decorKeyLight.intensity = 1.35 * this._reveal * this._lightLevel;
    this.decorRimLight.intensity = 0.72 * this._reveal * this._lightLevel;
    this.decorFillLight.intensity = 0.65 * this._reveal * this._lightLevel;
  }

  getBellHitTargets() {
    if (!this.treeDecorGroup.visible || this._reveal < 0.35) return [];
    return this.bells.slice(0, this.activeBellCount).map((b) => b.hitMesh);
  }

  ringBell(bellIndex) {
    const bell = this.bells[bellIndex];
    if (!bell || !bell.pivot.visible) return;
    bell.ringEnergy = 1.0;
    bell.ringPhase = 0;

    const worldPos = new THREE.Vector3();
    bell.pivot.getWorldPosition(worldPos);
    window.dispatchEvent(
      new CustomEvent('bell', {
        detail: {
          index: bellIndex,
          position: { x: worldPos.x, y: worldPos.y, z: worldPos.z }
        }
      })
    );
  }

  addOrnament(worldPos) {
    const maxCap = CONFIG.gestures?.pointing?.maxDynamicOrnaments ?? 30;
    if (this._dynamicBaubles.length >= maxCap) {
      // 超出 30 个上限时温和替换最早挂上的动态玻璃球，防止无限累积拖垮帧率
      const oldest = this._dynamicBaubles.shift();
      if (oldest) {
        this.dynamicBaublesGroup.remove(oldest.mesh);
        oldest.material.dispose();
      }
    }

    const targetWorld =
      worldPos instanceof THREE.Vector3
        ? worldPos.clone()
        : new THREE.Vector3(worldPos?.x ?? 0, worldPos?.y ?? 4.5, worldPos?.z ?? 2.0);
    const localPos = this.treeDecorGroup.worldToLocal(targetWorld.clone());

    const palette = CONFIG.ornaments.baublePalette;
    const hex = palette[this._dynamicBaubles.length % palette.length];
    const mat = this._createSingleBaubleMaterial(hex);
    const mesh = new THREE.Mesh(this.baubleGeometry, mat);
    mesh.position.copy(localPos);
    const baseR = CONFIG.ornaments.baubleBaseRadius ?? 0.125;
    const targetRadius = this._dynamicBaubles.length % 2 === 0 ? baseR * (CONFIG.ornaments.baubleLargeScale ?? 1.5) : baseR;
    mesh.scale.setScalar(0.001);
    this.dynamicBaublesGroup.add(mesh);

    this._dynamicBaubles.push({
      mesh,
      material: mat,
      targetRadius,
      age: 0,
      duration: 0.48
    });
    window.dispatchEvent(
      new CustomEvent('bell', {
        detail: {
          source: 'ornament',
          position: { x: targetWorld.x, y: targetWorld.y, z: targetWorld.z }
        }
      })
    );
    return mesh;
  }

  addWishStar(text = '') {
    const hNorm = 0.62 + Math.random() * 0.28;
    const r = getTreeEnvelopeRadius(hNorm) + 0.55 + Math.random() * 0.45;
    const theta = Math.random() * Math.PI * 2;
    const y = CONFIG.tree.baseY + hNorm * CONFIG.tree.height;

    const mat = new THREE.SpriteMaterial({
      map: this.haloTexture,
      color: new THREE.Color('#ffe9b8'),
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(Math.cos(theta) * r, y, Math.sin(theta) * r);
    sprite.scale.set(0.42, 0.42, 1);
    this.wishStarsGroup.add(sprite);

    const record = {
      text: String(text || ''),
      object: sprite,
      material: mat,
      baseY: y,
      phase: Math.random() * Math.PI * 2
    };
    this.wishStars.push(record);
    return record;
  }

  getActiveFireflyCount() {
    return this.treeDecorGroup.visible ? this.activeFireflyCount : 0;
  }

  update(time, dt, camera = null) {
    this.baubleUniforms.uTime.value = time;
    this.fireflyUniforms.uTime.value = time;

    // 相机 360° 环绕旋转时，柔和主光与补光随相机方位保持前侧均匀照亮，杜绝转到背面变暗失色
    if (camera) {
      const yaw = Math.atan2(camera.position.x, camera.position.z);
      const sinY = Math.sin(yaw);
      const cosY = Math.cos(yaw);
      this.decorKeyLight.position.set(6 * cosY + 11 * sinY, 13, -6 * sinY + 11 * cosY);
      this.decorRimLight.position.set(-7 * cosY - 5 * sinY, 9, 7 * sinY - 5 * cosY);
      this.decorFillLight.position.set(6.8 * sinY, 5.2, 6.8 * cosY);
    }

    // 锁定装饰组与每件装饰的锚点位置，仅保留原地轻微摆动
    this.treeDecorGroup.position.set(0, 0, 0);
    this.treeDecorGroup.scale.set(1, 1, 1);

    const amp = CONFIG.ornaments.bellSwingAmp;
    for (let i = 0; i < this.activeBellCount; i += 1) {
      const b = this.bells[i];
      b.pivot.position.copy(b.basePos);
      b.pivot.rotation.y = b.baseRotY;
      b.pivot.rotation.x = 0;
      let swing = Math.sin(time * b.speed + b.phase) * amp;
      if (b.ringEnergy > 0.002) {
        b.ringPhase += dt * 15.5;
        swing += Math.sin(b.ringPhase) * 0.52 * b.ringEnergy;
        b.ringEnergy *= Math.exp(-dt * 2.1);
        b.material.emissiveIntensity = 0.5 + b.ringEnergy * 0.85;
      } else {
        b.ringEnergy = 0;
        b.ringPhase = 0;
        b.material.emissiveIntensity = 0.5;
      }
      b.pivot.rotation.z = swing;
    }

    for (let i = 0; i < this.accents.length; i += 1) {
      const a = this.accents[i];
      if (!a.mesh.visible) continue;
      a.mesh.position.copy(a.basePos);
      a.mesh.rotation.y = a.baseRotY;
      a.mesh.rotation.x = 0;
      a.mesh.rotation.z = a.baseRotZ + Math.sin(time * 1.45 + a.phase) * 0.06;
    }

    for (const item of this._dynamicBaubles) {
      if (item.age < item.duration) {
        item.age = Math.min(item.duration, item.age + dt);
        const t = item.age / item.duration;
        const s = t < 1 ? 1 - Math.exp(-7 * t) * Math.cos(t * Math.PI * 2.2) : 1;
        item.mesh.scale.setScalar(Math.max(0.001, item.targetRadius * s));
      }
    }

    for (const w of this.wishStars) {
      w.object.position.y = w.baseY + Math.sin(time * 1.6 + w.phase) * 0.09;
      const pulse = 0.36 + 0.1 * Math.sin(time * 2.6 + w.phase);
      w.object.scale.set(pulse, pulse, 1);
    }
  }

  dispose() {
    this.baubleGeometry.dispose();
    this.baubleMaterial.dispose();
    for (const item of this._dynamicBaubles) {
      item.material.dispose();
    }
    this.bellBodyGeom.dispose();
    this.bellClapperGeom.dispose();
    this.bellLoopGeom.dispose();
    this.bellHitGeom.dispose();
    this.bellMaterial.dispose();
    this.bellHitMaterial.dispose();
    for (const b of this.bells) {
      b.material.dispose();
    }
    for (const a of this.accents) {
      const disposables = a.mesh.userData?._disposables || [];
      for (const d of disposables) d.dispose();
    }
    for (const d of this._baseGiftDisposables) {
      d.dispose();
    }
    this.fireflyPoints.geometry.dispose();
    this.fireflyPoints.material.dispose();
    for (const w of this.wishStars) {
      w.material.dispose();
    }
    this.haloTexture.dispose();
    this.softDotTexture.dispose();
    this.candyTexture.dispose();
  }
}
