import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { Timeline, TweenManager, Easings } from '../utils/timeline.js';

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function segment(t, start, end) {
  return clamp01((t - start) / Math.max(1e-4, end - start));
}

/**
 * 精修 B 电影感转场导演（12.0 秒，保留跳过）：
 * - 0.00 - 1.75s（>=1.5s，easeInOutCubic）：礼盒原地不缩放不位移；盒盖掀起瞬间（0.12-0.72s，0.6s）叠一圈白粉冲击波环扩至 1.5× 屏宽；镜头平滑后拉告别大小盒突兀跳切
 * - 1.75 - 2.55s（0.8s）：后拉结束、光球出盒瞬间，镜头柔和推近 4%
 * - 1.75 - 5.05s：白粉光球沿 3D 螺旋飞行，伴 200 条景深速度线与镜头轻微滚转（<= 3°），顺滑过渡至俯角 25° 星尘盘机位
 * - 5.00 - 6.30s：星尘盘展开 + 上方旋转粉色双环（~2px 带拖尾）+ 晶体碎片飘转
 * - 6.30 - 9.70s（3.4s >= 3s）：双环向内收缩并闪一下，星尘与晶瓣沿螺旋向上聚拢成树（逐片化为针叶）
 * - 9.70 - 11.70s（2.0s）：成树后镜头缓慢后拉 6% 至主场景机位；螺旋光带（9.55-11.15s）自底向上「书写」上树；顶端爱心（11.10-12.0s）最后亮起并轻跳一次
 */
export class TransitionDirector {
  constructor({
    camera,
    orbitController,
    giftBox,
    santa,
    tree,
    ornaments,
    photoGallery,
    groundHalo,
    aurora,
    crystalShards = null,
    veilEl,
    skipVeilEl,
    skipButton,
    noelPanel,
    onMainReady
  }) {
    this.camera = camera;
    this.orbitController = orbitController;
    this.giftBox = giftBox;
    this.santa = santa;
    this.tree = tree;
    this.ornaments = ornaments;
    this.photoGallery = photoGallery;
    this.groundHalo = groundHalo;
    this.aurora = aurora;
    this.crystalShards = crystalShards;
    this.veilEl = veilEl;
    this.skipVeilEl = skipVeilEl;
    this.skipButton = skipButton;
    this.noelPanel = noelPanel;
    this.onMainReady = onMainReady;

    this.tweens = new TweenManager();
    this._skipping = false;
    this._finished = false;
    this._camTarget = new THREE.Vector3();
    this._entryStartPos = null;
    this._entryStartTarget = null;
    this._tmpEntryPos = new THREE.Vector3();
    this._tmpEntryTarget = new THREE.Vector3();
    this._tmpPullPos = new THREE.Vector3();
    this._tmpPullTarget = new THREE.Vector3();
    this._tmpPushPos = new THREE.Vector3();
    this._tmpDiscPos = new THREE.Vector3();
    this._tmpDiscTarget = new THREE.Vector3();
    this._tmpPreMainPos = new THREE.Vector3();
    this._tmpOrbPos = new THREE.Vector3();
    this._tmpForward = new THREE.Vector3();
    this._tmpUp = new THREE.Vector3();
    this._worldUp = new THREE.Vector3(0, 1, 0);

    this.timeline = this._buildTimeline();
  }

  _getMainPose() {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    return this.orbitController.getResponsiveMainPose(aspect);
  }

