import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createSoftGlowTexture } from '../utils/textures.js';

/**
 * 圣诞老人 + 雪橇 + 两头驯鹿 + 弯月 粒子剪影与金色光尾
 * 离线 Canvas 精细绘制剪影并高比例采样清晰轮廓，沿 3D 贝塞尔弧线飞向树心
 */
export class SantaSilhouette {
  constructor(initialQuality = 'high') {
    this.group = new THREE.Group();
    this.group.visible = false;

    const { points, colors, sizes, roles } = this._buildSilhouetteData(
      CONFIG.quality.tiers.high.santaParticles
    );

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(points, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(roles, 1));

    this.texture = createSoftGlowTexture(64);
    this.uniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uScatter: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) }
    };

    const material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aColor;
        attribute float aSize;
        attribute float aSeed;
        uniform float uTime;
        uniform float uScatter;
        uniform float uPixelRatio;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vColor = aColor;
          vec3 p = position;

          // 轻微灵动呼吸
          p.y += sin(uTime * 3.4 + aSeed * 18.0) * 0.008;

          // 到达终点后向外柔散化成星尘
          if (uScatter > 0.001) {
            float angle = aSeed * 6.28318 * 3.0 + uScatter * 4.5;
            vec3 drift = vec3(
              cos(angle) * (0.8 + aSeed * 1.6),
              sin(aSeed * 19.0) * 1.4 + uScatter * 0.8,
              sin(angle) * (0.8 + aSeed * 1.6)
            );
            p += drift * (uScatter * uScatter * 2.4);
          }

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float twinkle = 0.84 + 0.16 * sin(uTime * 5.0 + aSeed * 25.0);
          vAlpha = twinkle;
          // 适中亮度的星点尺寸，保证圣诞老人、雪橇、驯鹿和月亮在夜空中清晰可辨
          gl_PointSize = clamp(aSize * uPixelRatio * (34.0 / max(1.2, -mvPosition.z)), 2.2, 8.2);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uOpacity;
        varying vec3 vColor;
        varying float vAlpha;

        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv);
          if (d > 0.5) discard;
          float core = smoothstep(0.5, 0.05, d);
          float alpha = pow(core, 1.35) * vAlpha * uOpacity;
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(vColor, alpha);
        }
      `
    });

    this.silhouettePoints = new THREE.Points(geometry, material);
    this.silhouettePoints.frustumCulled = false;
    this.group.add(this.silhouettePoints);

    // 金色拖尾星尘（严格从雪橇尾部后方拖曳，不遮挡剪影本体）
    this._trailMax = CONFIG.quality.tiers.high.santaTrailParticles;
    const trailPos = new Float32Array(this._trailMax * 3);
    const trailPhase = new Float32Array(this._trailMax);
    const trailSize = new Float32Array(this._trailMax);

    for (let i = 0; i < this._trailMax; i += 1) {
      const t = i / this._trailMax;
      trailPhase[i] = t;
      trailSize[i] = 0.65 + (1.0 - t) * 0.95;
    }

    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
    trailGeom.setAttribute('aPhase', new THREE.BufferAttribute(trailPhase, 1));
    trailGeom.setAttribute('aSize', new THREE.BufferAttribute(trailSize, 1));

    this.trailUniforms = {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax) },
      uMap: { value: this.texture },
      uGold: { value: new THREE.Color(CONFIG.palette.champagneGold) },
      uPink: { value: new THREE.Color(CONFIG.palette.pinkSoft) }
    };

    const trailMat = new THREE.ShaderMaterial({
      uniforms: this.trailUniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute float aPhase;
        attribute float aSize;
        uniform float uTime;
        uniform float uPixelRatio;
        varying float vFade;
        varying float vPhase;

        void main() {
          vPhase = aPhase;
          float twinkle = 0.65 + 0.35 * sin(uTime * 6.0 + aPhase * 32.0);
          vFade = (1.0 - aPhase) * twinkle;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (26.0 / max(1.2, -mvPosition.z)), 1.0, 8.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        uniform float uOpacity;
        uniform vec3 uGold;
        uniform vec3 uPink;
        varying float vFade;
        varying float vPhase;

        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          float alpha = tex.a * vFade * uOpacity * 0.62;
          if (alpha < 0.01) discard;
          vec3 col = mix(uGold, uPink, smoothstep(0.2, 0.85, vPhase));
          gl_FragColor = vec4(col, alpha);
        }
      `
    });

    this.trailPoints = new THREE.Points(trailGeom, trailMat);
    this.trailPoints.frustumCulled = false;
    this.group.add(this.trailPoints);

    this.curve = new THREE.CubicBezierCurve3(
      new THREE.Vector3(-4.0, 2.5, 7.2),
      new THREE.Vector3(-1.4, 5.1, 4.6),
      new THREE.Vector3(2.4, 6.0, 1.8),
      new THREE.Vector3(0.0, 4.9, 0.0)
    );

    this.setQuality(initialQuality);
  }

  _drawReindeer(ctx, ox, oy, scale, tiltRad) {
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(tiltRad);
    ctx.scale(scale, scale);

    // 饱满清晰的躯干
    ctx.beginPath();
    ctx.moveTo(-30, 3);
    ctx.bezierCurveTo(-18, -13, 12, -14, 26, -3);
    ctx.bezierCurveTo(29, 5, 17, 13, 2, 12);
    ctx.bezierCurveTo(-13, 13, -28, 10, -30, 3);
    ctx.fill();

    // 昂起的脖颈与头部
    ctx.beginPath();
    ctx.moveTo(15, -4);
    ctx.quadraticCurveTo(26, -28, 36, -36);
    ctx.quadraticCurveTo(52, -37, 56, -28);
    ctx.quadraticCurveTo(51, -20, 37, -20);
    ctx.quadraticCurveTo(28, -8, 23, 5);
    ctx.closePath();
    ctx.fill();

    // 耳朵
    ctx.beginPath();
    ctx.moveTo(33, -34);
    ctx.lineTo(25, -46);
    ctx.lineTo(38, -37);
    ctx.closePath();
    ctx.fill();

    // 加粗的奔跃四肢
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 6.2;

    ctx.beginPath();
    ctx.moveTo(17, 5);
    ctx.quadraticCurveTo(35, 5, 50, -4);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(13, 8);
    ctx.quadraticCurveTo(23, 22, 36, 27);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-22, 7);
    ctx.quadraticCurveTo(-36, 17, -50, 21);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-17, 9);
    ctx.quadraticCurveTo(-26, 25, -36, 32);
    ctx.stroke();

    // 小尾巴
    ctx.beginPath();
    ctx.moveTo(-29, 1);
    ctx.lineTo(-39, -7);
    ctx.lineWidth = 4.2;
    ctx.stroke();

    // 醒目的分叉鹿角
    ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(37, -34);
    ctx.quadraticCurveTo(33, -55, 22, -66);
    ctx.moveTo(31, -48);
    ctx.lineTo(43, -57);
    ctx.moveTo(27, -58);
    ctx.lineTo(15, -60);
    ctx.moveTo(41, -33);
    ctx.quadraticCurveTo(46, -51, 40, -64);
    ctx.moveTo(43, -47);
    ctx.lineTo(54, -54);
    ctx.stroke();

    ctx.restore();
  }

  _buildSilhouetteData(maxCount) {
    const W = 820;
    const H = 380;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');

    // 左上方精致弯月（适当收小以免喧宾夺主）
    const moonCanvas = document.createElement('canvas');
    moonCanvas.width = W;
    moonCanvas.height = H;
    const mctx = moonCanvas.getContext('2d');
    mctx.fillStyle = '#ffffff';
    mctx.beginPath();
    mctx.arc(82, 72, 32, 0, Math.PI * 2);
    mctx.fill();
    mctx.globalCompositeOperation = 'destination-out';
    mctx.beginPath();
    mctx.arc(96, 62, 28, 0, Math.PI * 2);
    mctx.fill();
    mctx.globalCompositeOperation = 'source-over';

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#ffffff';

    // 1. 雪橇滑橇与底座
    ctx.lineWidth = 6.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(116, 276);
    ctx.lineTo(266, 276);
    ctx.bezierCurveTo(302, 276, 314, 252, 298, 234);
    ctx.bezierCurveTo(290, 227, 279, 234, 285, 244);
    ctx.stroke();

    ctx.lineWidth = 5.4;
    ctx.beginPath();
    ctx.moveTo(148, 276);
    ctx.lineTo(158, 250);
    ctx.moveTo(234, 276);
    ctx.lineTo(244, 250);
    ctx.stroke();

    // 雪橇车体
    ctx.beginPath();
    ctx.moveTo(122, 198);
    ctx.bezierCurveTo(126, 240, 150, 258, 198, 258);
    ctx.bezierCurveTo(250, 258, 280, 240, 290, 208);
    ctx.quadraticCurveTo(272, 206, 258, 224);
    ctx.quadraticCurveTo(206, 230, 162, 208);
    ctx.quadraticCurveTo(144, 188, 122, 198);
    ctx.closePath();
    ctx.fill();

    // 礼物袋
    ctx.beginPath();
    ctx.ellipse(162, 190, 26, 31, -0.22, 0, Math.PI * 2);
    ctx.fill();

    // 2. 圣诞老人
    ctx.beginPath();
    ctx.ellipse(210, 198, 24, 29, 0.16, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(222, 158, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(220, 162);
    ctx.quadraticCurveTo(244, 164, 236, 186);
    ctx.quadraticCurveTo(222, 188, 214, 170);
    ctx.closePath();
    ctx.fill();
    // 弯帽 + 绒球
    ctx.beginPath();
    ctx.moveTo(207, 154);
    ctx.quadraticCurveTo(218, 124, 237, 141);
    ctx.quadraticCurveTo(211, 134, 189, 142);
    ctx.quadraticCurveTo(196, 153, 207, 154);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(184, 142, 6.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 7.5;
    ctx.beginPath();
    ctx.moveTo(222, 182);
    ctx.quadraticCurveTo(246, 180, 260, 187);
    ctx.stroke();

    // 3. 两头跃起驯鹿（姿态错落清晰）
    this._drawReindeer(ctx, 434, 210, 1.12, -0.14);
    this._drawReindeer(ctx, 622, 170, 1.16, -0.22);

    // 4. 弧线缰绳
    ctx.lineWidth = 3.0;
    ctx.beginPath();
    ctx.moveTo(260, 187);
    ctx.quadraticCurveTo(350, 210, 466, 182);
    ctx.moveTo(260, 187);
    ctx.quadraticCurveTo(444, 224, 656, 138);
    ctx.stroke();

    const mainData = ctx.getImageData(0, 0, W, H).data;
    const moonData = mctx.getImageData(0, 0, W, H).data;

    const edgeSamples = [];
    const fillSamples = [];
    const moonSamples = [];

    for (let y = 2; y < H - 2; y += 1) {
      for (let x = 2; x < W - 2; x += 1) {
        const idx = (y * W + x) * 4;
        const aMain = mainData[idx + 3];
        const aMoon = moonData[idx + 3];

        if (aMoon > 120) {
          const isEdge =
            moonData[((y - 1) * W + x) * 4 + 3] < 120 ||
            moonData[((y + 1) * W + x) * 4 + 3] < 120 ||
            moonData[(y * W + (x - 1)) * 4 + 3] < 120 ||
            moonData[(y * W + (x + 1)) * 4 + 3] < 120;
          moonSamples.push({ x, y, edge: isEdge });
        }

        if (aMain > 120) {
          const isEdge =
            mainData[((y - 1) * W + x) * 4 + 3] < 120 ||
            mainData[((y + 1) * W + x) * 4 + 3] < 120 ||
            mainData[(y * W + (x - 1)) * 4 + 3] < 120 ||
            mainData[(y * W + (x + 1)) * 4 + 3] < 120;
          if (isEdge) {
            edgeSamples.push({ x, y });
          } else {
            fillSamples.push({ x, y });
          }
        }
      }
    }

    const pickRandom = (arr, count) => {
      const out = [];
      if (arr.length === 0) return out;
      for (let i = 0; i < count; i += 1) {
        out.push(arr[Math.floor(Math.random() * arr.length)]);
      }
      return out;
    };

    const moonCount = Math.min(Math.floor(maxCount * 0.08), moonSamples.length);
    const edgeCount = Math.floor(maxCount * 0.68);
    const fillCount = maxCount - moonCount - edgeCount;

    const moonEdges = moonSamples.filter((s) => s.edge);
    const chosenMoon = [
      ...pickRandom(moonEdges.length ? moonEdges : moonSamples, Math.floor(moonCount * 0.78)),
      ...pickRandom(moonSamples, moonCount - Math.floor(moonCount * 0.78))
    ].map((s) => ({ ...s, kind: 'moon' }));

    const chosenEdge = pickRandom(edgeSamples, edgeCount).map((s) => ({ ...s, kind: 'edge' }));
    const chosenFill = pickRandom(fillSamples, fillCount).map((s) => ({ ...s, kind: 'fill' }));

    const combined = [...chosenMoon, ...chosenEdge, ...chosenFill];
    for (let i = combined.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = combined[i];
      combined[i] = combined[j];
      combined[j] = tmp;
    }

    const points = new Float32Array(combined.length * 3);
    const colors = new Float32Array(combined.length * 3);
    const sizes = new Float32Array(combined.length);
    const roles = new Float32Array(combined.length);

    const colWhite = new THREE.Color(CONFIG.palette.whitePure);
    const colPink = new THREE.Color(CONFIG.palette.pinkSoft);
    const colGold = new THREE.Color(CONFIG.palette.champagneGold);

    const worldScale = 0.0112;
    const centerX = W * 0.5;
    const centerY = H * 0.52;

    combined.forEach((sample, i) => {
      const jitterX = (Math.random() - 0.5) * 0.008;
      const jitterY = (Math.random() - 0.5) * 0.008;
      const jitterZ = (Math.random() - 0.5) * 0.02;

      points[i * 3] = (sample.x - centerX) * worldScale + jitterX;
      points[i * 3 + 1] = -(sample.y - centerY) * worldScale + jitterY;
      points[i * 3 + 2] = jitterZ;

      let c;
      if (sample.kind === 'moon') {
        c = colGold;
        sizes[i] = sample.edge ? 1.35 : 0.95;
      } else if (sample.kind === 'edge') {
        c = Math.random() < 0.22 ? colGold : Math.random() < 0.62 ? colWhite : colPink;
        sizes[i] = 1.25 + Math.random() * 0.45;
      } else {
        c = Math.random() < 0.14 ? colGold : colPink;
        sizes[i] = 0.85 + Math.random() * 0.38;
      }

      colors[i * 3] = c.r;
      colors[i * 3 + 1] = c.g;
      colors[i * 3 + 2] = c.b;
      roles[i] = Math.random();
    });

    return { points, colors, sizes, roles };
  }

  setQuality(tier) {
    const cfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.medium;
    this.activeCount = cfg.santaParticles;
    this.activeTrailCount = cfg.santaTrailParticles;
    this.silhouettePoints.geometry.setDrawRange(0, this.activeCount);
    this.trailPoints.geometry.setDrawRange(0, this.activeTrailCount);
  }

  setFlight(progress, opacity, scatter = 0, camera = null) {
    const t = Math.max(0, Math.min(1, progress));
    this.group.visible = opacity > 0.01;
    this.uniforms.uOpacity.value = opacity;
    this.uniforms.uScatter.value = scatter;
    this.trailUniforms.uOpacity.value = opacity * (1 - scatter * 0.85);

    const pos = this.curve.getPoint(t);
    this.silhouettePoints.position.copy(pos);

    const s = THREE.MathUtils.lerp(1.5, 0.45, t);
    this.silhouettePoints.scale.setScalar(s);

    if (camera) {
      this.silhouettePoints.quaternion.copy(camera.quaternion);
    }

    // 拖尾严格从雪橇尾部（local -3.6 * s）向后拖出，留出整个雪橇和驯鹿的清晰轮廓
    const camRight = new THREE.Vector3(1, 0, 0);
    const camUp = new THREE.Vector3(0, 1, 0);
    if (camera) {
      camRight.applyQuaternion(camera.quaternion);
      camUp.applyQuaternion(camera.quaternion);
    }
    const tailAnchor = camRight
      .clone()
      .multiplyScalar(-3.55 * s)
      .addScaledVector(camUp, -0.58 * s);

    const trailAttr = this.trailPoints.geometry.getAttribute('position');
    const arr = trailAttr.array;
    const trailSpan = 0.24;
    for (let i = 0; i < this._trailMax; i += 1) {
      const k = i / this._trailMax;
      const sampleT = Math.max(0, t - k * trailSpan);
      const p = this.curve.getPoint(sampleT);
      const sampleScale = THREE.MathUtils.lerp(1.5, 0.45, sampleT);
      const spread = (0.04 + k * 0.24) * sampleScale;
      const angle = i * 2.39996 + t * 8.0;

      arr[i * 3] = p.x + tailAnchor.x * (sampleScale / s) + Math.cos(angle) * spread - k * 0.6 * s;
      arr[i * 3 + 1] = p.y + tailAnchor.y * (sampleScale / s) + Math.sin(angle * 1.3) * spread * 0.45;
      arr[i * 3 + 2] = p.z + tailAnchor.z + Math.sin(angle) * spread * 0.35;
    }
    trailAttr.needsUpdate = true;
  }

  update(time) {
    this.uniforms.uTime.value = time;
    this.trailUniforms.uTime.value = time;
  }

  dispose() {
    this.silhouettePoints.geometry.dispose();
    this.silhouettePoints.material.dispose();
    this.trailPoints.geometry.dispose();
    this.trailPoints.material.dispose();
    this.texture.dispose();
  }
}
