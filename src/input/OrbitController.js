import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CONFIG } from '../config.js';

/**
 * 主场景纯相机轨道控制器：
 * - 拖动旋转只旋转相机（360° 无限水平环绕 + 安全俯仰角 71°–102.5°），绝不改动粒子相对坐标
 * - 松手后俯仰角由弹簧平滑拉回标准观景视角（~98.5°），保留用户水平视角与缩放距离，树形与裙摆层次永不压扁走样
 * - 禁用平移，开启阻尼，支持鼠标拖动/滚轮、单指旋转、双指缩放，且 minDistance 严格 <= 0.35 * d0
 */
export class OrbitController {
  constructor(camera, domElement) {
    this.camera = camera;
    this.controls = new OrbitControls(camera, domElement);
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = CONFIG.camera.orbit.dampingFactor;
    this.controls.minDistance = CONFIG.camera.orbit.minDistance;
    this.controls.maxDistance = CONFIG.camera.orbit.maxDistance;
    this.controls.minPolarAngle = CONFIG.camera.orbit.minPolarAngle;
    this.controls.maxPolarAngle = CONFIG.camera.orbit.maxPolarAngle;
    this.controls.minAzimuthAngle = -Infinity;
    this.controls.maxAzimuthAngle = Infinity;
    this.controls.rotateSpeed = CONFIG.camera.orbit.rotateSpeed ?? 1.0;
    this.controls.zoomSpeed = 0.82;

    this.controls.enabled = false;
    this._userInteracting = false;
    this._gestureYawVelocity = 0;
    this._gesturePitchVelocity = 0;
    this._gestureZoomTarget = null;
    this._cosmicMode = false;
    this._cosmicTargetXOffset = 0;
    this._cosmicTargetYOffset = 0;
    // 常驻氛围相机椭圆漂移（±1.5° 内，25 秒一周期，非累积纯偏移）
    this._driftTime = 0;
    this._driftWeight = 0;
    this._appliedDriftYaw = 0;
    this._appliedDriftPitch = 0;

    this._offset = new THREE.Vector3();
    this._spherical = new THREE.Spherical();
    this._canonicalOffset = new THREE.Vector3();
    this._canonicalSpherical = new THREE.Spherical();
    this._cosmicRight = new THREE.Vector3();
    this._posePos = new THREE.Vector3();
    this._poseTarget = new THREE.Vector3();
    this._poseDir = new THREE.Vector3();
    this._poseResult = { position: this._posePos, target: this._poseTarget, fov: CONFIG.camera.fov };

    this.controls.addEventListener('start', () => {
      this._userInteracting = true;
      this._driftWeight = 0;
      this._appliedDriftYaw = 0;
      this._appliedDriftPitch = 0;
    });
    this.controls.addEventListener('end', () => {
      this._userInteracting = false;
    });
  }

  /**
   * 计算适配桌面、手机竖屏（360×800 / 390×844）与手机横屏（844×390）的主场景默认相机位置与 FOV，
   * 确保任意宽高比下整棵树（树顶爱心到树底礼盒）完整可见、不被边缘和按钮裁切
   */
  getResponsiveMainPose(aspect, viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 900) {
    const mp = CONFIG.camera.mainPos;
    const mt = CONFIG.camera.mainTarget;
    const base = this._posePos.set(mp[0], mp[1], mp[2]);
    const target = this._poseTarget.set(mt[0], mt[1], mt[2]);
    let fov = CONFIG.camera.fov;

    if (aspect < 0.85) {
      this._poseDir.copy(base).sub(target);
      const scale = THREE.MathUtils.clamp(0.84 / Math.max(0.38, aspect), 1.0, 1.56);
      base.copy(target).addScaledVector(this._poseDir, scale);
    } else if (viewportHeight <= 500 && aspect >= 1.45) {
      fov = 50;
      this._poseDir.copy(base).sub(target);
      const scale = aspect >= 2.0 ? 1.12 : 1.07;
      base.copy(target).addScaledVector(this._poseDir, scale);
    }
    this._poseResult.fov = fov;
    return this._poseResult;
  }

