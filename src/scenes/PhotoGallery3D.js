import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { createSoftGlowTexture } from '../utils/textures.js';
import {
  computeAdaptiveFrameLayout,
  createDemoPhotoCanvas,
  createPlaceholderPhotoCanvas,
  FRAME_STYLES,
  getPhotoFrameBackTexture,
  getPhotoFrameTexture
} from '../utils/photoFrames.js';
import { getTreeEnvelopeRadius } from './TreeScene.js';

const GOLDEN_ANGLE = 2.399963229728653;
const MAX_AUTO_YAW_RAD = (35 * Math.PI) / 180; // 偏航向相机靠拢，最大偏离树径向 ±35°
const RAD_TO_DEG = 180 / Math.PI;

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function smooth01(a, b, x) {
  const t = clamp01((x - a) / Math.max(1e-4, b - a));
  return t * t * (3 - 2 * t);
}

/**
 * 采样螺旋光带 3D 中心线，确保相框挂载点主动避开螺旋光带
 */
function sampleSpiralRibbon(samples = 220) {
  const { baseY, height, ribbon } = CONFIG.tree;
  const rOff = ribbon.radiusOffset ?? 1.055;
  const pts = [];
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

function minDistSqToPoints(pos, list) {
  let minSq = Infinity;
  for (let i = 0; i < list.length; i += 1) {
    const dSq = pos.distanceToSquared(list[i]);
    if (dSq < minSq) minSq = dSq;
  }
  return minSq;
}

/**
 * 按 cover 模式居中裁切照片 UV，确保任何比例（含 >2:1 或 <1:2 极端比例）都严丝合缝填满相框窗口，无黑边无拉伸
 */
function applyCoverUV(tex, imgWidth, imgHeight, planeAspect) {
  if (!tex) return;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  const imgAspect = Math.max(1, imgWidth) / Math.max(1, imgHeight);
  const target = Math.max(0.25, planeAspect);

  if (imgAspect > target * 1.002) {
    const rx = target / imgAspect;
    tex.repeat.set(rx, 1);
    tex.offset.set((1 - rx) * 0.5, 0);
  } else if (imgAspect < target * 0.998) {
    const ry = imgAspect / target;
    tex.repeat.set(1, ry);
    tex.offset.set(0, (1 - ry) * 0.5);
  } else {
    tex.repeat.set(1, 1);
    tex.offset.set(0, 0);
  }
}

/**
 * 树表面挂载的 3D 照片与相框画廊（阶段 2 收尾补丁版）：
 * - 自适应相框比例：固定边框宽度、窗口比例 = 照片比例（极端比例居中裁切到 [1:2, 2:1]），长边不超过卡片最大尺寸，零黑边
 * - 同款相框背面：背面使用与正面同款边框 + 浅色雪花花纹背板（绝非纯灰）
 * - 视角交互体验：法线与相机视线夹角 > 70° 时淡出至 30% 透明度；卡片绕挂钩轻摆并自动朝向镜头 ±25°
 * - 常驻缩放：默认视距宽/长边约树高 6%，拉近至近处平滑放大至 10%，任何距离绝不消失
 */
export class PhotoGallery3D {
  constructor({ initialQuality = 'high', onLayoutReady = null } = {}) {
    this.group = new THREE.Group();
    this.group.visible = false;

    this._onLayoutReady = onLayoutReady;
    this.photos = [];
    this.cards = [];
    this.hitTargets = [];
    this.isPlaceholderMode = false;
    this.isDemoMode = false;
    this.qualityTier = initialQuality;
    this._tierScale = initialQuality === 'low' ? (CONFIG.photos.mobileCardScale ?? 0.88) : 1.0;

    this._treeReveal = 0;
    this._currentZoomScale = (CONFIG.photos.cardMinWidth ?? 0.6) / Math.max(0.1, CONFIG.photos.cardMaxWidth ?? 1.0);
    this._lightLevel = 1;
    this._hiddenCardIndex = -1;

    this._thumbQueue = [];
    this._activeThumbLoads = 0;
    this._pendingGpuUploads = [];
    this._disposed = false;

    this.hintTexture = createSoftGlowTexture(64);
    this.sharedHookGeom = new THREE.TorusGeometry(0.038, 0.010, 8, 16);
    this.sharedThreadGeom = new THREE.CylinderGeometry(0.005, 0.005, 0.24, 6);
    this.baseGoldMat = new THREE.MeshStandardMaterial({
      color: '#efd192',
      emissive: '#8f692b',
      emissiveIntensity: 0.45,
      metalness: 0.62,
      roughness: 0.26,
      transparent: true,
      opacity: 0
    });
    this.sharedHitMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      colorWrite: false,
      side: THREE.FrontSide
    });

    this._tmpWorldPos = new THREE.Vector3();
    this._tmpWorldQuat = new THREE.Quaternion();
    this._tmpCardWorldQuat = new THREE.Quaternion();
    this._tmpOutward = new THREE.Vector3();
    this._tmpRight = new THREE.Vector3();
    this._tmpLiveNormal = new THREE.Vector3();
    this._tmpToCam = new THREE.Vector3();
    this._tmpOutwardXZ = new THREE.Vector3();
    this._tmpRightXZ = new THREE.Vector3();
    this._tmpToCamXZ = new THREE.Vector3();
    this._yAxis = new THREE.Vector3(0, 1, 0);

    // 阶段 3 宇宙炸开悬浮照片群 + 滑动轻位移回弹 + 面向相机星座对齐 + 指尖停留选中进度高亮 + 安全区避让
    this._explodeFactor = 0;
    this._explodeDir = 1;
    this._cosmicFacingYaw = 0;
    this._dwellIndex = -1;
    this._dwellProgress = 0;
    this._cosmicSwipeOffset = new THREE.Vector2(0, 0);
    this._cosmicWaveAnim = null;
    this._cosmicHeartAnim = null;
    this._helpAvoidBlend = 0;
    this._tmpCamLocal = new THREE.Vector3();
    this._tmpCosmicPos = new THREE.Vector3();
    this._tmpHeartPos = new THREE.Vector3();
    this._tmpSafeWorld = new THREE.Vector3();
    this._tmpSafeView = new THREE.Vector3();
    this._pickTmpCenter = new THREE.Vector3();
    this._pickTmpCorner = new THREE.Vector3();
    this._rectCorners = [
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3()
    ];
    this._hitTargetsBuf = [];
  }

  /**
   * 黄金角螺旋挂载槽位：高度 15%–82%，树表外侧 4% 半径，主动避开 3.5 圈螺旋光带且卡片互不重叠
   */
  static computeSlots(count) {
    const n = Math.max(1, count);
    const slots = [];
    const placedPos = [];
    const ribbonPts = sampleSpiralRibbon(220);

    const hMin = CONFIG.photos.heightMin ?? 0.15;
    const hMax = CONFIG.photos.heightMax ?? 0.82;
    const rMul = CONFIG.photos.cardOutwardOffset ?? 1.04;
    const startTheta = 2.05;

    const dhTries = [0, 0.022, -0.022, 0.044, -0.044];
    const dtTries = [0, 0.24, -0.24, 0.48, -0.48, 0.72, -0.72];

    for (let i = 0; i < n; i += 1) {
      const frac = n === 1 ? 0.45 : i / (n - 1);
      const hBase = hMin + Math.pow(frac, 0.88) * (hMax - hMin);
      const thetaBase = startTheta + i * GOLDEN_ANGLE;

      const minCardDist = hBase > 0.72 ? 0.96 : 1.18;
      const minRibbonDist = 0.44;

      let best = null;
      let bestScore = -1;

      for (const dh of dhTries) {
        const hCand = Math.max(hMin, Math.min(hMax, hBase + dh));
        const envR = getTreeEnvelopeRadius(hCand);
        const r = envR * rMul;
        const y = CONFIG.tree.baseY + hCand * CONFIG.tree.height;

        for (const dt of dtTries) {
          const theta = thetaBase + dt;
          const pos = new THREE.Vector3(Math.cos(theta) * r, y, Math.sin(theta) * r);
          const dRibbon = Math.sqrt(minDistSqToPoints(pos, ribbonPts));
          const dCard = placedPos.length > 0 ? Math.sqrt(minDistSqToPoints(pos, placedPos)) : 99;

          if (dRibbon >= minRibbonDist && dCard >= minCardDist) {
            best = { pos, theta, hNorm: hCand };
            break;
          }

          const penalty = Math.abs(dh) * 4.0 + Math.abs(dt) * 0.15;
          const score = Math.min(dRibbon * 2.1, dCard) - penalty;
          if (score > bestScore) {
            bestScore = score;
            best = { pos, theta, hNorm: hCand };
          }
        }
        if (
          best &&
          Math.sqrt(minDistSqToPoints(best.pos, ribbonPts)) >= minRibbonDist &&
          (placedPos.length === 0 || Math.sqrt(minDistSqToPoints(best.pos, placedPos)) >= minCardDist)
        ) {
          break;
        }
      }

      placedPos.push(best.pos);
      slots.push(best);
    }

    return slots;
  }

  setQuality(tier) {
    this.qualityTier = tier;
    this._tierScale = tier === 'low' ? (CONFIG.photos.mobileCardScale ?? 0.88) : 1.0;
  }

  _buildDemoEntries() {
    const count = CONFIG.photos.demoCount ?? 15;
    // 明确覆盖竖图(3:4 / 9:16 / <1:2极端竖图)、横图(4:3 / 16:9 / >2:1极端横图)、方图(1:1)
    const aspects = [
      [640, 960],  // 2:3 竖图
      [960, 640],  // 3:2 横图
      [840, 840],  // 1:1 方图
      [420, 1080], // <1:2 极端竖图（居中裁切到 1:2）
      [1260, 520], // >2:1 极端横图（居中裁切到 2:1）
      [720, 960],  // 3:4 竖图
      [960, 720],  // 4:3 横图
      [840, 840]   // 1:1 方图
    ];
    const list = [];
    for (let i = 0; i < count; i += 1) {
      const [w, h] = aspects[i % aspects.length];
      const frameIdx = i % FRAME_STYLES.length;
      const orientTag = w > h * 1.05 ? '横图' : h > w * 1.05 ? '竖图' : '方图';
      list.push({
        id: `demo-${i + 1}`,
        demoIndex: i,
        thumb: '',
        full: '',
        width: w,
        height: h,
        frame: frameIdx,
        caption: `演示照片 ${i + 1} · ${orientTag}`,
        isPlaceholder: false,
        isDemo: true
      });
    }
    return list;
  }

  _buildPlaceholderEntries() {
    const count = CONFIG.photos.placeholderCount ?? 15;
    const aspects = [
      [640, 860],
      [860, 640],
      [760, 760]
    ];
    const list = [];
    for (let i = 0; i < count; i += 1) {
      const [w, h] = aspects[i % aspects.length];
      const frameIdx = i % FRAME_STYLES.length;
      list.push({
        id: `placeholder-${i + 1}`,
        thumb: '',
        full: '',
        width: w,
        height: h,
        frame: frameIdx,
        caption: `把照片放进 photos-src/ 并运行 npm run photos`,
        isPlaceholder: true,
        isDemo: false
      });
    }
    return list;
  }

  async loadPhotos({ demoMode = false, forceEmpty = false, waitForUnlock = false, encryptedPhotos = null } = {}) {
    if (waitForUnlock) {
      // 加密朋友模式：输入密码并成功解密 manifest.enc 之前，绝不加载任何照片
      this.isDemoMode = false;
      this.isPlaceholderMode = false;
      this.photos = [];
      this._clearCards();
      return;
    }

    let items = [];
    this.isDemoMode = Boolean(demoMode);

    if (Array.isArray(encryptedPhotos)) {
      this.isPlaceholderMode = encryptedPhotos.length === 0;
      items = encryptedPhotos.length > 0 ? encryptedPhotos : this._buildPlaceholderEntries();
    } else if (demoMode) {
      this.isPlaceholderMode = false;
      items = this._buildDemoEntries();
    } else {
      if (!forceEmpty) {
        try {
          const res = await fetch(CONFIG.photos.manifestUrl, { cache: 'no-cache' });
          if (res.ok) {
            const data = await res.json();
            if (data && Array.isArray(data.photos) && data.photos.length > 0) {
              items = data.photos.map((p, idx) => ({
                id: p.id || `photo-${idx + 1}`,
                thumb: p.thumb || p.full || '',
                full: p.full || p.thumb || '',
                width: Number(p.width) > 0 ? Number(p.width) : 1000,
                height: Number(p.height) > 0 ? Number(p.height) : 1000,
                frame: Number.isInteger(p.frame) ? p.frame : idx % FRAME_STYLES.length,
                caption: typeof p.caption === 'string' ? p.caption : '',
                isPlaceholder: false,
                isDemo: false
              }));
            }
          }
        } catch {
          // manifest 缺失或读取失败时自动使用占位相框，绝不报错
        }
      }

      if (items.length === 0) {
        this.isPlaceholderMode = true;
        items = this._buildPlaceholderEntries();
      } else {
        this.isPlaceholderMode = false;
      }
    }

    if (this._disposed) return;

    this.photos = items;
    this._rebuildCards();

    if (typeof this._onLayoutReady === 'function') {
      this._onLayoutReady(this.getReservedPositions());
    }
  }

  _clearCards() {
    this._thumbQueue.length = 0;
    this._pendingGpuUploads.length = 0;
    for (const card of this.cards) {
      this.group.remove(card.anchor);
      card.photoGeom.dispose();
      card.frameGeom.dispose();
      card.backGeom.dispose();
      card.hitGeom.dispose();
      card.photoMat.dispose();
      card.frameMat.dispose();
      card.backMat.dispose();
      card.goldMat.dispose();
      card.hintMat.dispose();
      if (card.photoTexture) {
        card.photoTexture.dispose();
      }
    }
    this.cards = [];
    this.hitTargets = [];
  }

  _rebuildCards() {
    this._clearCards();
    const slots = PhotoGallery3D.computeSlots(this.photos.length);
    // 卡片长边上限严格不超过 cardMaxWidth（10% 树高 = 1.0），运行时按镜头距离在 6%–10% 间平滑缩放
    const maxLongEdge = CONFIG.photos.cardMaxWidth ?? CONFIG.tree.height * 0.1;
    const hitScale = CONFIG.photos.hitScale ?? 1.3;

    this.photos.forEach((photo, index) => {
      const slot = slots[index];
      const layout = computeAdaptiveFrameLayout(photo.width, photo.height, maxLongEdge);
      const cardW = layout.outerW;
      const cardH = layout.outerH;

      const anchor = new THREE.Group();
      const baseYaw = Math.atan2(slot.pos.x, slot.pos.z);
      anchor.position.copy(slot.pos);
      anchor.rotation.y = baseYaw;

      // 挂钩顶部微光星点暗示
      const hintMat = new THREE.SpriteMaterial({
        map: this.hintTexture,
        color: new THREE.Color(index % 2 === 0 ? '#ffe9b8' : '#ffd2e6'),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending
      });
      const hintSprite = new THREE.Sprite(hintMat);
      hintSprite.position.set(0, cardH * 0.34, 0.06);
      hintSprite.scale.set(0.32, 0.32, 1);
      anchor.add(hintSprite);

      // 挂件根容器（常驻可见，随镜头距离平滑缩放）
      const hangerGroup = new THREE.Group();
      hangerGroup.visible = false;
      anchor.add(hangerGroup);

      // 顶部细线与金色小挂钩
      const goldMat = this.baseGoldMat.clone();
      const threadLen = 0.24;
      const threadMesh = new THREE.Mesh(this.sharedThreadGeom, goldMat);
      threadMesh.position.set(0, cardH * 0.5 + threadLen * 0.5 + 0.02, 0);

      const hookMesh = new THREE.Mesh(this.sharedHookGeom, goldMat);
      hookMesh.position.set(0, cardH * 0.5 + 0.022, 0);
      hangerGroup.add(threadMesh, hookMesh);

      // 摆动枢轴（绕顶部挂钩轻摆 + 自动朝向镜头 ±25°）
      const pivot = new THREE.Group();
      pivot.position.set(0, cardH * 0.5 + 0.02, 0);
      hangerGroup.add(pivot);

      const frameCenterY = -cardH * 0.5 - 0.02;

      // 正面同款自适应相框（固定边框厚度 + <=3% 浅色衬纸 + 窗口比例 = 照片比例）
      const frameEntry = getPhotoFrameTexture(photo.frame, layout.winAspect);
      const frameGeom = new THREE.PlaneGeometry(cardW, cardH);
      const frameMat = new THREE.MeshBasicMaterial({
        map: frameEntry.texture,
        color: new THREE.Color('#eae3ea'),
        transparent: true,
        opacity: 0,
        alphaTest: 0.02,
        side: THREE.FrontSide
      });
      const frameMesh = new THREE.Mesh(frameGeom, frameMat);
      frameMesh.position.set(0, frameCenterY, 0.010);

      // 背面独立材质（DoubleSide + 加色微光柔粉雪花背板）：同款相框边框 + 柔和粉白底 + 浅色雪花暗纹
      // 使用柔和粉白加色混合，即使在树背面 <=20% 透明态下也只呈现细腻粉白雪花微影，绝不发灰变脏
      const backEntry = getPhotoFrameBackTexture(photo.frame, layout.winAspect);
      const backGeom = new THREE.PlaneGeometry(cardW, cardH);
      const backMat = new THREE.MeshBasicMaterial({
        map: backEntry.texture,
        color: new THREE.Color('#ffb6da'),
        transparent: true,
        opacity: 0,
        alphaTest: 0.01,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide
      });
      const backMesh = new THREE.Mesh(backGeom, backMat);
      backMesh.position.set(0, frameCenterY, -0.004);
      backMesh.rotation.y = Math.PI;

      // 照片内页平面：外扩充足出血量压在浅色衬纸后方，彻底杜绝任何黑边或缝隙
      const bleedX = layout.padLeft * 0.44;
      const bleedY = layout.padTop * 0.44;
      const photoW = layout.winW + bleedX;
      const photoH = layout.winH + bleedY;
      const planeAspect = photoW / Math.max(1e-4, photoH);
      const photoGeom = new THREE.PlaneGeometry(photoW, photoH);

      let initialTex = null;
      let ownsInitialTex = false;
      if (photo.isDemo) {
        const longPx = 280;
        const cw = photo.width >= photo.height ? longPx : Math.max(96, Math.round((longPx * photo.width) / photo.height));
        const ch = photo.height > photo.width ? longPx : Math.max(96, Math.round((longPx * photo.height) / photo.width));
        const demoCanvas = createDemoPhotoCanvas(photo.demoIndex ?? index, cw, ch);
        initialTex = new THREE.CanvasTexture(demoCanvas);
        initialTex.colorSpace = THREE.SRGBColorSpace;
        applyCoverUV(initialTex, cw, ch, planeAspect);
        ownsInitialTex = true;
      } else if (photo.isPlaceholder) {
        const cw = layout.winAspect >= 1 ? 280 : Math.round(280 * layout.winAspect);
        const ch = layout.winAspect >= 1 ? Math.round(280 / layout.winAspect) : 280;
        const placeholderCanvas = createPlaceholderPhotoCanvas(index, cw, ch);
        initialTex = new THREE.CanvasTexture(placeholderCanvas);
        initialTex.colorSpace = THREE.SRGBColorSpace;
        applyCoverUV(initialTex, cw, ch, planeAspect);
        ownsInitialTex = true;
      } else {
        // 实图缩略图排队加载期间先用柔粉雪花纹理占位，绝不允许出现无贴图的纯灰/纯白空白矩形
        initialTex = backEntry.texture;
        ownsInitialTex = false;
      }

      const photoMat = new THREE.MeshBasicMaterial({
        map: initialTex,
        color: new THREE.Color('#f4edf2'),
        transparent: true,
        opacity: 0,
        side: THREE.FrontSide
      });
      const photoMesh = new THREE.Mesh(photoGeom, photoMat);
      photoMesh.position.set(layout.winOffsetX, frameCenterY + layout.winOffsetY, 0.002);

      // 比可见卡片大 30% 的隐形命中平面，任意距离好点
      const hitGeom = new THREE.PlaneGeometry(cardW * hitScale, cardH * hitScale);
      const hitMesh = new THREE.Mesh(hitGeom, this.sharedHitMat);
      hitMesh.position.set(0, frameCenterY, 0.016);
      hitMesh.userData = { pickType: 'photo', photoIndex: index };

      pivot.add(backMesh, photoMesh, frameMesh, hitMesh);

      const pseudo = ((Math.sin(index * 17.31 + 1.9) * 43758.5453) % 1 + 1) % 1;
      const pseudo2 = ((Math.sin(index * 41.7 + 3.4) * 19341.231) % 1 + 1) % 1;
      const maxRoll = (6 * Math.PI) / 180;
      const baseTiltZ = (pseudo * 2 - 1) * maxRoll;
      const baseTiltX = -0.105 - pseudo2 * 0.045;
      pivot.rotation.set(baseTiltX, 0, baseTiltZ);

      this.group.add(anchor);

      const cardObj = {
        index,
        photo,
        slot,
        layout,
        planeAspect,
        anchor,
        hangerGroup,
        pivot,
        hintSprite,
        hintMat,
        cardW,
        cardH,
        frameMesh,
        frameGeom,
        frameMat,
        backMesh,
        backGeom,
        backMat,
        photoMesh,
        photoGeom,
        photoMat,
        hitMesh,
        hitGeom,
        goldMat,
        photoTexture: ownsInitialTex ? initialTex : null,
        baseYaw,
        baseTiltX,
        baseTiltZ,
        cosmicPos: this._computeCosmicPosition(index, this.photos.length),
        cosmicHeartPos: this._computeCosmicHeartPosition(index, this.photos.length),
        cosmicDriftSeed: pseudo * Math.PI * 2 + index * 0.77,
        cosmicTiltAmp: 0.08 + pseudo2 * 0.07,
        currentAutoYaw: 0,
        swayPhase: pseudo * Math.PI * 2,
        swaySpeed: 1.15 + pseudo2 * 0.5,
        facingCos: 1,
        facingAlpha: 1,
        thumbState: photo.isDemo || photo.isPlaceholder ? 'loaded' : 'idle'
      };

      this.cards.push(cardObj);
      this.hitTargets.push(hitMesh);

      if (ownsInitialTex && initialTex) {
        this._pendingGpuUploads.push(initialTex);
      }
      if (!photo.isDemo && !photo.isPlaceholder && (photo.thumb || typeof photo.resolveThumb === 'function')) {
        this._thumbQueue.push(cardObj);
      }
    });

    this._pumpThumbQueue();
  }

  /**
   * 分帧预上传照片纹理到 GPU（每帧严格只上传 1 张），彻底消除集中上传引起的主线程与驱动卡顿
   */
  uploadNextTexture(renderer) {
    if (!renderer || typeof renderer.initTexture !== 'function' || this._pendingGpuUploads.length === 0) {
      return false;
    }
    const tex = this._pendingGpuUploads.shift();
    if (tex) {
      try {
        renderer.initTexture(tex);
      } catch {
        // ignore if texture already disposed
      }
      return true;
    }
    return false;
  }

  _pumpThumbQueue() {
    const maxConcurrency = CONFIG.photos.maxThumbConcurrency ?? 4;
    while (!this._disposed && this._activeThumbLoads < maxConcurrency && this._thumbQueue.length > 0) {
      const card = this._thumbQueue.shift();
      if (!card || card.thumbState !== 'idle') continue;
      card.thumbState = 'loading';
      this._activeThumbLoads += 1;
      this._loadSingleThumb(card);
    }
  }

  _loadSingleThumb(card) {
    const finish = () => {
      this._activeThumbLoads = Math.max(0, this._activeThumbLoads - 1);
      this._pumpThumbQueue();
    };

    const applyFallback = () => {
      if (this._disposed) {
        finish();
        return;
      }
      const cw = card.layout.winAspect >= 1 ? 280 : Math.round(280 * card.layout.winAspect);
      const ch = card.layout.winAspect >= 1 ? Math.round(280 / card.layout.winAspect) : 280;
      const fallbackCanvas = createPlaceholderPhotoCanvas(card.index, cw, ch);
      const tex = new THREE.CanvasTexture(fallbackCanvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      applyCoverUV(tex, cw, ch, card.planeAspect);
      if (card.photoTexture) card.photoTexture.dispose();
      card.photoTexture = tex;
      card.photoMat.map = tex;
      card.photoMat.color.set('#f4edf2');
      card.photoMat.needsUpdate = true;
      card.thumbState = 'fallback';
      finish();
    };

    const loadImgUrl = (srcUrl) => {
      if (!srcUrl || this._disposed) {
        applyFallback();
        return;
      }
      const img = new Image();
      img.decoding = 'async';

      img.onload = () => {
        if (this._disposed) {
          finish();
          return;
        }
        const tex = new THREE.Texture(img);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = true;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        applyCoverUV(tex, img.naturalWidth || card.photo.width, img.naturalHeight || card.photo.height, card.planeAspect);
        tex.needsUpdate = true;

        if (card.photoTexture) card.photoTexture.dispose();
        card.photoTexture = tex;
        card.photoMat.map = tex;
        card.photoMat.color.set('#f4edf2');
        card.photoMat.needsUpdate = true;
        card.thumbState = 'loaded';
        this._pendingGpuUploads.push(tex);
        finish();
      };

      img.onerror = applyFallback;
      img.src = srcUrl;
    };

    // 加密照片首次按需在浏览器本地解密一次并缓存为内存 blob: URL，后续切图不再重复解密
    if (!card.photo.thumb && typeof card.photo.resolveThumb === 'function') {
      card.photo
        .resolveThumb()
        .then((blobUrl) => {
          if (this._disposed) {
            finish();
            return;
          }
          if (blobUrl) {
            card.photo.thumb = blobUrl;
            loadImgUrl(blobUrl);
          } else {
            applyFallback();
          }
        })
        .catch(applyFallback);
      return;
    }

    loadImgUrl(card.photo.thumb);
  }

  _computeCosmicPosition(index, total) {
    // 将全部照片（11 张实图或 15 张演示图）分层铺开在正面宇宙视野内：
    // - 3 层立体景深（近大远小）+ 错落网格抖动，确保全部照片都在屏幕内、互不重叠、容易用食指对准
    const n = Math.max(1, total);
    const cols = n <= 9 ? 3 : n <= 12 ? 4 : 5;
    const rows = Math.ceil(n / cols);
    const row = Math.floor(index / cols);
    const col = index % cols;
    const itemsInRow = row === rows - 1 ? n - row * cols : cols;

    // 居中均衡排布各行（如 11 张 -> 4+4+3 错落星座排布）
    const uCol = itemsInRow === 1 ? 0 : (col / (itemsInRow - 1)) * 2 - 1;
    const uRow = rows === 1 ? 0 : (row / (rows - 1)) * 2 - 1;

    // 轻微有机错位，告别呆板网格同时绝对保留间距不重叠
    const jitterX = (((index * 7 + 3) % 5) - 2) * 0.13;
    const jitterY = (((index * 5 + 1) % 5) - 2) * 0.11;
    const rowStagger = (row % 2 === 1 ? 0.28 : -0.14);

    // 三层景深（近 +2.1 / 中 +0.3 / 远 -1.5），自然拉开近大远小（屏宽约 7%–11%）且防斜视重影遮挡
    const depthLayers = [2.1, 0.3, -1.5];
    const zDepth = depthLayers[(index + row) % 3] + (((index * 3) % 5) - 2) * 0.15;

    // 居中收敛至屏幕安全区内（上>=120px、右>=140px、左/下>=80px，中心微偏左下避开右上角按钮栏）
    const halfSpanX = itemsInRow <= 3 ? 4.35 : 5.65;
    const halfSpanY = rows <= 2 ? 1.85 : 2.55;
    const x = -0.35 + uCol * halfSpanX + rowStagger + jitterX;
    const y = 4.95 - uRow * halfSpanY + jitterY;
    return new THREE.Vector3(x, y, zDepth);
  }

  /**
   * 炸开态双手比心加分效果：按参数心形曲线「等弧长」均匀排布全部照片，避免顶部凹口与底尖处照片重叠
   */
  _computeCosmicHeartPosition(index, total) {
    const n = Math.max(1, total);
    const samples = 360;
    const pts = [];
    const cum = new Float64Array(samples + 1);
    const evalHeart = (t) => {
      const sinT = Math.sin(t);
      const hx = 16 * sinT * sinT * sinT;
      const hy = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
      return [(hx / 16) * 5.9, 5.55 + ((hy + 2.5) / 14.5) * 4.35];
    };
    let prev = evalHeart(0);
    pts.push(prev);
    for (let s = 1; s <= samples; s += 1) {
      const p = evalHeart((s / samples) * Math.PI * 2);
      cum[s] = cum[s - 1] + Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      pts.push(p);
      prev = p;
    }
    const totalLen = cum[samples] || 1;
    const targetArc = ((index + 0.5) / n) * totalLen;
    let lo = 0;
    let hi = samples;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cum[mid] < targetArc) lo = mid + 1;
      else hi = mid;
    }
    const chosen = pts[Math.min(samples, lo)];
    const z = 1.6 + Math.sin(((index + 0.5) / n) * Math.PI * 4) * 0.35;
    return new THREE.Vector3(chosen[0], chosen[1], z);
  }

  /**
   * 炸开态挥手：把悬浮照片卡片沿挥手方向大幅扫开并伴随倾角波动，随后平滑回弹归位
   */
  triggerCosmicWaveSweep(direction = 1, speed01 = 0.85) {
    const dir = direction < 0 ? -1 : 1;
    const strength = Math.max(0.45, Math.min(1.25, Number(speed01) || 0.85));
    this._cosmicWaveAnim = {
      dir,
      strength,
      elapsed: 0,
      duration: 1.25
    };
  }

  /**
   * 炸开态双手比心：所有照片卡片在 1.2 秒内排成大爱心，停留 3 秒（带轻柔心跳），随后散回原位
   */
  triggerCosmicHeartFormation({
    formSec = CONFIG.gestures?.heart?.cosmicPhotoFormSec ?? 1.2,
    holdSec = CONFIG.gestures?.heart?.cosmicPhotoHoldSec ?? 3.0,
    scatterSec = CONFIG.gestures?.heart?.cosmicPhotoScatterSec ?? 0.95
  } = {}) {
    this._cosmicHeartAnim = {
      elapsed: 0,
      formSec: Math.max(0.3, Number(formSec) || 1.2),
      holdSec: Math.max(0.5, Number(holdSec) || 3.0),
      scatterSec: Math.max(0.3, Number(scatterSec) || 0.95)
    };
  }

  isCosmicHeartFormationActive() {
    return Boolean(this._cosmicHeartAnim);
  }

  /**
   * 炸开瞬间对齐当前镜头方位角（relYaw = camYaw - tree.rotation.y），确保无论从哪一侧炸开，全部卡片均整齐铺满当前视口正面
   */
  setCosmicFacingYaw(relYawRad = 0) {
    this._cosmicFacingYaw = Number(relYawRad) || 0;
  }

  /**
   * 炸开态手指/触摸滑动星空时给悬浮照片群施加轻微同向位移脉冲，松手后弹性回位
   */
  applyCosmicSwipeImpulse(dx = 0, dy = 0) {
    this._cosmicSwipeOffset.x = THREE.MathUtils.clamp(this._cosmicSwipeOffset.x + dx * 0.42, -1.25, 1.25);
    this._cosmicSwipeOffset.y = THREE.MathUtils.clamp(this._cosmicSwipeOffset.y + dy * 0.36, -0.95, 0.95);
  }

  /**
   * 设置宇宙炸开进度 (0=树上原位, 1=漫天星尘悬浮) 及方向 (+1=炸开/稳态, -1=握拳螺旋收回)
   */
  setExplodeFactor(factor01 = 0, explodeDir = 1) {
    this._explodeFactor = clamp01(Number(factor01) || 0);
    this._explodeDir = explodeDir < 0 ? -1 : 1;
    if (this._explodeFactor < 0.05) {
      this._cosmicHeartAnim = null;
      this._cosmicWaveAnim = null;
    }
  }

  /**
   * 指尖停留选中反馈（炸开态与树态通用）：目标相框轻轻放大并发出逐渐收满的粉金光晕，移开即取消
   */
  setDwellHighlight(cardIndex = -1, progress01 = 0) {
    this._dwellIndex = Number.isInteger(cardIndex) ? cardIndex : -1;
    this._dwellProgress = clamp01(Number(progress01) || 0);
  }

  getReservedPositions() {
    if (this.cards.length > 0) {
      return this.cards.map((c) => c.slot.pos.clone());
    }
    return PhotoGallery3D.computeSlots(CONFIG.photos.demoCount ?? 15).map((s) => s.pos);
  }

  getPhotos() {
    return this.photos;
  }

  /**
   * 实时屏幕空间照片命中检测（炸开悬浮态与树形常态共用同一套逻辑）：
   * - 强制刷新实时世界矩阵（使用当前炸开漂浮位置或树上挂件位置，绝不滞留树形旧坐标）
   * - 按真实屏幕像素矩形 + padPx 容错判定，多张重叠时优先命中距离相机最近的前景卡片
   */
  pickCardAtScreenPoint(clientX, clientY, camera, padPx = 24) {
    if (!camera || !this.group.visible || this._treeReveal < 0.75) return -1;
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) return -1;

    this.group.updateWorldMatrix(true, true);
    camera.updateMatrixWorld(true);

    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const inCosmos = this._explodeFactor > 0.35;

    let bestIndex = -1;
    let bestScore = Infinity;
    const tmpCenter = this._pickTmpCenter;
    const tmpCorner = this._pickTmpCorner;

    for (let ci = 0; ci < this.cards.length; ci += 1) {
      const card = this.cards[ci];
      if (card.index === this._hiddenCardIndex || !card.hangerGroup.visible) continue;
      if (!inCosmos && card.facingCos <= 0.32) continue;

      const hw = card.cardW * 0.5;
      const hh = card.cardH * 0.5;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      let inFront = 0;

      for (let i = 0; i < 4; i += 1) {
        const sxSign = (i & 1) === 0 ? -1 : 1;
        const sySign = (i & 2) === 0 ? -1 : 1;
        tmpCorner.set(hw * sxSign, hh * sySign, 0);
        card.frameMesh.localToWorld(tmpCorner);
        tmpCorner.project(camera);
        if (tmpCorner.z >= -1.0 && tmpCorner.z <= 1.0) inFront += 1;
        const sx = (tmpCorner.x * 0.5 + 0.5) * vw;
        const sy = (-tmpCorner.y * 0.5 + 0.5) * vh;
        if (sx < minX) minX = sx;
        if (sx > maxX) maxX = sx;
        if (sy < minY) minY = sy;
        if (sy > maxY) maxY = sy;
      }

      if (inFront < 2) continue;
      if (
        clientX >= minX - padPx &&
        clientX <= maxX + padPx &&
        clientY >= minY - padPx &&
        clientY <= maxY + padPx
      ) {
        card.frameMesh.getWorldPosition(tmpCenter);
        const camDist = tmpCenter.distanceTo(camera.position);
        const cx = (minX + maxX) * 0.5;
        const cy = (minY + maxY) * 0.5;
        const centerDist = Math.hypot(clientX - cx, clientY - cy);
        // 优先选前景最近卡片，同层时选离指尖中心最近的卡片
        const score = camDist * 8.0 + centerDist * 0.15;
        if (score < bestScore) {
          bestScore = score;
          bestIndex = card.index;
        }
      }
    }

    return bestIndex;
  }

  /**
   * 仅正面清晰可见且未被浮层接管的卡片响应点击/指尖停留；炸开悬浮态下所有面向镜头的飘浮卡片均可命中
   */
  getCardHitTargets() {
    this._hitTargetsBuf.length = 0;
    if (!this.group.visible || this._treeReveal < 0.75) return this._hitTargetsBuf;
    const inCosmos = this._explodeFactor > 0.35;
    for (let i = 0; i < this.cards.length; i += 1) {
      const card = this.cards[i];
      if (
        card.index !== this._hiddenCardIndex &&
        card.hangerGroup.visible &&
        (inCosmos || card.facingCos > 0.36)
      ) {
        this._hitTargetsBuf.push(card.hitMesh);
      }
    }
    return this._hitTargetsBuf;
  }

  /**
   * 隐藏或恢复指定序号的树上 3D 卡片（供大图浮层共享元素过渡使用，彻底消除打开/关闭叠影）
   */
  setHiddenCardIndex(index = -1) {
    this._hiddenCardIndex = Number.isInteger(index) ? index : -1;
    for (const card of this.cards) {
      if (card.index === this._hiddenCardIndex) {
        card.hangerGroup.visible = false;
        card.hintSprite.visible = false;
      }
    }
  }

  /**
   * 计算指定卡片在指定相机下的屏幕像素矩形（用于共享元素 0.4s 打开放大与 0.3s 关闭缩回）
   */
  getCardScreenRect(index, camera) {
    const card = this.cards[index];
    if (!card || !camera) return null;

    this.group.updateWorldMatrix(true, true);
    camera.updateMatrixWorld(true);

    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const hw = card.cardW * 0.5;
    const hh = card.cardH * 0.5;
    const corners = this._rectCorners;
    corners[0].set(-hw, -hh, 0);
    corners[1].set(hw, -hh, 0);
    corners[2].set(-hw, hh, 0);
    corners[3].set(hw, hh, 0);

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let inFrontCount = 0;

    for (const c of corners) {
      card.frameMesh.localToWorld(c);
      c.project(camera);
      if (c.z >= -1.2 && c.z <= 1.0) inFrontCount += 1;
      const sx = (c.x * 0.5 + 0.5) * vw;
      const sy = (-c.y * 0.5 + 0.5) * vh;
      if (sx < minX) minX = sx;
      if (sx > maxX) maxX = sx;
      if (sy < minY) minY = sy;
      if (sy > maxY) maxY = sy;
    }

    const width = Math.max(24, maxX - minX);
    const height = Math.max(24, maxY - minY);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const valid =
      inFrontCount >= 2 &&
      cx > -vw * 0.35 &&
      cx < vw * 1.35 &&
      cy > -vh * 0.35 &&
      cy < vh * 1.35 &&
      width < vw * 1.15 &&
      height < vh * 1.15;

    return {
      left: minX,
      top: minY,
      width,
      height,
      cx,
      cy,
      valid
    };
  }

  /**
   * 预测相机回到目标位姿时某张卡片所在的屏幕像素矩形（关闭缩回时精准对准树上原位与目标缩放尺寸）
   */
  getCardScreenRectAtPose(index, baseCamera, posePosition, poseTarget, targetZoomRatio = null) {
    const card = this.cards[index];
    if (!card || !baseCamera || !posePosition || !poseTarget) {
      return this.getCardScreenRect(index, baseCamera);
    }
    const prevScale = card.hangerGroup.scale.x;
    const shouldPredictTreeScale = Number.isFinite(targetZoomRatio) && this._explodeFactor < 0.35;
    if (shouldPredictTreeScale) {
      const farRatio = CONFIG.photos.scaleFarRatio ?? 1.0;
      const nearRatio = CONFIG.photos.scaleNearRatio ?? 0.55;
      const minScale = (CONFIG.photos.cardMinWidth ?? 0.60) / Math.max(0.1, CONFIG.photos.cardMaxWidth ?? 1.0);
      const zoomFactor = smooth01(0, 1, (farRatio - targetZoomRatio) / Math.max(1e-4, farRatio - nearRatio));
      const nextScale = (minScale + (1.0 - minScale) * zoomFactor) * this._tierScale * (0.45 + 0.55 * this._treeReveal);
      card.hangerGroup.scale.setScalar(nextScale);
    }
    const virtualCam = baseCamera.clone();
    virtualCam.position.copy(posePosition);
    virtualCam.lookAt(poseTarget);
    virtualCam.updateMatrixWorld(true);
    virtualCam.updateProjectionMatrix();
    const rect = this.getCardScreenRect(index, virtualCam);
    if (shouldPredictTreeScale) {
      card.hangerGroup.scale.setScalar(prevScale);
      card.hangerGroup.updateWorldMatrix(true, true);
    }
    return rect;
  }

  /**
   * 计算点击某张照片后的平滑飞近镜头目标（卡片当前正前方约 4 个单位）
   */
  getCardFlyPose(index) {
    const card = this.cards[index];
    if (!card) return null;

    this.group.updateWorldMatrix(true, true);
    const center = new THREE.Vector3();
    card.frameMesh.getWorldPosition(center);

    const worldQuat = new THREE.Quaternion();
    card.frameMesh.getWorldQuaternion(worldQuat);
    const outward = new THREE.Vector3(0, 0, 1).applyQuaternion(worldQuat).normalize();

    const flyDist = CONFIG.photos.flyDistance ?? 4.0;
    const camPos = center.clone().addScaledVector(outward, flyDist);
    camPos.y = Math.max(1.3, camPos.y + 0.14);

    return {
      position: camPos,
      target: center
    };
  }

  setTreeReveal(v) {
    this._treeReveal = clamp01(v);
    this.group.visible = this._treeReveal > 0.05;
  }

  setLightLevel(v) {
    this._lightLevel = clamp01(v);
  }

  setForceReveal() {}

  /**
   * 阶段 3 张开手「绽放」呼应：常驻相框保持一直可见，仅轻柔向外微扩再弹簧回位，不做显隐切换
   */
  triggerBloomExpand(durationSec = 1.4) {
    this._bloomAnim = {
      elapsed: 0,
      duration: Math.max(0.4, Number(durationSec) || 1.4)
    };
  }

  /**
   * @param {number} time 全局秒数
   * @param {number} dt 帧间隔秒
   * @param {number} zoomRatio 当前相机距离 / 默认自适应主场景距离 d0
   * @param {THREE.Camera|null} camera 当前镜头
   * @param {DOMRect|null} helpBlockedRect 展开态帮助面板的屏幕矩形（未展开为 null），用于动态避让
   */
  update(time, dt, zoomRatio = 1.0, camera = null, helpBlockedRect = null) {
    if (!this.group.visible || this.cards.length === 0) return;

    let bloomRadialScale = 1.0;
    if (this._bloomAnim) {
      this._bloomAnim.elapsed += dt;
      const p = Math.min(1, this._bloomAnim.elapsed / this._bloomAnim.duration);
      // 平滑外扩最多 +12%，随后弹簧精准回到 1.0
      bloomRadialScale = 1.0 + Math.sin(p * Math.PI) * 0.12;
      if (p >= 1) {
        this._bloomAnim = null;
        bloomRadialScale = 1.0;
      }
    }

    const farRatio = CONFIG.photos.scaleFarRatio ?? 1.0;
    const nearRatio = CONFIG.photos.scaleNearRatio ?? 0.55;
    const minScale = (CONFIG.photos.cardMinWidth ?? 0.60) / Math.max(0.1, CONFIG.photos.cardMaxWidth ?? 1.0);
    const maxScale = 1.0;

    const zoomFactor = smooth01(0, 1, (farRatio - zoomRatio) / Math.max(1e-4, farRatio - nearRatio));
    const targetScale = (minScale + (maxScale - minScale) * zoomFactor) * this._tierScale;
    this._currentZoomScale += (targetScale - this._currentZoomScale) * Math.min(1, dt * 8.0);
    const appliedScale = this._currentZoomScale * (0.45 + 0.55 * this._treeReveal);

    this.group.position.set(0, 0, 0);
    this.group.scale.set(1, 1, 1);

    if (camera) {
      this.group.updateWorldMatrix(true, false);
      this._tmpCamLocal.copy(camera.position);
      this.group.worldToLocal(this._tmpCamLocal);
    }

    const yawDamp = Math.min(1, dt * 8.0);
    const ex = this._explodeFactor;
    const aspect = (window.innerWidth || 1280) / Math.max(1, window.innerHeight || 800);
    const isNarrow = aspect < 0.85;
    // 炸开态照片放大约 2 倍（近大远小，宽度落在屏宽 7%–11%），确保全部卡片清晰入画、食指轻松指中
    const eCfg = CONFIG.gestures?.explode;
    const cosmicScaleTarget = (isNarrow ? (eCfg?.cardScaleMobile ?? 1.65) : (eCfg?.cardScaleDesktop ?? 2.15)) * this._tierScale;

    // 滑动脉冲平滑弹性回正
    if (this._cosmicSwipeOffset.lengthSq() > 1e-5) {
      this._cosmicSwipeOffset.multiplyScalar(Math.exp(-dt * 3.8));
      if (this._cosmicSwipeOffset.lengthSq() <= 1e-5) {
        this._cosmicSwipeOffset.set(0, 0);
      }
    }

    // 炸开态挥手扫开回弹动画推进
    let wavePushX = 0;
    let waveLiftY = 0;
    let waveTiltZ = 0;
    if (this._cosmicWaveAnim && ex > 0.25) {
      const wa = this._cosmicWaveAnim;
      wa.elapsed += dt;
      const u = clamp01(wa.elapsed / wa.duration);
      // 前 0.28 快速沿挥手方向大幅扫开，后 0.72 带轻微弹性阻尼回位
      const env = u < 0.28
        ? Math.sin((u / 0.28) * Math.PI * 0.5)
        : Math.cos(((u - 0.28) / 0.72) * Math.PI * 0.5) * Math.exp(-(u - 0.28) * 1.4);
      wavePushX = wa.dir * wa.strength * 3.45 * env;
      waveLiftY = wa.strength * 0.72 * Math.sin(u * Math.PI);
      waveTiltZ = -wa.dir * 0.28 * env;
      if (u >= 1) {
        this._cosmicWaveAnim = null;
      }
    }

    // 炸开态比心照片排大爱心动画推进（1.2s 成心 -> 3.0s 心跳停留 -> 0.95s 散回）
    let heartBlend = 0;
    let heartBeatScale = 1.0;
    if (this._cosmicHeartAnim && ex > 0.35) {
      const ha = this._cosmicHeartAnim;
      ha.elapsed += dt;
      const tFormEnd = ha.formSec;
      const tHoldEnd = tFormEnd + ha.holdSec;
      const tTotal = tHoldEnd + ha.scatterSec;
      if (ha.elapsed <= tFormEnd) {
        const u = clamp01(ha.elapsed / ha.formSec);
        heartBlend = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) * 0.5;
      } else if (ha.elapsed <= tHoldEnd) {
        heartBlend = 1.0;
        const holdU = (ha.elapsed - tFormEnd) / 1.1;
        const beat = Math.pow(Math.max(0, Math.sin(holdU * Math.PI)), 3);
        heartBeatScale = 1.0 + beat * 0.055;
      } else if (ha.elapsed < tTotal) {
        const u = clamp01((ha.elapsed - tHoldEnd) / ha.scatterSec);
        const eased = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) * 0.5;
        heartBlend = 1.0 - eased;
      } else {
        this._cosmicHeartAnim = null;
        heartBlend = 0;
      }
    }

    const cosYaw = Math.cos(this._cosmicFacingYaw);
    const sinYaw = Math.sin(this._cosmicFacingYaw);

    // 屏幕安全区参数（炸开态全部卡片必须位于：上>=120px、右>=140px、左>=80px、下>=80px，且帮助面板展开时主动避让）
    const vw = Math.max(1, window.innerWidth || 1280);
    const vh = Math.max(1, window.innerHeight || 800);
    const hasHelpPanel = Boolean(helpBlockedRect && helpBlockedRect.width > 0 && helpBlockedRect.left < vw - 140);
    const targetAvoid = hasHelpPanel ? 1.0 : 0.0;
    this._helpAvoidBlend += (targetAvoid - this._helpAvoidBlend) * Math.min(1, dt * 14.0);
    const helpSafeRight = hasHelpPanel ? Math.min(vw - 140, helpBlockedRect.left - 20) : vw - 140;
    const safeLeftPx = 80;
    const safeTopPx = 120;
    const safeRightPx = Math.max(safeLeftPx + 200, helpSafeRight);
    const safeBottomPx = Math.max(safeTopPx + 180, vh - 80);

    // 帮助面板展开时整体按比例向左轻移并微缩水平跨度，让各列均匀分布在面板左侧而非挤在边缘
    const helpWidthFrac = this._helpAvoidBlend > 0.001
      ? Math.max(0.68, (safeRightPx - safeLeftPx) / Math.max(320, vw - 220))
      : 1.0;
    const helpLayoutScaleX = 1.0 + (helpWidthFrac - 1.0) * this._helpAvoidBlend;
    const helpShiftWorldX = -1.65 * this._helpAvoidBlend;

    const fovRad = camera ? ((camera.fov || CONFIG.camera.fov) * Math.PI) / 180 : (35.5 * Math.PI) / 180;
    const tanHalfFov = Math.tan(fovRad * 0.5);
    const camAspect = vw / vh;
    const safeClampBlend = this._explodeDir < 0
      ? smooth01(0.78, 0.98, ex)
      : smooth01(0.15, 0.52, ex);
    if (camera && safeClampBlend > 0.001) {
      camera.updateMatrixWorld(false);
    }

    for (const card of this.cards) {
      // 先计算停留选中与缩放比例，供后续安全区屏幕投影精确预留卡片宽高
      const isDwelling = card.index === this._dwellIndex && this._dwellProgress > 0.005;
      const dwellProg = isDwelling ? this._dwellProgress : 0;
      const hoverBoost = (CONFIG.gestures?.pointing?.hoverScale ?? 1.15) - 1.0;
      const baseCardScale = appliedScale + (cosmicScaleTarget - appliedScale) * ex;
      const hoverScaleMul = isDwelling ? 1.0 + hoverBoost * (0.45 + 0.55 * dwellProg) : 1.0;
      const finalCardScale = baseCardScale * hoverScaleMul;

      // 先计算绕挂钩轻微摆动；炸开悬浮态时平稳面向镜头并带太空失重微晃，常态维持原 ±35° 规则
      const liveTiltZ =
        card.baseTiltZ * (1 - heartBlend * 0.8) +
        Math.sin(time * card.swaySpeed + card.swayPhase) * (0.036 + ex * card.cosmicTiltAmp) +
        waveTiltZ;
      const liveTiltX =
        card.baseTiltX + Math.cos(time * card.swaySpeed * 0.8 + card.swayPhase) * (0.02 + ex * 0.055);

      if (ex > 0.001) {
        // 炸开悬浮态：照片随星尘缓慢漂浮在当前镜头正面安全区内，叠加挥手扫开/比心排大爱心/手指滑动深度视差位移
        const driftX = Math.sin(time * 0.42 + card.cosmicDriftSeed) * 0.28 * ex * (1 - heartBlend * 0.72);
        const driftY = Math.cos(time * 0.36 + card.cosmicDriftSeed * 1.3) * 0.22 * ex * (1 - heartBlend * 0.72);
        const driftZ = Math.sin(time * 0.32 + card.cosmicDriftSeed * 0.7) * 0.24 * ex * (1 - heartBlend * 0.72);
        const depthParallax = 0.72 + Math.max(0, (card.cosmicPos.z + 2.5) / 7.0) * 0.55;
        const xSpread = (isNarrow ? 0.56 : 1.0) * helpLayoutScaleX;
        const ySpread = isNarrow ? 1.18 : 1.0;
        let rawX =
          card.cosmicPos.x * xSpread +
          helpShiftWorldX +
          driftX +
          (this._cosmicSwipeOffset.x + wavePushX) * depthParallax * ex;
        let rawY =
          4.95 +
          (card.cosmicPos.y - 4.95) * ySpread +
          driftY +
          (this._cosmicSwipeOffset.y + waveLiftY * Math.sin(card.cosmicDriftSeed)) * depthParallax * ex;
        let rawZ = card.cosmicPos.z + driftZ;

        if (heartBlend > 0.001 && card.cosmicHeartPos) {
          const hx = card.cosmicHeartPos.x * (isNarrow ? 0.62 : 0.88) * helpLayoutScaleX * heartBeatScale + helpShiftWorldX * 0.85;
          const hy = 5.0 + (card.cosmicHeartPos.y - 5.55) * 0.86 * heartBeatScale;
          const hz = card.cosmicHeartPos.z;
          rawX = rawX + (hx - rawX) * heartBlend;
          rawY = rawY + (hy - rawY) * heartBlend;
          rawZ = rawZ + (hz - rawZ) * heartBlend;
        }

        // 旋转到炸开瞬间相机正对的水平朝向，保证全员始终整齐落在屏幕可见区
        this._tmpCosmicPos.set(
          rawX * cosYaw + rawZ * sinYaw,
          rawY,
          -rawX * sinYaw + rawZ * cosYaw
        );

        if (this._explodeDir < 0 && ex < 0.999) {
          // 握拳收回：照片卡片沿顺滑螺旋轨迹优雅旋回树上挂点，与粒子螺旋凝聚完全一致
          const rStart = Math.hypot(this._tmpCosmicPos.x, this._tmpCosmicPos.z);
          const thStart = Math.atan2(this._tmpCosmicPos.z, this._tmpCosmicPos.x);
          const rEnd = Math.hypot(card.slot.pos.x, card.slot.pos.z);
          const thEnd = Math.atan2(card.slot.pos.z, card.slot.pos.x);
          let dTh = thStart - thEnd;
          while (dTh > Math.PI) dTh -= Math.PI * 2;
          while (dTh < -Math.PI) dTh += Math.PI * 2;
          const spiralTwist = Math.sin(ex * Math.PI) * 1.45;
          const curTh = thEnd + dTh * ex + spiralTwist;
          const curR = rEnd + (rStart - rEnd) * Math.pow(ex, 0.9);
          const curY = card.slot.pos.y + (this._tmpCosmicPos.y - card.slot.pos.y) * ex;
          card.anchor.position.set(Math.cos(curTh) * curR, curY, Math.sin(curTh) * curR);
        } else {
          card.anchor.position.lerpVectors(card.slot.pos, this._tmpCosmicPos, ex);
        }

        // 严格屏幕安全区约束（零分配）：确保炸开态全部卡片绝不压右上/右下按钮、不被屏幕边缘裁切、且完全避开已展开的帮助面板
        if (camera && safeClampBlend > 0.001) {
          this._tmpSafeWorld.copy(card.anchor.position).applyMatrix4(this.group.matrixWorld);
          this._tmpSafeView.copy(this._tmpSafeWorld).applyMatrix4(camera.matrixWorldInverse);
          const depth = Math.max(2.0, -this._tmpSafeView.z);
          const visHalfH = depth * tanHalfFov;
          const visHalfW = visHalfH * camAspect;

          const cosZ = Math.abs(Math.cos(liveTiltZ));
          const sinZ = Math.abs(Math.sin(liveTiltZ));
          // 计入旋转后外接包络 + 顶部挂钩枢轴微摆偏移 + 8px 冗余边距，保证四个顶点全部严守安全区
          const halfWWorld = (card.cardW * cosZ + card.cardH * sinZ) * 0.5 * finalCardScale * 1.06;
          const halfHWorld = (card.cardH * cosZ + card.cardW * sinZ) * 0.5 * finalCardScale * 1.06;
          const pivotSwingX = Math.abs(Math.sin(liveTiltZ)) * card.cardH * 0.5 * finalCardScale;
          const halfPxW = ((halfWWorld + pivotSwingX) / Math.max(0.01, visHalfW)) * (vw * 0.5) + 8;
          const halfPxH = (halfHWorld / Math.max(0.01, visHalfH)) * (vh * 0.5) + 8;

          const sx = ((this._tmpSafeView.x / Math.max(0.01, visHalfW)) * 0.5 + 0.5) * vw;
          const sy = (-(this._tmpSafeView.y / Math.max(0.01, visHalfH)) * 0.5 + 0.5) * vh;

          const minSx = safeLeftPx + halfPxW;
          const maxSx = Math.max(minSx, safeRightPx - halfPxW);
          const minSy = safeTopPx + halfPxH;
          const maxSy = Math.max(minSy, safeBottomPx - halfPxH);

          const clampedSx = Math.max(minSx, Math.min(maxSx, sx));
          const clampedSy = Math.max(minSy, Math.min(maxSy, sy));

          if (Math.abs(clampedSx - sx) > 0.2 || Math.abs(clampedSy - sy) > 0.2) {
            const targetViewX = ((clampedSx / vw) * 2 - 1) * visHalfW;
            const targetViewY = (1 - (clampedSy / vh) * 2) * visHalfH;
            this._tmpSafeView.x += (targetViewX - this._tmpSafeView.x) * safeClampBlend;
            this._tmpSafeView.y += (targetViewY - this._tmpSafeView.y) * safeClampBlend;
            this._tmpSafeWorld.copy(this._tmpSafeView).applyMatrix4(camera.matrixWorld);
            this.group.worldToLocal(this._tmpSafeWorld);
            card.anchor.position.copy(this._tmpSafeWorld);
          }
        }
      } else {
        card.anchor.position.set(
          card.slot.pos.x * bloomRadialScale,
          card.slot.pos.y,
          card.slot.pos.z * bloomRadialScale
        );
      }
      card.anchor.rotation.set(0, card.baseYaw, 0);

      // 正在由大图浮层接管过渡/查看的卡片立刻保持隐藏，杜绝任何叠影
      if (card.index === this._hiddenCardIndex) {
        card.hangerGroup.visible = false;
        card.hintSprite.visible = false;
        card.facingCos = 1;
        card.facingAlpha = 0;
        continue;
      }

      let facingCos = 1;
      let frontAlpha = 1;
      let backAlpha = 0;
      let treeSideCap = 1;
      let targetAutoYaw = 0;

      if (ex > 0.25 && camera) {
        // 炸开悬浮态：所有散落照片清晰面向镜头、保持可见可辨认、缓慢失重微倾
        const toCamX = this._tmpCamLocal.x - card.anchor.position.x;
        const toCamZ = this._tmpCamLocal.z - card.anchor.position.z;
        const cosmicYaw = Math.atan2(toCamX, toCamZ);
        card.anchor.rotation.set(0, cosmicYaw, 0);
        card.pivot.rotation.set(liveTiltX * 0.65, 0, liveTiltZ);
        facingCos = 1.0;
        frontAlpha = 1.0;
        backAlpha = 0.0;
        treeSideCap = 1.0;
      } else if (camera) {
        card.anchor.getWorldPosition(this._tmpWorldPos);
        card.anchor.getWorldQuaternion(this._tmpWorldQuat);
        this._tmpOutward.set(0, 0, 1).applyQuaternion(this._tmpWorldQuat).normalize();
        this._tmpRight.set(1, 0, 0).applyQuaternion(this._tmpWorldQuat).normalize();
        this._tmpToCam.copy(camera.position).sub(this._tmpWorldPos).normalize();

        // 在水平面计算卡片相对镜头偏航角，每帧向相机靠拢，最大偏离树径向 ±35°
        this._tmpOutwardXZ.set(this._tmpOutward.x, 0, this._tmpOutward.z).normalize();
        this._tmpRightXZ.set(this._tmpRight.x, 0, this._tmpRight.z).normalize();
        this._tmpToCamXZ.set(this._tmpToCam.x, 0, this._tmpToCam.z).normalize();

        const fwdXZ = this._tmpToCamXZ.dot(this._tmpOutwardXZ);
        const sideXZ = this._tmpToCamXZ.dot(this._tmpRightXZ);
        const rawYaw = Math.atan2(sideXZ, fwdXZ);
        // 正面与两侧均充分转向镜头 ±35°，仅纯背面平滑回正避免跨 180° 突跳
        const frontBlend = smooth01(-0.35, 0.05, fwdXZ);
        targetAutoYaw = Math.max(-MAX_AUTO_YAW_RAD, Math.min(MAX_AUTO_YAW_RAD, rawYaw)) * frontBlend;
        card.currentAutoYaw += (targetAutoYaw - card.currentAutoYaw) * yawDamp;

        // 先应用实时完整三轴姿态（含倾角与 ±35° 偏航），精确求取与 GPU 渲染完全一致的真实世界法线
        card.pivot.rotation.set(liveTiltX, card.currentAutoYaw, liveTiltZ);
        this._tmpCardWorldQuat.copy(this._tmpWorldQuat).multiply(card.pivot.quaternion);
        this._tmpLiveNormal.set(0, 0, 1).applyQuaternion(this._tmpCardWorldQuat).normalize();
        facingCos = this._tmpLiveNormal.dot(this._tmpToCam);

        // 树体遮挡侧判断（径向背离相机即为树背面）：高/中档为线性帧缓冲（经 OutputPass γ=2.2），按感知 <= 20% 校准加色微光透明度
        const usesLinearOutput = Boolean(CONFIG.quality.tiers[this.qualityTier]?.useBloom);
        const backMaxOpacity = usesLinearOutput ? 0.048 : 0.15;
        const radialDot = this._tmpOutwardXZ.dot(this._tmpToCamXZ);
        treeSideCap = backMaxOpacity + (1.0 - backMaxOpacity) * smooth01(-0.14, 0.16, radialDot);

        // 卡片法线与视线夹角 > 65° 时线性淡出到透明（65° -> 78° 线性归零，彻底消除侧视边角与纯灰片）
        const clampedFrontCos = Math.max(-1, Math.min(1, facingCos));
        const frontAngleDeg = Math.acos(clampedFrontCos) * RAD_TO_DEG;
        frontAlpha = clamp01(1 - (frontAngleDeg - 65) / 13);

        // 背面独立 DoubleSide 材质：仅当背面面向镜头（背法线夹角 <= 78°）时呈现柔和粉白雪花背板，严格 <= 20% 透明
        const backAngleDeg = Math.acos(Math.max(-1, Math.min(1, -facingCos))) * RAD_TO_DEG;
        const backRaw = clamp01(1 - (backAngleDeg - 65) / 13);
        backAlpha = backRaw * Math.min(backMaxOpacity, treeSideCap);
      } else {
        card.currentAutoYaw = 0;
        card.pivot.rotation.set(liveTiltX, 0, liveTiltZ);
      }

      const effectiveFrontOp = this._treeReveal * frontAlpha * treeSideCap;
      const effectiveBackOp = this._treeReveal * backAlpha;
      const maxOp = Math.max(effectiveFrontOp, effectiveBackOp);

      card.facingCos = facingCos;
      card.facingAlpha = maxOp;

      // 挂钩顶部微光星点；炸开悬浮态下每张照片背后常驻一圈柔和星云光晕，悬停选中时进一步提亮
      const twinkle = 0.45 + 0.55 * Math.sin(time * 2.6 + card.swayPhase * 3.0);
      const sparkleBoost = 0.85 - 0.35 * zoomFactor;
      if (isDwelling) {
        card.hintSprite.visible = true;
        card.hintMat.opacity = Math.min(1, 0.52 + dwellProg * 0.48);
        card.hintSprite.position.set(0, 0, -0.04);
        const glowSize = Math.max(card.cardW, card.cardH) * finalCardScale * (1.42 + dwellProg * 0.48);
        card.hintSprite.scale.set(glowSize, glowSize, 1);
      } else if (ex > 0.25) {
        card.hintSprite.visible = true;
        card.hintMat.opacity = (0.28 + 0.12 * twinkle) * ex;
        card.hintSprite.position.set(0, 0, -0.05);
        const haloSize = Math.max(card.cardW, card.cardH) * finalCardScale * 1.48;
        card.hintSprite.scale.set(haloSize, haloSize, 1);
      } else {
        const hintOp =
          this._treeReveal *
          Math.max(effectiveFrontOp, effectiveBackOp * 0.8) *
          twinkle *
          sparkleBoost *
          (0.3 + 0.7 * this._lightLevel);
        card.hintSprite.visible = hintOp > 0.015;
        card.hintMat.opacity = hintOp;
        card.hintSprite.position.set(0, card.cardH * 0.52 * finalCardScale, 0.06);
        const hs = (0.24 + 0.12 * twinkle) * (0.8 + 0.25 * (1 - zoomFactor));
        card.hintSprite.scale.set(hs, hs, 1);
      }

      if (maxOp > 0.01) {
        card.hangerGroup.visible = true;
        card.hangerGroup.scale.setScalar(finalCardScale);

        const showFront = ex > 0.25 ? true : effectiveFrontOp > 0.01 && facingCos > 0.20;
        const showBack = ex > 0.25 ? false : effectiveBackOp > 0.008 && facingCos < -0.20;

        card.frameMesh.visible = showFront;
        card.photoMesh.visible = showFront;
        card.frameMat.opacity = showFront ? effectiveFrontOp : 0;
        card.photoMat.opacity = showFront ? effectiveFrontOp : 0;
        // 选中停留时轻微提亮照片框，移开即恢复默认
        card.frameMat.color.setHex(isDwelling ? 0xfff8fc : 0xffffff);

        card.backMesh.visible = showBack;
        card.backMat.opacity = showBack ? effectiveBackOp : 0;

        card.goldMat.opacity = ex > 0.4 ? Math.max(0, (1 - ex) * 1.5) : showFront ? effectiveFrontOp : effectiveBackOp;
      } else {
        card.hangerGroup.visible = false;
      }
    }
  }

  dispose() {
    this._disposed = true;
    this._clearCards();
    this.hintTexture.dispose();
    this.sharedHookGeom.dispose();
    this.sharedThreadGeom.dispose();
    this.baseGoldMat.dispose();
    this.sharedHitMat.dispose();
  }
}
