import * as THREE from 'three';
import { CONFIG } from '../config.js';
import { detectInitialQuality, QualityMonitor } from '../utils/quality.js';
import { PerfMetrics } from '../utils/perfMetrics.js';
import { PostProcessManager } from '../effects/PostProcessManager.js';
import { StarfieldEffect } from '../effects/StarfieldEffect.js';
import { SnowEffect } from '../effects/SnowEffect.js';
import { AuroraEffect } from '../effects/AuroraEffect.js';
import { GroundHaloEffect } from '../effects/GroundHaloEffect.js';
import { SantaSilhouette } from '../effects/SantaSilhouette.js';
import { LightOrbEffect } from '../effects/LightOrbEffect.js';
import { FireworksEffect } from '../effects/FireworksEffect.js';
import { WishSystem } from '../effects/WishSystem.js';
import { GestureParticlesEffect } from '../effects/GestureParticlesEffect.js';
import { CrystalShardsEffect } from '../effects/CrystalShardsEffect.js';
import { GiftBoxScene } from './GiftBoxScene.js';
import { TreeScene, getTreeEnvelopeRadius } from './TreeScene.js';
import { TreeOrnaments } from './TreeOrnaments.js';
import { PhotoGallery3D } from './PhotoGallery3D.js';
import { TransitionDirector } from './TransitionDirector.js';
import { GiftRaycaster } from '../input/GiftRaycaster.js';
import { SceneInteractor } from '../input/SceneInteractor.js';
import { OrbitController } from '../input/OrbitController.js';
import { MicAnalyzer } from '../input/MicAnalyzer.js';
import { VoiceCommands } from '../input/VoiceCommands.js';
import { CameraGestureController, detectInAppBrowser } from '../input/CameraGestureController.js';
import { ScreenWakeLock } from '../utils/wakeLock.js';
import { AudioEngine, MusicPlayer, SoundEffects } from '../audio/index.js';
import { PasswordModal } from '../ui/PasswordModal.js';
import { SkipButton } from '../ui/SkipButton.js';
import { ControlButtons } from '../ui/ControlButtons.js';
import { AuroraSlider } from '../ui/AuroraSlider.js';
import { GreetingOverlay } from '../ui/GreetingOverlay.js';
import { GREETING } from '../greeting.js';
import { PhotoLightbox } from '../ui/PhotoLightbox.js';
import { WishBubble } from '../ui/WishBubble.js';
import { CameraPreview } from '../ui/CameraPreview.js';
import { GestureBanner } from '../ui/GestureBanner.js';
import { SelfiePosterModal } from '../ui/SelfiePosterModal.js';
import { Toast } from '../ui/Toast.js';
import { NoelCodePanel } from '../ui/NoelCodePanel.js';
import { DebugOverlay } from '../ui/DebugOverlay.js';
import { disposePhotoFrameCache } from '../utils/photoFrames.js';
import { FriendDecryptSession } from '../utils/friendCrypto.js';
import { TweenManager, Easings } from '../utils/timeline.js';

const APP_STATES = {
  GATE: 'GATE',
  TRANSITION: 'TRANSITION',
  MAIN: 'MAIN'
};

/**
 * 全局应用控制器：协调入口、转场、主场景、降档、切后台暂停与调试接口
 */
