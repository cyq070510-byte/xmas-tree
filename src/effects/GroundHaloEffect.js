import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createHaloSpriteTexture, createSoftGlowTexture } from '../utils/textures.js';

/**
 * 树底地面星尘盘与树根柔和粉晕（阶段 1 补丁版）：
 * - 承接转场大星尘盘的外缘作为永久地面：直径约为树底直径 1.25 倍（半径 4.75），外缘平滑渐隐
 * - 亮度约为树体平均亮度的 30%，缓慢旋转
 * - 树根处柔和粉色光晕（地面盘心微晕 + 柔粉雾层），自然盖住树底的平直切边
 */
export class GroundHaloEffect {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.group.position.set(0, 0, 0);

    // 1. 盘心与树根处柔和粉色地面微晕（在转场星尘盘阶段与成树地面阶段无缝承接）
    const rootDiameter = CONFIG.groundHalo.rootGlowRadius * 2.0;
    const rootGeom = new THREE.PlaneGeometry(rootDiameter, rootDiameter, 1, 1);
    rootGeom.rotateX(-Math.PI / 2);

    this.rootUniforms = {
      uTime: { value: 0 },
      uExpand: { value: 0 },
      uOpacity: { value: 0 },
      uLightLevel: { value: 1.0 },
      uPeak: { value: CONFIG.groundHalo.rootGlowPeak },
      uRipplePeak: { value: CONFIG.groundHalo.ripplePeak ?? 0.032 },
      uPink: { value: new THREE.Color('#ff8ebe') },
      uSoft: { value: new THREE.Color('#ffc4dc') }
    };

    const rootMat = new THREE.ShaderMaterial({
      uniforms: this.rootUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform float uTime;
        uniform float uExpand;
        uniform float uOpacity;
        uniform float uLightLevel;
        uniform float uPeak;
        uniform float uRipplePeak;
        uniform vec3 uPink;
        uniform vec3 uSoft;

        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;

          float mask = smoothstep(0.0, max(0.08, uExpand), 1.0 - r * 0.9);
          float pulse = 0.94 + 0.06 * sin(uTime * 1.4);
          float glow = exp(-r * r * 4.2) * smoothstep(1.0, 0.18, r);
          // 极淡的一圈缓慢外扩涟漪（限制在树底半径内，绝不抢树）
          float ripT = fract(uTime * 0.16);
          float ripR = 0.22 + ripT * 0.72;
          float ripDist = (r - ripR) * 14.0;
          float ripple = exp(-(ripDist * ripDist)) * sin(ripT * 3.14159265) * smoothstep(1.0, 0.72, r) * uRipplePeak;

          float lightMul = mix(0.24, 1.0, clamp((uLightLevel - 0.20) / 0.80, 0.0, 1.0));
          float alpha = (glow * uPeak + ripple) * mask * pulse * uOpacity * lightMul;
          if (alpha < 0.002) discard;

          vec3 col = mix(uPink, uSoft, exp(-r * r * 6.5) * 0.65);
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.rootGlow = new THREE.Mesh(rootGeom, rootMat);
    this.rootGlow.position.y = 0.015;
    this.rootGlow.renderOrder = -2;
    this.group.add(this.rootGlow);

    // 1b. 树根处水平柔和粉色微雾精灵，轻轻晕开并遮住树底平直切边
    this.haloTexture = createHaloSpriteTexture(256);
    this.baseMist = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.haloTexture,
        color: new THREE.Color('#ff94c4'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      })
    );
    this.baseMist.position.set(0, 0.72, 0.15);
    this.baseMist.scale.set(6.4, 1.45, 1);
    this.group.add(this.baseMist);

    // 2. 半径 = 1.25R（直径 1.25× 树底直径）的旋转星尘盘，亮度约为树体均亮 30%，外缘渐隐
    const maxDust = CONFIG.quality.tiers.high.groundDustParticles;
    const maxR = CONFIG.groundHalo.dustMaxRadius;
    const positions = new Float32Array(maxDust * 3);
    const colors = new Float32Array(maxDust * 3);
    const sizes = new Float32Array(maxDust);
    const phases = new Float32Array(maxDust);

    const deepPink = new THREE.Color('#c85f90');
    const midPink = new THREE.Color('#f49bc4');
    const softPink = new THREE.Color('#ffd0e4');