  /**
   * 统一连续状态求值函数（单调时间 t ∈ [0, 12.0]）：
   * 全程 C1 连续无跳变、零每帧对象分配、支持 seek(t) 确定性还原每一帧电影镜位与特效
   */
  _applyAtTime(t) {
    const total = CONFIG.transition.totalDuration; // 12.0s
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this._tmpEntryPos.set(...CONFIG.camera.entryPos);
    this._tmpEntryTarget.set(...CONFIG.camera.entryTarget);
    this._tmpPullPos.set(...CONFIG.camera.pullbackPos);
    this._tmpPullTarget.set(...CONFIG.camera.pullbackTarget);
    this._tmpDiscPos.set(...CONFIG.camera.discPos);
    this._tmpDiscTarget.set(...CONFIG.camera.discTarget);
    const mainPose = this._getMainPose();

    // 4% 推近机位（相对后拉终点拉近 4%，在光球出盒瞬间 0.8s 推进）
    this._tmpPushPos.lerpVectors(this._tmpPullTarget, this._tmpPullPos, 0.96);
    // 成树前 6% 近机位（成树后 2.0s 缓慢后拉 6% 至最终 mainPose）
    this._tmpPreMainPos.lerpVectors(mainPose.target, mainPose.position, 1 / 1.06);

    // 全程严禁整屏泛白遮罩
    this.veilEl.style.opacity = '0';

    // 1) 礼盒全程原地不动不缩放：
    //    - 0.08 - 0.58s（精确 0.50s）：盒盖掀起瞬间（此时密码框已完全淡出）叠 3–6px 粉白细线+纯粉外晕冲击波环，扩至 1.2× 屏宽
    //    - 0.00 - 1.22s：盖子连同立体大蝴蝶结保持原始粉白实体材质向上翘起；0.58 - 1.18s（精确 0.60s）碎成加色粉色星尘飘散，全程无灰片
    //    - 8.20 - 9.00s：树体生长包裹尾段，盖子在原地悄悄实体复原为树底小礼盒状态
    const shockProgress = segment(t, 0.08, 0.58);
    this.giftBox.setOpenShockwave(shockProgress, aspect, window.innerWidth);

    const openRaw = segment(t, 0.0, 1.22);
    const openEased = Easings.easeInOutCubic(openRaw);
    const lidCrumble = segment(t, 0.58, 1.18); // 精确 0.60 秒碎裂成粉色星尘
    const lidRestore = Easings.easeInOutCubic(segment(t, 8.2, 9.0));

    let lidOpen = openEased;
    let lidDissolve = lidCrumble;
    let lidDustTime = t >= 0.58 && t < 2.35 ? t - 0.58 : 0;
    if (t >= 8.2) {
      lidOpen = 0;
      lidDissolve = 1 - lidRestore;
      lidDustTime = 0;
    }

    const burstRise = Easings.easeInOutCubic(segment(t, 0.12, 0.95));
    const burstFall = Easings.easeInOutCubic(segment(t, 1.35, 2.05));
    const burst = clamp01(burstRise * (1 - burstFall));
    const suck = Easings.easeInOutCubic(segment(t, 0.0, 1.35));
    const lightBlend = Easings.easeInOutCubic(segment(t, 1.8, 7.2));

    this.giftBox.setStationaryOpenMode({
      lidOpen,
      lidDissolve,
      lidDustTime,
      burst,
      suck,
      lightBlend
    });

    // 2) 白粉光球 3D 螺旋飞行（1.65 - 5.05s）+ 200 条景深速度线
    const orbIgnite = Easings.easeInOutCubic(segment(t, 1.55, 1.95));
    const orbFlight = Easings.easeInOutCubic(segment(t, 1.75, 4.95));
    const orbScatter = Easings.easeInOutCubic(segment(t, 4.78, 5.28));
    const orbOpacity = clamp01(orbIgnite * (1 - orbScatter));
    const speedIn = Easings.easeInOutCubic(segment(t, 1.95, 2.55));
    const speedOut = Easings.easeInOutCubic(segment(t, 4.45, 5.02));
    const speedLinesOpacity = clamp01(speedIn * (1 - speedOut));

    // 先更新光球位置以便下方相机滚转（<= 3°）精准跟随光球横向轨迹
    this.santa.setFlight(orbFlight, orbOpacity, orbScatter, this.camera, speedLinesOpacity);
    if (typeof this.santa.getHeadPosition === 'function') {
      this.santa.getHeadPosition(this._tmpOrbPos);
    } else {
      this._tmpOrbPos.set(0, 2.0, 0);
    }

    // 3) 电影感分阶段连续相机轨迹（全程 easeInOutCubic，零跳变）：
    //    - 0.00 - 1.75s（1.75s >= 1.5s）：从入口特写平稳后拉至 pullbackPos（礼盒原地不动）
    //    - 1.75 - 2.55s（0.80s）：后拉结束、光球出盒瞬间柔和推近 4%
    //    - 2.55 - 5.15s：平滑滑升至俯角 25° 星尘盘机位，飞行中随光球轻滚转（<= 3°）
    //    - 5.15 - 6.30s：俯瞰旋转星尘盘与粉色双环
    //    - 6.30 - 9.70s（3.40s >= 3s）：随树生长推演至成树 6% 近机位
    //    - 9.70 - 11.70s（2.00s）：成树后镜头缓慢后拉 6% 至最终主场景构图
    const startPos = this._entryStartPos || this._tmpEntryPos;
    const startTarget = this._entryStartTarget || this._tmpEntryTarget;

    if (t < 1.75) {
      const k = Easings.easeInOutCubic(segment(t, 0.0, 1.75));
      this.camera.position.lerpVectors(startPos, this._tmpPullPos, k);
      this._camTarget.lerpVectors(startTarget, this._tmpPullTarget, k);
    } else if (t < 2.55) {
      const k = Easings.easeInOutCubic(segment(t, 1.75, 2.55));
      this.camera.position.lerpVectors(this._tmpPullPos, this._tmpPushPos, k);
      this._camTarget.copy(this._tmpPullTarget);
    } else if (t < 5.15) {
      const k = Easings.easeInOutCubic(segment(t, 2.55, 5.15));
      this.camera.position.lerpVectors(this._tmpPushPos, this._tmpDiscPos, k);
      this._camTarget.lerpVectors(this._tmpPullTarget, this._tmpDiscTarget, k);
    } else if (t < 6.30) {
      const drift = Math.sin(segment(t, 5.15, 6.30) * Math.PI) * 0.28;
      this.camera.position.set(this._tmpDiscPos.x + drift, this._tmpDiscPos.y, this._tmpDiscPos.z);
      this._camTarget.copy(this._tmpDiscTarget);
    } else if (t < 9.70) {
      const k = Easings.easeInOutCubic(segment(t, 6.30, 9.70));
      this.camera.position.lerpVectors(this._tmpDiscPos, this._tmpPreMainPos, k);
      this._camTarget.lerpVectors(this._tmpDiscTarget, mainPose.target, k);
    } else {
      const k = Easings.easeInOutCubic(segment(t, 9.70, 11.70));
      this.camera.position.lerpVectors(this._tmpPreMainPos, mainPose.position, k);
      this._camTarget.copy(mainPose.target);
    }

    // 镜头随光球轻微滚转（严格 <= 3°，峰值 ~2.6° = 0.045 rad，飞行结束前平滑归零回 (0,1,0)）
    const rollEnv =
      Easings.easeInOutCubic(segment(t, 2.0, 2.75)) *
      (1 - Easings.easeInOutCubic(segment(t, 4.45, 5.10)));
    const rawRoll = THREE.MathUtils.clamp(-this._tmpOrbPos.x * 0.024, -0.046, 0.046);
    const rollRad = rawRoll * rollEnv;

    this.camera.fov = CONFIG.camera.fov;
    if (Math.abs(rollRad) > 0.0002) {
      this._tmpForward.subVectors(this._camTarget, this.camera.position).normalize();
      this._tmpUp.copy(this._worldUp).applyAxisAngle(this._tmpForward, rollRad).normalize();
      this.camera.up.copy(this._tmpUp);
    } else {
      this.camera.up.copy(this._worldUp);
    }
    this.camera.lookAt(this._camTarget);
    this.camera.updateProjectionMatrix();

    // 4) 4.90 - 6.30s（星尘盘绽开 1.3× 树底直径 + 上方旋转粉色双环）
    //    6.30 - 9.70s（完整 3.4s >= 3s 树生长段；双环向内收缩并闪亮一次；晶体碎片沿螺旋卷入化为针叶）
    const discReveal = Easings.easeInOutCubic(segment(t, 4.78, 5.32));
    const discExpand = Easings.easeInOutCubic(segment(t, 4.85, 6.25));
    const growLinear = segment(t, 6.30, 9.70);
    const growEased = Easings.easeInOutCubic(growLinear);

    const formValue = discReveal * 0.2 + growLinear * 0.8;
    this.tree.setFormProgress(formValue, {
      discExpand,
      autoDecorations: false
    });

    const groundExpand = Easings.easeInOutCubic(segment(t, 4.88, 6.28));
    const groundOpacity = Easings.easeInOutCubic(segment(t, 4.85, 5.95));
    const groundScale = THREE.MathUtils.lerp(1.04, 1.0, growEased);
    const rootMistOpacity = Easings.easeInOutCubic(segment(t, 7.6, 9.7));
    this.groundHalo.setReveal(groundExpand, groundOpacity, rootMistOpacity, groundScale);

    // 旋转粉色双环（5.0-6.3s 展开绕盘旋转，6.3-7.65s 向内收缩并在 ~7.05s 闪亮一次后融入生长光柱）
    const ringIn = Easings.easeInOutCubic(segment(t, 4.95, 5.65));
    const ringOut = Easings.easeInOutCubic(segment(t, 7.25, 7.80));
    const ringContract = Easings.easeInOutCubic(segment(t, 6.30, 7.65));
    const ringFlash = Math.sin(segment(t, 6.70, 7.55) * Math.PI);
    this.groundHalo.setDoubleRing(clamp01(ringIn * (1 - ringOut)), ringContract, ringFlash * ringFlash);

    // 中空玻璃冰晶碎片流（40–60 片紧随光球彗尾飘散，不炸满全屏 -> 旋臂舒展 -> 聚树先缩亮再 0.5s 淡出融入针叶）
    if (this.crystalShards) {
      const shardDisc = Easings.easeInOutCubic(segment(t, 4.82, 5.75));
      const shardGather = segment(t, 6.30, 9.45);
      const active = t >= 1.72 && t <= 9.62;
      this.crystalShards.setTransitionState({
        transTime: t,
        orbFlight,
        disc: shardDisc,
        gather: shardGather,
        active
      });
    }

    // 5) 9.55 - 11.15s（成树后随镜头 6% 缓慢后拉同步）：螺旋光带自底向上「书写」上树
    const ribbonReveal = Easings.easeInOutCubic(segment(t, 9.55, 11.15));
    this.tree.setRibbonReveal(ribbonReveal);
    const decorReveal = Easings.easeInOutCubic(segment(t, 9.20, 10.75));
    if (this.ornaments) this.ornaments.setReveal(decorReveal);
    if (this.photoGallery) this.photoGallery.setTreeReveal(decorReveal);
    if (this.aurora) {
      const skyReveal = Easings.easeInOutCubic(segment(t, 3.8, 7.2));
      this.aurora.setMountainReveal(skyReveal);
      if (!this.aurora._userLocked) {
        const b = THREE.MathUtils.lerp(
          CONFIG.aurora.gateBrightness,
          CONFIG.aurora.defaultBrightness,
          skyReveal
        );
        this.aurora.setAuroraBrightness(b);
      }
    }

    // 6) 11.10 - 12.00s：顶端爱心最后亮起并完成一次温柔心跳
    const heartReveal = Easings.easeInOutCubic(segment(t, 11.10, 11.58));
    const heartBeatPhase = t >= 11.45 && t < total - 0.01 ? segment(t, 11.45, total) : -1;
    this.tree.setTopperReveal(heartReveal, heartBeatPhase);

    // 7) 左上角 noel.js 代码面板同步打字进度
    if (t < 1.75) {
      this.noelPanel.setProgress(Easings.easeInOutCubic(segment(t, 0, 1.75)) * 4.0);
    } else if (t < 5.0) {
      this.noelPanel.setProgress(4.0 + segment(t, 1.75, 5.0) * 1.5);
    } else if (t < 6.3) {
      this.noelPanel.setProgress(5.5 + segment(t, 5.0, 6.3) * 1.5);
    } else {
      this.noelPanel.setProgress(7.0 + segment(t, 6.3, 11.2) * 2.0);
    }
  }