export class AppController {
  constructor(rootEl, { friendConfig = null, onProgress = null, onFirstFrame = null } = {}) {
    this.rootEl = rootEl;
    this._friendConfig = friendConfig;
    this.friendSession = friendConfig ? new FriendDecryptSession(friendConfig) : null;
    this._friendUnlocked = false;
    this._onFirstFrame = onFirstFrame;
    this._firstFrameFired = false;
    this.state = APP_STATES.GATE;
    this.isDebug = new URLSearchParams(window.location.search).has('debug') &&
      new URLSearchParams(window.location.search).get('debug') === '1';
    this.wakeLock = new ScreenWakeLock();
    this._inAppNoticeShown = false;
    if (onProgress) onProgress(58);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(
      CONFIG.camera.fov,
      window.innerWidth / Math.max(1, window.innerHeight),
      CONFIG.camera.near,
      CONFIG.camera.far
    );
    this.camera.position.set(...CONFIG.camera.entryPos);
    this.camera.lookAt(...CONFIG.camera.entryTarget);
    this._gateLookTarget = new THREE.Vector3(...CONFIG.camera.entryTarget);

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'scene-canvas';
    this.rootEl.appendChild(this.canvas);

    // 柔光转场幕 & 跳过过渡幕
    this.veilEl = document.createElement('div');
    this.veilEl.className = 'transition-veil';
    this.rootEl.appendChild(this.veilEl);

    this.skipVeilEl = document.createElement('div');
    this.skipVeilEl.className = 'skip-veil';
    this.rootEl.appendChild(this.skipVeilEl);

    // 拍手边缘粉色辉光脉冲层（峰值降低 30%，常态 opacity=0 零干扰）
    this.clapEdgeGlowEl = document.createElement('div');
    this.clapEdgeGlowEl.className = 'clap-edge-glow';
    this.rootEl.appendChild(this.clapEdgeGlowEl);

    // 暴雪屏幕上沿雪雾渐变层（峰值 alpha=0.15）
    this.snowMistOverlayEl = document.createElement('div');
    this.snowMistOverlayEl.className = 'snow-mist-overlay';
    this.rootEl.appendChild(this.snowMistOverlayEl);

    // 烟花爆炸全屏 +25% 亮度 0.10s 短闪层
    this.fireworkFlashEl = document.createElement('div');
    this.fireworkFlashEl.className = 'firework-screen-flash';
    this.rootEl.appendChild(this.fireworkFlashEl);

    // 拍手白金色冲击波圆环池（最多 2 圈并行，0 -> 1.2× 屏宽，alpha 0.7 -> 0，持续 0.6s）
    this._shockwavePool = [];
    for (let i = 0; i < 2; i += 1) {
      const el = document.createElement('div');
      el.className = 'clap-shockwave-ring';
      this.rootEl.appendChild(el);
      this._shockwavePool.push({
        el,
        active: false,
        elapsed: 0,
        duration: 0.6,
        maxAlpha: 0.7,
        maxScale: 1.2
      });
    }
    this._shockwaveCursor = 0;
    this._tmpTreeCenter = new THREE.Vector3();

    // 入口轻量提示
    this.entryHint = document.createElement('div');
    this.entryHint.className = 'entry-hint';
    this.entryHint.textContent = '轻点礼盒，输入密码开启圣诞惊喜';
    this.rootEl.appendChild(this.entryHint);

    // 首次进入主场景 4 秒后的淡淡放大看照片提示
    this.photoZoomHint = document.createElement('div');
    this.photoZoomHint.className = 'photo-zoom-hint';
    this.photoZoomHint.textContent = '双指放大，看看树上的照片';
    this.rootEl.appendChild(this.photoZoomHint);

    const initialTier = detectInitialQuality();
    this.qualityTier = initialTier;
    this.postProcess = new PostProcessManager(this.canvas, this.scene, this.camera, initialTier);

    // 环境光
    const ambient = new THREE.AmbientLight('#b9b4d4', 0.48);
    this.scene.add(ambient);

    // 特效与场景层
    this.starfield = new StarfieldEffect(initialTier);
    this.aurora = new AuroraEffect(initialTier);
    this.snow = new SnowEffect(initialTier);
    this.groundHalo = new GroundHaloEffect(initialTier);
    // 可拔插飞行载体：默认使用螺旋彗星光球（LightOrbEffect），保留 SantaSilhouette 随时可切回
    this.santa =
      CONFIG.transition.flightCarrier === 'santa'
        ? new SantaSilhouette(initialTier)
        : new LightOrbEffect(initialTier);
    this.giftBox = new GiftBoxScene();
    this.tree = new TreeScene(initialTier);
    // 绑定炸开态 0.5× 低分辨率离屏星云层（常态隐藏零开销，炸开时降低 4× 填充负载）
    this.postProcess.attachLowResNebulaScene(this.tree.lowResCosmosScene);

    // 阶段 2：照片画廊与树上装饰（挂在 tree.group 随树自转；树底小礼盒留在 ground 静止）
    this.photoGallery = new PhotoGallery3D({
      initialQuality: initialTier,
      onLayoutReady: (reservedPositions) => {
        if (this.ornaments) {
          this.ornaments.relocateCollidingOrnaments(reservedPositions);
        }
      }
    });
    this.ornaments = new TreeOrnaments(initialTier, this.photoGallery.getReservedPositions());
    this.tree.attachOrnaments(this.ornaments);
    this.tree.group.add(this.ornaments.treeDecorGroup);
    this.tree.group.add(this.photoGallery.group);

    // 阶段 4：GPU 粒子烟花、许愿星系统（树上半部持久星 + 粒子字升空）
    this.fireworks = new FireworksEffect(initialTier);
    this.wishSystem = new WishSystem(initialTier);
    // 阶段 3：手势专属 GPU 粒子特效（竖大拇指金色祝福字、双手比心纯爱心、张开手绽放光环）
    this.gestureParticles = new GestureParticlesEffect(initialTier);
    // 精修 B 第 2 项：150–300 片粉色晶体碎片与花瓣粒子（转场、炸开常驻、握拳螺旋收回化为针叶）
    this.crystalShards = new CrystalShardsEffect(initialTier);
    this.tree.attachWishSystem(this.wishSystem);
    this.tree.group.add(this.wishSystem.starsGroup);
    this.wishSystem.starsGroup.visible = false;
    this.wishSystem.loadSavedWishes();

    this.scene.add(this.starfield.points);
    this.scene.add(this.aurora.mesh);
    this.scene.add(this.snow.points);
    this.scene.add(this.groundHalo.group);
    this.scene.add(this.ornaments.baseGiftsGroup);
    this.scene.add(this.santa.group);
    this.scene.add(this.giftBox.root);
    this.scene.add(this.tree.group);
    this.scene.add(this.crystalShards.group);
    this.scene.add(this.fireworks.group);
    this.scene.add(this.wishSystem.flightGroup);
    this.scene.add(this.gestureParticles.group);

    // 入口态隐藏圣诞树、装饰、照片、山脉和地面光环，极光保持极淡夜空微韵
    this.tree.setFormProgress(0);
    this.ornaments.setReveal(0);
    this.photoGallery.setTreeReveal(0);
    this.groundHalo.setReveal(0, 0);
    this.aurora.setAuroraBrightness(CONFIG.aurora.gateBrightness);
    this.aurora.setMountainReveal(0);

    // 阶段 4：纯 Web Audio 程序合成引擎、公版背景音乐、音效、麦克风声学分析与语音口令
    this.audioEngine = new AudioEngine();
    this.soundEffects = new SoundEffects(this.audioEngine);
    this.musicPlayer = new MusicPlayer(this.audioEngine, {
      onNote: ({ energy }) => this._onMusicNote(energy)
    });

    this.micAnalyzer = new MicAnalyzer({
      onCalibrationStart: () => {
        if (this._micUserEnabled && !this.musicPlayer.isPlaying) {
          this.controlButtons.setMicState('calibrating');
        }
      },
      onCalibrationDone: () => {
        if (this._micUserEnabled && !this.musicPlayer.isPlaying) {
          this.controlButtons.setMicState('active');
          this.toast.show('声音互动已开启：拍手、吹气或哼唱试试~', 2600);
        }
      },
      onClap: (info) => this._onMicClap(info),
      onBlow: (info) => this._onMicBlow(info),
      onHum: (info) => this._onMicHum(info)
    });

    const initialSearch = new URLSearchParams(window.location.search);
    const forceNoSpeech = import.meta.env.DEV && initialSearch.get('noSpeech') === '1';
    this._speechSupported = forceNoSpeech ? false : VoiceCommands.isSupported();
    this.voiceCommands = new VoiceCommands({
      onCommand: (cmd) => this._onVoiceCommand(cmd),
      onWishPrompt: () => this.toast.show('请说出你的愿望（最多 20 字）~', 2600),
      onError: (_code, msg) => {
        if (msg) this.toast.show(msg, 3000);
      }
    });

    // 音频/声学/极光自动联动状态
    this._micUserEnabled = false;
    this._auroraAutoEnabled = Boolean(CONFIG.aurora.autoEnabledDefault);
    this._auroraBaseBrightness = CONFIG.aurora.defaultBrightness;
    this._auroraCurrent = CONFIG.aurora.defaultBrightness;
    this._lastSyncedAuroraPct = Math.round(CONFIG.aurora.defaultBrightness * 100);
    this._musicEnergy = 0;
    this._micEnergy = 0;
    this._handHeight = 0;

    // 统一亮度总控（唯一 baseLight，默认 1.0；只有熄灯能降至 0.20 且 20s 自动恢复；所有特效仅叠加临时脉冲 <=2s 归零）
    this._lightsOn = true;
    this._baseLight = CONFIG.lighting?.defaultBaseLight ?? 1.0;
    this._baseLightTarget = CONFIG.lighting?.defaultBaseLight ?? 1.0;
    this._lightsOffElapsedSec = 0;
    this._tierReveal = 1.0;
    this._tierLightAnim = null;
    this._lightsOnOvershoot = 0;
    this._musicLightPulse = 0;
    this._clapFlash = 0;
    this._clapPulseAnim = null;
    this._clapEdgeOpacity = 0;
    this._camBounceAnim = null;
    this._fireworkFlash = 0;
    this._fireworkScreenFlash = 0;
    this._fireworkTimers = new Set();
    this._blowActiveTimer = 0;
    this._blowDir = 1;
    this._blowStrength = 0;
    this._candleFlickerTimer = 0;
    this._candleStrength = 0;
    this._humActiveTimer = 0;
    this._humTargetVolume = 0;
    this._humSmoothedVolume = 0;
    this._humPitchNorm = 0.5;
    this._humMix = 0;
    this._humTintColor = new THREE.Color('#ffffff');
    this._humTargetColor = new THREE.Color('#ffffff');
    this._humLowCol = new THREE.Color('#ff74bc');
    this._humMidCol = new THREE.Color('#ffd45e');
    this._humHighCol = new THREE.Color('#38f0b0');
    this._tmpChargeWorld = new THREE.Vector3(0, 5.2, 2.0);
    this._tmpSupernovaCenter = new THREE.Vector3(0, 5.2, 0);
    this._tmpProjPt = new THREE.Vector3();
    this._lastFxParticleCount = 0;
    this.perfMetrics = new PerfMetrics();
    this._benchNoAutoImplode = false;
    this._idlePreloadTimer = null;
    this._lastPreloadToastPct = -1;
    this._chargeActive = false;
    this._cursorState = {
      active: false,
      mode: 'scene',
      baseX: 0.5,
      baseY: 0.5,
      vx: 0,
      vy: 0,
      speed: 0,
      isPointingPose: false,
      sampleNowMs: 0,
      captureMs: 0,
      latencyRecorded: true
    };
    this._cursorContScratch = {
      type: 'fingertipCursor',
      isPointingPose: true,
      tipX: 0.5,
      tipY: 0.5,
      vx: 0,
      vy: 0,
      speed: 0
    };

    // UI 组件
    this.toast = new Toast(this.rootEl);
    this.noelPanel = new NoelCodePanel(this.rootEl);
    this.noelPanel.setQualityEnabled(true);

    this.skipButton = new SkipButton(this.rootEl, () => {
      this.audioEngine.unlock();
      this.transitionDirector.skip();
    });

    this.controlButtons = new ControlButtons(this.rootEl, this.toast, {
      onExplodeToggle: () => this.toggleCosmicExplode(),
      onAlbumToggle: () => this.toggleAlbumView(),
      onGreetingReplay: () => this.playGreetingMoment(),
      onLightsToggle: () => this.toggleLights(),
      onCameraToggle: () => this.toggleCamera(),
      onMusicToggle: () => this.toggleMusic(),
      onSfxToggle: (enabled) => this.setSfxEnabled(enabled),
      onMicToggle: () => this.toggleMic(),
      onAuroraSliderChange: (brightness) => this.setAuroraBrightness(brightness, { manual: true }),
      onAuroraAutoChange: (enabled) => this.setAuroraAuto(enabled),
      onWishSubmit: (text) => this._submitWish(text),
      onVoiceWishToggle: () => this._toggleVoiceWish(),
      speechSupported: this._speechSupported,
      initialAurora: this._auroraBaseBrightness,
      initialAuroraAuto: this._auroraAutoEnabled,
      initialSfxEnabled: this.audioEngine.sfxEnabled
    });

    // 左下角常驻极光亮度调节滑杆（与「?」面板内滑杆双向同步，无操作 4 秒自动淡出）
    this.auroraSlider = new AuroraSlider(this.rootEl, {
      initialBrightness: this._auroraBaseBrightness,
      onChange: (brightness) => {
        this._markUiActive();
        this.setAuroraBrightness(brightness, { manual: true });
      }
    });

    // 右侧挂载本地字体祝福语叠层
    this.greetingOverlay = new GreetingOverlay(this.rootEl);
    this._greetingAutoTimer = null;

    // 沉浸式 4 秒无操作自动淡出 UI 到 12%（鼠标移动或手势检测立刻恢复）
    this._lastUiActivityMs = performance.now();
    this._uiIdle = false;

    this.wishBubble = new WishBubble(this.rootEl);

    // 阶段 3：摄像头手势预览窗（默认隐藏 + 小眼睛开关）、顶部状态胶囊、比耶合照浮层与懒加载手势控制器
    this.cameraPreview = new CameraPreview(this.rootEl, {
      onVisibilityChange: (visible) => {
        this.rootEl.classList.toggle('camera-preview-open', Boolean(visible));
      }
    });
    this.gestureBanner = new GestureBanner(this.rootEl);
    this.selfieModal = new SelfiePosterModal(this.rootEl, this.toast, {
      onClose: () => {
        // 规则 4：比耶合照关闭时强制 baseLight 回到 1.0 并重置帧率连续计数
        this._forceRestoreBaseLight();
        this.qualityMonitor.resetStreak();
      }
    });
    this.cameraController = new CameraGestureController({
      onStatusChange: (status, info) => this._onCameraStatusChange(status, info),
      onPreloadProgress: (pct, stage) => this._onCameraPreloadProgress(pct, stage),
      onFrameResult: (classified) => this._onCameraFrameResult(classified),
      getContextOptions: () => ({
        exploded: this._isInExplodedState(),
        lightboxOpen: this.photoLightbox.isOpen
      }),
      onError: (_code, msg) => {
        if (msg) this.toast.show(msg, 3400);
      }
    });
    this.cameraController.setQualityTier(this.qualityTier);
    this.cameraController.attachVideoElement(this.cameraPreview.getVideoElement());

    this._cameraHelpShownOnce = false;
    this._currentGestureLabel = '—';
    this._lastGestureTelemetry = null;
    this._gestureLabelTimer = null;
    this._gestureRaycaster = new THREE.Raycaster();
    this._gesturePointerNdc = new THREE.Vector2();
    this._currentLightLevel = 1.0;
    this._pointPhotoIndex = -1;
    this._pointPhotoDwellSec = 0;
    this._lightboxDwellTarget = null;
    this._lightboxDwellSec = 0;
    this._photoCloseGraceUntil = 0;
    this._explodeDwellGraceUntil = 0;
    this._lightboxOpenProtectUntil = 0;
    this._lastPointOrnamentMs = 0;
    this._debugZoomActive = false;
    this._debugWaveDir = 1;
    this._debugPointCycle = 0;

    // 阶段 3 宇宙炸开/收回状态机（'tree' | 'exploding' | 'exploded' | 'imploding'）与 20 秒无操作自动收回计时
    this._explodeMode = 'tree';
    this._explodeValue = 0;
    this._explodeAnim = null;
    this._explodeFlash = 0;
    this._lastExplodedActivityMs = 0;
    this._touchSwipePrev = null;
    this._debugDwellAnim = null;
    this._tmpSwipePlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    this._tmpSwipeHit = new THREE.Vector3();
    this._tmpSwipeVel = new THREE.Vector3();
    this._tmpCamFwd = new THREE.Vector3();
    this._tmpCamRight = new THREE.Vector3();
    this._tmpCamUp = new THREE.Vector3();

    const initialDemoMode = new URLSearchParams(window.location.search).get('demo') === '1';
    this.passwordModal = new PasswordModal(this.rootEl, {
      allowDevSkip: Boolean(initialDemoMode && !this.friendSession),
      verifyPassword: async (normalized) => {
        if (this.friendSession) {
          return this.friendSession.unlock(normalized);
        }
        // 纯 ?demo=1 演示模式不涉及任何真实照片，任意非空口令即可进入体验
        return initialDemoMode ? { demo: true } : null;
      },
      onUnlockAudio: () => this.audioEngine.unlock(),
      onSuccess: (unlockResult) => {
        this.audioEngine.unlock();
        if (unlockResult && Array.isArray(unlockResult.photos)) {
          this._friendUnlocked = true;
          if (unlockResult.greeting) {
            this.greetingOverlay.setGreeting(unlockResult.greeting);
          }
          // 在 12 秒开盒转场期间同步一次性解密所有缩略图并挂载到树上，成树即现零卡顿
          this._photosLoadedPromise = this.photoGallery.loadPhotos({
            encryptedPhotos: unlockResult.photos
          });
        }
        this._startTransition();
      },
      onWrong: () => this.giftBox.triggerShake(),
      onOpen: () => this._onPasswordOpen(),
      onClose: (fromSuccess) => this._onPasswordClose(fromSuccess)
    });

    this.photoLightbox = new PhotoLightbox(this.rootEl, {
      onCloseStart: (idx) => this._onLightboxCloseStart(idx),
      onCloseComplete: () => this._onLightboxCloseComplete(),
      onIndexChange: (idx) => this._onLightboxIndexChange(idx)
    });

    this.cameraTweens = new TweenManager();
    this._cameraFlying = false;
    this._savedCameraPose = null;
    this._albumMode = false;
    this._photoHintShownOnce = false;
    this._photoHintTimer = null;
    this._photoHintHideTimer = null;

    // 交互控制
    this.orbitController = new OrbitController(this.camera, this.canvas);
    this.giftRaycaster = new GiftRaycaster(
      this.canvas,
      this.camera,
      () => this.giftBox.getHitTargets(),
      () => {
        if (this.state === APP_STATES.GATE) {
          // 首次点击礼盒时按规范初始化/解锁 AudioContext，并配置 iOS audioSession='playback'
          this.audioEngine.unlock();
          this.passwordModal.open();
        }
      }
    );
    this.giftRaycaster.setEnabled(true);

    this.sceneInteractor = new SceneInteractor(this.canvas, this.camera, {
      pickPhotoAtPoint: (cx, cy) => this.photoGallery.pickCardAtScreenPoint(cx, cy, this.camera, 14),
      getPhotoTargets: () => this.photoGallery.getCardHitTargets(),
      getWishTargets: () => this.wishSystem.getHitTargets(),
      getBellTargets: () => this.ornaments.getBellHitTargets(),
      onPhotoClick: (index) => {
        this._restoreLightsIfOff();
        this._handlePhotoClick(index);
      },
      onWishClick: (wishId) => {
        this._restoreLightsIfOff();
        this._handleWishClick(wishId);
      },
      onBellClick: (index) => {
        this.audioEngine.unlock();
        this._restoreLightsIfOff();
        this.ornaments.ringBell(index);
      },
      onCanvasTap: () => {
        // 规则 3：熄灯状态下点击树或画布任意处立即恢复灯光
        this._restoreLightsIfOff('圣诞树已点亮 ✨');
      }
    });
    this.sceneInteractor.setEnabled(false);

    // WebGL 上下文丢失保护、自动恢复与动态分辨率像素比同步
    this._contextLost = false;
    this.postProcess.attachContextHandlers({
      onDprChange: (dpr) => this._syncDynamicPixelRatio(dpr),
      onContextLost: () => {
        this._contextLost = true;
        if (this._rafId) {
          cancelAnimationFrame(this._rafId);
          this._rafId = 0;
        }
        this.toast.show('画面正在恢复，请稍候…', 3200);
      },
      onContextRestored: () => {
        this._contextLost = false;
        this._lastFrameMs = performance.now();
        this.qualityMonitor.resetStreak();
        this.toast.show('画面已恢复 ✨', 2000);
        if (!this._paused && !this._disposed && !this._rafId) {
          this._rafId = requestAnimationFrame(this._loop);
        }
      }
    });
    if (onProgress) onProgress(86);

    this.transitionDirector = new TransitionDirector({
      camera: this.camera,
      orbitController: this.orbitController,
      giftBox: this.giftBox,
      santa: this.santa,
      tree: this.tree,
      ornaments: this.ornaments,
      photoGallery: this.photoGallery,
      groundHalo: this.groundHalo,
      aurora: this.aurora,
      crystalShards: this.crystalShards,
      veilEl: this.veilEl,
      skipVeilEl: this.skipVeilEl,
      skipButton: this.skipButton,
      noelPanel: this.noelPanel,
      onMainReady: () => this._enterMainScene()
    });

    // 双向滞回帧率监测（连续 3s <35fps 降档，连续 5s >=55fps 升档，绝不只降不升）
    this.qualityMonitor = new QualityMonitor(initialTier, (nextTier, direction) => {
      this.applyQuality(nextTier, false);
      if (this.isDebug) {
        const verb = direction === 'upgrade' ? '帧率回升，已自动升档至' : '帧率偏低，已自动降档至';
        this.toast.show(`${verb}${CONFIG.quality.tiers[nextTier].label}画质`);
      }
    });

    const searchParams = new URLSearchParams(window.location.search);
    if (searchParams.has('quality')) {
      this.qualityMonitor.setTier(initialTier, true);
    }
    const hideHud = import.meta.env.DEV && searchParams.get('hud') === '0';
    // ?demo=1 演示模式用程序占位图；真实朋友模式在密码解锁并解密 manifest.enc 之前严禁加载任何照片
    const demoMode = searchParams.get('demo') === '1';
    const forceEmptyPhotos = import.meta.env.DEV && searchParams.get('emptyPhotos') === '1';
    this._photosLoadedPromise = this.friendSession
      ? this.photoGallery.loadPhotos({ waitForUnlock: true })
      : this.photoGallery.loadPhotos({
          demoMode: demoMode || true,
          forceEmpty: forceEmptyPhotos
        });

    this.debugOverlay = this.isDebug && !hideHud
      ? new DebugOverlay(this.rootEl, {
          onSelectTier: (tier) => {
            this.applyQuality(tier, true);
          },
          onRunGestureRegression: import.meta.env.DEV ? () => this._runGestureRegression() : null
        })
      : null;

    if (this.isDebug && import.meta.env.DEV) {
      window.__xmasDebug = {
        getState: () => ({
          state: this.state,
          tier: this.qualityTier,
          photosCount: this.photoGallery.getPhotos().length,
          demoMode: this.photoGallery.isDemoMode,
          placeholderMode: this.photoGallery.isPlaceholderMode,
          albumMode: this._albumMode,
          lightboxOpen: this.photoLightbox.isOpen,
          zoomRatio: this._computeZoomRatio(),
          minDistance: this.orbitController.controls.minDistance,
          maxDistance: this.orbitController.controls.maxDistance,
          musicPlaying: this.musicPlayer.isPlaying,
          musicEnabled: this.audioEngine.musicEnabled,
          sfxEnabled: this.audioEngine.sfxEnabled,
          sfxCanPlay: this.soundEffects._canPlay(),
          soundEnabled: this.audioEngine.soundEnabled,
          audioState: this.audioEngine.ctx ? this.audioEngine.ctx.state : 'uncreated',
          helpOpen: this.controlButtons.helpOpen,
          skipBtnInDom: Boolean(document.querySelector('.skip-btn')),
          micUserEnabled: this._micUserEnabled,
          micState: this.controlButtons.states.mic,
          speechSupported: this._speechSupported,
          auroraAuto: this._auroraAutoEnabled,
          auroraBrightness: Number(this._auroraCurrent.toFixed(3)),
          wishCount: this.wishSystem.getWishCount(),
          wishBubbleOpen: this.wishBubble.visible,
          cameraState: this.controlButtons.states.camera,
          currentGesture: this._currentGestureLabel,
          selfieOpen: this.selfieModal.isOpen,
          selfieBusy: this.selfieModal.isBusy,
          explodeMode: this._explodeMode,
          explodeValue: Number(this._explodeValue.toFixed(3))
        }),
        setQuality: (tier) => this.applyQuality(tier, true),
        setAurora: (v) => this.setAuroraBrightness(v, { manual: true }),
        setAuroraAuto: (on) => this.setAuroraAuto(on),
        setHandHeight: (h) => this.setHandHeight(h),
        toggleMusic: () => this.toggleMusic(),
        setSfxEnabled: (on) => this.setSfxEnabled(on),
        toggleMic: () => this.toggleMic(),
        toggleCameraPreview: () => this.cameraPreview.togglePreview(),
        simulateCameraActive: (active = true) => {
          this.controlButtons.setCameraState(active ? 'active' : 'off');
          this.cameraPreview.setCameraActive(Boolean(active));
          this.rootEl.classList.toggle('camera-active', Boolean(active));
          if (active && this.controlButtons.helpOpen) {
            this.controlButtons.scheduleHelpAutoHide(3000);
          }
          if (!active) {
            this.rootEl.classList.remove('camera-preview-open');
          }
        },
        simulateHandInFrame: () => {
          this._onCameraFrameResult({
            handCount: 1,
            handHeight01: 0.5,
            smoothedHands: [],
            continuous: null,
            triggeredEvent: null,
            charge: null,
            telemetry: null
          });
        },
        getExplodedCardsBounds: () => {
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const helpRect = this.controlButtons.getHelpBlockedRect();
          const list = [];
          for (let i = 0; i < this.photoGallery.cards.length; i += 1) {
            const r = this.photoGallery.getCardScreenRect(i, this.camera);
            if (!r) continue;
            list.push({
              idx: i,
              left: Number(r.left.toFixed(1)),
              top: Number(r.top.toFixed(1)),
              right: Number((r.left + r.width).toFixed(1)),
              bottom: Number((r.top + r.height).toFixed(1)),
              rightMargin: Number((vw - (r.left + r.width)).toFixed(1)),
              bottomMargin: Number((vh - (r.top + r.height)).toFixed(1)),
              width: Number(r.width.toFixed(1)),
              height: Number(r.height.toFixed(1))
            });
          }
          return {
            vw,
            vh,
            helpRect: helpRect
              ? {
                  left: Number(helpRect.left.toFixed(1)),
                  top: Number(helpRect.top.toFixed(1)),
                  right: Number(helpRect.right.toFixed(1)),
                  bottom: Number(helpRect.bottom.toFixed(1))
                }
              : null,
            cards: list
          };
        },
        previewImplodeAt: (ex = 0.52) => {
          const v = Math.max(0, Math.min(1, Number(ex)));
          this._explodeAnim = null;
          this._explodeMode = 'imploding';
          this._explodeValue = v;
          this.tree.setExplodeState(v, 0.8, -1);
          if (this.crystalShards) this.crystalShards.setExplodeState(v, 0.8, -1);
          this.photoGallery.setExplodeFactor(v, -1);
          this.ornaments.setReveal(Math.max(0, 1 - v * 1.35));
          const showBase = v <= 0.65;
          this.ornaments.treeDecorGroup.visible = showBase;
          this.groundHalo.group.visible = showBase;
        },
        simulateMicArmed: (armed = true) => {
          this._micUserEnabled = Boolean(armed);
          if (armed) {
            if (this.musicPlayer.isPlaying) {
              this.controlButtons.setMicState('paused');
              this.toast.show('播放音乐时，声音互动暂停');
            } else {
              this.controlButtons.setMicState('active');
            }
          } else {
            this.controlButtons.setMicState('off');
          }
        },
        triggerClap: (loudness = 0.85, isDoubleClap = false) =>
          this._onMicClap({ loudness01: loudness, isDoubleClap }),
        triggerBlow: (strength = 0.85) => this._onMicBlow({ strength01: strength }),
        triggerHum: (freqHz = 520, volume01 = 0.8) => {
          const pitchNorm01 = Math.max(0, Math.min(1, (Math.log2(freqHz) - Math.log2(100)) / (Math.log2(880) - Math.log2(100))));
          this._onMicHum({ freqHz, volume01, pitchNorm01 });
        },
        triggerVoiceCommand: (phrase) => this.voiceCommands.handleTranscript(phrase, true),
        triggerFireworks: () => this._launchFireworks(),
        submitWish: (text = '平安喜乐') => this._submitWish(text),
        clickWishStar: (idx = 0) => {
          const w = this.wishSystem.wishes[idx];
          if (w) this._handleWishClick(w.id);
        },
        openHelp: (open = true) => this.controlButtons.toggleHelp(open),
        runGestureRegression: () => this._runGestureRegression(),
        getMusicScoreInfo: () => this.musicPlayer.getScoreSummary(),
        seekTransition: (sec) => {
          this.state = APP_STATES.TRANSITION;
          this.entryHint.classList.add('is-hidden');
          this.giftRaycaster.setEnabled(false);
          this.passwordModal.close();
          this.aurora.setAuroraBrightness(CONFIG.aurora.defaultBrightness);
          this.transitionDirector.seek(sec);
        },
        zoomToCards: (ratio = 0.56) => {
          const aspect = window.innerWidth / Math.max(1, window.innerHeight);
          const pose = this.orbitController.getResponsiveMainPose(aspect);
          const dir = pose.position.clone().sub(pose.target);
          this.camera.position.copy(pose.target).addScaledVector(dir, ratio);
          this.orbitController.controls.target.copy(pose.target);
          this.orbitController.controls.update();
        },
        openPhoto: (idx = 0) => this._handlePhotoClick(idx),
        closePhoto: () => this.photoLightbox.close(),
        setOrbitAngle: (deg = 0) => {
          const rad = (Number(deg) * Math.PI) / 180;
          const target = this.orbitController.controls.target;
          const offset = this.camera.position.clone().sub(target);
          const horiz = Math.hypot(offset.x, offset.z);
          this.camera.position.set(target.x + Math.sin(rad) * horiz, target.y + offset.y, target.z + Math.cos(rad) * horiz);
          this.camera.lookAt(target);
          this.orbitController.controls.update();
          // 同步更新卡片朝向与淡出，确保截单帧即稳定
          const zoomRatio = this._computeZoomRatio();
          for (let k = 0; k < 20; k += 1) {
            this.photoGallery.update(this._elapsed, 0.05, zoomRatio, this.camera);
          }
        },
        clickBell: (idx = 0) => this.ornaments.ringBell(idx),
        addOrnament: (x = 0, y = 4.6, z = 2.6) => this.tree.addOrnament(new THREE.Vector3(x, y, z)),
        addWishStar: (text = '平安喜乐') => this._submitWish(text),
        getCardScreenPoint: (idx = 0) => {
          const card = this.photoGallery.cards[idx];
          if (!card || !card.hangerGroup.visible) return null;
          this.tree.group.updateWorldMatrix(true, true);
          const p = new THREE.Vector3();
          card.frameMesh.getWorldPosition(p);
          p.project(this.camera);
          return {
            x: (p.x * 0.5 + 0.5) * window.innerWidth,
            y: (-p.y * 0.5 + 0.5) * window.innerHeight,
            inFront: p.z < 1
          };
        }
      };

      const seekParam = searchParams.get('t');
      if (seekParam !== null) {
        const sec = Number(seekParam);
        if (Number.isFinite(sec)) {
          window.__xmasDebug.seekTransition(sec);
        }
      }
      const auroraParam = searchParams.get('aurora');
      if (auroraParam !== null) {
        const av = Number(auroraParam);
        if (Number.isFinite(av)) {
          this.setAuroraBrightness(av);
        }
      }
      if (searchParams.get('zoom') === '1') {
        window.__xmasDebug.zoomToCards(CONFIG.photos.albumZoomRatio ?? 0.50);
      }
      const orbitParam = searchParams.get('orbit');
      if (orbitParam !== null) {
        const deg = Number(orbitParam);
        if (Number.isFinite(deg)) {
          this._photosLoadedPromise.then(() => {
            if (!this._disposed) {
              window.__xmasDebug.setOrbitAngle(deg);
            }
          });
        }
      }
      if (searchParams.get('openPassword') === '1' && this.state === APP_STATES.GATE) {
        this.passwordModal.open();
      }
      if (searchParams.get('showHint') === '1' && this.state === APP_STATES.MAIN) {
        if (this._hintTimer) {
          clearTimeout(this._hintTimer);
          this._hintTimer = null;
        }
        this.photoZoomHint.classList.add('is-visible');
      }
      if (searchParams.get('fireworks') === '1' && this.state === APP_STATES.MAIN) {
        setTimeout(() => {
          if (!this._disposed) {
            this._onVoiceCommand({ type: 'fireworks' });
            this._onMicClap({ loudness01: 0.9, isDoubleClap: false });
          }
        }, 250);
      }
      const fxParam = searchParams.get('fx');
      if (fxParam && this.state === APP_STATES.MAIN) {
        setTimeout(() => {
          if (this._disposed) return;
          if (fxParam === 'snow') {
            this._onVoiceCommand({ type: 'snow' });
          } else if (fxParam === 'fireworks') {
            this._onVoiceCommand({ type: 'fireworks' });
          } else if (fxParam === 'clap') {
            this._onMicClap({ loudness01: 0.95, isDoubleClap: false });
          } else if (fxParam === 'blow') {
            this._onMicBlow({ strength01: 0.95 });
          } else if (fxParam === 'humLow') {
            this._onMicHum({ volume01: 0.92, pitchNorm01: 0.08 });
            this._humActiveTimer = 2.8;
          } else if (fxParam === 'humHigh') {
            this._onMicHum({ volume01: 0.92, pitchNorm01: 0.94 });
            this._humActiveTimer = 2.8;
          } else if (fxParam === 'lightsOff') {
            this._onVoiceCommand({ type: 'lightsOff' });
          } else if (fxParam === 'lightsOn') {
            this._lightsOn = false;
            this._tierReveal = 0.0;
            this.tree.setTierLightState(0.0, -1, 0);
            setTimeout(() => {
              if (!this._disposed) this._onVoiceCommand({ type: 'lightsOn' });
            }, 120);
          } else if (fxParam === 'spin3') {
            // 模拟旋转三圈 + 静置 180 秒后检验粒子尺寸与色彩锁定
            for (let step = 0; step < 36; step += 1) {
              window.__xmasDebug.setOrbitAngle(step * 30);
            }
            this._elapsed += 180.0;
            window.__xmasDebug.setOrbitAngle(0);
          } else if (fxParam === 'recSpin3') {
            // 仅开发模式验收录屏：初态 1.2s -> 相机平滑旋转 3 圈 (6.0s) -> 静置推进 180s 后稳态 2.0s -> 导出 WebM 录屏
            const mime =
              typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
                ? 'video/webm;codecs=vp9'
                : 'video/webm';
            const chunks = [];
            let recorder = null;
            try {
              const stream = this.canvas.captureStream(30);
              recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6000000 });
              recorder.ondataavailable = (ev) => {
                if (ev.data && ev.data.size > 0) chunks.push(ev.data);
              };
              recorder.onstop = () => {
                const blob = new Blob(chunks, { type: mime });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'polish_b_item1_spin3.webm';
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 5000);
                const flag = document.createElement('div');
                flag.id = 'rec-spin3-done';
                flag.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;';
                flag.textContent = `DONE:${blob.size}`;
                document.body.appendChild(flag);
              };
              recorder.start(250);
            } catch {
              // 忽略不支持 MediaRecorder 的环境
            }
            const t0 = performance.now();
            let jumped = false;
            const drive = () => {
              if (this._disposed) return;
              const sec = (performance.now() - t0) / 1000;
              if (sec < 1.2) {
                window.__xmasDebug.setOrbitAngle(0);
              } else if (sec < 7.2) {
                const u = (sec - 1.2) / 6.0;
                window.__xmasDebug.setOrbitAngle(u * 1080);
              } else {
                if (!jumped) {
                  jumped = true;
                  this._elapsed += 180.0;
                }
                window.__xmasDebug.setOrbitAngle(0);
              }
              if (sec < 9.2) {
                requestAnimationFrame(drive);
              } else if (recorder && recorder.state !== 'inactive') {
                recorder.stop();
              } else {
                const flag = document.createElement('div');
                flag.id = 'rec-spin3-done';
                flag.textContent = 'DONE:0';
                document.body.appendChild(flag);
              }
            };
            requestAnimationFrame(drive);
          } else if (fxParam === 'camui') {
            // 仅开发模式演示：模拟摄像头开启态（默认隐藏预览窗 + 显示小眼睛与手掌识别灯）
            this.controlButtons.setCameraState('active');
            this.cameraPreview.setCameraActive(true);
            this.cameraPreview.setHandDetected(true);
            this.rootEl.classList.add('camera-active');
          } else if (fxParam === 'camguide') {
            this.gestureBanner.showOnboarding({ force: true });
          } else if (fxParam === 'humMid') {
            this._onMicHum({ volume01: 0.90, pitchNorm01: 0.50 });
            this._humActiveTimer = 2.8;
          } else if (fxParam === 'explode') {
            this._triggerCosmicExplode();
          } else if (fxParam === 'explode5') {
            // 连续反复 5 次完整炸开 -> 收回后停在第 5 次炸开态，验证粒子数量与亮度零递减、不消失
            const runCycle = (n) => {
              if (this._disposed) return;
              this._triggerCosmicExplode();
              if (n < 5) {
                setTimeout(() => {
                  if (!this._disposed) this._triggerCosmicImplode();
                }, 1050);
                setTimeout(() => {
                  runCycle(n + 1);
                }, 2150);
              }
            };
            runCycle(1);
          } else if (fxParam === 'explode3') {
            // 连续反复 3 次完整炸开 -> 收回 + 3 圈旋转 + 180 秒静置稳态压力测试
            this._triggerCosmicExplode();
            setTimeout(() => { if (!this._disposed) this._triggerCosmicImplode(); }, 1050);
            setTimeout(() => { if (!this._disposed) this._triggerCosmicExplode(); }, 2150);
            setTimeout(() => { if (!this._disposed) this._triggerCosmicImplode(); }, 3200);
            setTimeout(() => { if (!this._disposed) this._triggerCosmicExplode(); }, 4300);
            setTimeout(() => { if (!this._disposed) this._triggerCosmicImplode(); }, 5350);
            setTimeout(() => {
              if (!this._disposed) {
                for (let step = 0; step < 36; step += 1) {
                  window.__xmasDebug.setOrbitAngle(step * 30);
                }
                this._elapsed += 180.0;
                window.__xmasDebug.setOrbitAngle(0);
              }
            }, 6450);
          }
        }, 240);
      }
      const clickWishParam = searchParams.get('clickWish');
      if (clickWishParam !== null && this.state === APP_STATES.MAIN) {
        const wIdx = Number(clickWishParam);
        if (Number.isInteger(wIdx) && wIdx >= 0) {
          setTimeout(() => {
            if (!this._disposed && this.wishSystem.wishes[wIdx]) {
              this._handleWishClick(this.wishSystem.wishes[wIdx].id);
            }
          }, 420);
        }
      }
      if (searchParams.get('runSeq') === '1' && this.state === APP_STATES.MAIN) {
        const withRec = searchParams.get('rec') === '1';
        setTimeout(() => {
          if (!this._disposed) this._runDebugActionSequence({ withRecording: withRec });
        }, 1200);
      }
      if (searchParams.get('benchGest') === '1' && this.state === APP_STATES.MAIN) {
        const durSec = Math.max(3, Math.min(35, Number(searchParams.get('benchSec')) || 30));
        setTimeout(() => {
          if (!this._disposed) this._runGesturePerfBenchmark(durSec);
        }, 1500);
      }
      if (searchParams.get('regGest') === '1' && this.state === APP_STATES.MAIN) {
        setTimeout(() => {
          if (!this._disposed) this._runGestureRegression();
        }, 1400);
      }
      const photoParam = searchParams.get('photo');
      if (photoParam !== null) {
        const idx = Number(photoParam);
        if (Number.isInteger(idx) && idx >= 0) {
          this._photosLoadedPromise.then(() => {
            if (!this._disposed) {
              this._savedCameraPose = {
                position: this.camera.position.clone(),
                target: this.orbitController.controls.target.clone(),
                zoomRatio: this._computeZoomRatio()
              };
              this.orbitController.setEnabled(false);
              this.sceneInteractor.setEnabled(false);
              this.photoGallery.setHiddenCardIndex(idx);
              this.tree.setBackgroundDimmed(true);
              this.photoLightbox.open(this.photoGallery.getPhotos(), idx, { durationMs: 0 });
            }
          });
        }
      }
    }

    this._elapsed = 0;
    this._lastFrameMs = 0;
    this._rafId = 0;
    this._paused = false;
    this._hintTimer = null;

    this._bindEvents();
    this._loop = this._loop.bind(this);
    this._rafId = requestAnimationFrame(this._loop);
  }

  applyQuality(tier, lockAuto = false) {
    if (!CONFIG.quality.tiers[tier]) return;
    this.qualityTier = tier;
    this.qualityMonitor.setTier(tier, lockAuto);
    this.postProcess.setQuality(tier);
    this.starfield.setQuality(tier);
    this.snow.setQuality(tier);
    this.aurora.setQuality(tier);
    this.groundHalo.setQuality(tier);
    this.santa.setQuality(tier);
    this.tree.setQuality(tier);
    this.ornaments.setQuality(tier);
    this.photoGallery.setQuality(tier);
    this.fireworks.setQuality(tier);
    this.wishSystem.setQuality(tier);
    this.gestureParticles.setQuality(tier);
    if (this.crystalShards) this.crystalShards.setQuality(tier);
    if (this.cameraController) {
      this.cameraController.setQualityTier(tier);
    }
    this._syncDynamicPixelRatio(this.postProcess._dpr);
  }

  _syncDynamicPixelRatio(dpr) {
    const v = Math.max(0.75, Math.min(CONFIG.quality.dprMax ?? 1.5, Number(dpr) || 1));
    if (this.tree) this.tree.setPixelRatio(v);
    if (this.gestureParticles) this.gestureParticles.setPixelRatio(v);
    if (this.snow?.uniforms?.uPixelRatio) this.snow.uniforms.uPixelRatio.value = v;
    if (this.groundHalo?.dustUniforms?.uPixelRatio) this.groundHalo.dustUniforms.uPixelRatio.value = v;
    if (this.starfield?.uniforms?.uPixelRatio) this.starfield.uniforms.uPixelRatio.value = v;
  }

  /**
   * 对外保留的极光亮度接口（0–1，默认 0.35；为 0 时完全关闭极光射线并停止渲染，山脉剪影常驻）
   * - 手动拖动任一滑杆（左下角或 ? 面板内）时自动关闭「自动」模式，并双向同步滑杆刻度
   */
  setAuroraBrightness(value, { manual = true } = {}) {
    const clamped = Math.max(0, Math.min(1, Number(value) || 0));
    if (manual) {
      this._auroraAutoEnabled = false;
      if (this.controlButtons) {
        this.controlButtons.setAuroraAutoUI(false);
      }
    }
    this._auroraBaseBrightness = clamped;
    this._auroraCurrent = clamped;
    this._lastSyncedAuroraPct = Math.round(clamped * 100);
    this.aurora._userLocked = true;
    this.aurora.setAuroraBrightness(clamped);
    if (this.controlButtons) {
      this.controlButtons.setAuroraBrightnessUI(clamped);
    }
    if (this.auroraSlider) {
      this.auroraSlider.setValue(clamped);
    }
  }

  /**
   * 切换极光自动亮度模式（基础值 + 音乐响度 + 麦克风音量 + 阶段 3 手部高度平滑联动）
   */
  setAuroraAuto(enabled) {
    this._auroraAutoEnabled = Boolean(enabled);
    if (this._auroraAutoEnabled && this._auroraBaseBrightness < 0.05) {
      this._auroraBaseBrightness = CONFIG.aurora.defaultBrightness;
    }
    if (this.controlButtons) {
      this.controlButtons.setAuroraAutoUI(this._auroraAutoEnabled);
    }
  }

  /**
   * 供阶段 3 摄像头手势上报手部归一化高度 (0..1)，接入极光自动亮度联动
   */
  setHandHeight(height01) {
    this._handHeight = Math.max(0, Math.min(1, Number(height01) || 0));
  }

  /**
   * 独立控制手势与特效音效（默认开启，与背景音乐完全解绑）
   */
  setSfxEnabled(enabled) {
    const next = Boolean(enabled);
    if (next && AudioEngine.isSupported()) {
      this.audioEngine.unlock();
    }
    this.audioEngine.setSfxEnabled(next);
    if (this.controlButtons) {
      this.controlButtons.setSfxEnabledUI(next);
    }
    this.toast.show(next ? '交互音效已开启' : '交互音效已关闭', 1800);
  }

  /**
   * 背景音乐开关（仅控制背景音乐，绝不影响手势与特效音效）
   * 与麦克风互动严格互斥：播放音乐时自动暂停声音互动，关闭音乐后自动恢复
   */
  toggleMusic() {
    if (!AudioEngine.isSupported()) {
      this.toast.show('当前浏览器不支持 Web Audio 播放');
      return;
    }

    if (this.musicPlayer.isPlaying) {
      this.musicPlayer.stop();
      this.audioEngine.setMusicEnabled(false, CONFIG.audio.fadeDurationSec);
      this.controlButtons.setMusicActive(false);

      if (this._micUserEnabled) {
        if (this.micAnalyzer.active) this.micAnalyzer.resume();
        if (this.voiceCommands.active) this.voiceCommands.resume();
        this.controlButtons.setMicState(this.micAnalyzer.calibrating ? 'calibrating' : 'active');
        this.toast.show('已关闭背景音乐，声音互动已恢复');
      } else {
        this.toast.show('背景音乐已关闭（交互音效保持开启）');
      }
      return;
    }

    this.audioEngine.unlock();
    this.audioEngine.setMusicEnabled(true, CONFIG.audio.fadeDurationSec);
    this.musicPlayer.start();
    this.controlButtons.setMusicActive(true);

    if (this._micUserEnabled) {
      if (this.micAnalyzer.active) this.micAnalyzer.pause();
      if (this.voiceCommands.active) this.voiceCommands.pause();
      this.controlButtons.setMicState('paused');
      this.toast.show('播放音乐时，声音互动暂停', 2800);
    } else {
      this.toast.show('正在播放圣诞音乐盒 ♪');
    }
  }

  /**
   * 阶段 3 摄像头手势开关：仅点击才请求权限与动态加载 MediaPipe，关闭立即停轨熄灯并归零手部高度
   * 开启后默认隐藏左下角预览窗（仅显示小眼睛开关），手势识别在后台正常运行
   */
  async toggleCamera() {
    if (this.cameraController.active || this.cameraController.loading) {
      this.cameraController.stop();
      this.cameraPreview.setCameraActive(false);
      this.gestureBanner.hidePointer();
      this._clearGestureCharge();
      this._cursorState.active = false;
      this.rootEl.classList.remove('camera-active', 'camera-preview-open');
      this.setHandHeight(0);
      this.orbitController.clearGestureMotion();
      this._setCurrentGestureLabel('—');
      this.toast.show('摄像头手势已关闭');
      return;
    }

    this.audioEngine.unlock();
    if (this.cameraController.isPreloaded()) {
      this.toast.show('正在开启摄像头…', 1400);
    } else {
      const info = this.cameraController.getPreloadInfo();
      const pctStr = info.pct > 0 ? ` ${info.pct}%` : '';
      this.toast.show(`正在加载手势引擎${pctStr}…`, 2200);
    }
    const ok = await this.cameraController.start();
    if (!ok) {
      this.cameraPreview.setCameraActive(false);
      this.rootEl.classList.remove('camera-active', 'camera-preview-open');
      this.setHandHeight(0);
      return;
    }

    // 预览窗默认隐藏（不暴露摄像头画面），仅显示左下角小眼睛按钮与手掌识别指示灯
    this.cameraPreview.setCameraActive(true);
    this.rootEl.classList.add('camera-active');
    this.toast.show('摄像头手势已开启（预览默认隐藏，点左下角小眼睛可查看骨架）', 2400);

    // 打开摄像头时不再自动展开右侧帮助面板；若面板原本已展开，3 秒后自动收起（手进入画面时更会立即收起）
    if (this.controlButtons.helpOpen) {
      this.controlButtons.scheduleHelpAutoHide(3000);
    }
    if (!this._cameraHelpShownOnce) {
      this._cameraHelpShownOnce = true;
      this.gestureBanner.showOnboarding();
    }
  }

  _onCameraPreloadProgress(pct, stage) {
    if (!this.cameraController.loading) return;
    const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
    this.cameraPreview.setStatusText(p >= 100 ? '手势识别中' : `加载中 ${p}%`);
    if (p < 100 && p - this._lastPreloadToastPct >= 25) {
      this._lastPreloadToastPct = p;
      this.toast.show(`${stage || '手势引擎加载中'} (${p}%)`, 1500);
    }
  }

  _onCameraStatusChange(status) {
    this.controlButtons.setCameraState(status);
    if (status === 'loading') {
      this._lastPreloadToastPct = -1;
      this.cameraPreview.setStreamLive(true);
      this.cameraPreview.setStatusText(this.cameraController.isPreloaded() ? '开启摄像头…' : '加载模型中…');
    } else if (status === 'active') {
      this.cameraPreview.setStatusText('手势识别中');
    } else {
      this.cameraPreview.setCameraActive(false);
      this.gestureBanner.hidePointer();
      this._clearGestureCharge();
      this._cursorState.active = false;
      this.rootEl.classList.remove('camera-active', 'camera-preview-open');
      this.setHandHeight(0);
    }
  }

  _clearGestureCharge() {
    if (!this._chargeActive) return;
    this._chargeActive = false;
    this.gestureBanner.hideChargeRing();
    this.tree.setGestureCharge(0);
  }

  _setCurrentGestureLabel(label, autoResetMs = 2200) {
    this._currentGestureLabel = label || '—';
    if (this._gestureLabelTimer) {
      clearTimeout(this._gestureLabelTimer);
      this._gestureLabelTimer = null;
    }
    if (label && label !== '—' && autoResetMs > 0) {
      this._gestureLabelTimer = setTimeout(() => {
        this._currentGestureLabel = '—';
        this._gestureLabelTimer = null;
      }, autoResetMs);
    }
  }

  _onCameraFrameResult(classified) {
    if (!classified) return;
    const nowMs = performance.now();
    if (classified._meta) {
      this.perfMetrics.recordRecognition(classified._meta.inferMs, classified._meta.doneMs);
    }
    if (classified.telemetry) {
      this._lastGestureTelemetry = classified.telemetry;
    }
    // 摄像头预览隐藏时严禁绘制任何骨架或预览画面
    if (this.cameraPreview.previewVisible) {
      this.cameraPreview.drawLandmarks(classified.smoothedHands);
    }
    // 实时同步小手掌检测指示灯：手进入范围变亮、丢失变暗
    const hasHand = (classified.handCount || 0) > 0;
    this.cameraPreview.setHandDetected(hasHand);
    if (hasHand) {
      this._markUiActive();
      // 手进入画面后立即收起右侧帮助面板，绝不遮挡画面与卡片
      if (this.controlButtons.helpOpen) {
        this.controlButtons.toggleHelp(false);
      }
      if (this._isInExplodedState()) {
        this._lastExplodedActivityMs = nowMs;
      }
    }
    // 将平滑手部高度 (0..1) 接入自动极光亮度
    this.setHandHeight(classified.handHeight01);

    if (this.state !== APP_STATES.MAIN || this.selfieModal.isOpen) {
      this._clearPointDwell();
      this._clearLightboxDwell();
      this._clearGestureCharge();
      this._cursorState.active = false;
      this.gestureBanner.hidePointer();
      return;
    }

    // 大图浮层打开时：仅认「明确握拳关闭」与「食指指向箭头/关闭」，遵守 1 秒保护期
    if (this.photoLightbox.isOpen) {
      this._clearPointDwell();
      const inOpenProtect = nowMs < this._lightboxOpenProtectUntil;
      if (inOpenProtect) {
        this.cameraController.classifier.resetLightboxCloseCandidate();
        this._clearGestureCharge();
      } else if (classified.charge && classified.charge.type === 'lightboxClose') {
        const ch = classified.charge;
        this.gestureBanner.updateChargeRing(
          ch.palmX * window.innerWidth,
          ch.palmY * window.innerHeight,
          ch.progress,
          ch.type
        );
        this._chargeActive = true;
        if (ch.started && classified._meta?.captureMs) {
          this.perfMetrics.recordGestureFirstFeedback(nowMs - classified._meta.captureMs);
        }
      } else {
        this._clearGestureCharge();
      }

      if (!inOpenProtect && classified.triggeredEvent && classified.triggeredEvent.type === 'lightboxClose') {
        this._clearLightboxDwell();
        this._clearGestureCharge();
        this._cursorState.active = false;
        this.gestureBanner.hidePointer();
        this.photoLightbox.close();
        this.gestureBanner.show('✊ 握拳', CONFIG.gestures?.bannerDurationMs ?? 800);
        this._setCurrentGestureLabel('握拳', 1000);
        return;
      }
      if (classified.continuous && classified.continuous.type === 'lightboxCursor') {
        const c = classified.continuous;
        const cs = this._cursorState;
        cs.active = true;
        cs.mode = 'lightbox';
        cs.baseX = c.tipX;
        cs.baseY = c.tipY;
        cs.vx = c.vx || 0;
        cs.vy = c.vy || 0;
        cs.speed = c.speed || 0;
        cs.isPointingPose = true;
        cs.sampleNowMs = nowMs;
        cs.captureMs = classified._meta?.captureMs || nowMs;
        cs.latencyRecorded = false;
      } else {
        this._cursorState.active = false;
        this._clearLightboxDwell();
        this.gestureBanner.hidePointer();
      }
      return;
    }

    this._clearLightboxDwell();

    // 一次性手势充能预反馈（手势成立首帧 <100ms 立即显现手心聚拢光环 + 状态条提示 + 树体星尘轻微涌动，预览隐藏时也有明确反馈）
    if (classified.charge) {
      const ch = classified.charge;
      const sx = ch.palmX * window.innerWidth;
      const sy = ch.palmY * window.innerHeight;
      this.gestureBanner.updateChargeRing(sx, sy, ch.progress, ch.type);
      this._projectNormalizedPointToTree(ch.palmX, ch.palmY, this._tmpChargeWorld);
      this.tree.setGestureCharge(ch.progress, this._tmpChargeWorld);
      this._chargeActive = true;
      if (ch.started) {
        const chargeHintMap = {
          openPalm: '✋ 张开手…',
          implode: '✊ 握拳凝聚…',
          heart: '🫶 双手比心…',
          prayer: '🙏 双手合十…',
          victory: '✌️ 比耶…',
          thumbUp: '👍 竖大拇指…',
          lightboxClose: '✊ 握拳关闭…'
        };
        const hintLabel = chargeHintMap[ch.type];
        if (hintLabel) {
          this.gestureBanner.show(hintLabel, 650, { throttleSameMs: 420 });
        }
        if (classified._meta?.captureMs) {
          this.perfMetrics.recordGestureFirstFeedback(performance.now() - classified._meta.captureMs);
        }
      }
    } else if (this._chargeActive) {
      this._clearGestureCharge();
    }

    if (classified.triggeredEvent) {
      this._clearGestureCharge();
      this._handleGestureEvent(classified.triggeredEvent);
      if (classified._meta?.captureMs && !classified.charge) {
        this.perfMetrics.recordGestureFirstFeedback(performance.now() - classified._meta.captureMs);
      }
    }

    const cont = classified.continuous;
    if (cont && (cont.type === 'fingertipCursor' || cont.type === 'explodedCursor' || cont.type === 'pointing')) {
      // 将最新滤波位置与速度写入光标状态，由主渲染循环每帧（60fps）做 40ms 速度外推跟随，彻底解耦识别频率
      const cs = this._cursorState;
      cs.active = true;
      cs.mode = 'scene';
      cs.baseX = cont.tipX;
      cs.baseY = cont.tipY;
      cs.vx = cont.vx || 0;
      cs.vy = cont.vy || 0;
      cs.speed = cont.speed || 0;
      cs.isPointingPose = cont.isPointingPose !== false;
      cs.sampleNowMs = nowMs;
      cs.captureMs = classified._meta?.captureMs || nowMs;
      cs.latencyRecorded = false;
    } else if (cont) {
      this._cursorState.active = false;
      this._clearPointDwell();
      this.gestureBanner.hidePointer();
      const dtRecog = 1 / Math.max(10, this.cameraController._targetHz || 30);
      this._handleGestureContinuous(cont, dtRecog);
    } else {
      this._cursorState.active = false;
      this._clearPointDwell();
      this.gestureBanner.hidePointer();
    }
  }

  /**
   * 每渲染帧（60fps）更新指尖光标：按 One Euro 速度向前外推 40ms 补偿延迟，丝滑跟随不受 30Hz 识别频率限制
   */
  _updateExtrapolatedCursor(dt, nowMs) {
    const cs = this._cursorState;
    if (!cs.active) return;
    if (
      this.state !== APP_STATES.MAIN ||
      this.selfieModal.isOpen ||
      nowMs - cs.sampleNowMs > 420
    ) {
      cs.active = false;
      this._clearPointDwell();
      this._clearLightboxDwell();
      this.gestureBanner.hidePointer();
      return;
    }

    const elapsedSec = Math.min(0.075, Math.max(0, (nowMs - cs.sampleNowMs) / 1000));
    const leadSec = elapsedSec + (CONFIG.gestures.cursorExtrapolateSec ?? 0.040);
    const shiftX = Math.max(-0.06, Math.min(0.06, cs.vx * leadSec));
    const shiftY = Math.max(-0.06, Math.min(0.06, cs.vy * leadSec));
    const predX = Math.max(0, Math.min(1, cs.baseX + shiftX));
    const predY = Math.max(0, Math.min(1, cs.baseY + shiftY));

    const scratch = this._cursorContScratch;
    scratch.tipX = predX;
    scratch.tipY = predY;
    scratch.vx = cs.vx;
    scratch.vy = cs.vy;
    scratch.speed = cs.speed;
    scratch.isPointingPose = cs.isPointingPose;

    if (this.photoLightbox.isOpen) {
      const inOpenProtect = nowMs < this._lightboxOpenProtectUntil;
      this._handleLightboxGestureCursor(scratch, dt, inOpenProtect);
    } else {
      this._handleFingertipCursor(scratch, dt);
    }

    if (!cs.latencyRecorded) {
      cs.latencyRecorded = true;
      if (cs.captureMs > 0) {
        this.perfMetrics.recordCursorLatency(performance.now() - cs.captureMs);
      }
    }
  }

  _clearLightboxDwell() {
    this._lightboxDwellTarget = null;
    this._lightboxDwellSec = 0;
    if (this.photoLightbox) {
      this.photoLightbox.setGestureHoverTarget(null);
    }
  }

  /**
   * 大图浮层内的手势食指光标交互：指向左右切换箭头或关闭按钮停留 0.75s 即触发对应动作，绝不拦截鼠标/触摸点击
   */
  _handleLightboxGestureCursor(cont, dt, inOpenProtect = false) {
    const clientX = cont.tipX * window.innerWidth;
    const clientY = cont.tipY * window.innerHeight;
    const padPx = CONFIG.gestures.explode?.lightboxArrowHitPadPx ?? 28;
    const rawTarget = this.photoLightbox.getGestureHitControl(clientX, clientY, padPx);
    // 1 秒保护期内禁止指尖触发关闭按钮，左右切图按钮正常响应
    const hitTarget = inOpenProtect && rawTarget === 'close' ? null : rawTarget;
    const pCfg = CONFIG.gestures.pointing;
    const speed = cont.speed || 0;

    if (hitTarget && speed <= (pCfg.dwellMaxSpeed ?? 0.55)) {
      if (hitTarget === this._lightboxDwellTarget) {
        this._lightboxDwellSec += dt;
      } else {
        this._lightboxDwellTarget = hitTarget;
        this._lightboxDwellSec = dt;
      }
      const needSec = pCfg.photoDwellSec ?? 0.75;
      const prog = Math.min(1, this._lightboxDwellSec / needSec);
      this.photoLightbox.setGestureHoverTarget(hitTarget);
      this.gestureBanner.updatePointer(clientX, clientY, prog, true);
      this._setCurrentGestureLabel(
        hitTarget === 'prev' ? '指尖上一张' : hitTarget === 'next' ? '指尖下一张' : '指尖关闭',
        800
      );

      if (this._lightboxDwellSec >= needSec) {
        this._clearLightboxDwell();
        if (hitTarget === 'prev') {
          this.photoLightbox.step(-1);
          this.gestureBanner.show('☝️ 切换上一张', 1100);
        } else if (hitTarget === 'next') {
          this.photoLightbox.step(1);
          this.gestureBanner.show('☝️ 切换下一张', 1100);
        } else if (hitTarget === 'close') {
          this.gestureBanner.hidePointer();
          this.photoLightbox.close();
          this.gestureBanner.show('☝️ 关闭照片', 1200);
        }
      }
      return;
    }

    this._clearLightboxDwell();
    this.gestureBanner.updatePointer(clientX, clientY, 0, false);
  }

  _isInExplodedState() {
    return this._explodeMode === 'exploded' || this._explodeMode === 'exploding';
  }

  _clearPointDwell() {
    this._pointPhotoIndex = -1;
    this._pointPhotoDwellSec = 0;
    this._debugDwellAnim = null;
    this.photoGallery.setDwellHighlight(-1, 0);
  }

  /**
   * 触摸 / 按钮入口：无摄像头与麦克风权限时也能一键「炸开成星尘 ↔ 收回成树」，与手势共用同一套状态机
   */
  toggleCosmicExplode() {
    if (this.state !== APP_STATES.MAIN || this.photoLightbox.isOpen) return;
    this.audioEngine.unlock();
    if (this._isInExplodedState()) {
      this._triggerCosmicImplode();
    } else if (this._explodeMode === 'tree') {
      if (this._albumMode) {
        this._albumMode = false;
        this.controlButtons.setAlbumActive(false);
      }
      this._triggerCosmicExplode();
    }
  }

  /**
   * 规则 2/3/4：强制立即将统一 baseLight 归位至 1.0（炸开、收回成树、比心、比耶合照结束时调用）
   */
  _forceRestoreBaseLight() {
    const defLight = CONFIG.lighting?.defaultBaseLight ?? 1.0;
    this._lightsOn = true;
    this._baseLight = defLight;
    this._baseLightTarget = defLight;
    this._lightsOffElapsedSec = 0;
    this._tierReveal = 1.0;
    this._tierLightAnim = null;
    this._currentLightLevel = defLight;
    this.tree.setLightLevel(defLight);
    this.tree.setTierLightState(1.0, -1.0, 0.0);
    this.photoGallery.setLightLevel(defLight);
    this.groundHalo.setLightLevel(defLight);
    this.aurora.setBaseLight(defLight);
    if (this.crystalShards) this.crystalShards.setLightLevel(defLight);
    if (this.controlButtons) {
      this.controlButtons.setLightsOnUI(true);
    }
  }

  /**
   * 规则 3：若当前处于熄灯状态，立即顺滑恢复亮灯（拍手、点树、手势、点灯口令、20s 自动恢复等出口）
   */
  _restoreLightsIfOff(toastMsg = '') {
    if (this._lightsOn && this._baseLightTarget >= 0.99) return false;
    this._triggerLightsTransition(true);
    if (toastMsg) {
      this.toast.show(toastMsg, 1800);
    }
    return true;
  }

  /**
   * 右下角小灯泡按钮点击：在亮灯 / 熄灯之间切换
   */
  toggleLights() {
    if (this.state !== APP_STATES.MAIN) return;
    this.audioEngine.unlock();
    const nextOn = !this._lightsOn;
    this._triggerLightsTransition(nextOn);
    this.toast.show(nextOn ? '圣诞树已点亮 ✨' : '圣诞树已熄灯（20 秒或轻点即恢复）🌙', 2200);
  }

  /**
   * 宇宙星云炸开（三态机：树形 -> 炸开；Open_Palm 持续 0.5s 或点击「星尘」按钮触发）：
   * 规则 4：炸开时强制 baseLight 回到 1.0，反复任意次零递减、不降特效
   */
  _triggerCosmicExplode() {
    if (this.state !== APP_STATES.MAIN || this._explodeMode === 'exploded' || this._explodeMode === 'exploding') {
      return;
    }
    this._clearPointDwell();
    this._forceRestoreBaseLight();
    this.controlButtons.setExplodedActive(true);

    // 1) 完整复位 100% 全量粒子位置、速度、透明度、尺寸与满亮状态，再启动本轮炸开
    this.tree.resetForCosmicExplode();
    this._forceRestoreBaseLight();
    // 炸开瞬间对齐当前镜头正面朝向，确保全部 11+ 张照片整齐铺满屏幕、互不重叠
    const camYaw = Math.atan2(this.camera.position.x, this.camera.position.z);
    this.photoGallery.setCosmicFacingYaw(camYaw - this.tree.group.rotation.y);
    this.photoGallery.setExplodeFactor(0.0, 1);
    if (this.crystalShards) {
      this.crystalShards.setExplodeState(0.0, 0.0, 1, { explodeAgeSec: 0, implodeRemainSec: 1.0 });
    }
    this.qualityMonitor.resetStreak();

    this._explodeMode = 'exploding';
    this._explodeValue = 0.0;
    this._lastExplodedActivityMs = performance.now();
    this._explodeDwellGraceUntil =
      performance.now() + (CONFIG.gestures.explode?.postExplodeDwellGraceSec ?? 0.55) * 1000;

    const eCfg = CONFIG.gestures.explode;
    // 2) 复用预分配超新星对象池（零几何体、材质、纹理新建与 GC 分配）
    this._explodeFlash = eCfg.flashPeak ?? 0.85;
    this._clapEdgeOpacity = Math.max(this._clapEdgeOpacity, 0.52);
    this.gestureParticles.launchSupernovaBlast(this._tmpSupernovaCenter);
    this.soundEffects.playBloom();
    this.soundEffects.playWind(0.92);

    this.orbitController.setCosmicMode(true);
    this._explodeAnim = {
      direction: 'explode',
      from: 0.0,
      to: 1.0,
      elapsed: 0,
      duration: eCfg.blastDurationSec ?? 0.92
    };

    this.gestureBanner.show('✋ 张开手', CONFIG.gestures?.bannerDurationMs ?? 800);
    this._setCurrentGestureLabel('张开手', 0);
  }

  /**
   * 闭合收回凝聚成圣诞树（三态机：炸开 -> 树形；仅在炸开态触发，无变暗状态）：
   * 粒子加速内吸旋涡回归树轴，照片飞回树上原位，成树瞬间完整复位粒子状态与锁定形态
   */
  _triggerCosmicImplode() {
    if (this.state !== APP_STATES.MAIN || this._explodeMode === 'tree' || this._explodeMode === 'imploding') {
      return;
    }
    this._clearPointDwell();
    this.gestureBanner.hidePointer();
    this._forceRestoreBaseLight();
    this.groundHalo.group.visible = true;
    this.ornaments.treeDecorGroup.visible = true;
    this.ornaments.baseGiftsGroup.visible = true;
    this.wishSystem.starsGroup.visible = true;
    this._explodeMode = 'imploding';
    this.controlButtons.setExplodedActive(false);
    this.orbitController.setCosmicMode(false);
    this.qualityMonitor.resetStreak();
    this.soundEffects.playWind(0.72);

    const eCfg = CONFIG.gestures.explode;
    this._explodeAnim = {
      direction: 'implode',
      from: this._explodeValue,
      to: 0.0,
      elapsed: 0,
      duration: eCfg.implodeDurationSec ?? 0.88
    };

    this.gestureBanner.show('✊ 握拳', CONFIG.gestures?.bannerDurationMs ?? 800);
    this._setCurrentGestureLabel('握拳', 1200);
  }

  /**
   * 炸开态手指/触摸滑动拨动星空波纹：将屏幕坐标投影至星云平面，推开滑动方向星点并轻微带动悬浮卡片
   */
  _applyCosmicSwipeWave(clientX, clientY, vxNorm = 0, vyNorm = 0) {
    if (!this._isInExplodedState()) return;
    const vw = Math.max(1, window.innerWidth);
    const vh = Math.max(1, window.innerHeight);
    const ndcX = (clientX / vw) * 2 - 1;
    const ndcY = -(clientY / vh) * 2 + 1;

    this.camera.updateMatrixWorld();
    this.camera.getWorldDirection(this._tmpCamFwd).normalize();
    this._tmpCamRight.setFromMatrixColumn(this.camera.matrixWorld, 0).normalize();
    this._tmpCamUp.setFromMatrixColumn(this.camera.matrixWorld, 1).normalize();

    this._tmpTreeCenter.set(0, 5.4, 0.25);
    this._tmpSwipePlane.setFromNormalAndCoplanarPoint(this._tmpCamFwd, this._tmpTreeCenter);

    this._gesturePointerNdc.set(ndcX, ndcY);
    this._gestureRaycaster.setFromCamera(this._gesturePointerNdc, this.camera);
    if (this._gestureRaycaster.ray.intersectPlane(this._tmpSwipePlane, this._tmpSwipeHit)) {
      this._tmpSwipeVel
        .set(0, 0, 0)
        .addScaledVector(this._tmpCamRight, THREE.MathUtils.clamp(vxNorm * 1.45, -2.4, 2.4))
        .addScaledVector(this._tmpCamUp, THREE.MathUtils.clamp(-vyNorm * 1.45, -2.0, 2.0));
      this.tree.applyCosmicFingerPush(this._tmpSwipeHit, this._tmpSwipeVel);
      if (this.crystalShards) {
        this.crystalShards.applyCosmicFingerPush(this._tmpSwipeHit, this._tmpSwipeVel);
      }
    }

    this.photoGallery.applyCosmicSwipeImpulse(
      THREE.MathUtils.clamp(vxNorm * 0.42, -0.65, 0.65),
      THREE.MathUtils.clamp(-vyNorm * 0.36, -0.55, 0.55)
    );
  }

  /**
   * 将屏幕归一化坐标 (nx, ny ∈ [0, 1]) 投影到圣诞树圆锥包络表面 3D 世界坐标（写入预分配 outVec，零每帧分配）
   */
  _projectNormalizedPointToTree(nx = 0.5, ny = 0.5, outVec = this._tmpProjPt) {
    const ndcX = nx * 2 - 1;
    const ndcY = -(ny * 2 - 1);
    this._gesturePointerNdc.set(ndcX, ndcY);
    this._gestureRaycaster.setFromCamera(this._gesturePointerNdc, this.camera);

    const ray = this._gestureRaycaster.ray;
    const baseY = CONFIG.tree.baseY;
    const H = CONFIG.tree.height;
    let found = false;
    let bestDist = Infinity;

    for (let t = 4.0; t <= 34.0; t += 0.22) {
      const px = ray.origin.x + ray.direction.x * t;
      const py = ray.origin.y + ray.direction.y * t;
      const pz = ray.origin.z + ray.direction.z * t;
      const hNorm = (py - baseY) / H;
      if (hNorm < 0.08 || hNorm > 0.90) continue;
      const envR = getTreeEnvelopeRadius(hNorm) * 1.03;
      const radXZ = Math.hypot(px, pz);
      if (radXZ <= envR) {
        outVec.set(px, py, pz);
        return outVec;
      }
      const gap = radXZ - envR;
      if (gap < bestDist && gap < 0.75) {
        bestDist = gap;
        found = true;
        const angle = Math.atan2(pz, px);
        outVec.set(Math.cos(angle) * envR, py, Math.sin(angle) * envR);
      }
    }

    if (found) return outVec;
    const camYaw = Math.atan2(this.camera.position.x, this.camera.position.z);
    const hNorm = THREE.MathUtils.clamp(0.82 - ny * 0.62, 0.16, 0.84);
    const r = getTreeEnvelopeRadius(hNorm) * 1.03;
    const ang = camYaw + (nx - 0.5) * 1.3;
    return outVec.set(Math.sin(ang) * r, baseY + hNorm * H, Math.cos(ang) * r);
  }

  /**
   * 统一处理手势的一次性边沿事件（真实摄像头与 ?debug=1 键盘共用同一套三态机逻辑）
   */
  _handleGestureEvent(evt) {
    if (!evt || !evt.type || this.state !== APP_STATES.MAIN) return;
    if (this.photoLightbox.isOpen || this.selfieModal.isOpen || this.selfieModal.isBusy) return;

    this.audioEngine.unlock();
    // 规则 3：熄灯状态下任何有效手势都立即恢复亮灯
    this._restoreLightsIfOff();

    switch (evt.type) {
      case 'openPalm': {
        // 三态简化状态机（树形 / 炸开 / 大图）：树形下张开手唯一结果就是直接炸开，无变暗状态
        if (this._explodeMode === 'tree') {
          this._triggerCosmicExplode();
        }
        break;
      }
      case 'implode':
      case 'fist': {
        // 握拳只留炸开态收回成树（大图关闭已在 photoLightbox.isOpen 分支处理）；树形下握拳无动作（已取消变暗）
        if (this._isInExplodedState()) {
          this._triggerCosmicImplode();
        }
        break;
      }
      case 'prayer': {
        // 3. 合手祈祷：粒子向树轴收拢再舒展重生，最终 100% 回归锁定裙摆
        this._currentLightLevel = 1.0;
        this.tree.setLightLevel(1.0);
        if (!this._lightsOn) this._triggerLightsTransition(true);
        this.tree.triggerPrayerRegrow();
        this.soundEffects.playBloom();
        this.gestureBanner.show('🙏 合手 · 星尘重生');
        this._setCurrentGestureLabel('合手祈祷');
        break;
      }
      case 'wave': {
        // 4. 挥手（树态与炸开态均生效）：
        //    - 树态：风吹雪 + 树上光点顺风飘动与拖尾；
        //    - 炸开态：把附近的星尘与照片卡片沿挥手方向大幅扫开再平滑回弹
        const dir = evt.direction < 0 ? -1 : 1;
        const speed01 = Math.max(0.35, Math.min(1, Number(evt.speed01) || 0.82));
        this.snow.triggerBlowGust(speed01, dir);
        this.soundEffects.playWind(speed01);
        if (this._isInExplodedState()) {
          this.tree.triggerCosmicWaveSweep(dir, speed01, this.camera);
          this.photoGallery.triggerCosmicWaveSweep(dir, speed01);
          this.gestureBanner.show('👋 挥手 · 星尘拂浪', 1000);
        } else {
          this.tree.setWind(dir * (0.85 + speed01 * 0.95));
          this.tree.setBlowTrail(dir * (0.65 + speed01 * 0.55));
          this.gestureBanner.show('👋 挥手 · 轻风拂雪', 1000);
        }
        this._setCurrentGestureLabel('挥手');
        break;
      }
      case 'thumbUp': {
        // 8. 竖大拇指：树顶粒子爱心爆闪 + 重播树右侧手写与打字祝福语（已移除树顶粒子字）
        this.tree.triggerTopperHeartBurst();
        this.playGreetingMoment({ fromGesture: true });
        this.gestureBanner.show('👍 竖大拇指 · 圣诞祝福');
        this._setCurrentGestureLabel('竖大拇指');
        break;
      }
      case 'victory': {
        // 9. 比耶：3-2-1 倒计时 -> 快门闪白 -> 合成 1080×1440 竖版圣诞合照并弹出保存/分享浮层；结束强制 baseLight=1.0
        this._forceRestoreBaseLight();
        this.gestureBanner.show('✌️ 比耶 · 准备合照', 2400);
        this._setCurrentGestureLabel('比耶合照', 5000);
        this.selfieModal.startPhotoFlow({
          renderFreshTreeFrame: () => {
            this.aurora.preRender(this.postProcess.renderer);
            this.postProcess.render();
          },
          getWebGLCanvas: () => this.canvas,
          getVideoElement: () => (this.cameraController.active ? this.cameraPreview.getVideoElement() : null),
          segmentSelfie: (c) => this.cameraController.segmentSelfieFrame(c),
          onShutter: () => this.soundEffects.playShutter(),
          onComplete: () => {
            this._forceRestoreBaseLight();
            this.qualityMonitor.resetStreak();
          }
        });
        break;
      }
      case 'heart': {
        // 10. 双手比心：
        //     - 树态：粉色心形粒子绕树绽放 + 柔光波动；
        //     - 炸开态（加分）：所有照片卡片 1.2s 内排成大爱心，停留 3s 后散回，同时绽放粉色心形粒子
        this._forceRestoreBaseLight();
        this.gestureParticles.launchCenterHeart(this.camera, {
          onComplete: () => {
            this._forceRestoreBaseLight();
          }
        });
        this.soundEffects.playHeartChord();
        if (this._isInExplodedState()) {
          this.photoGallery.triggerCosmicHeartFormation({
            formSec: CONFIG.gestures.heart.cosmicPhotoFormSec ?? 1.2,
            holdSec: CONFIG.gestures.heart.cosmicPhotoHoldSec ?? 3.0,
            scatterSec: CONFIG.gestures.heart.cosmicPhotoScatterSec ?? 0.95
          });
          this.gestureBanner.show('🫶 双手比心 · 照片成心', 1600);
          this._setCurrentGestureLabel('比心成爱', 4500);
        } else {
          this.tree.triggerGestureBloom();
          this.gestureBanner.show('🫶 双手比心', 1200);
          this._setCurrentGestureLabel('双手比心');
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * 持续型手势处理：缓慢移动纯相机惯性旋转、捏合缩放、食指指向挂球/停留 0.8s 开相框
   */
  _handleGestureContinuous(cont, dt) {
    if (!cont || !cont.type) return;

    if (cont.type === 'pan') {
      // 5. 手掌缓慢左右移动：只转相机（带惯性），绝不改粒子状态
      const sens = CONFIG.gestures.motion.orbitSensitivity ?? 2.55;
      this.orbitController.applyGestureOrbitVelocity(-cont.vx * sens);
      this._setCurrentGestureLabel('手掌旋转', 700);
      return;
    }

    if (cont.type === 'pinch') {
      // 6. 捏合缩放（捏紧拉远、张开拉近；相框始终常驻可见，仅改变视觉大小）
      this.orbitController.setGestureZoomNorm(cont.zoomNorm);
      this._setCurrentGestureLabel('捏合缩放', 900);
      return;
    }

    if (cont.type === 'fingertipCursor' || cont.type === 'explodedCursor' || cont.type === 'pointing') {
      this._handleFingertipCursor(cont, dt);
    }
  }

  /**
   * 炸开态与树形常态完全共用的统一指尖光标逻辑：
   * - 食指指尖坐标实时映射为屏幕光标（.gesture-pointer）
   * - 实时屏幕空间照片命中（pickCardAtScreenPoint，强制刷新炸开/树形世界矩阵），停留 0.75s 带光圈进度与放大发光后打开大图，移开立即取消
   * - 手指滑动跟手低延迟：炸开态上下左右惯性拨动漫天星尘，树形态左右惯性旋转圣诞树
   */
  _handleFingertipCursor(cont, dt) {
    const isExploded = this._isInExplodedState();
    const clientX = cont.tipX * window.innerWidth;
    const clientY = cont.tipY * window.innerHeight;

    const eCfg = CONFIG.gestures.explode;
    const pCfg = CONFIG.gestures.pointing;
    const speed = cont.speed || 0;
    const nowMs = performance.now();

    const canDwellPhoto =
      nowMs >= this._photoCloseGraceUntil &&
      (!isExploded || (nowMs >= this._explodeDwellGraceUntil && cont.isPointingPose !== false));

    const hitPadPx = pCfg.photoHitPadPx ?? 24;
    const hitIdx = canDwellPhoto
      ? this.photoGallery.pickCardAtScreenPoint(clientX, clientY, this.camera, hitPadPx)
      : -1;

    // 1. 食指停留在某张照片上：柔和刹住残留星空惯性防止照片溜走，卡片放大 1.15 倍 + 0.75s 环形进度，移开立即取消
    if (hitIdx >= 0 && speed <= (pCfg.dwellMaxSpeed ?? 0.32)) {
      this.orbitController.brakeForPhotoDwell(dt);
      const isNewCard = hitIdx !== this._pointPhotoIndex;
      if (!isNewCard) {
        this._pointPhotoDwellSec += dt;
      } else {
        this._pointPhotoIndex = hitIdx;
        this._pointPhotoDwellSec = dt;
        this.gestureBanner.show('☝️ 食指选择', CONFIG.gestures?.bannerDurationMs ?? 800, { throttleSameMs: 900 });
      }
      const needSec = pCfg.photoDwellSec ?? 0.75;
      const prog = Math.min(1, this._pointPhotoDwellSec / needSec);
      this.gestureBanner.updatePointer(clientX, clientY, prog, true);
      this.photoGallery.setDwellHighlight(hitIdx, prog);
      this._setCurrentGestureLabel('食指选择', 800);

      if (this._pointPhotoDwellSec >= needSec) {
        this._clearPointDwell();
        this.gestureBanner.hidePointer();
        this.gestureBanner.show('☝️ 食指选择', CONFIG.gestures?.bannerDurationMs ?? 800);
        this._handlePhotoClick(hitIdx);
      }
      return;
    }

    // 2. 移开照片立即取消停留进度，并实时显示指尖发光光标与 0.3s 拖尾
    this._clearPointDwell();
    this.gestureBanner.updatePointer(clientX, clientY, 0, false);

    // 3. 手指滑动：炸开态 2D 上下左右惯性拨动星空 + 推开滑动方向星点并轻微带动照片卡片；树形态左右惯性旋转圣诞树
    const slideThresh = eCfg.slideMinVelocity ?? 0.055;
    if (isExploded) {
      if (speed >= slideThresh) {
        const sx = eCfg.cosmicPanSensitivityX ?? 4.2;
        const sy = eCfg.cosmicPanSensitivityY ?? 2.5;
        this.orbitController.applyCosmicPanVelocity(-cont.vx * sx, cont.vy * sy);
        this._applyCosmicSwipeWave(clientX, clientY, cont.vx || 0, cont.vy || 0);
        this._setCurrentGestureLabel('星空滑动', 800);
      } else {
        this._setCurrentGestureLabel('食指选择', 900);
      }
      return;
    }

    if (Math.abs(cont.vx || 0) >= Math.min(slideThresh, CONFIG.gestures.motion.panMinVelocity ?? 0.065)) {
      const sens = CONFIG.gestures.motion.orbitSensitivity ?? 2.85;
      this.orbitController.applyGestureOrbitVelocity(-cont.vx * sens);
      this._setCurrentGestureLabel('食指旋转', 700);
      return;
    }

    this._setCurrentGestureLabel('食指指向', 800);
    const cdMs = (pCfg.ornamentCooldownSec ?? 1.2) * 1000;
    if (speed < 0.22 && nowMs - this._lastPointOrnamentMs >= cdMs) {
      this._lastPointOrnamentMs = nowMs;
      const worldPt = this._projectNormalizedPointToTree(cont.tipX, cont.tipY);
      this.tree.addOrnament(worldPt);
      this.gestureBanner.show('☝️ 指尖 · 挂上玻璃球', 1400);
    }
  }

  /**
   * ?debug=1 调试键盘手势模拟：O/F/P/W/Z(+上下方向键)/I/T/V/H
   */
  _handleDebugGestureKey(e) {
    if (!this.isDebug || this.state !== APP_STATES.MAIN) return false;
    if (this.selfieModal.isOpen) return false;

    const k = e.key.toLowerCase();
    // 大图浮层打开时，调试键 F 模拟「握拳关闭大图」（同样遵守打开后 1 秒保护期，绝不刚开就退）
    if (this.photoLightbox.isOpen) {
      if (k === 'f') {
        e.preventDefault();
        if (performance.now() < this._lightboxOpenProtectUntil) {
          return true;
        }
        this._clearLightboxDwell();
        this.gestureBanner.hidePointer();
        this.photoLightbox.close();
        this.gestureBanner.show('✊ 握拳 · 关闭照片', 1400);
        this._setCurrentGestureLabel('关闭照片', 1200);
        return true;
      }
      return false;
    }
    if (k === 'o') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'openPalm', palmX: 0.5, palmY: 0.52 });
      return true;
    }
    if (k === 'f') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'fist' });
      return true;
    }
    if (k === 'p') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'prayer' });
      return true;
    }
    if (k === 'w') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'wave', direction: this._debugWaveDir, speed01: 0.85 });
      this._debugWaveDir *= -1;
      return true;
    }
    if (k === 'z') {
      e.preventDefault();
      this._debugZoomActive = !this._debugZoomActive;
      this.gestureBanner.show(
        this._debugZoomActive ? '🤏 缩放模拟开启（↑拉近 / ↓拉远）' : '🤏 缩放模拟已退出',
        2000
      );
      this._setCurrentGestureLabel(this._debugZoomActive ? '捏合缩放' : '—', this._debugZoomActive ? 0 : 1000);
      return true;
    }
    if (this._isInExplodedState() && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
      // 炸开态方向键直接模拟食指上下左右滑动宇宙星空（带惯性滑行）
      e.preventDefault();
      if (e.key === 'ArrowLeft') this.orbitController.applyCosmicPanVelocity(2.8, 0);
      else if (e.key === 'ArrowRight') this.orbitController.applyCosmicPanVelocity(-2.8, 0);
      else if (e.key === 'ArrowUp') this.orbitController.applyCosmicPanVelocity(0, -1.65);
      else if (e.key === 'ArrowDown') this.orbitController.applyCosmicPanVelocity(0, 1.65);
      this._setCurrentGestureLabel('星空滑动', 1000);
      return true;
    }
    if (this._debugZoomActive && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      this.orbitController.nudgeGestureZoom(e.key === 'ArrowUp' ? -2.6 : 2.6);
      this._setCurrentGestureLabel(e.key === 'ArrowUp' ? '捏合拉近' : '捏合拉远', 1200);
      return true;
    }
    if (this._debugZoomActive && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      this.orbitController.applyGestureOrbitVelocity(e.key === 'ArrowLeft' ? 2.6 : -2.6);
      this._setCurrentGestureLabel('手掌旋转', 1200);
      return true;
    }
    if (import.meta.env.DEV && k === 'u') {
      // 仅开发模式端到端自测：真实喂入 21 点食指关键点流，完整走过 GestureClassifier -> _onCameraFrameResult -> _handleFingertipCursor -> pickCardAtScreenPoint -> 大图打开
      e.preventDefault();
      this.audioEngine.unlock();
      const mkPointHand = (tipX, tipY) => {
        // 注意 GestureClassifier 会镜像 X（1 - pt.x），故输入原坐标 1 - tipX
        const rawTipX = 1 - tipX;
        const ox = rawTipX;
        const oy = tipY + 0.24;
        return Array.from({ length: 21 }, (_, i) => {
          if (i === 0) return { x: ox, y: oy + 0.2, z: 0 };
          if (i === 9) return { x: ox, y: oy, z: 0 };
          if (i === 5) return { x: ox - 0.05, y: oy + 0.02, z: 0 };
          if (i === 13) return { x: ox + 0.05, y: oy + 0.02, z: 0 };
          if (i === 17) return { x: ox + 0.09, y: oy + 0.05, z: 0 };
          if (i === 4) return { x: ox - 0.03, y: oy + 0.06, z: 0 };
          if (i === 8) return { x: rawTipX, y: tipY, z: 0 };
          if (i === 6) return { x: rawTipX, y: tipY + 0.12, z: 0 };
          if (i === 12 || i === 16 || i === 20) return { x: ox + 0.02, y: oy + 0.07, z: 0 };
          if (i === 10 || i === 14 || i === 18) return { x: ox + 0.02, y: oy + 0.01, z: 0 };
          return { x: ox, y: oy + 0.03, z: 0 };
        });
      };
      const feed = (tipX, tipY, stepMs) => {
        const nowSec = performance.now() / 1000;
        const res = this.cameraController.classifier.process(
          { landmarks: [mkPointHand(tipX, tipY)], gestures: [[{ categoryName: 'None', score: 0.2 }]] },
          nowSec,
          stepMs / 1000,
          { exploded: this._isInExplodedState(), lightboxOpen: this.photoLightbox.isOpen }
        );
        this._onCameraFrameResult(res);
      };
      // 阶段 1：食指右滑+上滑 8 帧（验证真实指尖滑动带动星空移动）
      let step = 0;
      const slideIv = setInterval(() => {
        if (this._disposed) {
          clearInterval(slideIv);
          return;
        }
        step += 1;
        feed(0.28 + step * 0.03, 0.62 - step * 0.018, 40);
        if (step >= 8) {
          clearInterval(slideIv);
          // 让星空惯性滑行 500ms 后，找到屏幕中央附近真实悬浮照片坐标，将食指稳停其上 0.95s 验证 pickCardAtScreenPoint 真实命中打开大图
          setTimeout(() => {
            if (this._disposed) return;
            const targets = this.photoGallery.getCardHitTargets();
            const vw = Math.max(1, window.innerWidth);
            const vh = Math.max(1, window.innerHeight);
            let bestRect = null;
            let bestD = Infinity;
            for (const t of targets) {
              const idx = t.object ? t.object.userData.photoIndex : t.userData.photoIndex;
              const r = this.photoGallery.getCardScreenRect(idx, this.camera);
              if (r && r.valid && r.cx > 90 && r.cx < vw - 90 && r.cy > 90 && r.cy < vh - 90) {
                const d = Math.hypot(r.cx - vw * 0.5, r.cy - vh * 0.5);
                if (d < bestD) {
                  bestD = d;
                  bestRect = r;
                }
              }
            }
            if (!bestRect) return;
            const nx = bestRect.cx / vw;
            const ny = bestRect.cy / vh;
            let dStep = 0;
            const dwellIv = setInterval(() => {
              if (this._disposed || this.photoLightbox.isOpen || dStep >= 32) {
                clearInterval(dwellIv);
                return;
              }
              dStep += 1;
              feed(nx, ny, 40);
            }, 40);
          }, 500);
        }
      }, 40);
      return true;
    }
    if (k === 'i') {
      e.preventDefault();
      this.audioEngine.unlock();
      if (e.shiftKey || this._isInExplodedState()) {
        // Shift+I（或炸开态按 I）：优先挑选当前屏幕中央附近可见的照片，完整演示 0.75s 停留选图（相框放大发亮 + 进度光环收满 -> 打开大图）
        const targets = this.photoGallery.getCardHitTargets();
        if (targets.length > 0) {
          const cx0 = window.innerWidth * 0.5;
          const cy0 = window.innerHeight * 0.5;
          let bestIdx = targets[0].object ? targets[0].object.userData.photoIndex : targets[0].userData.photoIndex;
          let bestDist = Infinity;
          for (const t of targets) {
            const idx = t.object ? t.object.userData.photoIndex : t.userData.photoIndex;
            const r = this.photoGallery.getCardScreenRect(idx, this.camera);
            if (r && r.valid && r.cx > 80 && r.cx < window.innerWidth - 80 && r.cy > 80 && r.cy < window.innerHeight - 80) {
              const d = Math.hypot(r.cx - cx0, r.cy - cy0);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = idx;
              }
            }
          }
          this._debugDwellAnim = {
            photoIndex: bestIdx,
            elapsed: 0,
            duration: CONFIG.gestures.pointing.photoDwellSec ?? 0.75
          };
          this.gestureBanner.show('☝️ 指尖停留 0.75s 选中照片…', 900);
          this._setCurrentGestureLabel('指尖选图');
        }
      } else {
        // 树态按 I：在树表面挂一个玻璃球并响铃（最多 30 个）
        const sampleX = 0.42 + ((this._debugPointCycle % 5) * 0.04);
        const sampleY = 0.34 + ((this._debugPointCycle % 4) * 0.11);
        this._debugPointCycle += 1;
        const pt = this._projectNormalizedPointToTree(sampleX, sampleY);
        this.tree.addOrnament(pt);
        this.gestureBanner.show('☝️ 指尖 · 挂上玻璃球');
        this._setCurrentGestureLabel('食指指向');
      }
      return true;
    }
    if (k === 't') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'thumbUp' });
      return true;
    }
    if (k === 'v') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'victory' });
      return true;
    }
    if (k === 'h') {
      e.preventDefault();
      this._handleGestureEvent({ type: 'heart' });
      return true;
    }
    if (k === '1') {
      e.preventDefault();
      this._onVoiceCommand({ type: 'lightsOff' });
      return true;
    }
    if (k === '2') {
      e.preventDefault();
      this._onVoiceCommand({ type: 'lightsOn' });
      return true;
    }
    if (k === '3') {
      e.preventDefault();
      this._onMicClap({ loudness01: 0.92, isDoubleClap: false });
      return true;
    }
    if (k === '4') {
      e.preventDefault();
      this._onVoiceCommand({ type: 'fireworks' });
      return true;
    }
    if (k === '5') {
      e.preventDefault();
      this._onVoiceCommand({ type: 'snow' });
      return true;
    }
    if (k === '6') {
      e.preventDefault();
      this._onMicBlow({ strength01: 0.90 });
      return true;
    }
    if (k === '7') {
      e.preventDefault();
      this._onMicHum({ volume01: 0.85, pitchNorm01: 0.72 });
      this._humActiveTimer = 2.0;
      return true;
    }
    return false;
  }

  /**
   * 麦克风互动开关：点击才申请权限；若音乐正在播放则进入等待暂停态并提示互斥
   */
  async toggleMic() {
    if (this._micUserEnabled) {
      this._micUserEnabled = false;
      this.micAnalyzer.stop();
      this.voiceCommands.stop();
      this.controlButtons.setMicState('off');
      this.toast.show('麦克风声音互动已关闭');
      return;
    }

    if (!MicAnalyzer.isSupported()) {
      this.toast.show('当前浏览器不支持麦克风互动，请使用新版 Chrome 或 Safari');
      return;
    }

    this.audioEngine.unlock();

    try {
      await this.micAnalyzer.start(this.audioEngine.ctx);
    } catch (err) {
      this._micUserEnabled = false;
      this.controlButtons.setMicState('off');
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        this.toast.show('未开启麦克风权限，可在浏览器地址栏允许后重试', 3200);
      } else if (name === 'NotFoundError') {
        this.toast.show('未检测到可用麦克风设备', 2800);
      } else {
        this.toast.show('麦克风开启失败，手机端需通过 HTTPS 访问', 3200);
      }
      return;
    }

    this._micUserEnabled = true;
    if (this._speechSupported) {
      this.voiceCommands.start();
    }

    if (this.musicPlayer.isPlaying) {
      this.micAnalyzer.pause();
      this.voiceCommands.pause();
      this.controlButtons.setMicState('paused');
      this.toast.show('播放音乐时，声音互动暂停', 2800);
    } else {
      this.controlButtons.setMicState('calibrating');
      this.toast.show('正在适应环境声（1 秒）…', 1300);
    }
  }

  _onMusicNote(velocity = 0.8) {
    this._musicEnergy = Math.min(1, this._musicEnergy * 0.4 + velocity * 0.78);
    this._musicLightPulse = Math.min(0.14, 0.06 + velocity * 0.08);
  }

  _triggerClapShockwave(maxAlpha = 0.7, maxScale = 1.2) {
    const slot = this._shockwavePool[this._shockwaveCursor % this._shockwavePool.length];
    this._shockwaveCursor += 1;
    slot.active = true;
    slot.elapsed = 0;
    slot.duration = 0.6;
    slot.maxAlpha = maxAlpha;
    slot.maxScale = maxScale;

    // 锚定在树体中心屏幕投影点，直径按 1.2 倍屏宽展开
    this._tmpTreeCenter.set(0, CONFIG.tree.baseY + CONFIG.tree.height * 0.46, 0);
    this._tmpTreeCenter.project(this.camera);
    const sx = (this._tmpTreeCenter.x * 0.5 + 0.5) * window.innerWidth;
    const sy = (-this._tmpTreeCenter.y * 0.5 + 0.5) * window.innerHeight;
    const baseDiam = Math.max(window.innerWidth, 320);

    slot.el.style.left = `${sx.toFixed(1)}px`;
    slot.el.style.top = `${sy.toFixed(1)}px`;
    slot.el.style.width = `${baseDiam.toFixed(0)}px`;
    slot.el.style.height = `${baseDiam.toFixed(0)}px`;
    slot.el.style.opacity = maxAlpha.toFixed(3);
    slot.el.style.transform = 'translate(-50%, -50%) scale(0.01)';
  }

  _onMicClap({ loudness01 = 0.75, isDoubleClap = false } = {}) {
    const loud = Math.max(0.12, Math.min(1, Number(loudness01) || 0.75));
    // 按响度分轻/中/重三档，重击叠加冲击波环 + ×1.8 亮度脉冲 + 300–600 金色重力火花 + 克制粉边光 + 1.03× 镜头回弹
    const tier = loud >= 0.72 ? 'heavy' : loud >= 0.42 ? 'medium' : 'light';

    const peakBoost = tier === 'heavy' ? 0.80 : tier === 'medium' ? 0.52 : 0.28;
    this._clapPulseAnim = {
      elapsed: 0,
      attackSec: 0.15,
      decaySec: 0.60,
      peakBoost: Math.max(peakBoost, this._clapFlash)
    };

    // 屏幕边缘粉光保留但峰值降低 30%（避免整屏发闷）
    const edgePeak = tier === 'heavy' ? 0.62 : tier === 'medium' ? 0.42 : 0.22;
    this._clapEdgeOpacity = Math.max(this._clapEdgeOpacity, edgePeak);

    // 白金色冲击波圆环（重击 0 -> 1.2× 屏宽，alpha 0.7 -> 0，持续 0.6s）
    const ringAlpha = tier === 'heavy' ? 0.70 : tier === 'medium' ? 0.46 : 0.24;
    const ringScale = tier === 'heavy' ? 1.20 : tier === 'medium' ? 0.92 : 0.64;
    this._triggerClapShockwave(ringAlpha, ringScale);

    // 镜头 1.03× 回弹 0.25 秒（轻拍不抖镜头，中/重击干脆利落回弹）
    if (tier !== 'light') {
      this._camBounceAnim = {
        elapsed: 0,
        duration: 0.25,
        zoomMul: tier === 'heavy' ? 1.03 : 1.015
      };
    }

    if (!this._lightsOn) {
      this._triggerLightsTransition(true);
    }
    this.fireworks.launchClapSparkles(loud, tier);
    if (isDoubleClap) {
      this._launchFireworks();
      this.toast.show('连拍点亮烟花 ✨', 2200);
    }
  }

  _onMicBlow({ strength01 = 0.85 } = {}) {
    const s = Math.max(0.25, Math.min(1, Number(strength01) || 0.85));
    const dir = this._blowDir;
    this._blowActiveTimer = Math.max(this._blowActiveTimer, 2.0);
    this._blowStrength = Math.max(this._blowStrength, s);
    this.snow.triggerBlowGust(s, dir, 2.0);
    this.tree.setWind(dir * (1.25 + s * 0.65));
    this.tree.setBlowTrail(dir * (0.95 + s * 0.55));
    this.fireworks.launchBlowTipTrails(dir, s);
    this._candleFlickerTimer = Math.max(this._candleFlickerTimer, 2.0);
    this._candleStrength = Math.max(this._candleStrength, 0.75 + s * 0.25);
  }

  _onMicHum({ volume01 = 0.68, pitchNorm01 = 0.5 } = {}) {
    this._humActiveTimer = Math.max(this._humActiveTimer, 0.55);
    this._humTargetVolume = Math.max(0.12, Math.min(1, Number(volume01) || 0.68));
    const p = Math.max(0, Math.min(1, Number(pitchNorm01) || 0.5));
    this._humPitchNorm = this._humPitchNorm * 0.65 + p * 0.35;

    // 音高颜色渐变：低音柔粉 (#ff74bc) -> 中音亮金 (#ffd45e) -> 高音极光青绿 (#38f0b0)（复用对象零分配）
    if (this._humPitchNorm < 0.5) {
      this._humTargetColor.copy(this._humLowCol).lerp(this._humMidCol, this._humPitchNorm * 2);
    } else {
      this._humTargetColor.copy(this._humMidCol).lerp(this._humHighCol, (this._humPitchNorm - 0.5) * 2);
    }
    // 螺旋光带流速随音高平滑变化（低音缓流 0.55× -> 高音疾流 2.60×）
    this.tree.setRibbonFlowScale(0.55 + this._humPitchNorm * 2.05);
  }

  /**
   * 统一亮度总控开关灯（熄灯是唯一允许降低 baseLight 的操作，且 20s 后自动恢复；山脉/极光/树/地面/星云全部同步响应）：
   * - 点灯：baseLight 回归 1.0，1.2s 自下而上扫亮 + 1.6 临时过冲脉冲 + 星尘迸射
   * - 关灯：1.0s 平滑渐暗至 baseLight=0.20（保留树顶爱心与星点微光），山脉与极光同步压暗
   */
  _triggerLightsTransition(turnOn) {
    const isOn = Boolean(turnOn);
    this._lightsOn = isOn;
    const offLv = CONFIG.lighting?.lightsOffLevel ?? 0.20;
    const onLv = CONFIG.lighting?.defaultBaseLight ?? 1.0;
    if (this.controlButtons) {
      this.controlButtons.setLightsOnUI(isOn);
    }

    if (isOn) {
      this._lightsOffElapsedSec = 0;
      const fromVal = this._tierReveal > 0.92 ? 0.0 : this._tierReveal;
      this._tierReveal = fromVal;
      this._baseLightTarget = onLv;
      this._tierLightAnim = {
        direction: 'on',
        from: fromVal,
        to: 1.0,
        fromBase: this._baseLight,
        toBase: onLv,
        elapsed: 0,
        duration: 1.2
      };
      this.tree.triggerIgniteRingWave();
      this.fireworks.launchIgniteSparks();
    } else {
      this._lightsOffElapsedSec = 0;
      this._lightsOnOvershoot = 0;
      this._baseLightTarget = offLv;
      this._tierLightAnim = {
        direction: 'off',
        from: this._tierReveal,
        to: 0.0,
        fromBase: this._baseLight,
        toBase: offLv,
        elapsed: 0,
        duration: 1.0
      };
    }
  }

  _onVoiceCommand(cmd) {
    if (!cmd || !cmd.type) return;
    switch (cmd.type) {
      case 'fireworks':
        this._launchFireworks();
        this.toast.show('圣诞快乐 ✨', 2400);
        break;
      case 'snow':
        this.snow.triggerSnowStorm(CONFIG.mic.snowStormDurationSec);
        this.toast.show('大雪纷飞啦 ❄️', 2400);
        break;
      case 'lightsOn':
        this._triggerLightsTransition(true);
        this.toast.show('圣诞树逐层点亮 ✨', 2200);
        break;
      case 'lightsOff':
        this._triggerLightsTransition(false);
        this.toast.show('圣诞树逐层熄灯 🌙', 2200);
        break;
      case 'wish':
        if (cmd.text) {
          this._submitWish(cmd.text);
        }
        break;
      default:
        break;
    }
  }

  _launchFireworks() {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.fireworks.launchSalvo({
      aspect,
      onBurst: (delaySec) => {
        this.soundEffects.playFirework(delaySec);
        // 烟花爆炸瞬间全屏 +25% 亮度闪光 0.1s + 树体亮度脉冲呼应
        const tid = setTimeout(() => {
          this._fireworkTimers.delete(tid);
          if (!this._disposed) {
            this._fireworkFlash = Math.max(this._fireworkFlash, 0.44);
            this._fireworkScreenFlash = 0.25;
          }
        }, Math.max(0, Math.round(delaySec * 1000)));
        this._fireworkTimers.add(tid);
      }
    });
  }

  _submitWish(rawText) {
    const text = String(rawText || '').trim().slice(0, CONFIG.wish.maxLength);
    if (!text) return null;
    this.audioEngine.unlock();
    this.wishBubble.hide();

    const wish = this.wishSystem.submitWish(text, {
      camera: this.camera,
      onLand: () => {
        this.soundEffects.playBell();
        this.toast.show('愿望已化作许愿星挂上树冠 ✨', 2400);
      }
    });
    if (wish) {
      this.toast.show('愿望正飞向圣诞树…', 1500);
    }
    return wish;
  }

  _handleWishClick(wishId) {
    const wish = this.wishSystem.getWishById(wishId);
    if (!wish) return;
    this.audioEngine.unlock();
    this.soundEffects.playBell();
    const pos = this.wishSystem.getWishScreenPosition(
      wishId,
      this.camera,
      window.innerWidth,
      window.innerHeight
    );
    this.wishBubble.show(wish, pos);
  }

  _toggleVoiceWish() {
    if (!this._speechSupported) return;
    if (this.controlButtons.states.voiceWishListening) {
      this.voiceCommands.stopSingleWish();
      this.controlButtons.setVoiceWishListening(false);
      return;
    }

    this.controlButtons.setVoiceWishListening(true);
    this.toast.show('请说出你的圣诞愿望…', 2200);
    this.voiceCommands.startSingleWish({
      onInterim: (text) => {
        this.controlButtons.setWishInputText(text);
      },
      onResult: (text) => {
        this.controlButtons.setWishInputText(text);
        this.controlButtons.toggleHelp(false);
        this._submitWish(text);
      },
      onError: (_code, msg) => {
        if (msg) this.toast.show(msg, 2800);
      },
      onEnd: () => {
        this.controlButtons.setVoiceWishListening(false);
      }
    });
  }

  _onPasswordOpen() {
    if (this.state !== APP_STATES.GATE) return;
    this.entryHint.classList.add('is-hidden');

    // 将镜头目标微微下移并略微后撤，让轻浮礼盒含蝴蝶结完整居中偏上，同时确保下方密码卡片顶部距礼盒底部 >= 24px
    const startPos = this.camera.position.clone();
    const startTarget = this._gateLookTarget.clone();
    const isNarrow = window.innerWidth <= 680;
    const endPos = new THREE.Vector3(0, isNarrow ? 0.62 : 0.64, isNarrow ? 3.22 : 2.96);
    const endTarget = new THREE.Vector3(0, isNarrow ? -0.02 : 0.02, 0.42);

    this.cameraTweens.clear();
    this.cameraTweens.to({
      duration: 0.36,
      easing: Easings.easeInOutCubic,
      onUpdate: (eased) => {
        if (this.state !== APP_STATES.GATE) return;
        this.camera.position.lerpVectors(startPos, endPos, eased);
        this._gateLookTarget.lerpVectors(startTarget, endTarget, eased);
        this.camera.lookAt(this._gateLookTarget);
      }
    });
  }

  _onPasswordClose(fromSuccess = false) {
    if (fromSuccess || this.state !== APP_STATES.GATE) return;
    this.entryHint.classList.remove('is-hidden');

    const startPos = this.camera.position.clone();
    const startTarget = this._gateLookTarget.clone();
    const endPos = new THREE.Vector3(...CONFIG.camera.entryPos);
    const endTarget = new THREE.Vector3(...CONFIG.camera.entryTarget);

    this.cameraTweens.clear();
    this.cameraTweens.to({
      duration: 0.34,
      easing: Easings.easeInOutCubic,
      onUpdate: (eased) => {
        if (this.state !== APP_STATES.GATE) return;
        this.camera.position.lerpVectors(startPos, endPos, eased);
        this._gateLookTarget.lerpVectors(startTarget, endTarget, eased);
        this.camera.lookAt(this._gateLookTarget);
      }
    });
  }

  _startTransition() {
    if (this.state !== APP_STATES.GATE) return;
    this.state = APP_STATES.TRANSITION;
    this.cameraTweens.clear();
    this.entryHint.classList.add('is-hidden');
    this.giftRaycaster.setEnabled(false);
    this.transitionDirector.start(this._gateLookTarget);
  }

  _enterMainScene() {
    this.state = APP_STATES.MAIN;
    if (!this.aurora._userLocked) {
      this._auroraBaseBrightness = CONFIG.aurora.defaultBrightness;
      this._auroraCurrent = CONFIG.aurora.defaultBrightness;
      this.aurora.setAuroraBrightness(CONFIG.aurora.defaultBrightness);
      this.controlButtons.setAuroraBrightnessUI(CONFIG.aurora.defaultBrightness);
      if (this.auroraSlider) {
        this.auroraSlider.setValue(CONFIG.aurora.defaultBrightness);
      }
    }
    this.aurora.setMountainReveal(1);
    this.starfield.setMeteorsEnabled(true);
    this.wishSystem.starsGroup.visible = true;
    this.orbitController.activateMainView(
      window.innerWidth / Math.max(1, window.innerHeight),
      window.innerHeight
    );
    this.sceneInteractor.setEnabled(true);
    // 确保「跳过」按钮在进入主场景前已完成淡出并移除，绝不与主界面右下角按钮同时出现
    if (this.skipButton && !this.skipButton.isRemoved()) {
      this.skipButton.removeImmediate();
    }
    this.controlButtons.show();
    if (this.auroraSlider) {
      this.auroraSlider.show();
    }
    this._markUiActive();
    // 特性检测启用屏幕常亮（不支持时自动静默忽略）
    this.wakeLock.acquire();
    // 阶段 4：进入主场景后音乐按钮轻轻闪烁 8 秒作提示
    this.controlButtons.triggerMusicHintBlink(CONFIG.audio.musicHintBlinkMs);

    // 成树稳定后自动播放一次完整的「祝福时刻」，随后常驻留白在树右侧
    if (this._greetingAutoTimer) clearTimeout(this._greetingAutoTimer);
    this._greetingAutoTimer = setTimeout(() => {
      if (this.state === APP_STATES.MAIN && !this._disposed) {
        this.playGreetingMoment({ silent: true });
      }
    }, GREETING.autoPlayDelayMs ?? 1100);

    // 场景稳定 3 秒后在 requestIdleCallback 中预热 Web Worker（WASM + 模型，绝不碰摄像头权限）+ 后台预解码大图
    if (this._idlePreloadTimer) clearTimeout(this._idlePreloadTimer);
    this._idlePreloadTimer = setTimeout(() => {
      if (this.state === APP_STATES.MAIN && !this._disposed) {
        this.cameraController.preloadInIdle();
        this._photosLoadedPromise.then(() => {
          if (!this._disposed) {
            this.photoLightbox.scheduleIdlePredecode(this.photoGallery.getPhotos());
          }
        });
      }
    }, CONFIG.gestures.idlePreloadDelayMs ?? 3000);

    if (this._hintTimer) clearTimeout(this._hintTimer);
    this._hintTimer = setTimeout(() => {
      if (this.state !== APP_STATES.MAIN) return;
      if (detectInAppBrowser() && !this._inAppNoticeShown) {
        this._inAppNoticeShown = true;
        this.toast.show('点右上角在浏览器打开，体验完整版', 3800);
      } else {
        this.toast.show('点右下角的按钮，开启互动', 2400);
      }
    }, 1000);

    // 首次进入主场景后展示底部安全区上方 >=24px 的轻提示（不压树底礼盒），4 秒后自动淡出
    if (!this._photoHintShownOnce) {
      this._photoHintShownOnce = true;
      if (this._photoHintTimer) clearTimeout(this._photoHintTimer);
      this._photoHintTimer = setTimeout(() => {
        if (this.state === APP_STATES.MAIN && !this._albumMode && !this.photoLightbox.isOpen) {
          this.photoZoomHint.classList.add('is-visible');
          if (this._photoHintHideTimer) clearTimeout(this._photoHintHideTimer);
          this._photoHintHideTimer = setTimeout(() => {
            this.photoZoomHint.classList.remove('is-visible');
          }, 4000);
        }
      }, CONFIG.photos.hintDelayMs ?? 4000);
    }
  }

  /**
   * 播放（或重播）树右侧完整「祝福时刻」
   */
  playGreetingMoment({ silent = false, fromGesture = false } = {}) {
    if (this.state !== APP_STATES.MAIN) return;
    if (!silent) {
      this.audioEngine.unlock();
      this.soundEffects.playThumbsUp();
    }
    if (!fromGesture) {
      this.tree.triggerTopperHeartBurst();
    }
    this.greetingOverlay.play();
  }

  _markUiActive() {
    this._lastUiActivityMs = performance.now();
    if (this._uiIdle) {
      this._uiIdle = false;
      this.rootEl.classList.remove('is-ui-idle');
    }
  }

  _updateImmersiveIdleState() {
    const canFade =
      this.state === APP_STATES.MAIN &&
      !this.controlButtons.helpOpen &&
      !this.photoLightbox.isOpen &&
      !this.selfieModal.isOpen &&
      !this.selfieModal.isBusy &&
      !this.wishBubble.visible;

    const shouldIdle = canFade && performance.now() - this._lastUiActivityMs >= 4000;
    if (shouldIdle !== this._uiIdle) {
      this._uiIdle = shouldIdle;
      this.rootEl.classList.toggle('is-ui-idle', shouldIdle);
    }

    // 炸开星云、看大图或拍合照时让祝福语优雅退让，回到主树自动恢复
    const suppressGreeting =
      this._explodeMode !== 'tree' ||
      this.photoLightbox.isOpen ||
      this.selfieModal.isOpen ||
      this.selfieModal.isBusy;
    this.greetingOverlay.setSuppressed(suppressGreeting);
  }

  _hidePhotoZoomHint() {
    if (this._photoHintTimer) {
      clearTimeout(this._photoHintTimer);
      this._photoHintTimer = null;
    }
    if (this._photoHintHideTimer) {
      clearTimeout(this._photoHintHideTimer);
      this._photoHintHideTimer = null;
    }
    this.photoZoomHint.classList.remove('is-visible');
  }

  /**
   * 「相册」按钮与键盘 P 键：一键平滑推近至 0.5·d0 并缓慢自转，再按一次平滑退回默认视距
   */
  toggleAlbumView() {
    if (this.state !== APP_STATES.MAIN || this._cameraFlying || this.photoLightbox.isOpen) return;
    this._hidePhotoZoomHint();

    const nextAlbum = !this._albumMode;
    this._albumMode = nextAlbum;
    this.controlButtons.setAlbumActive(nextAlbum);

    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const defaultPose = this.orbitController.getResponsiveMainPose(aspect);
    const targetPose = {
      position: defaultPose.position.clone(),
      target: defaultPose.target.clone()
    };

    if (nextAlbum) {
      const ratio = CONFIG.photos.albumZoomRatio ?? 0.50;
      const d0 = defaultPose.position.distanceTo(defaultPose.target);
      const albumDist = d0 * ratio;
      // 保持精确 0.50·d0 距离，镜头略抬平对准树冠中段（18%–80% 照片区），让 >= 6 张相框同时完整入画
      const dir = defaultPose.position.clone().sub(defaultPose.target);
      dir.y *= 0.22;
      dir.normalize().multiplyScalar(albumDist);
      targetPose.target.set(0, 5.45, 0);
      targetPose.position.copy(targetPose.target).add(dir);
    }

    this._cameraFlying = true;
    this.orbitController.setEnabled(false);

    const startPos = this.camera.position.clone();
    const startTarget = this.orbitController.controls.target.clone();
    const curTarget = new THREE.Vector3();

    this.cameraTweens.clear();
    this.cameraTweens.to({
      duration: nextAlbum ? 0.85 : 0.75,
      easing: Easings.easeInOutCubic,
      onUpdate: (eased) => {
        this.camera.position.lerpVectors(startPos, targetPose.position, eased);
        curTarget.lerpVectors(startTarget, targetPose.target, eased);
        this.orbitController.controls.target.copy(curTarget);
        this.camera.lookAt(curTarget);
      },
      onComplete: () => {
        this._cameraFlying = false;
        if (this.state === APP_STATES.MAIN && !this.photoLightbox.isOpen) {
          this.orbitController.setEnabled(true);
          this.orbitController.controls.update();
        }
      }
    });
  }

  _computeZoomRatio() {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const defaultPose = this.orbitController.getResponsiveMainPose(aspect);
    const defaultDist = Math.max(1, defaultPose.position.distanceTo(defaultPose.target));
    const currentDist = this.camera.position.distanceTo(this.orbitController.controls.target);
    return currentDist / defaultDist;
  }

  _handlePhotoClick(index) {
    if (this.state !== APP_STATES.MAIN || this._cameraFlying || this.photoLightbox.isOpen) return;
    this._hidePhotoZoomHint();
    this.wishBubble.hide();
    this.controlButtons.toggleHelp(false);
    const flyPose = this.photoGallery.getCardFlyPose(index);
    if (!flyPose) return;

    // 1) 在隐藏树上卡片前精确记录它在屏幕上的像素矩形（供 0.4s 共享元素放大起点）
    const sourceRect = this.photoGallery.getCardScreenRect(index, this.camera);

    this._cameraFlying = true;
    this._savedCameraPose = {
      position: this.camera.position.clone(),
      target: this.orbitController.controls.target.clone(),
      zoomRatio: this._computeZoomRatio()
    };

    this.orbitController.setEnabled(false);
    this.sceneInteractor.setEnabled(false);
    this.photoGallery.setForceReveal(1);

    // 2) 立即隐藏树上对应的 3D 卡片，杜绝过渡期间浮层大图与树上小卡片同时出现造成叠影
    this.photoGallery.setHiddenCardIndex(index);
    this.tree.setBackgroundDimmed(true);

    // 3) 打开大图后立即开启 1 秒手势保护期并清空握拳计时，彻底杜绝刚打开就被手势抖动或误判自动退出
    this._lightboxOpenProtectUntil =
      performance.now() + (CONFIG.gestures.explode?.lightboxOpenProtectSec ?? 1.0) * 1000;
    this.cameraController.classifier.resetLightboxCloseCandidate();

    // 4) 镜头飞行（0.4s）与浮层共享元素放大（0.4s）严格同步，绝不先后叠加
    const openDurationSec = 0.4;
    this.photoLightbox.open(this.photoGallery.getPhotos(), index, {
      sourceRect,
      durationMs: Math.round(openDurationSec * 1000)
    });

    const startPos = this.camera.position.clone();
    const startTarget = this.orbitController.controls.target.clone();
    const curTarget = new THREE.Vector3();

    this.cameraTweens.clear();
    this.cameraTweens.to({
      duration: openDurationSec,
      easing: Easings.easeInOutCubic,
      onUpdate: (eased) => {
        this.camera.position.lerpVectors(startPos, flyPose.position, eased);
        curTarget.lerpVectors(startTarget, flyPose.target, eased);
        this.orbitController.controls.target.copy(curTarget);
        this.camera.lookAt(curTarget);
      },
      onComplete: () => {
        this._cameraFlying = false;
      }
    });
  }

  _onLightboxIndexChange(index) {
    // 切换照片时取消未完成的飞近补间，同步隐藏新照片对应的树上卡片，并移动背景镜头对准新照片
    this.cameraTweens.clear();
    this._cameraFlying = false;
    this.photoGallery.setHiddenCardIndex(index);
    const flyPose = this.photoGallery.getCardFlyPose(index);
    if (flyPose) {
      this.camera.position.copy(flyPose.position);
      this.orbitController.controls.target.copy(flyPose.target);
      this.camera.lookAt(flyPose.target);
    }
  }

  _onLightboxCloseStart(index) {
    // 保持当前卡片在 0.3s 缩回期间始终隐藏，等缩回结束才恢复树上显示
    this.photoGallery.setHiddenCardIndex(index);
    const closeDurationSec = 0.3;

    if (!this._savedCameraPose) {
      const fallbackRect = this.photoGallery.getCardScreenRect(index, this.camera);
      return { targetRect: fallbackRect, durationMs: Math.round(closeDurationSec * 1000) };
    }

    const backPose = this._savedCameraPose;
    this._savedCameraPose = null;
    this._cameraFlying = true;

    // 预测相机回到原位后该卡片所在的屏幕位置与大小，浮层大图同步 0.3s 精准缩回原位
    const targetRect = this.photoGallery.getCardScreenRectAtPose(
      index,
      this.camera,
      backPose.position,
      backPose.target,
      backPose.zoomRatio
    );

    const startPos = this.camera.position.clone();
    const startTarget = this.orbitController.controls.target.clone();
    const curTarget = new THREE.Vector3();

    this.cameraTweens.clear();
    this.cameraTweens.to({
      duration: closeDurationSec,
      easing: Easings.easeInOutCubic,
      onUpdate: (eased) => {
        this.camera.position.lerpVectors(startPos, backPose.position, eased);
        curTarget.lerpVectors(startTarget, backPose.target, eased);
        this.orbitController.controls.target.copy(curTarget);
        this.camera.lookAt(curTarget);
      },
      onComplete: () => {
        this._cameraFlying = false;
      }
    });

    return {
      targetRect,
      durationMs: Math.round(closeDurationSec * 1000)
    };
  }

  _onLightboxCloseComplete() {
    // 浮层大图完全缩回后再恢复树上/星尘对应卡片与交互，实现无缝交接零叠影
    this._clearLightboxDwell();
    this._clearPointDwell();
    this.gestureBanner.hidePointer();
    this.photoGallery.setHiddenCardIndex(-1);
    this.photoGallery.setForceReveal(null);
    this.tree.setBackgroundDimmed(false);
    this._cameraFlying = false;
    // 关闭后给短暂缓冲，防止指尖正好停在刚关闭的卡片位置导致立刻二次弹开
    this._photoCloseGraceUntil =
      performance.now() + (CONFIG.gestures.explode?.postLightboxGraceSec ?? 0.45) * 1000;

    if (this.state === APP_STATES.MAIN) {
      if (this._isInExplodedState()) {
        this._lastExplodedActivityMs = performance.now();
      }
      this.orbitController.setCosmicMode(this._isInExplodedState());
      this.orbitController.setEnabled(true);
      this.orbitController.controls.update();
      this.sceneInteractor.setEnabled(true);
    }
  }

  _bindEvents() {
    this._onResize = () => {
      const w = window.innerWidth;
      const h = Math.max(1, window.innerHeight);
      const aspect = w / h;
      this.camera.aspect = aspect;
      this.orbitController.syncResponsiveFov(aspect, h);
      this.camera.updateProjectionMatrix();
      this.postProcess.resize(w, h);
      this.tree.setViewportSize(w, h);
      if (this.crystalShards) {
        this.crystalShards.setViewportSize(w, h, this.camera.fov);
      }
      if (this.santa && typeof this.santa.setViewportSize === 'function') {
        this.santa.setViewportSize(w, h);
      }
      this.aurora.resize(w, h);
      this.starfield.resize(w, h);
      this.noelPanel._syncVisibility();
      this.orbitController.syncDistanceBounds(aspect, h);

      if (
        this.state === APP_STATES.MAIN &&
        !this.orbitController.isUserInteracting() &&
        !this._cameraFlying &&
        !this.photoLightbox.isOpen
      ) {
        const pose = this.orbitController.getResponsiveMainPose(aspect, h);
        const ratio = this._albumMode ? (CONFIG.photos.albumZoomRatio ?? 0.50) : 1.0;
        const dir = pose.position.clone().sub(pose.target);
        this.camera.position.copy(pose.target).addScaledVector(dir, ratio);
        this.orbitController.controls.target.copy(pose.target);
        this.orbitController.controls.update();
      }
    };

    this._onOrientationChange = () => {
      setTimeout(() => {
        if (!this._disposed) this._onResize();
      }, 120);
    };

    // 禁止 iOS Safari 页面级双指手势缩放（保留画布内部双指缩放与输入框自由操作）
    this._onGestureStart = (e) => {
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
        e.preventDefault();
      }
    };

    this._onKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape' && this.gestureBanner.isOnboardingOpen) {
        this.gestureBanner.hideOnboarding();
        return;
      }
      if (e.key === 'Escape' && this.controlButtons.helpOpen && !this.photoLightbox.isOpen) {
        this.controlButtons.toggleHelp(false);
        return;
      }
      const tag = e.target && e.target.tagName ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;

      // ?debug=1 模式下优先响应手势模拟快捷键（O/F/P/W/Z+上下键/I/T/V/H）
      if (this._handleDebugGestureKey(e)) {
        return;
      }

      if ((e.key === 'p' || e.key === 'P') && this.state === APP_STATES.MAIN && !this.photoLightbox.isOpen) {
        e.preventDefault();
        this.toggleAlbumView();
      }
    };

    this._onBellEvent = () => {
      this.soundEffects.playBell();
    };

    this._onVisibilityChange = () => {
      const hidden = document.hidden;
      this._paused = hidden;
      this.audioEngine.setBackgroundPaused(hidden);
      this.musicPlayer.setBackgroundPaused(hidden);
      this.cameraController.setPaused(hidden);
      this.wakeLock.onVisibilityChange(hidden);
      if (hidden) {
        if (this._micUserEnabled && !this.musicPlayer.isPlaying) {
          this.micAnalyzer.pause();
          this.voiceCommands.pause();
        }
        this.transitionDirector.pause();
        if (this._rafId) {
          cancelAnimationFrame(this._rafId);
          this._rafId = 0;
        }
      } else {
        if (this._micUserEnabled && !this.musicPlayer.isPlaying) {
          this.micAnalyzer.resume();
          this.voiceCommands.resume();
        }
        this._lastFrameMs = performance.now();
        this.qualityMonitor.resetStreak();
        this.transitionDirector.resume();
        if (!this._rafId) {
          this._rafId = requestAnimationFrame(this._loop);
        }
      }
    };

    this._onPageHide = () => {
      this.dispose();
    };

    // 炸开态触摸/鼠标拖拽拨动星空时同步推开路径星尘并带动悬浮照片轻微位移
    this._onCanvasPointerDown = (e) => {
      if (this._isInExplodedState()) {
        this._lastExplodedActivityMs = performance.now();
        this._touchSwipePrev = { x: e.clientX, y: e.clientY, t: performance.now() };
      }
    };
    this._onCanvasPointerMove = (e) => {
      if (!this._isInExplodedState() || !this._touchSwipePrev) return;
      const now = performance.now();
      const dtSec = Math.max(0.016, Math.min(0.12, (now - this._touchSwipePrev.t) / 1000));
      const dx = e.clientX - this._touchSwipePrev.x;
      const dy = e.clientY - this._touchSwipePrev.y;
      if (Math.hypot(dx, dy) >= 2) {
        const vxNorm = dx / Math.max(1, window.innerWidth) / dtSec;
        const vyNorm = dy / Math.max(1, window.innerHeight) / dtSec;
        this._applyCosmicSwipeWave(e.clientX, e.clientY, vxNorm * 0.55, vyNorm * 0.55);
        this._lastExplodedActivityMs = now;
        this._touchSwipePrev = { x: e.clientX, y: e.clientY, t: now };
      }
    };
    this._onCanvasPointerUp = () => {
      this._touchSwipePrev = null;
    };

    this._onUiActivity = () => {
      this._markUiActive();
    };

    this.canvas.addEventListener('pointerdown', this._onCanvasPointerDown, { passive: true });
    window.addEventListener('pointermove', this._onCanvasPointerMove, { passive: true });
    window.addEventListener('pointermove', this._onUiActivity, { passive: true });
    window.addEventListener('pointerdown', this._onUiActivity, { passive: true });
    window.addEventListener('wheel', this._onUiActivity, { passive: true });
    window.addEventListener('keydown', this._onUiActivity, { passive: true });
    window.addEventListener('pointerup', this._onCanvasPointerUp, { passive: true });
    window.addEventListener('pointercancel', this._onCanvasPointerUp, { passive: true });

    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onOrientationChange);
    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('bell', this._onBellEvent);
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('beforeunload', this._onPageHide);
    document.addEventListener('visibilitychange', this._onVisibilityChange);
    document.addEventListener('gesturestart', this._onGestureStart, { passive: false });
  }

  _getActiveEffectsList() {
    const list = [];
    if (this._explodeMode !== 'tree') list.push(`炸开(${this._explodeMode})`);
    if (!this._lightsOn) list.push('熄灯');
    if (this._tierLightAnim) list.push(this._tierLightAnim.direction === 'on' ? '点灯扫亮' : '熄灯淡出');
    if (this.snow.getStormBlend() > 0.02) list.push(`暴雪(${Math.round(this.snow.getStormBlend() * 100)}%)`);
    if (this._clapFlash > 0.02 || this._clapPulseAnim) list.push('拍手脉冲');
    if (this._fireworkFlash > 0.02 || this._fireworkTimers.size > 0) list.push('烟花');
    if (this._blowActiveTimer > 0 || this._candleFlickerTimer > 0) list.push('吹气');
    if (this._humActiveTimer > 0 || this._humMix > 0.02) list.push('哼唱');
    if (this.gestureParticles?._effects?.length > 0) {
      for (const fx of this.gestureParticles._effects) list.push(fx.kind);
    }
    if (this.photoGallery?.isCosmicHeartFormationActive?.()) list.push('照片大爱心');
    if (this.selfieModal?.isBusy || this.selfieModal?.isOpen) list.push('比耶合照');
    return list;
  }

  _measureTreeRegionLumaOnce() {
    // 强制渲染最新帧并采样树体中央区域 [32%..68%宽, 14%..88%高] 平均亮度 (0..255)
    try {
      this.aurora.preRender(this.postProcess.renderer);
      this.postProcess.render();
      const gl = this.postProcess.getWebGLContext();
      const w = gl.drawingBufferWidth;
      const h = gl.drawingBufferHeight;
      const x0 = Math.floor(w * 0.32);
      const y0 = Math.floor(h * 0.14);
      const rw = Math.max(8, Math.floor(w * 0.36));
      const rh = Math.max(8, Math.floor(h * 0.74));
      const pixels = new Uint8Array(rw * rh * 4);
      gl.readPixels(x0, y0, rw, rh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let sum = 0;
      let cnt = 0;
      const stride = 4 * 4;
      for (let i = 0; i < pixels.length; i += stride) {
        sum += 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
        cnt += 1;
      }
      return cnt > 0 ? sum / cnt : 0;
    } catch {
      return 0;
    }
  }

  async _measureTreeRegionLuma(samples = 5, intervalMs = 110) {
    let total = 0;
    let valid = 0;
    for (let i = 0; i < samples; i += 1) {
      if (this._disposed) break;
      total += this._measureTreeRegionLumaOnce();
      valid += 1;
      if (i + 1 < samples) {
        await new Promise((r) => setTimeout(r, intervalMs));
      }
    }
    return valid > 0 ? total / valid : 0;
  }

  /**
   * 仅开发模式：全手势自动回归测试（键盘模拟全状态逐个触发 + 关键点分类器链路自检），
   * 输出「手势 / 状态 / 是否触发 / 首次反馈延迟」完整表格，全部项必须为「是」
   */
  async _runGestureRegression() {
    if (!import.meta.env.DEV || this._disposed) return;
    const prevEl = document.getElementById('gesture-reg-out');
    if (prevEl) prevEl.remove();

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const waitFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

    const reportEl = document.createElement('pre');
    reportEl.id = 'gesture-reg-out';
    reportEl.setAttribute('data-done', '0');
    reportEl.style.cssText =
      'position:fixed;top:62px;right:14px;z-index:99;max-width:720px;max-height:78vh;overflow:auto;padding:10px 12px;border-radius:10px;background:rgba(6,6,14,0.92);border:1px solid rgba(255,217,232,0.36);color:#fff2f8;font:11px/1.5 monospace;white-space:pre-wrap;pointer-events:auto;';
    reportEl.textContent = 'Running full gesture regression...';
    this.rootEl.appendChild(reportEl);

    const rows = [];
    const classifierRows = [];
    const renderOut = (status = '') => {
      const kPass = rows.filter((r) => r.triggered).length;
      const cPass = classifierRows.filter((r) => r.triggered).length;
      const header = `[全手势自动回归 | 键盘模拟 ${kPass}/${rows.length} | 识别器链路 ${cPass}/${classifierRows.length}]`;
      const tblA =
        '--- A. 键盘模拟全手势回归 ---\n' +
        '手势 | 状态 | 是否触发 | 首次反馈延迟 | 详情\n' +
        rows
          .map(
            (r) =>
              `${r.gesture} | ${r.state} | ${r.triggered ? '是' : '否'} | ${r.firstFeedbackMs.toFixed(1)}ms | ${r.detail}`
          )
          .join('\n');
      const tblB =
        classifierRows.length > 0
          ? '\n\n--- B. 摄像头 21 点识别链路验证 ---\n' +
            '手势 | 状态 | 是否触发 | 首次预反馈延迟 | 详情\n' +
            classifierRows
              .map(
                (r) =>
                  `${r.gesture} | ${r.state} | ${r.triggered ? '是' : '否'} | ${r.firstFeedbackMs.toFixed(1)}ms | ${r.detail}`
              )
              .join('\n')
          : '';
      reportEl.textContent = `${header}\n${tblA}${tblB}${status ? `\n\n${status}` : ''}`;
    };

    const fireKey = (key, opts = {}) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...opts }));
    };

    const measureKey = async (gesture, stateLabel, key, checkFn, { opts = {}, settleMs = 320, afterFn = null } = {}) => {
      this.gestureBanner.hideBanner();
      await waitFrame();
      const t0 = performance.now();
      fireKey(key, opts);
      let firstFeedbackMs = -1;
      let triggered = false;
      let detail = '';

      // 立即首帧 + 轮询 450ms 检测首个可见反馈（状态条/DOM/状态变更）
      const deadline = t0 + Math.max(240, settleMs);
      while (performance.now() < deadline && !this._disposed) {
        const res = checkFn();
        if (res && res.ok) {
          if (firstFeedbackMs < 0) firstFeedbackMs = performance.now() - t0;
          triggered = true;
          detail = res.detail || 'OK';
          break;
        }
        await waitFrame();
      }
      if (!triggered) {
        const last = checkFn();
        detail = last?.detail || '未检测到触发';
        firstFeedbackMs = performance.now() - t0;
      }
      rows.push({ gesture, state: stateLabel, triggered, firstFeedbackMs, detail });
      renderOut(`测试中: ${gesture} (${stateLabel})`);
      if (afterFn) await afterFn();
    };

    try {
      this._benchNoAutoImplode = true;
      // 模拟真实流程中已在点礼盒时解锁过的音频引擎，避免首项受冷建混响影响
      this.audioEngine.unlock();
      // 确保从干净树态开始
      if (this._explodeMode !== 'tree') {
        this._triggerCosmicImplode();
        await sleep(1100);
      }

      // === Part A: 键盘模拟全部手势（每个手势在它定义的状态下各一次） ===
      // 1. 挥手 (W) - 树态
      await measureKey(
        '挥手 (W)',
        '树态',
        'w',
        () => {
          const banner = this.gestureBanner.banner.textContent || '';
          const ok = Math.abs(this.tree.uniforms.uWind.value) > 0.25 && banner.includes('挥手');
          return { ok, detail: `wind=${this.tree.uniforms.uWind.value.toFixed(2)}, banner=${banner}` };
        },
        { settleMs: 260, afterFn: () => sleep(450) }
      );

      // 2. 双手比心 (H) - 树态
      await measureKey(
        '双手比心 (H)',
        '树态',
        'h',
        () => {
          const hasHeart = this.gestureParticles._effects.some((fx) => fx.kind === 'centerHeart');
          const ok = hasHeart && this.gestureBanner.banner.classList.contains('is-visible');
          return { ok, detail: `centerHeart=${hasHeart}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 260, afterFn: () => sleep(700) }
      );

      // 3. 双手合十 (P) - 树态
      await measureKey(
        '双手合十 (P)',
        '树态',
        'p',
        () => {
          const ok = Boolean(this.tree._prayerAnim) && (this.gestureBanner.banner.textContent || '').includes('合手');
          return { ok, detail: `prayerAnim=${Boolean(this.tree._prayerAnim)}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 260, afterFn: () => sleep(900) }
      );

      // 4. 竖大拇指 (T) - 树态
      await measureKey(
        '竖大拇指 (T)',
        '树态',
        't',
        () => {
          const ok = Boolean(this.tree._heartBurstAnim) && (this.gestureBanner.banner.textContent || '').includes('竖大拇指');
          return { ok, detail: `topperBurst=${Boolean(this.tree._heartBurstAnim)}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 260, afterFn: () => sleep(550) }
      );

      // 5. 食指指向挂球 (I) - 树态
      const beforeDyn = this.ornaments?._dynamicBaubles?.length ?? 0;
      await measureKey(
        '食指指向挂球 (I)',
        '树态',
        'i',
        () => {
          const curDyn = this.ornaments?._dynamicBaubles?.length ?? 0;
          const banner = this.gestureBanner.banner.textContent || '';
          const ok = (curDyn > beforeDyn || banner.includes('玻璃球')) && this._currentGestureLabel === '食指指向';
          return { ok, detail: `dynBaubles=${beforeDyn}->${curDyn}, banner=${banner}` };
        },
        { settleMs: 260, afterFn: () => sleep(350) }
      );

      // 6. 捏合缩放 (Z + ArrowUp) - 树态
      fireKey('z');
      await waitFrame();
      const zoomBefore = this._computeZoomRatio();
      await measureKey(
        '捏合缩放 (Z+↑)',
        '树态',
        'ArrowUp',
        () => {
          const zNow = this._computeZoomRatio();
          const ok = this._currentGestureLabel === '捏合拉近' && zNow < zoomBefore - 0.002;
          return { ok, detail: `zoom=${zoomBefore.toFixed(3)}->${zNow.toFixed(3)}` };
        },
        { settleMs: 360 }
      );

      // 7. 手掌平移旋转 (Z + ArrowRight) - 树态
      await measureKey(
        '手掌旋转 (Z+→)',
        '树态',
        'ArrowRight',
        () => {
          const vel = this.orbitController._gestureYawVelocity || 0;
          const ok = this._currentGestureLabel === '手掌旋转' && Math.abs(vel) > 0.1;
          return { ok, detail: `yawVel=${vel.toFixed(2)}` };
        },
        {
          settleMs: 260,
          afterFn: async () => {
            fireKey('ArrowDown');
            fireKey('z');
            await sleep(300);
          }
        }
      );

      // 8. 张开手炸开 (O) - 树态 -> 炸开态
      await measureKey(
        '张开手炸开 (O)',
        '树态→炸开态',
        'o',
        () => {
          const ok = (this._explodeMode === 'exploding' || this._explodeMode === 'exploded') && this.gestureBanner.banner.classList.contains('is-visible');
          return { ok, detail: `mode=${this._explodeMode}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 300, afterFn: () => sleep(1250) }
      );

      // 9. 挥手扫星尘与卡片 (W) - 炸开态
      await measureKey(
        '挥手扫星尘卡片 (W)',
        '炸开态',
        'w',
        () => {
          const hasWave = Boolean(this.photoGallery._cosmicWaveAnim) && this.tree._fingerPushVel.length() > 0.5;
          const banner = this.gestureBanner.banner.textContent || '';
          return { ok: hasWave && banner.includes('星尘拂浪'), detail: `cardWave=${Boolean(this.photoGallery._cosmicWaveAnim)}, banner=${banner}` };
        },
        { settleMs: 260, afterFn: () => sleep(950) }
      );

      // 10. 双手比心照片排大爱心 (H) - 炸开态（加分项）
      await measureKey(
        '双手比心照片排爱心 (H)',
        '炸开态',
        'h',
        () => {
          const forming = this.photoGallery.isCosmicHeartFormationActive();
          const banner = this.gestureBanner.banner.textContent || '';
          return { ok: forming && banner.includes('照片成心'), detail: `heartForm=${forming}, banner=${banner}` };
        },
        { settleMs: 260, afterFn: () => sleep(1300) }
      );

      // 11. 食指星空滑动 (ArrowRight) - 炸开态
      await measureKey(
        '食指星空滑动 (→)',
        '炸开态',
        'ArrowRight',
        () => {
          const ok = this._currentGestureLabel === '星空滑动';
          return { ok, detail: `label=${this._currentGestureLabel}` };
        },
        { settleMs: 240, afterFn: () => sleep(300) }
      );

      // 12. 食指停留打开照片 (I) - 炸开态 -> 大图态
      await measureKey(
        '食指停留选图 (I)',
        '炸开态→大图态',
        'i',
        () => {
          const ok = Boolean(this._debugDwellAnim) && (this.gestureBanner.banner.textContent || '').includes('停留');
          return { ok, detail: `dwellAnim=${Boolean(this._debugDwellAnim)}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 260, afterFn: () => sleep(1900) } // 0.75s 停留 + 1.05s 打开保护期
      );

      // 13. 握拳关闭大图 (F) - 大图态 -> 炸开态
      await measureKey(
        '握拳关闭大图 (F)',
        '大图态→炸开态',
        'f',
        () => {
          const ok = !this.photoLightbox.isOpen && (this.gestureBanner.banner.textContent || '').includes('关闭照片');
          return { ok, detail: `lightboxOpen=${this.photoLightbox.isOpen}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 360, afterFn: () => sleep(550) }
      );

      // 14. 比耶合照 (V) - 炸开态（验证倒计时启动并关闭）
      await measureKey(
        '比耶合照 (V)',
        '炸开态',
        'v',
        () => {
          const ok = this.selfieModal.isBusy && (this.gestureBanner.banner.textContent || '').includes('比耶');
          return { ok, detail: `selfieBusy=${this.selfieModal.isBusy}, banner=${this.gestureBanner.banner.textContent}` };
        },
        {
          settleMs: 320,
          afterFn: async () => {
            // 等待合照完成并关闭浮层（最多 6.5s）
            const tStop = performance.now() + 6500;
            while (performance.now() < tStop && !this._disposed) {
              if (this.selfieModal.isOpen) {
                this.selfieModal.close();
                break;
              }
              await sleep(150);
            }
            await sleep(450);
          }
        }
      );

      // 15. 握拳凝聚收回 (F) - 炸开态 -> 树态
      await measureKey(
        '握拳收回成树 (F)',
        '炸开态→树态',
        'f',
        () => {
          const ok = (this._explodeMode === 'imploding' || this._explodeMode === 'tree') && this.gestureBanner.banner.classList.contains('is-visible');
          return { ok, detail: `mode=${this._explodeMode}, banner=${this.gestureBanner.banner.textContent}` };
        },
        { settleMs: 300, afterFn: () => sleep(1150) }
      );

      // === Part B: 摄像头 21 点识别分类器全链路验证（验证阈值与 <120ms 预反馈） ===
      const mkOpenHand = (cx = 0.5, cy = 0.5) => {
        const rx = 1 - cx;
        return Array.from({ length: 21 }, (_, i) => {
          if (i === 0) return { x: rx, y: cy + 0.16, z: 0 };
          if (i === 5) return { x: rx - 0.06, y: cy + 0.01, z: 0 };
          if (i === 9) return { x: rx, y: cy, z: 0 };
          if (i === 13) return { x: rx + 0.055, y: cy + 0.015, z: 0 };
          if (i === 17) return { x: rx + 0.10, y: cy + 0.045, z: 0 };
          if (i === 4) return { x: rx - 0.14, y: cy + 0.05, z: 0 };
          if (i === 2) return { x: rx - 0.07, y: cy + 0.09, z: 0 };
          if (i === 6) return { x: rx - 0.07, y: cy - 0.08, z: 0 };
          if (i === 8) return { x: rx - 0.08, y: cy - 0.18, z: 0 };
          if (i === 10) return { x: rx, y: cy - 0.09, z: 0 };
          if (i === 12) return { x: rx, y: cy - 0.20, z: 0 };
          if (i === 14) return { x: rx + 0.06, y: cy - 0.08, z: 0 };
          if (i === 16) return { x: rx + 0.07, y: cy - 0.17, z: 0 };
          if (i === 18) return { x: rx + 0.11, y: cy - 0.04, z: 0 };
          if (i === 20) return { x: rx + 0.13, y: cy - 0.12, z: 0 };
          return { x: rx, y: cy + 0.04, z: 0 };
        });
      };

      const mkHeartHands = () => {
        // 两手拇指尖距 0.04 (<0.08)，食指尖距 0.05 (<0.10)，食指高于拇指 Δy=0.09
        const left = mkOpenHand(0.36, 0.56);
        const right = mkOpenHand(0.64, 0.56);
        left[4] = { x: 1 - 0.48, y: 0.54, z: 0 };
        right[4] = { x: 1 - 0.52, y: 0.54, z: 0 };
        left[8] = { x: 1 - 0.475, y: 0.45, z: 0 };
        right[8] = { x: 1 - 0.525, y: 0.45, z: 0 };
        return [left, right];
      };

      const mkPrayerHands = () => {
        const left = mkOpenHand(0.46, 0.52);
        const right = mkOpenHand(0.54, 0.52);
        return [left, right];
      };

      const mkVictoryHand = () => {
        const h = mkOpenHand(0.5, 0.52);
        // 蜷起无名指(16)和小指(20)，保留食指(8)+中指(12)成 V
        h[8] = { x: 1 - 0.43, y: 0.30, z: 0 };
        h[12] = { x: 1 - 0.56, y: 0.30, z: 0 };
        h[16] = { x: 1 - 0.52, y: 0.59, z: 0 };
        h[14] = { x: 1 - 0.52, y: 0.54, z: 0 };
        h[20] = { x: 1 - 0.54, y: 0.61, z: 0 };
        h[18] = { x: 1 - 0.54, y: 0.56, z: 0 };
        return [h];
      };

      const mkThumbUpHand = () => {
        // 模拟真实侧掌竖大拇指（掌长仅 0.075，检验不再被 minHandSize 0.095 误杀）
        const cx = 0.5;
        const cy = 0.54;
        const rx = 1 - cx;
        return Array.from({ length: 21 }, (_, i) => {
          if (i === 0) return { x: rx + 0.06, y: cy + 0.045, z: 0 };
          if (i === 9) return { x: rx, y: cy, z: 0 };
          if (i === 5) return { x: rx - 0.01, y: cy - 0.015, z: 0 };
          if (i === 17) return { x: rx + 0.01, y: cy + 0.025, z: 0 };
          if (i === 2) return { x: rx - 0.01, y: cy - 0.03, z: 0 };
          if (i === 4) return { x: rx - 0.015, y: cy - 0.11, z: 0 };
          if (i === 6 || i === 10 || i === 14 || i === 18) return { x: rx - 0.01, y: cy + 0.01, z: 0 };
          if (i === 8 || i === 12 || i === 16 || i === 20) return { x: rx + 0.02, y: cy + 0.02, z: 0 };
          return { x: rx, y: cy, z: 0 };
        });
      };

      const mkFistHand = () => {
        const cx = 0.5;
        const cy = 0.54;
        const rx = 1 - cx;
        return Array.from({ length: 21 }, (_, i) => {
          if (i === 0) return { x: rx, y: cy + 0.14, z: 0 };
          if (i === 9) return { x: rx, y: cy, z: 0 };
          if (i === 5) return { x: rx - 0.04, y: cy + 0.01, z: 0 };
          if (i === 17) return { x: rx + 0.04, y: cy + 0.02, z: 0 };
          if (i === 6 || i === 10 || i === 14 || i === 18) return { x: rx, y: cy + 0.03, z: 0 };
          if (i === 8 || i === 12 || i === 16 || i === 20) return { x: rx, y: cy + 0.06, z: 0 };
          return { x: rx, y: cy + 0.04, z: 0 };
        });
      };

      const clf = this.cameraController.classifier;
      const runClfCase = (label, stateLabel, explodedFlag, expectedType, feedSteps) => {
        clf.reset();
        let gotPreFbMs = -1;
        let fired = false;
        let nowSec = 100.0;
        let lastTel = '';
        for (let s = 0; s < feedSteps.length; s += 1) {
          const step = feedSteps[s];
          const dt = 0.033;
          nowSec += dt;
          const capMs = performance.now() - 12; // 模拟真实 12ms Worker 推理
          const out = clf.process(
            { landmarks: step.landmarks, gestures: step.gestures || [[{ categoryName: 'None', score: 0.2 }]] },
            nowSec,
            dt,
            { exploded: explodedFlag, lightboxOpen: false }
          );
          if (out.charge && out.charge.type === expectedType && gotPreFbMs < 0) {
            gotPreFbMs = performance.now() - capMs;
          }
          if (out.triggeredEvent && out.triggeredEvent.type === expectedType) {
            if (gotPreFbMs < 0) gotPreFbMs = performance.now() - capMs;
            fired = true;
            lastTel = out.telemetry?.reason || 'OK';
            break;
          }
          lastTel = out.telemetry?.reason || '—';
        }
        classifierRows.push({
          gesture: label,
          state: stateLabel,
          triggered: fired,
          firstFeedbackMs: gotPreFbMs >= 0 ? gotPreFbMs : 0,
          detail: lastTel
        });
        renderOut();
      };

      const waveFrames = Array.from({ length: 10 }, (_, i) => ({
        landmarks: [mkOpenHand(0.26 + i * 0.055, 0.50)],
        gestures: [[{ categoryName: 'Open_Palm', score: 0.72 }]]
      }));
      runClfCase('挥手 (21点)', '树态', false, 'wave', waveFrames);
      runClfCase('挥手 (21点)', '炸开态', true, 'wave', waveFrames);

      const heartFrames = Array.from({ length: 14 }, () => ({
        landmarks: mkHeartHands(),
        gestures: [[{ categoryName: 'None', score: 0.2 }], [{ categoryName: 'None', score: 0.2 }]]
      }));
      runClfCase('双手比心 (21点 0.3s)', '树态', false, 'heart', heartFrames);
      runClfCase('双手比心 (21点 0.3s)', '炸开态', true, 'heart', heartFrames);

      const prayerFrames = Array.from({ length: 12 }, () => ({
        landmarks: mkPrayerHands(),
        gestures: [[{ categoryName: 'None', score: 0.2 }], [{ categoryName: 'None', score: 0.2 }]]
      }));
      runClfCase('双手合十 (21点)', '树态', false, 'prayer', prayerFrames);

      const thumbFrames = Array.from({ length: 12 }, () => ({
        landmarks: [mkThumbUpHand()],
        gestures: [[{ categoryName: 'Thumb_Up', score: 0.48 }]]
      }));
      runClfCase('竖大拇指 (21点 侧掌)', '树态', false, 'thumbUp', thumbFrames);

      const vicFrames = Array.from({ length: 12 }, () => ({
        landmarks: mkVictoryHand(),
        gestures: [[{ categoryName: 'Victory', score: 0.49 }]]
      }));
      runClfCase('比耶 (21点)', '树态', false, 'victory', vicFrames);

      const openFrames = Array.from({ length: 15 }, () => ({
        landmarks: [mkOpenHand(0.5, 0.5)],
        gestures: [[{ categoryName: 'Open_Palm', score: 0.85 }]]
      }));
      runClfCase('张开手炸开 (21点 0.35s)', '树态', false, 'openPalm', openFrames);

      const fistFrames = Array.from({ length: 12 }, () => ({
        landmarks: [mkFistHand()],
        gestures: [[{ categoryName: 'Closed_Fist', score: 0.82 }]]
      }));
      runClfCase('握拳收回 (21点)', '炸开态', true, 'implode', fistFrames);

      clf.reset();
    } finally {
      this._benchNoAutoImplode = false;
      renderOut('DONE');
      reportEl.setAttribute('data-done', '1');
    }
  }

  /**
   * 仅开发模式：三种状态各 30 秒基准/验收压测（静止树不开摄像头 / 开摄像头手在画面外 / 炸开星尘态）
   */
  async _runGesturePerfBenchmark(durationSec = 30) {
    if (!import.meta.env.DEV || this._disposed) return;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const reportEl = document.createElement('pre');
    reportEl.id = 'gest-bench-out';
    reportEl.setAttribute('data-done', '0');
    reportEl.style.cssText =
      'position:fixed;top:64px;right:14px;z-index:99;max-width:660px;max-height:76vh;overflow:auto;padding:10px 12px;border-radius:10px;background:rgba(6,6,14,0.9);border:1px solid rgba(255,217,232,0.32);color:#fff2f8;font:11px/1.5 monospace;white-space:pre-wrap;pointer-events:auto;';
    reportEl.textContent = `Running 3-state x ${durationSec}s benchmark...`;
    this.rootEl.appendChild(reportEl);

    // 1. 构造 640×480@30fps 离屏视频流（画面内无手，驱动真实 MediaPipe 推理管线）
    const mockCanvas = document.createElement('canvas');
    mockCanvas.width = 640;
    mockCanvas.height = 480;
    const mockCtx = mockCanvas.getContext('2d');
    let mockFrame = 0;
    const drawMockFrame = () => {
      mockFrame += 1;
      mockCtx.fillStyle = '#090910';
      mockCtx.fillRect(0, 0, 640, 480);
      // 轻微像素变化保证 video.currentTime 持续推进
      mockCtx.fillStyle = `rgb(${(mockFrame % 20) + 10},12,18)`;
      mockCtx.fillRect(0, 0, 4, 4);
    };
    drawMockFrame();
    // 16ms 驱动避免 Windows 15.6ms 定时器量化把 33ms 拖慢到 46.8ms（21Hz），确保测试视频流稳定供给 >=30fps
    const mockTimer = setInterval(drawMockFrame, 16);
    const mockStream = mockCanvas.captureStream(35);

    const rows = [];
    const renderReport = (statusLine = '') => {
      reportEl.textContent =
        `[Gesture Perf Benchmark | ${durationSec}s/state | dpr=${window.devicePixelRatio} | effDpr=${(this.postProcess._dpr ?? 1).toFixed(2)} | resScale=${(this.postProcess.renderScale ?? 1).toFixed(2)}]\n` +
        rows
          .map(
            (r) =>
              `${r.state} | renderFPS=${r.renderFps} | p95=${r.frameP95Ms}ms (workP95=${r.workP95Ms}ms) | recogFPS=${r.recogFps}Hz | infer=${r.inferMs}ms (p95=${r.inferP95Ms}ms) | cursorLat=${r.cursorLatencyMs}ms | firstFb=${r.gestureFirstFeedbackMs}ms | longtask=${r.longTaskCount}(max=${r.maxLongTaskMs}ms) | tier=${r.tier} | note=${r.note}`
          )
          .join('\n') +
        (statusLine ? `\n${statusLine}` : '');
    };

    const runWindow = async (label, noteOrFn = '') => {
      this.perfMetrics.resetWindow();
      const tEnd = performance.now() + durationSec * 1000;
      while (performance.now() < tEnd && !this._disposed) {
        const left = Math.max(0, Math.ceil((tEnd - performance.now()) / 1000));
        renderReport(`Measuring [${label}]... ${left}s left`);
        await sleep(500);
      }
      if (this._disposed) return;
      const snap = this.perfMetrics.getSnapshot();
      const note = typeof noteOrFn === 'function' ? noteOrFn() : noteOrFn;
      rows.push({
        state: label,
        ...snap,
        tier: this.qualityTier,
        note
      });
      renderReport();
    };

    try {
      this._benchNoAutoImplode = true;
      // 等待主场景 3 秒后的空闲 Worker 预加载完成（最长等待 10 秒），确保验证「启动摄像头无卡顿」
      if (typeof this.cameraController.isPreloaded === 'function') {
        renderReport('Waiting for 3s idle worker preload...');
        for (let w = 0; w < 40 && !this.cameraController.isPreloaded() && !this._disposed; w += 1) {
          await sleep(250);
        }
      }

      // 状态 1：静止树不开摄像头（30s）
      await runWindow('1.静止树不开摄像头', `camera=off,preloaded=${this.cameraController.isPreloaded?.() ?? false}`);
      if (this._disposed) return;

      // 启动摄像头并统计启动期主线程最大卡顿（已预热 Worker 时仅执行 getUserMedia + video.play）
      this.perfMetrics.resetWindow();
      const tCam0 = performance.now();
      const ok = await this.cameraController.start({ customStream: mockStream });
      const camStartWallMs = Number((performance.now() - tCam0).toFixed(1));
      const camStartSnap = this.perfMetrics.getSnapshot();
      const camNote = `ok=${ok},worker=${this.cameraController._workerReady},startWall=${camStartWallMs}ms,startLT=${camStartSnap.longTaskCount},startMaxBlock=${camStartSnap.maxLongTaskMs}ms,delegate=${this.cameraController._delegate || 'CPU'}`;

      // 注入一次含真实推理耗时基准的食指移动 + 张开手起手探测，实测真实端到端光标延迟与一次性手势首个预反馈延迟
      await sleep(600);
      const runLatencyProbe = () => {
        const simInferMs = Math.max(4, this.perfMetrics.inferMs || 9.5);
        const mkHand = (open) =>
          Array.from({ length: 21 }, (_, i) => {
            if (i === 0) return { x: 0.5, y: 0.72, z: 0 };
            if (i === 5) return { x: 0.39, y: 0.52, z: -0.02 };
            if (i === 9) return { x: 0.50, y: 0.49, z: -0.02 };
            if (i === 13) return { x: 0.58, y: 0.52, z: -0.02 };
            if (i === 17) return { x: 0.65, y: 0.56, z: -0.02 };
            if (i === 4) return { x: 0.30, y: 0.56, z: -0.03 };
            if (i === 8) return { x: 0.41, y: 0.25, z: -0.04 };
            if (i === 6) return { x: 0.42, y: 0.39, z: -0.03 };
            if (open) {
              if (i === 12) return { x: 0.50, y: 0.22, z: -0.04 };
              if (i === 10) return { x: 0.50, y: 0.36, z: -0.03 };
              if (i === 16) return { x: 0.59, y: 0.26, z: -0.04 };
              if (i === 14) return { x: 0.58, y: 0.39, z: -0.03 };
              if (i === 20) return { x: 0.67, y: 0.33, z: -0.04 };
              if (i === 18) return { x: 0.66, y: 0.45, z: -0.03 };
            } else {
              if (i === 12 || i === 16 || i === 20) return { x: 0.54, y: 0.58, z: 0 };
              if (i === 10 || i === 14 || i === 18) return { x: 0.54, y: 0.53, z: 0 };
            }
            return { x: 0.5, y: 0.52, z: -0.01 };
          });

        // 1) 探测一次性手势首个预反馈（张开手首帧 -> 充能光环 + 星尘涌动）
        const capOpenMs = performance.now() - simInferMs;
        const openRes = this.cameraController.classifier.process(
          {
            landmarks: [mkHand(true)],
            gestures: [[{ categoryName: 'Open_Palm', score: 0.92 }]],
            handednesses: [[{ categoryName: 'Right', score: 0.95 }]]
          },
          performance.now() / 1000,
          0.033,
          { exploded: false, lightboxOpen: false }
        );
        openRes._meta = { captureMs: capOpenMs, inferMs: simInferMs, doneMs: performance.now() };
        this._onCameraFrameResult(openRes);

        // 2) 探测光标端到端延迟（食指指向 -> 下一渲染帧光标完成 translate3d 跟随）
        setTimeout(() => {
          if (this._disposed) return;
          this.cameraController.classifier.reset();
          const capCurMs = performance.now() - simInferMs;
          for (let f = 0; f < 5; f += 1) {
            const pRes = this.cameraController.classifier.process(
              {
                landmarks: [mkHand(false)],
                gestures: [[{ categoryName: 'Pointing_Up', score: 0.9 }]],
                handednesses: [[{ categoryName: 'Right', score: 0.95 }]]
              },
              performance.now() / 1000 + f * 0.033,
              0.033,
              { exploded: this._isInExplodedState(), lightboxOpen: false }
            );
            pRes._meta = { captureMs: capCurMs, inferMs: simInferMs, doneMs: performance.now() };
            this._onCameraFrameResult(pRes);
          }
          setTimeout(() => {
            if (!this._disposed) {
              this._clearGestureCharge();
              this._cursorState.active = false;
              this.gestureBanner.hidePointer();
            }
          }, 220);
        }, 120);
      };

      // 状态 2：开摄像头手在画面外（30s，末尾 2s 测一次真实输入->首反馈与光标延迟）
      const t2Probe = setTimeout(() => { if (!this._disposed) runLatencyProbe(); }, Math.max(1000, (durationSec - 2) * 1000));
      await runWindow('2.开摄像头手在画面外', () => `${camNote},finalDelegate=${this.cameraController._delegate || 'CPU'}`);
      clearTimeout(t2Probe);
      if (this._disposed) return;

      // 状态 3：炸开星尘态（保持摄像头运行，30s）
      this._triggerCosmicExplode();
      await sleep(1400);
      const t3Probe = setTimeout(() => { if (!this._disposed) runLatencyProbe(); }, Math.max(1000, (durationSec - 2) * 1000));
      await runWindow('3.炸开星尘态', () => `exploded+camera,lowResCosmos=${Boolean(this.tree.lowResCosmosScene?.visible)},delegate=${this.cameraController._delegate || 'CPU'}`);
      clearTimeout(t3Probe);
    } finally {
      this._benchNoAutoImplode = false;
      clearInterval(mockTimer);
      this.cameraController.stop();
      mockStream.getTracks().forEach((t) => t.stop());
      renderReport('DONE');
      reportEl.setAttribute('data-done', '1');
    }
  }

  /**
   * 仅开发模式自动 11 步复现与回归测试序列（可选同时开启真实 canvas.captureStream + MediaRecorder 录屏负载）
   */
  async _runDebugActionSequence({ withRecording = false } = {}) {
    if (!import.meta.env.DEV || this._disposed) return;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const reportEl = document.createElement('pre');
    reportEl.id = 'seq-report-out';
    reportEl.setAttribute('data-done', '0');
    reportEl.style.cssText =
      'position:fixed;top:64px;right:14px;z-index:99;max-width:560px;max-height:70vh;overflow:auto;padding:10px 12px;border-radius:10px;background:rgba(6,6,14,0.88);border:1px solid rgba(255,217,232,0.3);color:#fff2f8;font:11px/1.45 monospace;white-space:pre-wrap;pointer-events:auto;';
    reportEl.textContent = withRecording ? 'Running 11-step sequence (WITH MediaRecorder)...' : 'Running 11-step sequence...';
    this.rootEl.appendChild(reportEl);

    let recorder = null;
    let recStream = null;
    const recChunks = [];
    if (withRecording && typeof this.canvas.captureStream === 'function' && typeof MediaRecorder !== 'undefined') {
      try {
        recStream = this.canvas.captureStream(30);
        recorder = new MediaRecorder(recStream);
        recorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) recChunks.push(ev.data.size);
        };
        recorder.start(500);
      } catch {
        recorder = null;
      }
    }

    const glInfo = (() => {
      try {
        const gl = this.postProcess.getWebGLContext();
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : String(gl.getParameter(gl.RENDERER) || '');
      } catch {
        return 'unknown';
      }
    })();

    const rows = [];
    let baseLuma = 0;
    const record = async (stepName) => {
      const luma = await this._measureTreeRegionLuma(5, 110);
      if (stepName === '0.基线') baseLuma = luma;
      const diffPct = baseLuma > 0.01 ? ((luma - baseLuma) / baseLuma) * 100 : 0;
      const effLight = Number(this._baseLight.toFixed(2));
      const auroraVal = Number(this.aurora?.uniforms?.uBrightness?.value ?? 0);
      const row = {
        step: stepName,
        tier: this.qualityTier,
        particles: this._getVisibleParticlesCount(),
        fxParticles: this._lastFxParticleCount,
        fps: Math.round(this.qualityMonitor.fps),
        lightLevel: effLight,
        auroraLevel: Number(auroraVal.toFixed(2)),
        treeLuma: Number(luma.toFixed(2)),
        lumaDiffPct: `${diffPct >= 0 ? '+' : ''}${diffPct.toFixed(1)}%`,
        effects: this._getActiveEffectsList().join(',') || '无'
      };
      rows.push(row);
      reportEl.textContent =
        `[Mode: ${withRecording ? 'WITH_RECORDING' : 'NORMAL'} | recChunks=${recChunks.length} | dpr=${window.devicePixelRatio} | GPU=${glInfo}]\n` +
        rows
          .map(
            (r) =>
              `${r.step} | tier=${r.tier} | pts=${r.particles} | fxPts=${r.fxParticles} | fps=${r.fps} | light=${r.lightLevel} | aurora=${r.auroraLevel} | luma=${r.treeLuma}(${r.lumaDiffPct}) | fx=${r.effects}`
          )
          .join('\n');
    };

    const fireKey = (key) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    };

    // 0. 稳态基线
    await sleep(1800);
    if (this._disposed) return;
    await record('0.基线');

    // 1. 炸开 -> 结束后等 2.5 秒
    fireKey('o');
    await sleep(1050 + 2500);
    if (this._disposed) return;
    await record('1.炸开');

    // 2. 收回 -> 结束后等 2.5 秒
    fireKey('f');
    await sleep(1050 + 2500);
    if (this._disposed) return;
    await record('2.收回');

    // 3. 熄灯 -> 结束后等 2.5 秒
    fireKey('1');
    await sleep(1100 + 2500);
    if (this._disposed) return;
    await record('3.熄灯');

    // 4. 点灯 -> 结束后等 2.5 秒
    fireKey('2');
    await sleep(1400 + 2500);
    if (this._disposed) return;
    await record('4.点灯');

    // 5. 拍手×3 -> 结束后等 2.5 秒
    fireKey('3');
    await sleep(260);
    fireKey('3');
    await sleep(260);
    fireKey('3');
    await sleep(1000 + 2500);
    if (this._disposed) return;
    await record('5.拍手×3');

    // 6. 烟花 -> 结束后等 2.5 秒
    fireKey('4');
    await sleep(3600 + 2500);
    if (this._disposed) return;
    await record('6.烟花');

    // 7. 下雪 -> 结束后等 2.5 秒
    fireKey('5');
    await sleep(12600 + 2500);
    if (this._disposed) return;
    await record('7.下雪');

    // 8. 吹气 -> 结束后等 2.5 秒
    fireKey('6');
    await sleep(2100 + 2500);
    if (this._disposed) return;
    await record('8.吹气');

    // 9. 哼唱 5 秒（含轻哼低音量 0.25 + 响亮高音 0.88，验证绝不低于基线且静音 2s 后归位）
    for (let s = 0; s < 10; s += 1) {
      if (this._disposed) return;
      const vol = s < 5 ? 0.25 : 0.88;
      const pitch = s / 9;
      this._onMicHum({ volume01: vol, pitchNorm01: pitch });
      await sleep(500);
    }
    await sleep(2500);
    if (this._disposed) return;
    await record('9.哼唱5s');

    // 10. 比心 -> 结束后等 2.5 秒
    fireKey('h');
    await sleep(4800 + 2500);
    if (this._disposed) return;
    await record('10.比心');

    // 11. 比耶合照 -> 等合成弹框后关闭，再等 2.5 秒
    fireKey('v');
    await sleep(4200);
    if (this.selfieModal.isOpen) {
      this.selfieModal.close();
    }
    await sleep(2500);
    if (this._disposed) return;
    await record('11.比耶合照');

    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch {}
    }
    if (recStream) {
      recStream.getTracks().forEach((t) => t.stop());
    }
    reportEl.setAttribute('data-done', '1');
  }

  /**
   * 规则 1：严格限制同时存在的特效粒子总数 <= 20000（绝不削减树体粒子，优先按需动态裁剪地面/飘雪/远景星特效上限）
   */
  _enforceFxParticleCap() {
    const budget = CONFIG.quality.maxSimultaneousFxParticles ?? 20000;
    const fwCount = this.fireworks ? this.fireworks.getActiveParticleCount() : 0;
    const gestureCount = this.gestureParticles ? this.gestureParticles.getActiveParticleCount() : 0;
    const fireflyCount = this.ornaments ? this.ornaments.getActiveFireflyCount() : 0;
    const snowCount = this.snow ? this.snow.getActiveFxParticleCount() : 0;
    const groundCount = this.groundHalo?.group?.visible ? (this.groundHalo.activeCount || 0) : 0;
    const cosmosStarsCount = this.tree ? this.tree.getCosmosStarsActiveCount() : 0;

    const fixedFx = fwCount + gestureCount + fireflyCount;
    let remaining = Math.max(0, budget - fixedFx);

    // 若总特效粒子超限，依次柔性压缩远景星 -> 地面尘 -> 额外飘雪（树体粒子始终 100% 不动）
    const totalRaw = fixedFx + snowCount + groundCount + cosmosStarsCount;
    if (totalRaw > budget) {
      const snowCap = Math.min(snowCount, Math.floor(remaining * 0.45));
      remaining = Math.max(0, remaining - snowCap);
      const groundCap = Math.min(groundCount, Math.floor(remaining * 0.60));
      remaining = Math.max(0, remaining - groundCap);
      const starsCap = Math.min(cosmosStarsCount, remaining);

      this.snow.setParticleCap(snowCap);
      this.groundHalo.setParticleCap(groundCap);
      this.tree.setCosmosStarsCap(starsCap);
    } else {
      this.snow.setParticleCap(Infinity);
      this.groundHalo.setParticleCap(Infinity);
      this.tree.setCosmosStarsCap(Infinity);
    }

    const finalFx =
      fixedFx +
      (this.snow ? this.snow.getActiveFxParticleCount() : 0) +
      (this.groundHalo?.group?.visible ? (this.groundHalo.activeCount || 0) : 0) +
      (this.tree ? this.tree.getCosmosStarsActiveCount() : 0);
    this._lastFxParticleCount = Math.min(budget, finalFx);
    return this._lastFxParticleCount;
  }

  _getVisibleParticlesCount() {
    let total = this.snow.activeCount + this.starfield.activeCount;
    if (this.state === APP_STATES.GATE) {
      total += CONFIG.giftBox.orbitDustCount;
    } else if (this.state === APP_STATES.TRANSITION) {
      total += this.santa.activeCount + this.santa.activeTrailCount + this.tree.getActiveParticleCount();
    } else {
      const fxCount = this.fireworks.getActiveParticleCount();
      total +=
        this.tree.getActiveParticleCount() +
        this.tree.getCosmosStarsActiveCount() +
        (this.crystalShards ? this.crystalShards.getActiveCount() : 0) +
        (this.groundHalo.group.visible ? this.groundHalo.activeCount : 0) +
        this.ornaments.getActiveFireflyCount() +
        fxCount +
        this.gestureParticles.getActiveParticleCount();
    }
    return total;
  }

  _loop(nowMs) {
    if (this._paused || this._contextLost) return;
    this._rafId = requestAnimationFrame(this._loop);

    const frameWorkStartMs = performance.now();
    if (!this._lastFrameMs) {
      this._lastFrameMs = nowMs;
    }
    const rawDtMs = nowMs - this._lastFrameMs;
    const dt = Math.min(0.1, Math.max(0.001, rawDtMs / 1000));
    this._lastFrameMs = nowMs;
    this._elapsed += dt;

    // 双向滞回帧率监测（转场与主场景稳态监测；炸开/收回、大图、比耶合照期间暂停，避免瞬时 GPU 峰值误降档）
    const monitorActive =
      this.state !== APP_STATES.GATE &&
      !this.photoLightbox.isOpen &&
      !this.selfieModal.isBusy &&
      !this.selfieModal.isOpen &&
      this._explodeMode !== 'exploding' &&
      this._explodeMode !== 'imploding';
    this.qualityMonitor.update(dt, monitorActive);
    // 动态分辨率自适应：帧时间连续 1 秒 >20ms 每次下调 0.1（最低 0.75），稳定 5 秒后逐步上调
    this.postProcess.updateDynamicResolution(rawDtMs > 0 ? rawDtMs : dt * 1000, dt, monitorActive);

    const inFullExploded = this._explodeMode === 'exploded';
    this.starfield.update(this._elapsed);
    if (!this.photoLightbox.isOpen) {
      this.aurora.update(this._elapsed, this.camera);
    }
    this.snow.update(this._elapsed, dt);
    if (this.groundHalo.group.visible && !inFullExploded) {
      this.groundHalo.update(this._elapsed);
    }
    if (this.state === APP_STATES.TRANSITION) {
      this.santa.update(this._elapsed);
    }
    if (!inFullExploded) {
      this.giftBox.update(this._elapsed, dt);
    }
    this.tree.update(this._elapsed, dt, this.camera);
    if (this.crystalShards) {
      this.crystalShards.update(this._elapsed, dt, this.tree.group.rotation.y);
    }
    if (this.ornaments.treeDecorGroup.visible && !inFullExploded) {
      this.ornaments.update(this._elapsed, dt, this.camera);
    }
    this.fireworks.update(this._elapsed);
    if (!inFullExploded || this.wishSystem.flightGroup.children.length > 0) {
      this.wishSystem.update(this._elapsed, dt);
    }
    this.gestureParticles.update(dt);
    this.gestureBanner.tickTrail();
    this.cameraTweens.update(dt);
    // 60fps 每帧外推更新指尖光标（不受 30Hz Worker 识别频率限制，带 +40ms 速度外推补偿延迟）
    this._updateExtrapolatedCursor(dt, performance.now());

    // 主场景稳定后分帧预上传照片纹理到 GPU（每帧最多 1 张），彻底避免集中上传卡顿
    if (this.state === APP_STATES.MAIN) {
      this.photoGallery.uploadNextTexture(this.postProcess.renderer);
    }

    // 摄像头手势识别已由 CameraGestureController 独立异步泵调度（与 rAF 渲染解耦，保障桌面 60fps / 手机 >=30fps）

    if (this.state === APP_STATES.TRANSITION) {
      this.transitionDirector.update(dt);
      this.photoGallery.update(this._elapsed, dt, 1.0, this.camera);
    } else if (this.state === APP_STATES.MAIN) {
      // 主场景持续锁定刚体树形、裙摆与装饰锚点；拖动只旋转相机，粒子与装饰绝不散开或变大变白
      this.tree.enforceCanonicalShape();

      // 阶段 4 + 阶段 3：更新统一亮度/声学/极光、宇宙炸开与 20000 特效粒子上限
      this._updateAudioReactive(dt);
      this._updateCosmicExplode(dt);
      this._enforceFxParticleCap();
      this._updateImmersiveIdleState();

      const aspect = window.innerWidth / Math.max(1, window.innerHeight);
      if (!this._cameraFlying && !this.photoLightbox.isOpen) {
        this.orbitController.update(dt, {
          aspect,
          albumMode: this._albumMode
        });
        // 炸开悬浮态暂停树自转，确保悬浮照片稳定方便指尖滑动和停留选中；收回成树后恢复温柔自转
        if (!this.orbitController.isUserInteracting() && this._explodeMode === 'tree') {
          this.tree.rotateBy(CONFIG.tree.autoRotateSpeed * dt);
        }
      }
      const zoomRatio = this._computeZoomRatio();
      if (zoomRatio < 0.68) {
        this._hidePhotoZoomHint();
      }
      if (this._albumMode && !this._cameraFlying && zoomRatio > 0.85) {
        this._albumMode = false;
        this.controlButtons.setAlbumActive(false);
      }
      this.photoGallery.update(
        this._elapsed,
        dt,
        zoomRatio,
        this.camera,
        this.controlButtons.getHelpBlockedRect()
      );

      if (this.wishBubble.visible && this.wishBubble.activeWishId) {
        const starScreen = this.wishSystem.getWishScreenPosition(
          this.wishBubble.activeWishId,
          this.camera,
          window.innerWidth,
          window.innerHeight
        );
        if (starScreen && starScreen.visible) {
          this.wishBubble.updatePosition(starScreen);
        }
      }
    }

    if (!this.photoLightbox.isOpen) {
      this.aurora.preRender(this.postProcess.renderer);
    }
    this.postProcess.render(this._elapsed);

    if (!this._firstFrameFired) {
      this._firstFrameFired = true;
      if (this._onFirstFrame) this._onFirstFrame();
    }

    const frameWorkMs = performance.now() - frameWorkStartMs;
    this.perfMetrics.recordFrame(rawDtMs > 0 ? rawDtMs : dt * 1000, frameWorkMs, nowMs);

    if (this.debugOverlay) {
      this.debugOverlay.update({
        fps: this.perfMetrics.renderFps,
        frameP95Ms: this.perfMetrics.frameP95Ms,
        recogFps: this.perfMetrics.recogFps,
        inferMs: this.perfMetrics.inferMs,
        inputToFeedbackMs: this.perfMetrics.inputToFeedbackMs,
        longTaskCount: this.perfMetrics.longTaskCount,
        renderScale: this.postProcess.renderScale ?? 1.0,
        particles: this._getVisibleParticlesCount(),
        fxParticles: this._lastFxParticleCount,
        tier: this.qualityTier,
        lightLevel: this._baseLight,
        auroraLevel: this.aurora?.uniforms?.uBrightness?.value ?? this._auroraCurrent,
        activeEffects: this._getActiveEffectsList(),
        gesture: this._currentGestureLabel,
        telemetry: this._lastGestureTelemetry
      });
    }
  }

  /**
   * 阶段 4 每帧音频/声学/极光自动联动更新（待机静默时零偏移，完全保持视觉冻结态）
   */
  _updateAudioReactive(dt) {
    // 1. 麦克风分析
    const micRes = this.micAnalyzer.update(dt);
    this._micEnergy = micRes.volume01;

    // 2. 音乐节拍能量自然衰减
    if (this._musicEnergy > 0.001) {
      this._musicEnergy *= Math.exp(-dt * 4.2);
      if (this._musicEnergy < 0.002) this._musicEnergy = 0;
    }
    if (this._musicLightPulse > 0.001) {
      this._musicLightPulse *= Math.exp(-dt * 6.0);
      if (this._musicLightPulse < 0.002) this._musicLightPulse = 0;
    }

    // 3. 暴雪氛围联动（屏幕上沿 0.15 雪雾渐变 + 枝尖/螺旋光带/地面星尘盘积雪闪光）
    const stormBlend = this.snow.getStormBlend();
    const mistAlpha = stormBlend * (CONFIG.snow.topMistMaxAlpha ?? 0.15);
    if (mistAlpha > 0.002) {
      this.snowMistOverlayEl.style.opacity = mistAlpha.toFixed(3);
    } else if (this.snowMistOverlayEl.style.opacity !== '0') {
      this.snowMistOverlayEl.style.opacity = '0';
    }
    this.tree.setSnowSparkle(stormBlend);
    this.groundHalo.setSnowSparkle(stormBlend);

    // 4. 拍手 0.15s 冲峰 -> 0.60s 回落脉冲 + 白金冲击波圆环 + 30% 减峰粉边光 + 1.03× 镜头 0.25s 回弹
    if (this._clapPulseAnim) {
      const ca = this._clapPulseAnim;
      ca.elapsed += dt;
      if (ca.elapsed <= ca.attackSec) {
        const u = ca.elapsed / Math.max(0.01, ca.attackSec);
        this._clapFlash = ca.peakBoost * Easings.easeOutCubic(u);
      } else {
        const d = (ca.elapsed - ca.attackSec) / Math.max(0.05, ca.decaySec);
        if (d >= 1) {
          this._clapFlash = 0;
          this._clapPulseAnim = null;
        } else {
          this._clapFlash = ca.peakBoost * Math.pow(1 - d, 1.55);
        }
      }
    } else if (this._clapFlash > 0.001) {
      this._clapFlash *= Math.exp(-dt * 4.4);
      if (this._clapFlash < 0.002) this._clapFlash = 0;
    }

    for (const sw of this._shockwavePool) {
      if (!sw.active) continue;
      sw.elapsed += dt;
      const u = Math.min(1, sw.elapsed / sw.duration);
      const scale = 0.02 + Easings.easeOutCubic(u) * sw.maxScale;
      const alpha = sw.maxAlpha * Math.pow(1 - u, 1.4);
      sw.el.style.transform = `translate(-50%, -50%) scale(${scale.toFixed(4)})`;
      sw.el.style.opacity = alpha.toFixed(3);
      if (u >= 1) {
        sw.active = false;
        sw.el.style.opacity = '0';
      }
    }

    if (this._camBounceAnim) {
      const cb = this._camBounceAnim;
      cb.elapsed += dt;
      const aspect = window.innerWidth / Math.max(1, window.innerHeight);
      const baseFov = this.orbitController.getResponsiveMainPose(aspect, window.innerHeight).fov;
      if (cb.elapsed >= cb.duration) {
        this._camBounceAnim = null;
        if (Math.abs(this.camera.fov - baseFov) > 0.02) {
          this.camera.fov = baseFov;
          this.camera.updateProjectionMatrix();
        }
      } else {
        const u = cb.elapsed / cb.duration;
        const env = Math.sin(u * Math.PI);
        const curZoom = 1.0 + (cb.zoomMul - 1.0) * env;
        this.camera.fov = baseFov / curZoom;
        this.camera.updateProjectionMatrix();
      }
    }

    if (this._clapEdgeOpacity > 0.001) {
      this._clapEdgeOpacity *= Math.exp(-dt * 3.0);
      if (this._clapEdgeOpacity < 0.004) this._clapEdgeOpacity = 0;
      this.clapEdgeGlowEl.style.opacity = this._clapEdgeOpacity.toFixed(3);
    } else if (this.clapEdgeGlowEl.style.opacity !== '0') {
      this.clapEdgeGlowEl.style.opacity = '0';
    }

    // 5. 烟花爆炸全屏 +25% 亮度 0.10s 短闪 + 树体呼应脉冲
    if (this._fireworkScreenFlash > 0.002) {
      this.fireworkFlashEl.style.opacity = this._fireworkScreenFlash.toFixed(3);
      this._fireworkScreenFlash = Math.max(0, this._fireworkScreenFlash - dt * 2.5);
    } else if (this.fireworkFlashEl.style.opacity !== '0') {
      this.fireworkFlashEl.style.opacity = '0';
    }
    if (this._fireworkFlash > 0.001) {
      this._fireworkFlash *= Math.exp(-dt * 5.2);
      if (this._fireworkFlash < 0.002) this._fireworkFlash = 0;
    }

    // 6. 吹气 2 秒同向强风（树光点顺风飘动 + 枝尖拖光）与烛火式大幅摇曳（±40%）
    if (this._blowActiveTimer > 0) {
      this._blowActiveTimer = Math.max(0, this._blowActiveTimer - dt);
      const env = Math.min(1, this._blowActiveTimer / 0.50) * Math.max(0.6, this._blowStrength);
      const gust = 0.85 + 0.28 * Math.sin(this._elapsed * 5.4);
      this.tree.setWind(this._blowDir * 1.45 * env * gust);
      this.tree.setBlowTrail(this._blowDir * 1.15 * env * gust);
      if (this._blowActiveTimer <= 0) {
        this._blowStrength = 0;
      }
    }

    let candleDelta = 0;
    if (this._candleFlickerTimer > 0) {
      this._candleFlickerTimer = Math.max(0, this._candleFlickerTimer - dt);
      const env = Math.min(1, this._candleFlickerTimer / 0.42) * Math.max(0.65, this._candleStrength);
      const waveA = Math.sin(this._elapsed * 24.0) * 0.24;
      const waveB = Math.cos(this._elapsed * 39.0 + 1.1) * 0.15;
      const waveC = Math.sin(this._elapsed * 14.5) * 0.09;
      candleDelta = THREE.MathUtils.clamp((waveA + waveB + waveC) * env, -0.42, 0.42);
      if (this._candleFlickerTimer <= 0) {
        this._candleStrength = 0;
      }
    }

    // 7. 哼唱音量（规则 5：只能在 baseLight 之上叠加正脉冲起伏，绝不低于基线；静音 <=1.4s 彻底归零）
    let humLightBoost = 0;
    if (this._humActiveTimer > 0) {
      this._humActiveTimer = Math.max(0, this._humActiveTimer - dt);
      this._humSmoothedVolume += (this._humTargetVolume - this._humSmoothedVolume) * Math.min(1, dt * 6.5);
      const targetMix = 0.45 + this._humSmoothedVolume * 0.38;
      this._humMix += (targetMix - this._humMix) * Math.min(1, dt * 5.4);
      this._humTintColor.lerp(this._humTargetColor, Math.min(1, dt * 5.0));
      humLightBoost = Math.max(0, THREE.MathUtils.clamp(this._humSmoothedVolume * 0.65, 0, 0.65));
    } else if (this._humMix > 0.001 || this._humSmoothedVolume > 0.001) {
      this._humMix *= Math.exp(-dt * 4.2);
      this._humSmoothedVolume *= Math.exp(-dt * 4.2);
      this.tree.setRibbonFlowScale(1.0);
      if (this._humMix < 0.004) this._humMix = 0;
      if (this._humSmoothedVolume < 0.004) this._humSmoothedVolume = 0;
      humLightBoost = Math.max(0, this._humSmoothedVolume * 0.65);
    }

    // 麦克风环境能量仅在 baseLight 之上温和正向叠加（静音为 0，绝不压暗基线）
    const micLightBoost = Math.max(0, this._micEnergy * 0.14);

    // 8. 统一 baseLight 开关灯过渡 + 熄灯 20 秒自动恢复兜底（规则 2 & 3）
    if (!this._lightsOn && !this._tierLightAnim) {
      this._lightsOffElapsedSec += dt;
      const autoSec = CONFIG.lighting?.lightsOffAutoRestoreSec ?? 20.0;
      if (this._lightsOffElapsedSec >= autoSec) {
        this._restoreLightsIfOff('灯光已自动恢复 ✨');
      }
    }

    if (this._tierLightAnim) {
      const a = this._tierLightAnim;
      a.elapsed += dt;
      const t = Math.min(1, a.elapsed / a.duration);
      const eased = Easings.easeInOutCubic(t);
      this._tierReveal = a.from + (a.to - a.from) * eased;
      this._baseLight = a.fromBase + (a.toBase - a.fromBase) * eased;
      const isOn = a.direction === 'on';
      const wavePos = isOn ? this._tierReveal : -1.0;
      const waveAmp = isOn ? Math.sin(t * Math.PI) * 1.35 : 0.0;
      if (isOn) {
        // 亮度临时过冲至 1.6×，随后 <=1.2s 自动回落至 1.0×（绝不改写 baseLight）
        this._lightsOnOvershoot = Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.5) * 0.60;
      }
      this.tree.setTierLightState(this._tierReveal, wavePos, waveAmp);
      if (t >= 1) {
        this._tierReveal = a.to;
        this._baseLight = a.toBase;
        this.tree.setTierLightState(this._tierReveal, -1.0, 0.0);
        this._tierLightAnim = null;
      }
    } else {
      if (Math.abs(this._baseLight - this._baseLightTarget) > 0.001) {
        this._baseLight += (this._baseLightTarget - this._baseLight) * Math.min(1, dt * 6.0);
      } else {
        this._baseLight = this._baseLightTarget;
      }
      if (this._lightsOnOvershoot > 0.002) {
        this._lightsOnOvershoot *= Math.exp(-dt * 4.8);
        if (this._lightsOnOvershoot < 0.002) this._lightsOnOvershoot = 0;
      }
    }

    if (this._explodeFlash > 0.001) {
      this._explodeFlash *= Math.exp(-dt * 4.8);
      if (this._explodeFlash < 0.002) this._explodeFlash = 0;
    }

    // 规则 2：用唯一的 baseLight 统一驱动树、装饰、相框、星云、地面、山脉与极光
    this._currentLightLevel = this._baseLight;
    this.tree.setLightLevel(this._baseLight);
    this.photoGallery.setLightLevel(this._baseLight);
    this.groundHalo.setLightLevel(this._baseLight);
    this.aurora.setBaseLight(this._baseLight);
    if (this.crystalShards) this.crystalShards.setLightLevel(this._baseLight);

    // 临时脉冲叠加在 1.0 基线上（所有脉冲均 <=2s 自动归 0，绝不改写 baseLight）
    const totalBoost =
      1.0 +
      this._musicLightPulse +
      this._clapFlash +
      this._fireworkFlash +
      this._explodeFlash +
      this._lightsOnOvershoot +
      humLightBoost +
      micLightBoost +
      candleDelta;
    this.tree.setLightBoost(totalBoost);
    this.tree.setHueTint(this._humTintColor, this._humMix);

    // 9. 极光同样由统一 baseLight 驱动（熄灯 0.20 -> 极光 30%；亮灯 1.0 -> 100%），叠加音乐/麦克风/哼唱正脉冲
    const offLv = CONFIG.lighting?.lightsOffLevel ?? 0.20;
    const normBase = Math.max(0, Math.min(1, (this._baseLight - offLv) / Math.max(0.01, 1.0 - offLv)));
    const auroraLightScale = 0.30 + 0.70 * normBase;
    const humAuroraAdd = Math.max(0, this._humSmoothedVolume * 0.50);

    if (this._auroraAutoEnabled) {
      const rawTargetAurora =
        this._auroraBaseBrightness +
        this._musicEnergy * CONFIG.aurora.autoMusicGain +
        this._micEnergy * CONFIG.aurora.autoMicGain +
        this._handHeight * CONFIG.aurora.autoHandGain +
        humAuroraAdd;
      const targetAurora = Math.max(0, Math.min(1, rawTargetAurora * auroraLightScale));
      this._auroraCurrent +=
        (targetAurora - this._auroraCurrent) * Math.min(1, dt * CONFIG.aurora.autoSmoothing);
      if (Math.abs(targetAurora - this._auroraCurrent) < 0.002) {
        this._auroraCurrent = targetAurora;
      }
      this.aurora.setAuroraBrightness(this._auroraCurrent);

      const pct = Math.round(this._auroraCurrent * 100);
      if (pct !== this._lastSyncedAuroraPct) {
        this._lastSyncedAuroraPct = pct;
        this.controlButtons.setAuroraBrightnessUI(this._auroraCurrent);
        if (this.auroraSlider) {
          this.auroraSlider.setValue(this._auroraCurrent);
        }
      }
    } else {
      // 手动极光模式同样严格按统一 baseLight 与哼唱正脉冲同步，静音与亮灯后 100% 精确回到手动基线
      const manualTarget = Math.max(0, Math.min(1, (this._auroraBaseBrightness + humAuroraAdd) * auroraLightScale));
      this._auroraCurrent += (manualTarget - this._auroraCurrent) * Math.min(1, dt * 6.0);
      if (Math.abs(manualTarget - this._auroraCurrent) < 0.002) {
        this._auroraCurrent = manualTarget;
      }
      this.aurora.setAuroraBrightness(this._auroraCurrent);
    }
  }

  /**
   * 阶段 3 宇宙炸开/加速内吸凝聚动画推进 + 调试 0.75s 停留高亮演示
   */
  _updateCosmicExplode(dt) {
    if (this._explodeAnim) {
      const a = this._explodeAnim;
      a.elapsed += dt;
      const t = Math.min(1, a.elapsed / a.duration);
      const isBlast = a.direction === 'explode';

      // 炸开：前段极速爆裂外冲 (easeOutQuart) 再减速悬浮；收回：加速重力内吸 (easeIn) 冲回树轴
      const eased = isBlast ? 1 - Math.pow(1 - t, 4) : Math.pow(t, 2.5);
      const vel = isBlast ? Math.pow(1 - t, 2.1) * 1.4 : Math.pow(t, 1.35) * 1.35;

      const explodeDir = isBlast ? 1 : -1;
      this._explodeValue = a.from + (a.to - a.from) * eased;
      this.tree.setExplodeState(this._explodeValue, vel, explodeDir);
      if (this.crystalShards) {
        this.crystalShards.setExplodeState(this._explodeValue, vel, explodeDir, {
          explodeAgeSec: isBlast ? a.elapsed : 2.0,
          implodeRemainSec: isBlast ? 1.0 : Math.max(0, a.duration - a.elapsed)
        });
      }
      this.photoGallery.setExplodeFactor(this._explodeValue, explodeDir);
      const decorReveal = Math.max(0, 1 - this._explodeValue * 1.35);
      this.ornaments.setReveal(decorReveal);
      const showHiddenBase = this._explodeValue <= 0.65;
      this.ornaments.treeDecorGroup.visible = showHiddenBase;
      this.groundHalo.group.visible = showHiddenBase;

      if (t >= 1) {
        this._explodeAnim = null;
        if (isBlast) {
          this._explodeMode = 'exploded';
          this._explodeValue = 1.0;
          this.tree.setExplodeState(1.0, 0.0, 1);
          if (this.crystalShards) {
            this.crystalShards.setExplodeState(1.0, 0.0, 1, { explodeAgeSec: 2.0, implodeRemainSec: 1.0 });
          }
          this.photoGallery.setExplodeFactor(1.0, 1);
          this.ornaments.setReveal(0.0);
          this.ornaments.treeDecorGroup.visible = false;
          this.ornaments.baseGiftsGroup.visible = false;
          this.wishSystem.starsGroup.visible = false;
          this.groundHalo.group.visible = false;
        } else {
          // 凝聚回树（规则 4）：强制 baseLight=1.0 并完整复位 100% 全量粒子、光晕、装饰与满亮状态，严格锁回原始裙摆
          this._explodeMode = 'tree';
          this._explodeValue = 0.0;
          this.tree.resetAfterCosmicImplode();
          if (this.crystalShards) this.crystalShards.setExplodeState(0.0, 0.0, 1);
          this._forceRestoreBaseLight();
          this.gestureParticles.clearSupernova();
          this.photoGallery.setExplodeFactor(0.0, 1);
          this.groundHalo.group.visible = true;
          this.ornaments.treeDecorGroup.visible = true;
          this.ornaments.baseGiftsGroup.visible = true;
          this.wishSystem.starsGroup.visible = true;
          this.ornaments.setReveal(1.0);

          this._explodeFlash = CONFIG.gestures.explode.implodePulsePeak ?? 0.62;
          this._clapEdgeOpacity = Math.max(this._clapEdgeOpacity, 0.45);
          this.tree.triggerIgniteRingWave(CONFIG.crystalShards?.implodeRippleDurationSec ?? 0.8);
          this.soundEffects.playBloom();
        }
        // 只清理速度缓冲，保留物理手势边沿锁（必须松开或变化手势才允许下次触发，防连触两个效果）
        this.cameraController.classifier.clearMotionBuffers();
      }
    }

    // 防误触自动收回：炸开稳态下 20 秒无任何手势/触摸操作，自动平滑收回成圣诞树
    if (
      this._explodeMode === 'exploded' &&
      !this._explodeAnim &&
      !this._benchNoAutoImplode &&
      !this.photoLightbox.isOpen &&
      !this.selfieModal.isOpen &&
      !this.gestureBanner.isOnboardingOpen
    ) {
      const nowMs = performance.now();
      if (this.orbitController.isUserInteracting()) {
        this._lastExplodedActivityMs = nowMs;
      } else {
        const idleLimitMs = (CONFIG.gestures.explode?.autoImplodeIdleSec ?? 20.0) * 1000;
        if (this._lastExplodedActivityMs > 0 && nowMs - this._lastExplodedActivityMs >= idleLimitMs) {
          this._triggerCosmicImplode();
          this.gestureBanner.show('✨ 自动收回成树', 1200);
        }
      }
    }

    // 调试模式下模拟 0.75s 停留选图进度反馈（让光圈收满、相框放大发亮后自动打开大图）
    if (this._debugDwellAnim && !this.photoLightbox.isOpen) {
      const da = this._debugDwellAnim;
      da.elapsed += dt;
      const prog = Math.min(1, da.elapsed / da.duration);
      const rect = this.photoGallery.getCardScreenRect(da.photoIndex, this.camera);
      if (rect && rect.valid) {
        this.gestureBanner.updatePointer(rect.cx, rect.cy, prog, true);
      }
      this.photoGallery.setDwellHighlight(da.photoIndex, prog);
      if (prog >= 1) {
        const openIdx = da.photoIndex;
        this._clearPointDwell();
        this.gestureBanner.hidePointer();
        this._handlePhotoClick(openIdx);
      }
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this._rafId) cancelAnimationFrame(this._rafId);
    if (this._hintTimer) clearTimeout(this._hintTimer);
    if (this._greetingAutoTimer) clearTimeout(this._greetingAutoTimer);
    if (this._idlePreloadTimer) clearTimeout(this._idlePreloadTimer);
    if (this._photoHintTimer) clearTimeout(this._photoHintTimer);
    if (this._photoHintHideTimer) clearTimeout(this._photoHintHideTimer);
    if (this._gestureLabelTimer) clearTimeout(this._gestureLabelTimer);
    for (const tid of this._fireworkTimers) {
      clearTimeout(tid);
    }
    this._fireworkTimers.clear();
    if (this.clapEdgeGlowEl) this.clapEdgeGlowEl.remove();
    if (this.snowMistOverlayEl) this.snowMistOverlayEl.remove();
    if (this.fireworkFlashEl) this.fireworkFlashEl.remove();
    if (this._shockwavePool) {
      for (const sw of this._shockwavePool) sw.el.remove();
    }
    this.canvas.removeEventListener('pointerdown', this._onCanvasPointerDown);
    window.removeEventListener('pointermove', this._onCanvasPointerMove);
    window.removeEventListener('pointermove', this._onUiActivity);
    window.removeEventListener('pointerdown', this._onUiActivity);
    window.removeEventListener('wheel', this._onUiActivity);
    window.removeEventListener('keydown', this._onUiActivity);
    window.removeEventListener('pointerup', this._onCanvasPointerUp);
    window.removeEventListener('pointercancel', this._onCanvasPointerUp);
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('orientationchange', this._onOrientationChange);
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('bell', this._onBellEvent);
    window.removeEventListener('pagehide', this._onPageHide);
    window.removeEventListener('beforeunload', this._onPageHide);
    document.removeEventListener('visibilitychange', this._onVisibilityChange);
    document.removeEventListener('gesturestart', this._onGestureStart);
    this.wakeLock.dispose();
    this.perfMetrics.dispose();
    this.cameraController.dispose();
    this.cameraPreview.dispose();
    this.gestureBanner.dispose();
    this.selfieModal.dispose();
    this.gestureParticles.dispose();
    if (this.crystalShards) this.crystalShards.dispose();
    this.musicPlayer.dispose();
    this.micAnalyzer.dispose();
    this.voiceCommands.dispose();
    this.audioEngine.dispose();
    this.giftRaycaster.dispose();
    this.sceneInteractor.dispose();
    if (this.skipButton) this.skipButton.dispose();
    this.controlButtons.dispose();
    if (this.auroraSlider) this.auroraSlider.dispose();
    this.greetingOverlay.dispose();
    this.wishBubble.dispose();
    this.photoLightbox.dispose();
    this.orbitController.dispose();
    this.fireworks.dispose();
    this.wishSystem.dispose();
    this.ornaments.dispose();
    this.photoGallery.dispose();
    if (this.friendSession) this.friendSession.dispose();
    disposePhotoFrameCache();
    this.tree.dispose();
    this.groundHalo.dispose();
    this.snow.dispose();
    this.aurora.dispose();
    this.starfield.dispose();
    if (this.santa && typeof this.santa.dispose === 'function') this.santa.dispose();
    if (this.giftBox && typeof this.giftBox.dispose === 'function') this.giftBox.dispose();
    this.postProcess.dispose();
  }
}
