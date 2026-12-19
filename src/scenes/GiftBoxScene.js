import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { CONFIG } from '../config.js';
import { createHaloSpriteTexture, createSoftGlowTexture } from '../utils/textures.js';

/**
 * 沿曲线生成一条有轻微弧度截面的扁平丝带（缎带质感）
 * @param {THREE.Vector3[]} points 控制点
 * @param {number} width 丝带宽度
 * @param {object} opts closed 是否闭合；widthDir(t, tangent) 返回宽度方向；taper(t) 宽度系数；cup 截面弧度
 */
function createRibbonStrip(points, width, opts = {}) {
  const { closed = false, segments = 72, widthDir, taper, cup = 0.12 } = opts;
  const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal');
  const across = [-1, -0.5, 0, 0.5, 1];
  const rows = segments + 1;
  const positions = new Float32Array(rows * across.length * 3);
  const uvs = new Float32Array(rows * across.length * 2);
  const indices = [];

  const B = new THREE.Vector3();
  const N = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  for (let i = 0; i < rows; i += 1) {
    const t = i / segments;
    const p = curve.getPointAt(closed ? t % 1 : t);
    const T = curve.getTangentAt(closed ? t % 1 : t);
    B.copy(widthDir ? widthDir(t, T) : new THREE.Vector3(0, 0, 1));
    B.addScaledVector(T, -B.dot(T)).normalize();
    N.crossVectors(T, B).normalize();
    const w = width * (taper ? taper(t) : 1);

    across.forEach((u, j) => {
      tmp.copy(p)
        .addScaledVector(B, (u * w) / 2)
        .addScaledVector(N, cup * w * (1 - u * u) * 0.5);
      const idx = (i * across.length + j) * 3;
      positions[idx] = tmp.x;
      positions[idx + 1] = tmp.y;
      positions[idx + 2] = tmp.z;
      const uvIdx = (i * across.length + j) * 2;
      uvs[uvIdx] = (u + 1) / 2;
      uvs[uvIdx + 1] = t;
    });
  }

  for (let i = 0; i < segments; i += 1) {
    for (let j = 0; j < across.length - 1; j += 1) {
      const a = i * across.length + j;
      const b = a + 1;
      const c = a + across.length;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  geom.computeVertexNormals();
  return geom;
}

/**
 * 3D 礼盒（入口悬浮主角 + 转场开盖涌光 + 最终留在树底的发光小礼盒）
 * - 粉白圆角盒身（清漆 + 丝绒光泽）、宽粉色缎带十字、顶部带体积与垂坠尾巴的大蝴蝶结
 * - 整体柔光包裹（双层径向光晕）
 * - 开盒：柔和光晕涌出 + 粒子喷泉（不再使用实心光锥）
 */
export class GiftBoxScene {
  constructor() {
    this.root = new THREE.Group();
    this.root.position.set(...CONFIG.giftBox.basePosition);
    // 盒子全程保持同一比例原地不动，不缩放不位移
    this.root.scale.setScalar(CONFIG.giftBox.baseScale);
    this.root.rotation.set(0, 0.32, 0);

    this.shakePivot = new THREE.Group();
    this.root.add(this.shakePivot);

    this.hitMeshes = [];
    this.materials = [];

    const BODY_W = 1.3;
    const BODY_H = 1.0;
    const LID_W = 1.4;
    const LID_H = 0.24;
    const RIBBON_W = 0.34;
    this._bodyH = BODY_H;

    this.boxMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(CONFIG.giftBox.boxColor),
      roughness: 0.38,
      metalness: 0.0,
      clearcoat: 0.55,
      clearcoatRoughness: 0.26,
      sheen: 0.7,
      sheenColor: new THREE.Color('#ffd3e4'),
      sheenRoughness: 0.45,
      emissive: new THREE.Color('#ffdeec'),
      emissiveIntensity: 0.10,
      side: THREE.DoubleSide
    });

    this.ribbonMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(CONFIG.giftBox.ribbonColor),
      roughness: 0.28,
      metalness: 0.04,
      clearcoat: 0.4,
      clearcoatRoughness: 0.22,
      sheen: 1.0,
      sheenColor: new THREE.Color('#ffe4f0'),
      sheenRoughness: 0.3,
      emissive: new THREE.Color('#fab4d2'),
      emissiveIntensity: 0.12,
      side: THREE.DoubleSide
    });

    // 盖子与立体大蝴蝶结保持 100% 不透明粉白实体材质（彻底禁用半透明 opacity 淡出，杜绝在黑底上发灰）：
    // 向上翘起时在 0.6 秒内通过片元碎裂（discard + 粉白辉光边缘）化为加色粉色星尘飘散
    this._lidDissolveUniform = { value: 0 };

    const attachDissolveShader = (mat, cacheKey) => {
      mat.side = THREE.DoubleSide;
      mat.transparent = false;
      mat.opacity = 1;
      mat.depthWrite = true;
      mat.customProgramCacheKey = () => cacheKey;
      mat.onBeforeCompile = (shader) => {
        shader.uniforms.uLidDissolve = this._lidDissolveUniform;
        shader.vertexShader = shader.vertexShader
          .replace(
            '#include <common>',
            '#include <common>\nvarying vec3 vDissolveLocal;'
          )
          .replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nvDissolveLocal = position;'
          );
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            '#include <common>\nuniform float uLidDissolve;\nvarying vec3 vDissolveLocal;'
          )
          .replace(
            '#include <dithering_fragment>',
            `if (uLidDissolve > 0.001) {
              if (uLidDissolve >= 0.999) discard;
              float n1 = fract(sin(dot(floor(vDissolveLocal * 18.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
              float n2 = fract(sin(dot(floor(vDissolveLocal * 44.0), vec3(93.989, 67.345, 21.137))) * 24634.6345);
              float edgeBias = clamp(length(vDissolveLocal.xz) * 0.45 + max(0.0, vDissolveLocal.y) * 0.38, 0.0, 0.50);
              float thresh = (n1 * 0.62 + n2 * 0.38) * 0.66 + (0.50 - edgeBias) * 0.64;
              float cut = uLidDissolve * 1.18;
              if (thresh < cut) discard;
              // 碎裂前沿泛出柔亮粉白星辉，与飘散的加色粉色星尘自然衔接，全程保持粉白绝不发灰
              float rimGlow = smoothstep(cut + 0.16, cut, thresh);
              gl_FragColor.rgb += vec3(1.0, 0.68, 0.88) * rimGlow * 0.92;
            }
            #include <dithering_fragment>`
          );
      };
      return mat;
    };

    this.lidBoxMat = attachDissolveShader(this.boxMat.clone(), 'gift-lid-box-dissolve-v1');
    this.lidRibbonMat = attachDissolveShader(this.ribbonMat.clone(), 'gift-lid-ribbon-dissolve-v1');

    this.materials.push(this.boxMat, this.ribbonMat, this.lidBoxMat, this.lidRibbonMat);

    // 1. 盒身（圆角）
    const bodyMesh = new THREE.Mesh(new RoundedBoxGeometry(BODY_W, BODY_H, BODY_W, 4, 0.06), this.boxMat);
    this.shakePivot.add(bodyMesh);
    this.hitMeshes.push(bodyMesh);

    // 盒身宽缎带十字
    const bodyRibbonX = new THREE.Mesh(
      new RoundedBoxGeometry(BODY_W + 0.02, BODY_H + 0.004, RIBBON_W, 2, 0.01),
      this.ribbonMat
    );
    const bodyRibbonZ = new THREE.Mesh(
      new RoundedBoxGeometry(RIBBON_W, BODY_H + 0.004, BODY_W + 0.02, 2, 0.01),
      this.ribbonMat
    );
    this.shakePivot.add(bodyRibbonX, bodyRibbonZ);

    // 盒口内部的柔光面（开盖后可见）
    this.glowTexture = createSoftGlowTexture(128);
    this.innerGlowMat = new THREE.MeshBasicMaterial({
      map: this.glowTexture,
      color: new THREE.Color('#fff2f8'),
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const innerGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2), this.innerGlowMat);
    innerGlow.rotation.x = -Math.PI / 2;
    innerGlow.position.y = BODY_H / 2 + 0.005;
    this.shakePivot.add(innerGlow);

    // 2. 盒盖（后沿铰链，向后翻开）
    this.lidPivot = new THREE.Group();
    this.lidPivot.position.set(0, BODY_H / 2, -LID_W / 2);
    this.shakePivot.add(this.lidPivot);

    const lidHolder = new THREE.Group();
    lidHolder.position.set(0, LID_H / 2 - 0.01, LID_W / 2);
    this.lidPivot.add(lidHolder);

    const lidMesh = new THREE.Mesh(new RoundedBoxGeometry(LID_W, LID_H, LID_W, 4, 0.05), this.lidBoxMat);
    lidHolder.add(lidMesh);
    this.hitMeshes.push(lidMesh);

    const lidRibbonX = new THREE.Mesh(
      new RoundedBoxGeometry(LID_W + 0.02, LID_H + 0.012, RIBBON_W, 2, 0.01),
      this.lidRibbonMat
    );
    const lidRibbonZ = new THREE.Mesh(
      new RoundedBoxGeometry(RIBBON_W, LID_H + 0.012, LID_W + 0.02, 2, 0.01),
      this.lidRibbonMat
    );
    lidHolder.add(lidRibbonX, lidRibbonZ);

    // 3. 顶部大蝴蝶结（饱满双层立体环 + 体积丝带厚度 + 中心结 + 两条垂坠尾巴，翘起后依然立体丰盈绝不变平片）
    const bow = new THREE.Group();
    bow.position.y = LID_H / 2 + 0.005;
    lidHolder.add(bow);

    const makeLoop = (side, span, rise, width, lean, yaw) => {
      const pts = [
        new THREE.Vector3(0.0, 0.05, 0),
        new THREE.Vector3(side * 0.16, 0.22, 0.06),
        new THREE.Vector3(side * span * 0.6, rise, 0.1),
        new THREE.Vector3(side * span, rise * 0.82, 0.04),
        new THREE.Vector3(side * span * 1.04, rise * 0.4, -0.05),
        new THREE.Vector3(side * span * 0.72, 0.12, -0.08),
        new THREE.Vector3(side * 0.2, 0.03, -0.02)
      ];
      const geom = createRibbonStrip(pts, width, {
        closed: true,
        segments: 96,
        widthDir: (t) => new THREE.Vector3(Math.sin(t * Math.PI * 2) * 0.22, 0.06, 1),
        taper: (t) => 0.8 + 0.24 * Math.sin(t * Math.PI),
        cup: 0.26
      });
      const mesh = new THREE.Mesh(geom, this.lidRibbonMat);
      mesh.rotation.set(lean, yaw, 0);
      return mesh;
    };

    bow.add(makeLoop(-1, 0.62, 0.52, 0.36, 0.22, 0.14));
    bow.add(makeLoop(1, 0.62, 0.52, 0.36, 0.22, -0.14));
    bow.add(makeLoop(-1, 0.5, 0.44, 0.32, -0.45, -0.36));
    bow.add(makeLoop(1, 0.5, 0.44, 0.32, -0.45, 0.36));

    const knot = new THREE.Mesh(new RoundedBoxGeometry(0.28, 0.22, 0.36, 3, 0.09), this.lidRibbonMat);
    knot.position.y = 0.1;
    bow.add(knot);

    const makeTail = (side) => {
      const pts = [
        new THREE.Vector3(side * 0.03, 0.06, 0.06),
        new THREE.Vector3(side * 0.16, 0.035, 0.32),
        new THREE.Vector3(side * 0.26, 0.02, 0.58),
        new THREE.Vector3(side * 0.3, -0.02, 0.73),
        new THREE.Vector3(side * 0.32, -0.18, 0.77),
        new THREE.Vector3(side * 0.36, -0.48, 0.74),
        new THREE.Vector3(side * 0.42, -0.76, 0.72)
      ];
      const geom = createRibbonStrip(pts, 0.22, {
        segments: 80,
        widthDir: (t, T) => {
          const k = Math.min(1, Math.max(0, (t - 0.42) / 0.2));
          const refN = new THREE.Vector3(0, 1 - k, k).normalize();
          return new THREE.Vector3().crossVectors(refN, T);
        },
        taper: (t) => 0.85 + 0.25 * t,
        cup: 0.14
      });
      return new THREE.Mesh(geom, this.lidRibbonMat);
    };
    bow.add(makeTail(-1));
    bow.add(makeTail(1));

    // 4. 整体柔光包裹（双层径向光晕，盒体前方会遮挡中心，只在四周透出柔光）
    this.haloTexture = createHaloSpriteTexture(256);
    this.haloInner = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#ff96c2'),
        transparent: true,
        opacity: 0.34,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.haloInner.scale.set(2.6, 2.6, 1);
    this.haloInner.position.y = 0.2;
    this.shakePivot.add(this.haloInner);

    this.haloOuter = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#f482b6'),
        transparent: true,
        opacity: 0.16,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.haloOuter.scale.set(4.4, 4.4, 1);
    this.haloOuter.position.y = 0.2;
    this.shakePivot.add(this.haloOuter);

    // 5. 开盒柔光：盒口克制粉色径向光晕（半径 <= 35% 屏高，峰值 <= 0.55，绝不整屏泛白）
    this.burstInner = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#ffb8d8'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.burstInner.position.y = BODY_H / 2 + 0.22;
    this.shakePivot.add(this.burstInner);

    this.burstOuter = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#ff7fb0'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.burstOuter.position.y = BODY_H / 2 + 0.42;
    this.shakePivot.add(this.burstOuter);

    // 6. 开盒粒子喷泉（着色器内按寿命循环计算抛物线轨迹）
    this.fountain = this._createFountain(BODY_H / 2);
    this.shakePivot.add(this.fountain);

    // 6a. 盒盖向上翘起时 0.6 秒碎成的粉色星尘粒子（AdditiveBlending，从盒盖与蝴蝶结表面逐片化尘向上飘散，绝不发灰）
    this.lidDust = this._createLidCrumbleDust(BODY_H, LID_W, LID_H);
    this.shakePivot.add(this.lidDust);

    // 6b. 精修 B 第 3 项：盒盖掀起瞬间的白粉色圆形冲击波环（0.6 秒扩至 1.5 倍屏宽，全程暗场不泛白）
    this.openShockwave = this._createOpenShockwave(BODY_H / 2 + 0.14);
    this.shakePivot.add(this.openShockwave);

    // 7. 环绕礼盒的细小星尘
    this.orbitDust = this._createOrbitDust();
    this.root.add(this.orbitDust);

    // 8. 柔和打光（上下同色粉白半球光 + 克制主光/轮廓光 + 盒盖上方补光，确保掀起盒盖与蝴蝶结在 0.8–1.6s 全程保持细腻粉白光泽，不过曝发白也绝不变黑变灰）
    const hemi = new THREE.HemisphereLight(new THREE.Color('#fff2f8'), new THREE.Color('#f4c8dc'), 0.58);
    this.root.add(hemi);

    this.keyLight = new THREE.PointLight(new THREE.Color('#fff2f7'), 1.02, 6, 1.35);
    this.keyLight.position.set(1.6, 2.4, 2.8);
    this.root.add(this.keyLight);

    this.rimLight = new THREE.PointLight(new THREE.Color('#f8c4da'), 0.85, 5.8, 1.35);
    this.rimLight.position.set(-2.2, 1.8, -1.8);
    this.root.add(this.rimLight);

    this.lidFillLight = new THREE.PointLight(new THREE.Color('#ffebf4'), 0.42, 5.5, 1.2);
    this.lidFillLight.position.set(0.0, 1.05, 1.65);
    this.root.add(this.lidFillLight);

    this._shakeTimer = 0;
    this._mode = 'entry';
    this._burst = 0;
    this._lidOpen = 0;
    this._lidOpacity = 1;
  }

  _createFountain(originY) {
    const count = CONFIG.giftBox.fountainCount;
    const vel = new Float32Array(count * 3);
    const birth = new Float32Array(count);
    const sizes = new Float32Array(count);
    const colors = new Float32Array(count * 3);

    const pink = new THREE.Color('#ff8cbe');
    const softPink = new THREE.Color('#ffd0e2');
    const white = new THREE.Color('#fff4f8');

    for (let i = 0; i < count; i += 1) {
      const a = Math.random() * Math.PI * 2;
      const radial = 0.18 + Math.random() * 0.92;
      vel[i * 3] = Math.cos(a) * radial;
      vel[i * 3 + 1] = 1.9 + Math.random() * 2.1;
      vel[i * 3 + 2] = Math.sin(a) * radial;
      birth[i] = Math.random();
      sizes[i] = 0.55 + Math.random() * 0.95;
      const roll = Math.random();
      const c = roll < 0.48 ? pink : roll < 0.85 ? softPink : white;
      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
    }

    const geom = new THREE.BufferGeometry();
    // position 仅作为占位（实际位置在着色器中计算）
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geom.setAttribute('aBirth', new THREE.BufferAttribute(birth, 1));
    geom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    this.fountainUniforms = {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uLife: { value: CONFIG.giftBox.fountainLife },
      uOriginY: { value: originY },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) },
      uMap: { value: this.glowTexture }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.fountainUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute float aBirth;
        attribute float aSize;
        attribute vec3 aColor;
        uniform float uTime;
        uniform float uIntensity;
        uniform float uLife;
        uniform float uOriginY;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vColor = aColor;
          float age = fract(uTime / uLife + aBirth);
          float t = age * uLife;
          vec3 p = vec3(0.0, uOriginY, 0.0);
          p.xz += (aBirth - 0.5) * 0.5 * normalize(aVel.xz + 0.001);
          p += aVel * t;
          p.y -= 0.5 * 1.35 * t * t;
          vAlpha = uIntensity * smoothstep(0.0, 0.08, age) * pow(max(0.0001, 1.0 - age), 1.35) * 0.78;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (11.5 / max(0.5, -mv.z)), 1.2, 7.5);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float a = tex.a * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `
    });

    const points = new THREE.Points(geom, mat);
    points.frustumCulled = false;
    points.visible = false;
    return points;
  }

  /**
   * 盒盖与蝴蝶结碎裂星尘粒子系统（760 个加色混合粉色/粉白星尘，精准采样自盒盖盒面、十字丝带与立体大蝴蝶结）
   */
  _createLidCrumbleDust(bodyH, lidW, lidH) {
    const count = 760;
    const basePos = new Float32Array(count * 3); // 位于 lidHolder 局部坐标系内
    const vel = new Float32Array(count * 3);
    const meta = new Float32Array(count * 3); // x: trigger(0..1), y: sizePxScale, z: phase
    const colors = new Float32Array(count * 3);

    const colHotPink = new THREE.Color('#ff78ba');
    const colSoftPink = new THREE.Color('#ffb6dc');
    const colPearlPink = new THREE.Color('#ffe4f2');
    const colWarmWhite = new THREE.Color('#fff5fa');

    for (let i = 0; i < count; i += 1) {
      const i3 = i * 3;
      let px = 0;
      let py = 0;
      let pz = 0;
      const rollPart = Math.random();

      if (rollPart < 0.56) {
        // 盒盖顶面与四周边缘（采样出清晰盒盖轮廓，破碎时外缘优先剥离化尘）
        const face = Math.random();
        if (face < 0.55) {
          px = (Math.random() - 0.5) * lidW;
          py = lidH * 0.45 * (Math.random() > 0.25 ? 1 : -1);
          pz = (Math.random() - 0.5) * lidW;
        } else {
          const side = Math.floor(Math.random() * 4);
          const u = (Math.random() - 0.5) * lidW;
          py = (Math.random() - 0.5) * lidH;
          if (side === 0) { px = u; pz = lidW * 0.5; }
          else if (side === 1) { px = u; pz = -lidW * 0.5; }
          else if (side === 2) { px = lidW * 0.5; pz = u; }
          else { px = -lidW * 0.5; pz = u; }
        }
      } else {
        // 顶部大蝴蝶结双层丝带环、中心结与两条垂坠尾巴
        const bowRoll = Math.random();
        const side = Math.random() < 0.5 ? -1 : 1;
        if (bowRoll < 0.72) {
          const theta = Math.random() * Math.PI * 2;
          const span = 0.56;
          px = side * (0.14 + Math.abs(Math.sin(theta)) * span * 0.88);
          py = lidH * 0.5 + 0.06 + (0.5 - 0.5 * Math.cos(theta)) * 0.48;
          pz = (Math.random() - 0.5) * 0.34;
        } else {
          const t = Math.random();
          px = side * (0.08 + t * 0.32);
          py = lidH * 0.5 + 0.05 - t * 0.42;
          pz = 0.08 + t * 0.68;
        }
      }

      basePos[i3] = px;
      basePos[i3 + 1] = py;
      basePos[i3 + 2] = pz;

      // 飘散速度：轻盈向上升腾并略微向外旋散
      const outAng = Math.atan2(pz, px) + (Math.random() - 0.5) * 1.1;
      const outSpd = 0.35 + Math.random() * 1.25;
      vel[i3] = Math.cos(outAng) * outSpd;
      vel[i3 + 1] = 0.95 + Math.random() * 1.85;
      vel[i3 + 2] = Math.sin(outAng) * outSpd;

      // 外缘与蝴蝶结顶部更早剥离（与盒盖片元碎裂前沿同步，在 0.6 秒内全部化作星尘）
      const radialBias = Math.min(0.45, Math.hypot(px, pz) * 0.45 + Math.max(0, py) * 0.35);
      const trigger = Math.max(0.0, Math.min(0.95, (0.45 - radialBias) * 0.7 + Math.random() * 0.62));
      meta[i3] = trigger;
      meta[i3 + 1] = 0.55 + Math.pow(Math.random(), 0.7) * 1.15;
      meta[i3 + 2] = Math.random() * Math.PI * 2;

      const cRoll = Math.random();
      const c =
        cRoll < 0.38
          ? colHotPink
          : cRoll < 0.72
            ? colSoftPink
            : cRoll < 0.92
              ? colPearlPink
              : colWarmWhite;
      colors[i3] = c.r;
      colors[i3 + 1] = c.g;
      colors[i3 + 2] = c.b;
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(basePos, 3));
    geom.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
    geom.setAttribute('aMeta', new THREE.BufferAttribute(meta, 3));
    geom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    this.lidDustUniforms = {
      uDissolve: { value: 0 },
      uDustTime: { value: 0 }, // 自碎裂开始的真实经过秒数（0..1.6s），确保 0.6s 碎完后星尘继续自然飘散淡出
      uLidOpenStart: { value: 0.48 },
      uLidOpenEnd: { value: 1.0 },
      uBodyH: { value: bodyH },
      uLidW: { value: lidW },
      uLidH: { value: lidH },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) },
      uMap: { value: this.glowTexture }
    };

    const mat = new THREE.ShaderMaterial({
      uniforms: this.lidDustUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aVel;
        attribute vec3 aMeta;
        attribute vec3 aColor;

        uniform float uDissolve;
        uniform float uDustTime;
        uniform float uLidOpenStart;
        uniform float uLidOpenEnd;
        uniform float uBodyH;
        uniform float uLidW;
        uniform float uLidH;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vColor = aColor;
          float trigger = aMeta.x;
          float sizeScale = aMeta.y;
          float phase = aMeta.z;

          // 每颗粒子在 0.6 秒碎裂期内按自身 trigger 时刻精准从盒盖/蝴蝶结表面脱离
          float detachSec = trigger * 0.60;
          float age = uDustTime - detachSec;
          if (uDustTime <= 0.001 || age < 0.0 || age > 1.05) {
            vAlpha = 0.0;
            gl_PointSize = 0.0;
            gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
            return;
          }

          // 计算脱离瞬间盒盖铰链的精确 3D 位置与翻起角度，保证粒子丝滑衔接在翘起的盒盖表面
          float openAtDetach = mix(uLidOpenStart, uLidOpenEnd, trigger);
          float lidAngle = -openAtDetach * 3.14159265 * 0.34;
          vec3 rel = vec3(position.x, position.y + uLidH * 0.5 - 0.01, position.z + uLidW * 0.5);
          float c = cos(lidAngle);
          float s = sin(lidAngle);
          vec3 startPos = vec3(
            rel.x,
            uBodyH * 0.5 + openAtDetach * 0.26 + (rel.y * c - rel.z * s),
            -uLidW * 0.5 + (rel.y * s + rel.z * c)
          );

          // 脱离后轻盈向上飘散并带微旋风湍动（加色混合纯粉星尘）
          float drift = 1.0 - exp(-age * 2.2);
          float swirlAng = age * 2.1 + phase;
          vec3 p = startPos + aVel * (age * 0.72 + drift * 0.28);
          p.x += cos(swirlAng) * 0.14 * age;
          p.z += sin(swirlAng) * 0.14 * age;
          p.y += age * age * 0.35;

          float twinkle = 0.72 + 0.28 * sin(age * 16.0 + phase * 5.0);
          float fadeIn = smoothstep(0.0, 0.06, age);
          float fadeOut = pow(max(0.0, 1.0 - age / 1.05), 1.55);
          vAlpha = fadeIn * fadeOut * twinkle * 0.92;

          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          float shrink = mix(1.15, 0.42, clamp(age / 1.05, 0.0, 1.0));
          gl_PointSize = clamp(sizeScale * shrink * uPixelRatio * (13.5 / max(0.5, -mv.z)), 1.3, 8.2);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          if (vAlpha < 0.008) discard;
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float a = tex.a * vAlpha;
          if (a < 0.008) discard;
          gl_FragColor = vec4(vColor, a);
        }
      `
    });

    const points = new THREE.Points(geom, mat);
    points.frustumCulled = false;
    points.visible = false;
    points.renderOrder = 8;
    return points;
  }

  /**
   * 精修 B 补丁：开盒粉白色冲击波环（核心 3–6px 粉白细线 + 纯粉加色外晕，绝不发灰；0.5 秒从盒口扩至 1.2× 屏宽，透明度 0 → 0.8 → 0）
   */
  _createOpenShockwave(originY) {
    const geom = new THREE.PlaneGeometry(2, 2, 1, 1);
    this.shockwaveUniforms = {
      uProgress: { value: 0 },
      uAspect: { value: window.innerWidth / Math.max(1, window.innerHeight) },
      uViewportWidth: { value: Math.max(1, window.innerWidth) },
      uOriginY: { value: originY }
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.shockwaveUniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        uniform float uAspect;
        uniform float uOriginY;
        varying vec2 vLocal;
        void main() {
          vLocal = position.xy;
          vec4 centerClip = projectionMatrix * modelViewMatrix * vec4(0.0, uOriginY, 0.0, 1.0);
          vec2 centerNdc = centerClip.xy / max(0.001, centerClip.w);
          // 半径 = 1.2 NDC 水平半宽 => 直径 = 2.4 NDC = 严格 1.2× 屏宽，纵向乘 aspect 保持严格正圆
          vec2 offsetNdc = position.xy * vec2(1.2, 1.2 * uAspect);
          gl_Position = vec4(centerNdc + offsetNdc, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uProgress;
        uniform float uViewportWidth;
        varying vec2 vLocal;
        void main() {
          if (uProgress <= 0.001 || uProgress >= 0.999) discard;
          float r = length(vLocal);
          if (r > 1.04) discard;

          // 0.5 秒内从盒口平滑扩至 1.2× 屏宽（外径 r = 1.0）
          float easeOut = 1.0 - pow(1.0 - uProgress, 2.2);
          float waveR = mix(0.02, 1.0, easeOut);
          float maxRadiusPx = 0.6 * max(320.0, uViewportWidth);
          float distPx = abs(r - waveR) * maxRadiusPx;

          // 核心线宽严格 3–6px（半宽 1.7–2.8px -> FWHM 约 3.5–5.5px），外晕为纯粉色柔和加色发光
          float coreHalfPx = mix(1.75, 2.75, uProgress);
          float coreLine = exp(-pow(distPx / coreHalfPx, 2.0));
          float pinkHaloPx = mix(12.0, 19.0, uProgress);
          float pinkHalo = exp(-pow(distPx / pinkHaloPx, 2.0)) * 0.42;

          // 透明度严格 0 -> 0.8 -> 0（快起柔收，绝不出现灰白宽带）
          float env = smoothstep(0.0, 0.14, uProgress) * pow(max(0.0, 1.0 - uProgress), 1.42);
          float alpha = clamp((coreLine + pinkHalo) * env * 0.80, 0.0, 0.80);
          if (alpha < 0.004) discard;

          vec3 purePinkGlow = vec3(1.0, 0.36, 0.72);
          vec3 pinkWhiteCore = vec3(1.0, 0.88, 0.95);
          vec3 col = mix(purePinkGlow, pinkWhiteCore, clamp(coreLine * 0.92, 0.0, 0.92));
          gl_FragColor = vec4(col, alpha);
        }
      `
    });
    const mesh = new THREE.Mesh(geom, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 12;
    return mesh;
  }

  /**
   * 驱动开盒冲击波进度（0..1，0 或 1 自动隐藏，支持 seek 确定性回放）
   */
  setOpenShockwave(progress01 = 0, aspect = null, viewportWidth = null) {
    const p = Math.max(0, Math.min(1, Number(progress01) || 0));
    if (this.shockwaveUniforms) {
      this.shockwaveUniforms.uProgress.value = p;
      if (aspect && Number.isFinite(aspect)) {
        this.shockwaveUniforms.uAspect.value = aspect;
      }
      if (viewportWidth && Number.isFinite(viewportWidth)) {
        this.shockwaveUniforms.uViewportWidth.value = Math.max(1, viewportWidth);
      }
    }
    if (this.openShockwave) {
      this.openShockwave.visible = p > 0.001 && p < 0.999;
    }
  }

  _createOrbitDust() {
    const dustCount = CONFIG.giftBox.orbitDustCount;
    const dustPos = new Float32Array(dustCount * 3);
    const dustSeed = new Float32Array(dustCount);
    const dustColor = new Float32Array(dustCount * 3);

    const pinkCol = new THREE.Color(CONFIG.palette.pinkSoft);
    const goldCol = new THREE.Color(CONFIG.palette.champagneGold);
    const whiteCol = new THREE.Color(CONFIG.palette.whitePure);

    for (let i = 0; i < dustCount; i += 1) {
      const r = 1.25 + Math.random() * 1.95;
      const theta = Math.random() * Math.PI * 2;
      const y = (Math.random() - 0.45) * 2.2;
      dustPos[i * 3] = Math.cos(theta) * r;
      dustPos[i * 3 + 1] = y;
      dustPos[i * 3 + 2] = Math.sin(theta) * r;
      dustSeed[i] = Math.random();

      const c = Math.random() < 0.18 ? goldCol : Math.random() < 0.62 ? pinkCol : whiteCol;
      dustColor[i * 3] = c.r;
      dustColor[i * 3 + 1] = c.g;
      dustColor[i * 3 + 2] = c.b;
    }

    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
    dustGeo.setAttribute('aSeed', new THREE.BufferAttribute(dustSeed, 1));
    dustGeo.setAttribute('aColor', new THREE.BufferAttribute(dustColor, 3));

    this.dustUniforms = {
      uTime: { value: 0 },
      uSuck: { value: 0 },
      uOpacity: { value: 1 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) },
      uMap: { value: this.glowTexture }
    };

    const dustMat = new THREE.ShaderMaterial({
      uniforms: this.dustUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aSeed;
        attribute vec3 aColor;
        uniform float uTime;
        uniform float uSuck;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vColor = aColor;
          float angle = uTime * (0.28 + aSeed * 0.24) + uSuck * 4.5;
          float c = cos(angle);
          float s = sin(angle);
          vec3 p = position;
          p.xz = mat2(c, -s, s, c) * p.xz;
          p.y += sin(uTime * 1.4 + aSeed * 12.0) * 0.14;

          // 开盖后星尘被光吸入盒心
          vec3 target = vec3(0.0, 0.6 + aSeed * 1.8, 0.0);
          p = mix(p, target, uSuck * uSuck);

          vAlpha = (0.4 + 0.5 * sin(uTime * 2.2 + aSeed * 18.0)) * (1.0 - uSuck * 0.6);
          vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp((0.75 + aSeed * 0.8) * uPixelRatio * (16.0 / max(0.6, -mvPos.z)), 1.1, 7.5);
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vAlpha * uOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(vColor, alpha);
        }
      `
    });
    const points = new THREE.Points(dustGeo, dustMat);
    points.frustumCulled = false;
    return points;
  }

  /**
   * 注入环境反射贴图，让盒身与缎带呈现细腻光泽
   */
  setEnvironment(envTexture) {
    for (const m of this.materials) {
      m.envMap = envTexture;
      m.envMapIntensity = m === this.boxMat ? 0.55 : 0.7;
      m.needsUpdate = true;
    }
  }

  getHitTargets() {
    return this.hitMeshes;
  }

  /**
   * 投影礼盒盒身最底沿到屏幕 CSS 像素 Y 坐标（用于确保密码卡片顶部距礼盒底部 >= 24px）
   */
  getScreenBottomY(camera) {
    if (!camera) return window.innerHeight * 0.45;
    this.root.updateWorldMatrix(true, true);
    camera.updateMatrixWorld(true);
    const hw = 0.78;
    const yBot = -this._bodyH * 0.5 - 0.04;
    const pts = [
      new THREE.Vector3(-hw, yBot, -hw),
      new THREE.Vector3(hw, yBot, -hw),
      new THREE.Vector3(-hw, yBot, hw),
      new THREE.Vector3(hw, yBot, hw)
    ];
    const vh = Math.max(1, window.innerHeight);
    let maxY = 0;
    for (const p of pts) {
      this.shakePivot.localToWorld(p);
      p.project(camera);
      const sy = (-p.y * 0.5 + 0.5) * vh;
      if (sy > maxY) maxY = sy;
    }
    return maxY;
  }

  triggerShake() {
    this._shakeTimer = 0.52;
  }

  /**
   * 盖子与蝴蝶结保持原始粉白实体材质向上翘起，并在 0.6 秒内碎成加色粉色星尘飘散（全程绝不出现灰色半透明方片）
   */
  setLidOpen(t, lidDissolve = 0, lidDustTime = 0) {
    const clamped = Math.max(0, Math.min(1, t));
    const dis = Math.max(0, Math.min(1, lidDissolve));
    const dustT = Math.max(0, Number(lidDustTime) || 0);
    this._lidOpen = clamped;
    this._lidDissolve = dis;
    this.lidPivot.position.y = this._bodyH / 2 + clamped * 0.26;
    this.lidPivot.rotation.x = -clamped * Math.PI * 0.34;
    this.lidPivot.visible = dis < 0.995;
    this._lidDissolveUniform.value = dis;
    this.lidBoxMat.emissiveIntensity = 0.10 + clamped * 0.12 + dis * 0.24;
    this.lidRibbonMat.emissiveIntensity = 0.12 + clamped * 0.10 + dis * 0.20;

    if (this.lidDust && this.lidDustUniforms) {
      this.lidDustUniforms.uDissolve.value = dis;
      this.lidDustUniforms.uDustTime.value = dustT;
      this.lidDust.visible = dustT > 0.001 && dustT < 1.72;
    }
  }

  /**
   * 开盒柔光强度（0..1）：盒口柔光面 + 涌出粉色光晕 + 粒子喷泉
   */
  setLightBurst(t) {
    const v = Math.max(0, Math.min(1, t));
    this._burst = v;
    this.innerGlowMat.opacity = v * 0.42;
    this.burstInner.material.opacity = v * 0.34;
    this.burstOuter.material.opacity = v * 0.20;
    this.fountain.visible = v > 0.01;
    this.fountainUniforms.uIntensity.value = v;
  }

  setBeamIntensity(t) {
    this.setLightBurst(t);
  }

  /**
   * 原地开盒态（盒子全程原地不动不缩放不位移，由相机拉远下移完成构图变化）
   */
  setStationaryOpenMode({ lidOpen = 0, lidDissolve = 0, lidDustTime = 0, burst = 0, suck = 0, lightBlend = 0 } = {}) {
    this._mode = 'stationary';
    this.root.visible = true;
    this.root.position.set(...CONFIG.giftBox.basePosition);
    this.root.scale.setScalar(CONFIG.giftBox.baseScale);
    this.root.rotation.set(0, 0.32, 0);
    this.setLidOpen(lidOpen, lidDissolve, lidDustTime);
    this.setLightBurst(burst);
    this.setSuckProgress(suck);

    const k = Math.max(0, Math.min(1, lightBlend)); // 0 = 特写亮态，1 = 树底克制态
    this.dustUniforms.uOpacity.value = THREE.MathUtils.lerp(0.85, 0.14, k);
    this.haloInner.material.opacity = THREE.MathUtils.lerp(0.3, 0.09, k);
    this.haloOuter.material.opacity = THREE.MathUtils.lerp(0.14, 0.04, k);
    this.keyLight.intensity = THREE.MathUtils.lerp(1.02, 0.48, k);
    this.rimLight.intensity = THREE.MathUtils.lerp(0.85, 0.38, k);
    this.lidFillLight.intensity = THREE.MathUtils.lerp(0.42, 0.22, k);
  }

  setEntryFade(_remain = 1) {
    // 补丁约束：盒子全程原地留在场内，不再淡出消失
  }

  setSuckProgress(t) {
    this.dustUniforms.uSuck.value = Math.max(0, Math.min(1, t));
  }

  setEntryMode() {
    this._mode = 'entry';
    this.root.visible = true;
    this.root.scale.setScalar(CONFIG.giftBox.baseScale);
    this.root.position.set(...CONFIG.giftBox.basePosition);
    this.root.rotation.set(0, 0.32, 0);
    this.setLidOpen(0, 0, 0);
    this.setLightBurst(0);
    this.setOpenShockwave(0);
    this.setSuckProgress(0);
    this.dustUniforms.uOpacity.value = 0.9;
    this.haloInner.material.opacity = 0.32;
    this.haloOuter.material.opacity = 0.15;
    this.keyLight.intensity = 1.02;
    this.rimLight.intensity = 0.85;
    this.lidFillLight.intensity = 0.42;
  }

  /**
   * 主场景树底小礼盒形态（与入口同位同尺寸，无位移无缩放跳变）
   */
  setTreeBaseMode(reveal = 1) {
    this._mode = 'treeBase';
    const r = Math.max(0, Math.min(1, reveal));
    this.root.visible = true;
    this.root.position.set(...CONFIG.giftBox.basePosition);
    this.root.scale.setScalar(CONFIG.giftBox.baseScale);
    this.root.rotation.set(0, 0.32, 0);
    this.setLidOpen(0, 1 - r, 0);
    this.setLightBurst(0);
    this.setOpenShockwave(0);
    this.setSuckProgress(0);
    this.dustUniforms.uOpacity.value = 0.14 * r;
    this.haloInner.material.opacity = 0.09 * Math.max(0.35, r);
    this.haloOuter.material.opacity = 0.04 * Math.max(0.35, r);
    this.keyLight.intensity = 0.48;
    this.rimLight.intensity = 0.38;
    this.lidFillLight.intensity = 0.22;
  }

  update(time, dt) {
    this.dustUniforms.uTime.value = time;
    this.fountainUniforms.uTime.value = time;

    const breathe = 1 + Math.sin(time * 2.4) * 0.04;
    const bi = (0.9 + this._burst * 1.35) * breathe;
    const bo = (1.6 + this._burst * 2.15) * breathe;
    this.burstInner.scale.set(bi, bi, 1);
    this.burstOuter.scale.set(bo, bo * 1.06, 1);

    if (this._mode === 'entry') {
      this.root.position.y =
        CONFIG.giftBox.basePosition[1] +
        Math.sin(time * CONFIG.giftBox.floatSpeed) * CONFIG.giftBox.floatAmplitude;
      this.root.rotation.y = 0.32 + Math.sin(time * 0.55) * 0.16;
      this.root.rotation.z = Math.cos(time * 0.75) * CONFIG.giftBox.swayAngle * 0.32;
    } else {
      this.root.position.y = CONFIG.giftBox.basePosition[1];
      this.root.rotation.z = 0;
    }

    if (this._shakeTimer > 0) {
      this._shakeTimer = Math.max(0, this._shakeTimer - dt);
      const decay = this._shakeTimer / 0.52;
      this.shakePivot.position.x = Math.sin(this._shakeTimer * 44) * 0.14 * decay;
      this.shakePivot.rotation.z = Math.sin(this._shakeTimer * 44) * 0.09 * decay;
    } else {
      this.shakePivot.position.x = 0;
      this.shakePivot.rotation.z = 0;
    }
  }

  dispose() {
    if (this.lidDust) {
      this.lidDust.geometry.dispose();
      this.lidDust.material.dispose();
    }
    if (this.openShockwave) {
      this.openShockwave.geometry.dispose();
      this.openShockwave.material.dispose();
    }
    this.haloTexture.dispose();
    this.glowTexture.dispose();
  }
}