  _buildTimeline() {
    const tl = new Timeline();
    const total = CONFIG.transition.totalDuration;

    tl.at(0.02, () => {
      this.noelPanel.setVisible(true);
      this.noelPanel.setProgress(0);
    });

    tl.at(CONFIG.transition.skipButtonDelay, () => {
      if (!this._skipping && !this._finished) {
        this.skipButton.show();
      }
    });

    // 转场结束前 0.5s 提前启动淡出并在 <=0.42s 内从 DOM 移除，确保树成形后绝不与主界面右下角按钮同时出现
    tl.at(Math.max(CONFIG.transition.skipButtonDelay + 0.5, total - 0.5), () => {
      this.skipButton.hide({ remove: true, fadeMs: 400 });
    });

    tl.add(
      0,
      total,
      (_eased, raw) => {
        this._applyAtTime(raw * total);
      },
      Easings.linear
    );

    tl.onComplete(() => {
      if (!this._finished && !this._skipping) {
        this._completeIntoMain();
      }
    });

    return tl;
  }

  start(initialLookTarget = null) {
    this._skipping = false;
    this._finished = false;
    this._entryStartPos = this.camera.position.clone();
    this._entryStartTarget = initialLookTarget
      ? initialLookTarget.clone()
      : new THREE.Vector3(...CONFIG.camera.entryTarget);
    this.skipVeilEl.style.opacity = '0';
    this.veilEl.style.opacity = '0';
    this.timeline.play();
  }

