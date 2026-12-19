import * as THREE from 'three';
import { CONFIG } from '../config.js';

/**
 * 主场景统一点击检测器（照片卡片 + 许愿星 + 金铃铛）：
 * - 严格区分点击与拖动/双指缩放：仅单指/单键且位移 < 6px 且时长 < 300ms 才判定为有效点击
 * - 优先检测当前已显现的照片卡片，其次检测树上半部许愿星，再检测金铃铛
 * - 桌面端悬停可点击目标时切换 pointer 手型光标
 */
export class SceneInteractor {
  constructor(
    domElement,
    camera,
    { pickPhotoAtPoint = null, getPhotoTargets, getWishTargets, getBellTargets, onPhotoClick, onWishClick, onBellClick, onCanvasTap = null }
  ) {
    this.domElement = domElement;
    this.camera = camera;
    this.pickPhotoAtPoint = pickPhotoAtPoint;
    this.getPhotoTargets = getPhotoTargets;
    this.getWishTargets = getWishTargets || null;
    this.getBellTargets = getBellTargets;
    this.onPhotoClick = onPhotoClick;
    this.onWishClick = onWishClick || null;
    this.onBellClick = onBellClick;
    this.onCanvasTap = onCanvasTap;

    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this.enabled = false;

    this._activePointers = new Set();
    this._downId = null;
    this._downX = 0;
    this._downY = 0;
    this._downTime = 0;
    this._cancelled = false;

    this._onPointerDown = this._onPointerDown.bind(this);
    this._onPointerMove = this._onPointerMove.bind(this);
    this._onPointerUp = this._onPointerUp.bind(this);
    this._onPointerCancel = this._onPointerCancel.bind(this);

    domElement.addEventListener('pointerdown', this._onPointerDown);
    domElement.addEventListener('pointermove', this._onPointerMove);
    domElement.addEventListener('pointerup', this._onPointerUp);
    domElement.addEventListener('pointercancel', this._onPointerCancel);
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this._activePointers.clear();
      this._downId = null;
      this._cancelled = true;
      this.domElement.style.cursor = '';
    }
  }

  _updateNdc(clientX, clientY) {
    const rect = this.domElement.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  _pick(clientX, clientY) {
    // 优先采用屏幕空间实时命中（强制刷新炸开/树形世界矩阵，确保悬浮相框与树上相框轻点均 100% 精准）
    if (this.pickPhotoAtPoint) {
      const idx = this.pickPhotoAtPoint(clientX, clientY);
      if (idx >= 0) {
        return { type: 'photo', index: idx };
      }
    }

    this._updateNdc(clientX, clientY);
    this.raycaster.setFromCamera(this.pointer, this.camera);

    const photoTargets = this.getPhotoTargets ? this.getPhotoTargets() : [];
    if (photoTargets.length > 0) {
      const hits = this.raycaster.intersectObjects(photoTargets, false);
      if (hits.length > 0) {
        return { type: 'photo', index: hits[0].object.userData.photoIndex };
      }
    }

    const wishTargets = this.getWishTargets ? this.getWishTargets() : [];
    if (wishTargets.length > 0) {
      const hits = this.raycaster.intersectObjects(wishTargets, false);
      if (hits.length > 0) {
        return { type: 'wish', wishId: hits[0].object.userData.wishId };
      }
    }

    const bellTargets = this.getBellTargets ? this.getBellTargets() : [];
    if (bellTargets.length > 0) {
      const hits = this.raycaster.intersectObjects(bellTargets, false);
      if (hits.length > 0) {
        return { type: 'bell', index: hits[0].object.userData.bellIndex };
      }
    }

    return null;
  }

  _onPointerDown(e) {
    if (!this.enabled) return;
    this._activePointers.add(e.pointerId);
    // 多指触控（双指缩放）立即取消点击判定，绝不与缩放冲突
    if (this._activePointers.size > 1) {
      this._cancelled = true;
      this._downId = null;
      return;
    }
    this._downId = e.pointerId;
    this._downX = e.clientX;
    this._downY = e.clientY;
    this._downTime = performance.now();
    this._cancelled = false;
  }

  _onPointerMove(e) {
    if (!this.enabled) return;
    if (this._downId === e.pointerId && !this._cancelled) {
      const maxMove = CONFIG.photos.tapMaxMovePx ?? 6;
      const dx = e.clientX - this._downX;
      const dy = e.clientY - this._downY;
      if (dx * dx + dy * dy >= maxMove * maxMove) {
        this._cancelled = true;
      }
      return;
    }

    if (e.pointerType === 'mouse' && this._activePointers.size === 0) {
      const hit = this._pick(e.clientX, e.clientY);
      this.domElement.style.cursor = hit ? 'pointer' : '';
    }
  }

  _onPointerUp(e) {
    this._activePointers.delete(e.pointerId);
    if (!this.enabled) return;
    if (this._downId !== e.pointerId) return;

    const elapsed = performance.now() - this._downTime;
    const dx = e.clientX - this._downX;
    const dy = e.clientY - this._downY;
    const maxMove = CONFIG.photos.tapMaxMovePx ?? 6;
    const maxDuration = CONFIG.photos.tapMaxDurationMs ?? 300;
    const validTap = !this._cancelled && elapsed < maxDuration && dx * dx + dy * dy < maxMove * maxMove;

    this._downId = null;
    if (!validTap) return;

    const hit = this._pick(e.clientX, e.clientY);
    if (!hit) {
      if (this.onCanvasTap) this.onCanvasTap(e.clientX, e.clientY);
      return;
    }

    if (hit.type === 'photo' && this.onPhotoClick) {
      this.onPhotoClick(hit.index);
    } else if (hit.type === 'wish' && this.onWishClick) {
      this.onWishClick(hit.wishId);
    } else if (hit.type === 'bell' && this.onBellClick) {
      this.onBellClick(hit.index);
    }
  }

  _onPointerCancel(e) {
    this._activePointers.delete(e.pointerId);
    if (this._downId === e.pointerId) {
      this._downId = null;
      this._cancelled = true;
    }
  }

  dispose() {
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    this.domElement.removeEventListener('pointermove', this._onPointerMove);
    this.domElement.removeEventListener('pointerup', this._onPointerUp);
    this.domElement.removeEventListener('pointercancel', this._onPointerCancel);
    this.domElement.style.cursor = '';
  }
}