  /**
   * 同步更新响应横竖屏的相机 FOV（只在值变化时重建投影矩阵）
   */
  syncResponsiveFov(aspect, viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 900) {
    const { fov } = this.getResponsiveMainPose(aspect, viewportHeight);
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * 计算标准主视角俯仰角（约 98.5°），相册推近模式下取柔和略平视视角
   */
  _getCanonicalPolar(aspect, albumMode = false) {
    const pose = this.getResponsiveMainPose(aspect);
    this._canonicalOffset.copy(pose.position).sub(pose.target);
    if (albumMode) {
      this._canonicalOffset.y *= 0.22;
    }
    this._canonicalSpherical.setFromVector3(this._canonicalOffset);
    return THREE.MathUtils.clamp(
      this._canonicalSpherical.phi,
      this.controls.minPolarAngle,
      this.controls.maxPolarAngle
    );
  }

  /**
   * 同步更新缩放上下限：严格保证 controls.minDistance <= 0.35 * d0 且 maxDistance > d0
   */
  syncDistanceBounds(aspect, viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 900) {
    const { position, target } = this.getResponsiveMainPose(aspect, viewportHeight);
    const d0 = Math.max(1, position.distanceTo(target));
    this.controls.minDistance = Math.min(CONFIG.camera.orbit.minDistance, d0 * 0.32);
    this.controls.maxDistance = Math.max(CONFIG.camera.orbit.maxDistance, d0 * 1.25);
    return d0;
  }

  /**
   * 清空 OrbitControls 残留阻尼惯性（相册切换、点击相框飞近/回位前后调用，避免残留惯性突跳）
   */
  clearDamping() {
    const prevDamping = this.controls.enableDamping;
    this.controls.enableDamping = false;
    this.controls.update();
    this.controls.enableDamping = prevDamping;
  }

  activateMainView(aspect, viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 900) {
    this.syncResponsiveFov(aspect, viewportHeight);
    this.syncDistanceBounds(aspect, viewportHeight);
    const { position, target } = this.getResponsiveMainPose(aspect, viewportHeight);
    this.camera.position.copy(position);
    this.controls.target.copy(target);
    this.camera.lookAt(target);
    this._driftTime = 0;
    this._driftWeight = 0;
    this._appliedDriftYaw = 0;
    this._appliedDriftPitch = 0;
    this.controls.enabled = true;
    this.clearDamping();
  }

  setEnabled(enabled) {
    if (!enabled && this.controls.enabled) {
      this._userInteracting = false;
      this.clearDamping();
    }
    this.controls.enabled = enabled;
    if (enabled) {
      this.clearDamping();
    }
  }

  isUserInteracting() {
    return this._userInteracting;
  }

  /**
   * 阶段 3 手势缓慢左右移动：仅推动相机水平方位角速度（带平滑惯性），绝不修改树体粒子状态
   */
  applyGestureOrbitVelocity(radPerSec) {
    if (!this.controls.enabled) return;
    const clamped = THREE.MathUtils.clamp(Number(radPerSec) || 0, -4.8, 4.8);
    this._gestureYawVelocity = this._gestureYawVelocity * 0.45 + clamped * 0.55;
  }

  /**
   * 阶段 3 手势瞬间旋转增量（用于调试验证三圈旋转或单步手势旋转，只转相机）
   */
  rotateCameraAzimuth(deltaRad) {
    if (!this.controls.enabled) return;
    this._offset.copy(this.camera.position).sub(this.controls.target);
    this._spherical.setFromVector3(this._offset);
    this._spherical.theta += Number(deltaRad) || 0;
    this._offset.setFromSpherical(this._spherical);
    this.camera.position.copy(this.controls.target).add(this._offset);
    this.camera.lookAt(this.controls.target);
  }

  /**
   * 阶段 3 捏合缩放：将归一化张开度 norm01 (0=捏紧拉远, 1=张开拉近) 平滑映射至相机安全距离区间
   * 相框始终可见，缩放仅改变相框与树的视觉大小和可读性
   */
  setGestureZoomNorm(norm01) {
    if (!this.controls.enabled) return;
    const t = THREE.MathUtils.clamp(Number(norm01), 0, 1);
    const maxDist = Math.min(this.controls.maxDistance, 28.0);
    const minDist = this.controls.minDistance;
    // t=0 捏紧 -> 拉远 (maxDist)，t=1 张开 -> 拉近 (minDist)
    this._gestureZoomTarget = maxDist + (minDist - maxDist) * t;
  }

  /**
   * 相对缩放增量（供 ?debug=1 的 Z + 上下方向键测试缩放）
   */
  nudgeGestureZoom(deltaDist) {
    if (!this.controls.enabled) return;
    const curDist = this.camera.position.distanceTo(this.controls.target);
    const base = this._gestureZoomTarget !== null ? this._gestureZoomTarget : curDist;
    this._gestureZoomTarget = THREE.MathUtils.clamp(
      base + (Number(deltaDist) || 0),
      this.controls.minDistance,
      this.controls.maxDistance
    );
  }

  /**
   * 炸开宇宙漫游模式开关：开启后允许上下左右自由惯性拨动星空；关闭后弹簧回正标准树景视角
   */
  setCosmicMode(enabled) {
    this._cosmicMode = Boolean(enabled);
    if (this._cosmicMode) {
      // 炸开漫游态放宽上下俯仰角，防止 OrbitControls.update 把上下滑动夹回树态窄角度
      this.controls.minPolarAngle = 0.78;
      this.controls.maxPolarAngle = 2.22;
    } else {
      this._gesturePitchVelocity = 0;
      this.controls.minPolarAngle = CONFIG.camera.orbit.minPolarAngle;
      this.controls.maxPolarAngle = CONFIG.camera.orbit.maxPolarAngle;
    }
  }

  /**
   * 炸开状态下食指上下左右滑动：跟手低延迟拨动宇宙星空（旋转 + 轻柔平移视差 + 惯性滑行）
   */
  applyCosmicPanVelocity(yawRadPerSec, pitchRadPerSec = 0) {
    if (!this.controls.enabled) return;
    const clampedYaw = THREE.MathUtils.clamp(Number(yawRadPerSec) || 0, -6.5, 6.5);
    const clampedPitch = THREE.MathUtils.clamp(Number(pitchRadPerSec) || 0, -4.0, 4.0);
    this._gestureYawVelocity = this._gestureYawVelocity * 0.22 + clampedYaw * 0.78;
    this._gesturePitchVelocity = this._gesturePitchVelocity * 0.22 + clampedPitch * 0.78;
  }

  clearGestureMotion() {
    this._gestureYawVelocity = 0;
    this._gesturePitchVelocity = 0;
    this._gestureZoomTarget = null;
  }

  /**
   * 当食指指尖停在某张悬浮照片上准备 0.75s 选中时，柔和刹住残留星空滑行惯性，
   * 防止照片从指尖下溜走导致选不中
   */
  brakeForPhotoDwell(dt = 0.036) {
    const brake = Math.exp(-Math.max(0.016, dt) * 16.0);
    this._gestureYawVelocity *= brake;
    this._gesturePitchVelocity *= brake;
    if (Math.abs(this._gestureYawVelocity) < 0.01) this._gestureYawVelocity = 0;
    if (Math.abs(this._gesturePitchVelocity) < 0.01) this._gesturePitchVelocity = 0;
  }

  update(dt = 0.016, { aspect = window.innerWidth / Math.max(1, window.innerHeight), albumMode = false } = {}) {
    if (!this.controls.enabled) return;

    this.controls.update();

    // 常态锁定树中轴目标；炸开漫游态允许随上下左右滑动温和视差平移并随收回平滑回正
    const mainTarget = CONFIG.camera.mainTarget;
    if (!this._cosmicMode) {
      if (Math.abs(this._cosmicTargetXOffset) > 0.002) {
        this._cosmicTargetXOffset *= Math.exp(-dt * 4.5);
        if (Math.abs(this._cosmicTargetXOffset) <= 0.002) this._cosmicTargetXOffset = 0;
      }
      if (Math.abs(this._cosmicTargetYOffset) > 0.002) {
        this._cosmicTargetYOffset *= Math.exp(-dt * 4.5);
        if (Math.abs(this._cosmicTargetYOffset) <= 0.002) this._cosmicTargetYOffset = 0;
      }
    }

    // 拖动旋转只旋转相机；常态松手后弹簧回正标准俯仰角，炸开态支持上下左右旋转+平移惯性滑行漫游星空
    if (!this._userInteracting) {
      this._offset.copy(this.camera.position).sub(this.controls.target);
      this._spherical.setFromVector3(this._offset);

      const inertiaDecay = this._cosmicMode
        ? CONFIG.gestures?.explode?.cosmicPanInertiaDecay ?? 2.4
        : CONFIG.gestures?.motion?.orbitInertiaDecay ?? 3.4;

      if (Math.abs(this._gestureYawVelocity) > 0.002) {
        this._spherical.theta += this._gestureYawVelocity * dt;
        if (this._cosmicMode) {
          this._cosmicTargetXOffset = THREE.MathUtils.clamp(
            this._cosmicTargetXOffset - this._gestureYawVelocity * dt * 0.65,
            -2.4,
            2.4
          );
        }
        this._gestureYawVelocity *= Math.exp(-dt * inertiaDecay);
        if (Math.abs(this._gestureYawVelocity) <= 0.002) {
          this._gestureYawVelocity = 0;
        }
      }

      if (this._cosmicMode && Math.abs(this._gesturePitchVelocity) > 0.002) {
        this._spherical.phi = THREE.MathUtils.clamp(
          this._spherical.phi + this._gesturePitchVelocity * dt * 0.72,
          0.78,
          2.22
        );
        this._cosmicTargetYOffset = THREE.MathUtils.clamp(
          this._cosmicTargetYOffset - this._gesturePitchVelocity * dt * 1.6,
          -2.6,
          2.6
        );
        this._gesturePitchVelocity *= Math.exp(-dt * inertiaDecay);
        if (Math.abs(this._gesturePitchVelocity) <= 0.002) {
          this._gesturePitchVelocity = 0;
        }
      }

      // 炸开态将横向偏移沿当前视角水平右向量叠加，实现丝滑 3D 星云视差平移
      this._cosmicRight.set(Math.cos(this._spherical.theta), 0, -Math.sin(this._spherical.theta));
      this.controls.target.set(
        mainTarget[0] + this._cosmicRight.x * this._cosmicTargetXOffset,
        mainTarget[1] + this._cosmicTargetYOffset,
        mainTarget[2] + this._cosmicRight.z * this._cosmicTargetXOffset
      );

      // 叠加捏合手势平滑缩放目标距离
      if (this._gestureZoomTarget !== null) {
        const diff = this._gestureZoomTarget - this._spherical.radius;
        if (Math.abs(diff) > 0.02) {
          this._spherical.radius += diff * Math.min(1, dt * 6.5);
        } else {
          this._spherical.radius = this._gestureZoomTarget;
          this._gestureZoomTarget = null;
        }
      }

      if (!this._cosmicMode) {
        const targetPhi = this._getCanonicalPolar(aspect, albumMode);
        const springRate = CONFIG.camera.orbit.polarSpringRate ?? 2.4;
        const pull = 1 - Math.exp(-dt * springRate);
        // 先去除上一帧漂移角再执行俯仰弹簧，防止弹簧把椭圆漂移吃掉或累积偏航
        const baseTheta = this._spherical.theta - this._appliedDriftYaw;
        const basePhi = this._spherical.phi - this._appliedDriftPitch;
        const nextBasePhi = basePhi + (targetPhi - basePhi) * pull;

        const canDrift = !albumMode && Math.abs(this._gestureYawVelocity) < 0.005;
        const targetWeight = canDrift ? 1.0 : 0.0;
        this._driftWeight += (targetWeight - this._driftWeight) * Math.min(1, dt * 1.4);
        this._driftTime += dt;

        // 25 秒一周期椭圆摆动，最大偏幅严格限制在 ±1.5° 内
        const omega = (Math.PI * 2) / 25.0;
        const maxYaw = THREE.MathUtils.degToRad(1.5);
        const maxPitch = THREE.MathUtils.degToRad(1.05);
        this._appliedDriftYaw = Math.sin(this._driftTime * omega) * maxYaw * this._driftWeight;
        this._appliedDriftPitch = Math.cos(this._driftTime * omega) * maxPitch * this._driftWeight;

        this._spherical.theta = baseTheta + this._appliedDriftYaw;
        this._spherical.phi = THREE.MathUtils.clamp(
          nextBasePhi + this._appliedDriftPitch,
          this.controls.minPolarAngle,
          this.controls.maxPolarAngle
        );
      } else {
        this._driftWeight = 0;
        this._appliedDriftYaw = 0;
        this._appliedDriftPitch = 0;
      }

      this._spherical.radius = THREE.MathUtils.clamp(
        this._spherical.radius,
        this.controls.minDistance,
        this.controls.maxDistance
      );

      this._offset.setFromSpherical(this._spherical);
      this.camera.position.copy(this.controls.target).add(this._offset);
      this.camera.lookAt(this.controls.target);
    } else {
      // 用户手动触摸/鼠标拖拽时自动清除手势缩放残留目标
      this._gestureZoomTarget = null;
    }
  }

  dispose() {
    this.controls.dispose();
  }
}