  /**
   * 仅限 ?debug=1 自检：直接跳转到指定秒数
   */
  seek(seconds) {
    this._skipping = false;
    this._finished = false;
    this._entryStartPos = null;
    this._entryStartTarget = null;
    this.timeline.pause();
    this.timeline.seek(seconds);
    const total = CONFIG.transition.totalDuration;
    if (seconds >= total) {
      this.skipButton.removeImmediate();
      this._completeIntoMain();
    } else if (seconds < CONFIG.transition.skipButtonDelay || seconds >= total - 0.5) {
      this.skipButton.hide({ remove: seconds >= total - 0.5, fadeMs: 0 });
    } else {
      this.skipButton.show();
    }
  }

  skip() {
    if (this._skipping || this._finished) return;
    this._skipping = true;
    this.timeline.pause();
    this.skipButton.hide({ remove: true, fadeMs: 380 });

    let switched = false;

    this.tweens.to({
      duration: CONFIG.transition.skipFadeDuration,
      easing: Easings.easeInOutCubic,
      onUpdate: (_eased, raw) => {
        const veil = raw < 0.5 ? raw * 2 : (1 - raw) * 2;
        this.skipVeilEl.style.opacity = String(Math.max(0, Math.min(1, veil)));

        if (!switched && raw >= 0.5) {
          switched = true;
          this.veilEl.style.opacity = '0';
          this.santa.setFlight(1, 0, 1, this.camera, 0);
          this.tree.setFormProgress(1, { discExpand: 1, autoDecorations: true });
          if (this.crystalShards) this.crystalShards.setTransitionState({ active: false });
          if (this.ornaments) this.ornaments.setReveal(1);
          if (this.photoGallery) this.photoGallery.setTreeReveal(1);
          if (this.aurora) {
            this.aurora.setMountainReveal(1);
            if (!this.aurora._userLocked) {
              this.aurora.setAuroraBrightness(CONFIG.aurora.defaultBrightness);
            }
          }
          this.giftBox.setTreeBaseMode(1);
          this.groundHalo.setReveal(1, 1, 1);
          this.groundHalo.setDoubleRing(0, 0, 0);
          this.noelPanel.setVisible(true);
          this.noelPanel.showAll();

          const mainPose = this._getMainPose();
          this.camera.up.copy(this._worldUp);
          this.camera.fov = CONFIG.camera.fov;
          this.camera.position.copy(mainPose.position);
          this.camera.lookAt(mainPose.target);
          this.camera.updateProjectionMatrix();
        }
      },
      onComplete: () => {
        this.skipVeilEl.style.opacity = '0';
        this._completeIntoMain();
      }
    });
  }

