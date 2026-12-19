import * as THREE from 'three';

/**
 * 礼盒点击射线检测（统一兼容鼠标与手指触控，过滤拖拽手势）
 */
export class GiftRaycaster {
  constructor(domElement, camera, getTargets, onHit) {
    this.domElement = domElement;
    this.camera = camera;
    this.getTargets = getTargets;
    this.onHit = onHit;

    this.enabled = false;
    this.raycaster = new THREE.Raycaster();
    this.pointer = new THREE.Vector2();
    this._downPos = null;

    this._onPointerDown = (e) => {
      if (!this.enabled) return;
      this._downPos = { x: e.clientX, y: e.clientY };
    };

    this._onPointerUp = (e) => {
      if (!this.enabled || !this._downPos) return;
      const dx = e.clientX - this._downPos.x;
      const dy = e.clientY - this._downPos.y;
      this._downPos = null;
      if (dx * dx + dy * dy > 64) {
        return;
      }

      if (this._hitTest(e.clientX, e.clientY)) {
        if (this.onHit) this.onHit();
      }
    };

    this._onPointerMove = (e) => {
      if (!this.enabled || e.pointerType === 'touch') {
        if (this.domElement.style.cursor !== '') {
          this.domElement.style.cursor = '';
        }
        return;
      }
      const hit = this._hitTest(e.clientX, e.clientY);
      this.domElement.style.cursor = hit ? 'pointer' : '';
    };

    domElement.addEventListener('pointerdown', this._onPointerDown);
    domElement.addEventListener('pointerup', this._onPointerUp);
    domElement.addEventListener('pointermove', this._onPointerMove);
  }

  _hitTest(clientX, clientY) {
    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = this.getTargets ? this.getTargets() : [];
    const hits = this.raycaster.intersectObjects(targets, true);
    return hits.length > 0;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    if (!enabled) {
      this._downPos = null;
      this.domElement.style.cursor = '';
    }
  }

  dispose() {
    this.domElement.removeEventListener('pointerdown', this._onPointerDown);
    this.domElement.removeEventListener('pointerup', this._onPointerUp);
    this.domElement.removeEventListener('pointermove', this._onPointerMove);
  }
}