    for (let i = 0; i < maxDust; i += 1) {
      const t = Math.random();
      const radius = 0.3 + Math.pow(t, 0.76) * (maxR - 0.3);
      const armOffset = (i % 3) * ((Math.PI * 2) / 3);
      const angle = armOffset + radius * 0.85 + (Math.random() - 0.5) * 2.15;

      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = 0.012 + Math.random() * 0.05;
      positions[i * 3 + 2] = Math.sin(angle) * radius;

      const roll = Math.random();
      const c =
        roll < 0.42
          ? deepPink.clone().lerp(midPink, Math.random())
          : midPink.clone().lerp(softPink, Math.random() * 0.8);

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;

      sizes[i] = Math.random() < 0.8 ? 1.35 + Math.random() * 1.1 : 2.35 + Math.random() * 0.9;
      phases[i] = Math.random() * Math.PI * 2;
    }

    const dustGeom = new THREE.BufferGeometry();
    dustGeom.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    dustGeom.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    dustGeom.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    dustGeom.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));

    this.dustTexture = createSoftGlowTexture(64);
    this.dustUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uExpand: { value: 0 },
      uScale: { value: 1.0 },
      uMaxR: { value: maxR },
      uBrightness: { value: CONFIG.groundHalo.dustBrightness },
      uLightLevel: { value: 1.0 },
      uSnowSparkle: { value: 0.0 },
      uLinearToSrgb: { value: 0.0 },
      uRotSpeed: { value: CONFIG.groundHalo.rotSpeedRad ?? 0.22 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) },
      uMap: { value: this.dustTexture }
    };

    const dustMat = new THREE.ShaderMaterial({
      uniforms: this.dustUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aPhase;
        uniform float uTime;
        uniform float uExpand;
        uniform float uScale;
        uniform float uMaxR;
        uniform float uBrightness;
        uniform float uLightLevel;
        uniform float uSnowSparkle;
        uniform float uRotSpeed;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec3 p = position * mix(0.15, 1.0, uExpand) * uScale;
          // 缓慢旋转（约 0.03-0.1 圈/秒）
          float angle = uTime * uRotSpeed;
          float c = cos(angle);
          float s = sin(angle);
          p.xz = mat2(c, -s, s, c) * p.xz;

          float r = length(p.xz);
          float twinkle = 0.65 + 0.35 * sin(uTime * 1.5 + aPhase);
          // 暴雪期间地面星尘盘上细碎雪粒闪光（常态 uSnowSparkle=0 严格零变化）
          float snowGlint = uSnowSparkle * pow(max(0.0, sin(uTime * 6.5 + aPhase * 11.0)), 6.0);
          vColor = mix(aColor, vec3(1.0, 0.95, 0.98), clamp(snowGlint * 0.92, 0.0, 0.92));
          float innerSoft = smoothstep(0.14, 0.62, r);
          float outerFade = pow(max(0.0001, smoothstep(uMaxR, uMaxR * 0.14, r)), 1.12);
          float lightMul = mix(0.24, 1.0, clamp((uLightLevel - 0.20) / 0.80, 0.0, 1.0));
          vAlpha = innerSoft * outerFade * twinkle * (uBrightness * lightMul + snowGlint * 1.35);

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(2.0, -mvPosition.z);
          float snowSizeBoost = 1.0 + snowGlint * 0.65;
          gl_PointSize = clamp(aSize * snowSizeBoost * uPixelRatio * (19.5 / dist), 1.1 * uPixelRatio, 4.4 * uPixelRatio);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform float uLinearToSrgb;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vAlpha * uOpacity;
          if (alpha < 0.004) discard;
          vec3 col = vColor;
          if (uLinearToSrgb > 0.5) {
            col = pow(max(vec3(0.0), col), vec3(1.0 / 2.2));
            alpha = min(pow(max(0.0001, alpha), 0.62) * 0.92, 0.72);
          }
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.dustPoints = new THREE.Points(dustGeom, dustMat);
    this.dustPoints.frustumCulled = false;
    this.group.add(this.dustPoints);

    // 3. 精修 B 第 3 项：星尘盘上方的旋转粉色双环（宽 ~2px 锐亮核心 + 拖尾光弧，聚拢成树时向内收缩并闪亮一次）
    this.doubleRingGroup = this._createDiscDoubleRing();
    this.group.add(this.doubleRingGroup);

    this._baseMistTarget = 0;
    this._lightLevel = 1.0;
    this._fxCap = Infinity;
    this.setQuality(initialQuality);
  }

  /**
   * 旋转粉色双环（对照 ref_a6：两道微倾同心细环，片元级 fwidth 自适应 ~2px 清晰主线 + 顺轨流畅拖尾，聚拢收缩并闪光）
   */
  _createDiscDoubleRing() {
    const group = new THREE.Group();
    group.visible = false;

    this.doubleRingUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uFlash: { value: 0 },
      uContract: { value: 0 }
    };

    const makeRingMesh = (radius, bandHalf, spinSpeed, tiltX, tiltZ, yPos, phaseOffset) => {
      const geom = new THREE.RingGeometry(Math.max(0.2, radius - bandHalf), radius + bandHalf, 160, 1);
      geom.rotateX(-Math.PI / 2);

      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.doubleRingUniforms.uTime,
          uOpacity: this.doubleRingUniforms.uOpacity,
          uFlash: this.doubleRingUniforms.uFlash,
          uContract: this.doubleRingUniforms.uContract,
          uRadius: { value: radius },
          uBandHalf: { value: bandHalf },
          uSpin: { value: spinSpeed },
          uPhase: { value: phaseOffset }
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec3 vLocalPos;
          void main() {
            vLocalPos = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uOpacity;
          uniform float uFlash;
          uniform float uContract;
          uniform float uRadius;
          uniform float uBandHalf;
          uniform float uSpin;
          uniform float uPhase;
          varying vec3 vLocalPos;

          void main() {
            if (uOpacity <= 0.004) discard;
            float r = length(vLocalPos.xz);
            float radialDist = abs(r - uRadius);
            if (radialDist > uBandHalf) discard;

            // 用屏幕导数稳定锁出约 2px 精细高亮环线 + 柔和粉雾外晕
            float pxUnit = max(0.004, fwidth(radialDist));
            float core2px = exp(-pow(radialDist / max(pxUnit * 1.15, 0.022), 2.0));
            float outerAura = exp(-pow(radialDist / (uBandHalf * 0.36), 2.0)) * 0.42;

            // 双弧彗星式顺轨拖尾（两束高光领头 + 绕环平滑渐隐尾迹）
            float ang = atan(vLocalPos.z, vLocalPos.x);
            float head1 = mod(ang - uTime * uSpin + uPhase, 6.2831853);
            float trail1 = exp(-head1 * 1.15) * smoothstep(0.0, 0.06, head1) + exp(-pow((6.2831853 - head1) / 0.14, 2.0));
            float head2 = mod(ang - uTime * uSpin + uPhase + 3.14159265, 6.2831853);
            float trail2 = exp(-head2 * 1.45) * smoothstep(0.0, 0.06, head2) * 0.72;
            float arcFlow = clamp(0.32 + trail1 * 0.92 + trail2 * 0.65, 0.0, 1.45);

            // 聚拢收束瞬间整环白粉闪亮
            float flashBoost = 1.0 + uFlash * 1.85;
            float alpha = (core2px * 0.95 + outerAura) * arcFlow * uOpacity * flashBoost;
            alpha = clamp(alpha, 0.0, 0.95);
            if (alpha < 0.005) discard;

            vec3 rosePink = vec3(1.0, 0.48, 0.78);
            vec3 softPink = vec3(1.0, 0.78, 0.92);
            vec3 flashWhite = vec3(1.0, 0.95, 0.98);
            vec3 col = mix(rosePink, softPink, clamp(core2px * 0.75 + trail1 * 0.35, 0.0, 1.0));
            col = mix(col, flashWhite, clamp(uFlash * 0.78 + core2px * trail1 * 0.32, 0.0, 0.92));

            gl_FragColor = vec4(col, alpha);
          }
        `
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.y = yPos;
      mesh.rotation.set(tiltX, 0, tiltZ);
      mesh.renderOrder = 5;
      return mesh;
    };

    this._doubleRingOuter = makeRingMesh(4.65, 0.42, 0.95, 0.12, -0.07, 0.56, 0.4);
    this._doubleRingInner = makeRingMesh(3.85, 0.36, -1.25, -0.10, 0.09, 0.88, 2.1);
    group.add(this._doubleRingOuter, this._doubleRingInner);
    return group;
  }

  /**
   * 驱动星尘盘上方旋转粉色双环（reveal 显隐、contract 收缩 0->1、flash 聚拢瞬闪 0->1->0）
   */
  setDoubleRing(reveal01 = 0, contract01 = 0, flash01 = 0) {
    const rev = Math.max(0, Math.min(1, Number(reveal01) || 0));
    const con = Math.max(0, Math.min(1, Number(contract01) || 0));
    const fl = Math.max(0, Math.min(1, Number(flash01) || 0));
    if (!this.doubleRingGroup || !this.doubleRingUniforms) return;

    this.doubleRingUniforms.uOpacity.value = rev;
    this.doubleRingUniforms.uContract.value = con;
    this.doubleRingUniforms.uFlash.value = fl;
    this.doubleRingGroup.visible = rev > 0.004;

    if (this.doubleRingGroup.visible) {
      const scale = THREE.MathUtils.lerp(1.0, 0.14, con * con);
      this.doubleRingGroup.scale.set(scale, 1.0, scale);
      this.doubleRingGroup.position.y = con * 1.45;
    }
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.medium;
    this._tierCount = cfg.groundDustParticles;
    this.activeCount = Math.min(this._tierCount, this._fxCap);
    this.dustPoints.geometry.setDrawRange(0, this.activeCount);
    this.dustUniforms.uLinearToSrgb.value = cfg.useBloom ? 0.0 : 1.0;
  }

  setParticleCap(maxCount = Infinity) {
    this._fxCap = Math.max(0, Math.floor(maxCount));
    this.activeCount = Math.min(this._tierCount || 0, this._fxCap);
    this.dustPoints.geometry.setDrawRange(0, this.activeCount);
  }

  setLightLevel(baseLight01 = 1.0) {
    const lv = Math.max(0.2, Math.min(1, Number(baseLight01) || 0.2));
    this._lightLevel = lv;
    this.rootUniforms.uLightLevel.value = lv;
    this.dustUniforms.uLightLevel.value = lv;
    const mul = 0.24 + 0.76 * Math.max(0, Math.min(1, (lv - 0.2) / 0.8));
    this.baseMist.material.opacity = 0.19 * (this._baseMistTarget || 0) * mul;
  }

  setReveal(expand, opacity, mistOpacity = null, scale = 1.0) {
    const e = Math.max(0, Math.min(1, expand));
    const o = Math.max(0, Math.min(1, opacity));
    const m = mistOpacity === null ? o : Math.max(0, Math.min(1, mistOpacity));
    this._baseMistTarget = m;
    this.rootUniforms.uExpand.value = e;
    this.rootUniforms.uOpacity.value = o;
    this.dustUniforms.uExpand.value = e;
    this.dustUniforms.uOpacity.value = o;
    this.dustUniforms.uScale.value = Math.max(0.5, scale);
    const mul = 0.24 + 0.76 * Math.max(0, Math.min(1, (this._lightLevel - 0.2) / 0.8));
    this.baseMist.material.opacity = 0.19 * m * mul;
  }

  setSnowSparkle(amount01 = 0) {
    this.dustUniforms.uSnowSparkle.value = Math.max(0, Math.min(1, Number(amount01) || 0));
  }

  update(time) {
    this.rootUniforms.uTime.value = time;
    this.dustUniforms.uTime.value = time;
    if (this.doubleRingUniforms) {
      this.doubleRingUniforms.uTime.value = time;
    }
  }

  dispose() {
    if (this._doubleRingOuter) {
      this._doubleRingOuter.geometry.dispose();
      this._doubleRingOuter.material.dispose();
    }
    if (this._doubleRingInner) {
      this._doubleRingInner.geometry.dispose();
      this._doubleRingInner.material.dispose();
    }
    this.rootGlow.geometry.dispose();
    this.rootGlow.material.dispose();
    this.baseMist.material.dispose();
    this.haloTexture.dispose();
    this.dustPoints.geometry.dispose();
    this.dustPoints.material.dispose();
    this.dustTexture.dispose();
  }
}
