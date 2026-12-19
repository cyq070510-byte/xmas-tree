import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { getTreeEnvelopeRadius } from '../scenes/TreeScene.js';
import { Easings } from '../utils/timeline.js';

/**
 * 程序生成发光四角许愿星贴图（粉白芯 + 香槟金十字星芒）
 */
function createWishStarTexture(size = 128) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;

  ctx.clearRect(0, 0, size, size);

  // 柔和香槟粉光晕
  const halo = ctx.createRadialGradient(c, c, 0, c, c, c);
  halo.addColorStop(0.0, 'rgba(255, 252, 244, 1.0)');
  halo.addColorStop(0.18, 'rgba(255, 232, 188, 0.88)');
  halo.addColorStop(0.45, 'rgba(255, 190, 218, 0.34)');
  halo.addColorStop(1.0, 'rgba(255, 175, 210, 0.0)');
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, size, size);

  // 精致四角星芒
  const drawRay = (angle, len, thick, alpha) => {
    ctx.save();
    ctx.translate(c, c);
    ctx.rotate(angle);
    const g = ctx.createLinearGradient(-len, 0, len, 0);
    g.addColorStop(0.0, 'rgba(255, 240, 210, 0)');
    g.addColorStop(0.45, `rgba(255, 245, 224, ${alpha})`);
    g.addColorStop(0.5, `rgba(255, 255, 255, ${Math.min(1, alpha * 1.2)})`);
    g.addColorStop(0.55, `rgba(255, 245, 224, ${alpha})`);
    g.addColorStop(1.0, 'rgba(255, 240, 210, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(0, 0, len, thick, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawRay(0, c * 0.92, c * 0.055, 0.92);
  drawRay(Math.PI / 2, c * 0.92, c * 0.055, 0.92);
  drawRay(Math.PI / 4, c * 0.42, c * 0.032, 0.55);
  drawRay(-Math.PI / 4, c * 0.42, c * 0.032, 0.55);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 离屏 Canvas 采样文字粒子点阵（系统字体栈，不依赖任何外部字体）
 */
function sampleWishTextParticles(text, targetCount) {
  const canvas = document.createElement('canvas');
  canvas.width = 768;
  canvas.height = 176;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  const chars = [...text].length;
  const fontSize = chars <= 6 ? 78 : chars <= 12 ? 60 : 44;
  ctx.font = `600 ${fontSize}px 'PingFang SC','HarmonyOS Sans SC','Microsoft YaHei',sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);

  const img = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  const raw = [];
  const step = chars <= 8 ? 2 : 2;
  let minX = canvas.width;
  let maxX = 0;
  let minY = canvas.height;
  let maxY = 0;

  for (let y = 0; y < canvas.height; y += step) {
    for (let x = 0; x < canvas.width; x += step) {
      const a = img[(y * canvas.width + x) * 4 + 3];
      if (a > 90) {
        raw.push([x, y, a / 255]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  // 兜底：极端字体不可用时生成一条心形光带点阵
  if (raw.length < 24) {
    const fallback = [];
    for (let i = 0; i < targetCount; i += 1) {
      const t = (i / targetCount) * Math.PI * 2;
      const hx = 0.08 * 16 * Math.pow(Math.sin(t), 3);
      const hy = 0.08 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t));
      fallback.push([hx, hy, 1]);
    }
    return fallback;
  }

  const cx = (minX + maxX) * 0.5;
  const cy = (minY + maxY) * 0.5;
  const spanX = Math.max(120, maxX - minX);
  const scale = Math.min(0.0108, 4.4 / spanX);

  const out = [];
  for (let i = 0; i < targetCount; i += 1) {
    const pick = raw[Math.floor((i / targetCount) * raw.length) % raw.length];
    const lx = (pick[0] - cx + (Math.random() - 0.5) * 0.65) * scale;
    const ly = -(pick[1] - cy + (Math.random() - 0.5) * 0.65) * scale;
    out.push([lx, ly, pick[2]]);
  }
  return out;
}

/**
 * 许愿系统（粒子字升空飞向树冠 + 树顶上半部持久许愿星 + localStorage 持久化）：
 * - starsGroup 挂在 tree.group 内，随树自转并锁定枝位
 * - flightGroup 挂在世界 scene 中，粒子字正对镜头从屏幕下方升起，再划弧飞入树上半部化为许愿星
 * - localStorage 读写全部 try/catch 包裹，受限环境下自动降级为内存存储，最多保留 12 颗
 */
export class WishSystem {
  constructor(initialQuality = 'high') {
    this.starsGroup = new THREE.Group();
    this.flightGroup = new THREE.Group();
    this.qualityTier = initialQuality;

    this.starTexture = createWishStarTexture(128);
    this.hitGeo = new THREE.SphereGeometry(0.56, 10, 8);
    this.hitMat = new THREE.MeshBasicMaterial({ visible: false });

    this.wishes = []; // [{ id, text, slotIndex, createdAt }]
    this._starNodes = new Map(); // id -> { group, sprite, hitMesh, localPos, phase, popElapsed }
    this._flights = []; // 飞行中的粒子字动画

    // 预生成树上半部（hNorm ∈ [0.56, 0.87]）12 个互不重叠的黄金角许愿星槽位
    this._slots = this._buildUpperSlots(CONFIG.wish.maxStars);
    this._tmpWorld = new THREE.Vector3();
    this._tmpProj = new THREE.Vector3();
    this._tmpCamForward = new THREE.Vector3();
    this._tmpCamRight = new THREE.Vector3();
    this._tmpCamUp = new THREE.Vector3();
  }

  _buildUpperSlots(count) {
    const slots = [];
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    const baseY = CONFIG.tree.baseY;
    const H = CONFIG.tree.height;

    for (let i = 0; i < count; i += 1) {
      const frac = (i + 0.5) / count;
      const hNorm = 0.56 + frac * 0.31; // 树上半部分 56% ~ 87%
      const y = baseY + hNorm * H;
      const r = getTreeEnvelopeRadius(hNorm) * 1.09 + 0.14;
      // 偏移初相角，尽量避开螺旋光带（ribbonTurns=3.5）和照片黄金角初相
      const theta = i * goldenAngle + 0.95;
      slots.push(new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r));
    }
    return slots;
  }

  setQuality(tier) {
    this.qualityTier = CONFIG.quality.tiers[tier] ? tier : 'medium';
  }

  /**
   * 启动时从 localStorage 恢复已保存的许愿星（try/catch 安全回退）
   */
  loadSavedWishes() {
    let parsed = [];
    try {
      const raw = window.localStorage.getItem(CONFIG.wish.storageKey);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          parsed = arr
            .filter((item) => item && typeof item.text === 'string' && item.text.trim())
            .slice(-CONFIG.wish.maxStars);
        }
      }
    } catch {
      parsed = [];
    }

    for (let i = 0; i < parsed.length; i += 1) {
      const item = parsed[i];
      const wish = {
        id: String(item.id || `w-${Date.now()}-${i}`),
        text: item.text.trim().slice(0, CONFIG.wish.maxLength),
        slotIndex: Number.isInteger(item.slotIndex) ? item.slotIndex % this._slots.length : i % this._slots.length,
        createdAt: Number(item.createdAt) || Date.now()
      };
      this.wishes.push(wish);
      this._mountStarNode(wish, false);
    }

    return this.wishes.length;
  }

  _persistWishes() {
    try {
      window.localStorage.setItem(CONFIG.wish.storageKey, JSON.stringify(this.wishes));
    } catch {
      // Safari 隐私模式或存储受限时自动保留在内存中，不报错
    }
  }

  _allocateSlotIndex() {
    const used = new Set(this.wishes.map((w) => w.slotIndex));
    for (let i = 0; i < this._slots.length; i += 1) {
      if (!used.has(i)) return i;
    }
    return this.wishes.length % this._slots.length;
  }

  _removeOldestIfFull() {
    while (this.wishes.length >= CONFIG.wish.maxStars) {
      const oldest = this.wishes.shift();
      if (oldest) {
        this._unmountStarNode(oldest.id);
      }
    }
  }

  _mountStarNode(wish, withPop = true) {
    const localPos = this._slots[wish.slotIndex % this._slots.length].clone();
    const nodeGroup = new THREE.Group();
    nodeGroup.position.copy(localPos);

    const mat = new THREE.SpriteMaterial({
      map: this.starTexture,
      color: new THREE.Color('#fff1d6'),
      transparent: true,
      opacity: withPop ? 0.0 : 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false
    });
    const sprite = new THREE.Sprite(mat);
    sprite.scale.setScalar(withPop ? 0.08 : 0.78);
    sprite.renderOrder = 10;
    nodeGroup.add(sprite);

    const hitMesh = new THREE.Mesh(this.hitGeo, this.hitMat);
    hitMesh.userData = { pickType: 'wish', wishId: wish.id };
    nodeGroup.add(hitMesh);

    this.starsGroup.add(nodeGroup);
    this._starNodes.set(wish.id, {
      wish,
      group: nodeGroup,
      sprite,
      hitMesh,
      localPos,
      phase: Math.random() * Math.PI * 2,
      popElapsed: withPop ? 0 : 10
    });
  }

  _unmountStarNode(wishId) {
    const node = this._starNodes.get(wishId);
    if (!node) return;
    this.starsGroup.remove(node.group);
    node.sprite.material.dispose();
    this._starNodes.delete(wishId);
  }

  /**
   * 提交一条新愿望：
   * 粒子字从屏幕下方升起 -> 螺旋凝聚飞向树上半部槽位 -> 挂上许愿星并回调 onLand(wish)
   */
  submitWish(rawText, { camera = null, onLand = null, instant = false } = {}) {
    const text = String(rawText || '').trim().slice(0, CONFIG.wish.maxLength);
    if (!text) return null;

    this._removeOldestIfFull();
    const slotIndex = this._allocateSlotIndex();
    const wish = {
      id: `wish-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      text,
      slotIndex,
      createdAt: Date.now()
    };

    this.wishes.push(wish);
    this._persistWishes();

    if (instant || !camera) {
      this._mountStarNode(wish, true);
      if (onLand) onLand(wish);
      return wish;
    }

    // 构造粒子字飞行特效
    const targetCount = CONFIG.wish.particleCount[this.qualityTier] || 760;
    const sampled = sampleWishTextParticles(text, targetCount);

    // 根据当前相机姿态把文字基座放在镜头前方偏下处，确保任何旋转视角下都清晰正对用户
    camera.updateMatrixWorld();
    camera.getWorldDirection(this._tmpCamForward).normalize();
    this._tmpCamRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    this._tmpCamUp.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

    const dist = Math.min(10.6, Math.max(6.8, camera.position.length() * 0.44));
    const baseCenter = camera.position
      .clone()
      .addScaledVector(this._tmpCamForward, dist)
      .addScaledVector(this._tmpCamUp, -dist * 0.16);

    const aspect = camera.aspect || 1.6;
    const textScale = aspect < 0.85 ? 0.58 : 0.86;

    const startPositions = new Float32Array(targetCount * 3);
    const risePositions = new Float32Array(targetCount * 3);
    const colors = new Float32Array(targetCount * 3);
    const seeds = new Float32Array(targetCount);
    const sizes = new Float32Array(targetCount);

    const colPink = new THREE.Color('#ffe0ee');
    const colGold = new THREE.Color('#ffe6a6');
    const tmpCol = new THREE.Color();

    for (let i = 0; i < targetCount; i += 1) {
      const [lx, ly] = sampled[i];
      const i3 = i * 3;
      const wx = baseCenter.x + this._tmpCamRight.x * (lx * textScale) + this._tmpCamUp.x * (ly * textScale);
      const wy = baseCenter.y + this._tmpCamRight.y * (lx * textScale) + this._tmpCamUp.y * (ly * textScale);
      const wz = baseCenter.z + this._tmpCamRight.z * (lx * textScale) + this._tmpCamUp.z * (ly * textScale);

      // 起始点稍偏下并轻度散开
      startPositions[i3] = wx + (Math.random() - 0.5) * 0.28;
      startPositions[i3 + 1] = wy - 1.05 - Math.random() * 0.55;
      startPositions[i3 + 2] = wz + (Math.random() - 0.5) * 0.28;

      // 成形可读位置（向上悬浮）
      risePositions[i3] = wx + this._tmpCamUp.x * 1.05;
      risePositions[i3 + 1] = wy + this._tmpCamUp.y * 1.05;
      risePositions[i3 + 2] = wz + this._tmpCamUp.z * 1.05;

      tmpCol.copy(colGold).lerp(colPink, Math.random() * 0.42);
      colors[i3] = tmpCol.r;
      colors[i3 + 1] = tmpCol.g;
      colors[i3 + 2] = tmpCol.b;

      seeds[i] = Math.random();
      sizes[i] = 3.2 + Math.random() * 2.2;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(risePositions, 3));
    geometry.setAttribute('aStartPos', new THREE.BufferAttribute(startPositions, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));

    const targetWorld = this._getSlotWorldPos(slotIndex);
    const dpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax);

    const uniforms = {
      uProgress: { value: 0 },
      uTime: { value: 0 },
      uTarget: { value: targetWorld.clone() },
      uPixelRatio: { value: dpr }
    };

    const material = new THREE.ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexShader: /* glsl */ `
        attribute vec3 aStartPos;
        attribute vec3 aColor;
        attribute float aSeed;
        attribute float aSize;

        uniform float uProgress;
        uniform float uTime;
        uniform vec3 uTarget;
        uniform float uPixelRatio;

        varying vec3 vColor;
        varying float vAlpha;

        float easeOutCubic(float t) {
          float f = 1.0 - clamp(t, 0.0, 1.0);
          return 1.0 - f * f * f;
        }
        float easeInOutCubic(float t) {
          float x = clamp(t, 0.0, 1.0);
          return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) / 2.0;
        }

        void main() {
          vec3 p;
          float alpha = 1.0;

          if (uProgress < 0.24) {
            // 阶段 1：粒子自底部汇拢成形为可读愿望文字
            float f = easeOutCubic(uProgress / 0.24);
            p = mix(aStartPos, position, f);
            alpha = smoothstep(0.0, 0.14, uProgress);
          } else if (uProgress < 0.54) {
            // 阶段 2：悬停缓慢升起、微闪烁展示文字
            float f = (uProgress - 0.24) / 0.30;
            p = position + vec3(0.0, f * 0.55, 0.0);
            p.x += sin(uTime * 3.0 + aSeed * 18.0) * 0.02;
            alpha = 0.98;
          } else {
            // 阶段 3：沿柔和螺旋曲线汇聚飞向树上半部许愿星槽位
            float rawF = (uProgress - 0.54) / 0.46;
            float delay = aSeed * 0.16;
            float f = easeInOutCubic(clamp((rawF - delay) / (1.0 - delay), 0.0, 1.0));
            vec3 fromP = position + vec3(0.0, 0.55, 0.0);
            vec3 base = mix(fromP, uTarget, f);
            float swirlAmp = sin(f * 3.1415926) * (0.55 + aSeed * 0.55);
            float ang = f * 7.5 + aSeed * 6.28318;
            p = base + vec3(cos(ang) * swirlAmp, sin(f * 3.1415926) * 0.85, sin(ang) * swirlAmp);
            alpha = 1.0 - smoothstep(0.88, 1.0, rawF);
          }

          float sparkle = 0.78 + 0.22 * sin(uTime * 9.0 + aSeed * 25.0);
          vAlpha = alpha * sparkle;
          vColor = aColor;

          vec4 mvPosition = modelViewMatrix * vec4(p, 1.0);
          float dist = max(2.2, -mvPosition.z);
          gl_PointSize = clamp(aSize * (15.5 / dist) * uPixelRatio, 1.8, 15.0);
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
          vec3 col = mix(vColor, vec3(1.0, 0.98, 1.0), core * 0.55);
          float a = clamp((core + glow) * vAlpha, 0.0, 1.0);
          gl_FragColor = vec4(col * a, a);
        }
      `
    });

    const points = new THREE.Points(geometry, material);
    points.frustumCulled = false;
    points.renderOrder = 14;
    this.flightGroup.add(points);

    this._flights.push({
      wish,
      points,
      uniforms,
      elapsed: 0,
      duration: CONFIG.wish.flightDurationSec,
      onLand
    });

    return wish;
  }

  /**
   * 兼容 TreeScene.addWishStar(text) 接口
   */
  addWishStar(text, options = {}) {
    return this.submitWish(text, options);
  }

  _getSlotWorldPos(slotIndex) {
    const local = this._slots[slotIndex % this._slots.length];
    this.starsGroup.updateWorldMatrix(true, false);
    return this._tmpWorld.copy(local).applyMatrix4(this.starsGroup.matrixWorld);
  }

  getHitTargets() {
    const list = [];
    for (const node of this._starNodes.values()) {
      list.push(node.hitMesh);
    }
    return list;
  }

  getWishById(wishId) {
    return this.wishes.find((w) => w.id === wishId) || null;
  }

  getWishCount() {
    return this.wishes.length;
  }

  /**
   * 计算指定许愿星的当前屏幕像素坐标（用于锚定愿望气泡）
   */
  getWishScreenPosition(wishId, camera, viewportW, viewportH) {
    const node = this._starNodes.get(wishId);
    if (!node || !camera) return null;

    node.group.getWorldPosition(this._tmpWorld);
    this._tmpProj.copy(this._tmpWorld).project(camera);
    const inFront = this._tmpProj.z >= -1 && this._tmpProj.z <= 1;
    const x = (this._tmpProj.x * 0.5 + 0.5) * viewportW;
    const y = (-this._tmpProj.y * 0.5 + 0.5) * viewportH;
    return { x, y, visible: inFront };
  }

  update(time, dt) {
    // 更新树冠已挂许愿星的呼吸与弹出动画
    for (const node of this._starNodes.values()) {
      if (node.popElapsed < 0.55) {
        node.popElapsed += dt;
        const p = Math.min(1, node.popElapsed / 0.55);
        const eased = Easings.easeOutBack(p);
        node.sprite.scale.setScalar(0.82 * Math.max(0.1, eased));
        node.sprite.material.opacity = Math.min(1, p * 1.4);
      } else {
        const pulse = 0.72 + 0.14 * Math.sin(time * 2.4 + node.phase);
        node.sprite.scale.setScalar(pulse);
        node.sprite.material.opacity = 0.88 + 0.12 * Math.sin(time * 3.1 + node.phase * 1.3);
      }
    }

    // 更新飞行中的粒子字愿望
    for (let i = this._flights.length - 1; i >= 0; i -= 1) {
      const f = this._flights[i];
      f.elapsed += dt;
      const progress = Math.min(1, f.elapsed / f.duration);
      f.uniforms.uProgress.value = progress;
      f.uniforms.uTime.value = time;
      // 实时跟踪树体自转后的目标槽位世界坐标
      f.uniforms.uTarget.value.copy(this._getSlotWorldPos(f.wish.slotIndex));

      if (progress >= 1) {
        this.flightGroup.remove(f.points);
        f.points.geometry.dispose();
        f.points.material.dispose();
        this._flights.splice(i, 1);

        // 落地成形为许愿星
        this._mountStarNode(f.wish, true);
        if (f.onLand) f.onLand(f.wish);
      }
    }
  }

  dispose() {
    for (const f of this._flights) {
      this.flightGroup.remove(f.points);
      f.points.geometry.dispose();
      f.points.material.dispose();
    }
    this._flights = [];

    for (const node of this._starNodes.values()) {
      this.starsGroup.remove(node.group);
      node.sprite.material.dispose();
    }
    this._starNodes.clear();

    this.starTexture.dispose();
    this.hitGeo.dispose();
    this.hitMat.dispose();
  }
}