  _completeIntoMain() {
    this._finished = true;
    // 确保「跳过」按钮在转场结束时已完成淡出并从 DOM 移除，不与主界面按钮并存
    if (!this.skipButton.isRemoved()) {
      this.skipButton.removeImmediate();
    }
    this.veilEl.style.opacity = '0';
    this.camera.up.copy(this._worldUp);
    this.santa.setFlight(1, 0, 1, this.camera, 0);
    this.tree.setFormProgress(1, { discExpand: 1, autoDecorations: true });
    if (this.crystalShards) this.crystalShards.setTransitionState({ active: false });
    if (this.ornaments) this.ornaments.setReveal(1);
    if (this.photoGallery) this.photoGallery.setTreeReveal(1);
    if (this.aurora) {
      this.aurora.setMountainReveal(1);
      if (!this.aurora._userLocked) {
        this.aurora.setAuroraBrightness(CONFIG.aurora.defaultBrightness);
      }
    }
    this.giftBox.setTreeBaseMode(1);
    this.groundHalo.setReveal(1, 1, 1);
    this.groundHalo.setDoubleRing(0, 0, 0);
    this.noelPanel.setVisible(true);
    this.noelPanel.showAll();

    if (this.onMainReady) {
      this.onMainReady();
    }
  }

  pause() {
    this.timeline.pause();
  }

  resume() {
    if (!this._finished && !this._skipping) {
      this.timeline.resume();
    }
  }

  update(dt) {
    this.timeline.update(dt);
    this.tweens.update(dt);
  }
}
