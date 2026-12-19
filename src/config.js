/**
 * 全局可调参数配置表（颜色、粒子数、时长、阈值集中在此）
 * 画质原则：桌面默认极致档（high: 100k + MSAA + Bloom），手机默认流畅档（low: 35k），共用同一套视觉参数
 */
export const CONFIG = {
  auth: {
    // 已升级为每位朋友独立 PBKDF2 + AES-256-GCM 真加密，不再在前端存放任何全局密码哈希
    wrongHint: '再想想~'
  },

  palette: {
    bgTop: '#000000',
    bgBottom: '#000000',
    // 树体主色阶：#ff9fc2 -> #ffc7dc -> 枝尖 #fff0f6
    treeBasePink: '#ff9fc2',
    treeMidPink: '#ffc7dc',
    treeTipPink: '#fff0f6',
    treeInnerPink: '#e06397',
    pinkSoft: '#ffd9e8',
    pinkWarm: '#f6b3d0',
    pinkDeep: '#b85682',
    pinkCore: '#8a355c',
    whitePure: '#ffffff',
    champagneGold: '#ffe9b8',
    champagneDeep: '#e7c37c',
    auroraGreen: '#4ae8b8',
    auroraCyan: '#60d6c8',
    auroraMagenta: '#ff9ad0',
    auroraViolet: '#8e6bff',
    bottomMistPlum: '#2a0f2a',
    mountainFar: '#1a1030',
    mountainMid: '#0f0a1f',
    mountainNear: '#07050f',
    snowTint: '#ffe6f0'
  },

  quality: {
    dprMax: 1.5, // 电脑端渲染上限 1.5，兼顾 1080p/2K 清晰度与 60fps 余量
    // 动态分辨率缩放：帧时间连续 1 秒 >20ms 每次降 0.1（最低 0.75），稳定 5 秒后逐步升回 1.0
    dynamicResolution: {
      minScale: 0.75,
      maxScale: 1.0,
      step: 0.1,
      downgradeFrameMs: 20.0,
      downgradeDurationSec: 1.0,
      upgradeFrameMs: 17.5,
      upgradeDurationSec: 5.0
    },
    maxLargeAdditiveSprites: 6, // 同时绘制的大尺寸加色精灵数量上限
    // 双向滞回画质监测：连续 3s <35fps 降档，连续 5s >=55fps 升档；降档优先削特效不动树体（树体密度 >= 高档 60%）
    downgradeFpsThreshold: 35,
    downgradeDurationSec: 3.0,
    upgradeFpsThreshold: 55,
    upgradeDurationSec: 5.0,
    tierSwitchCooldownSec: 2.5,
    warmupSec: 2.5,
    maxSimultaneousFxParticles: 20000, // 同时存在的特效粒子总上限 20000
    tiers: {
      high: {
        label: '极致',
        treeParticles: 95000,
        ribbonParticles: 12000,
        topperParticles: 2400,
        snowParticles: 420,
        starCount: 260,
        santaParticles: 3600,
        santaTrailParticles: 700,
        groundDustParticles: 4000,
        baubleCount: 22,
        bellCount: 7,
        candyCount: 6,
        berryCount: 0,
        snowflakeCount: 0,
        fireflyCount: 100,
        auroraRays: 1,
        auroraGrain: true,
        useBloom: true,
        bloomStrengthScale: 1.0,
        msaaSamples: 2,
        dprMax: 1.5,
        auroraOctaves: 3,
        recognizeHz: 30
      },
      medium: {
        label: '均衡',
        treeParticles: 76000, // 高档 80%（严格 >=60%）
        ribbonParticles: 9600,
        topperParticles: 2100,
        snowParticles: 260,
        starCount: 180,
        santaParticles: 2200,
        santaTrailParticles: 450,
        groundDustParticles: 2400,
        baubleCount: 16,
        bellCount: 6,
        candyCount: 5,
        berryCount: 0,
        snowflakeCount: 0,
        fireflyCount: 60,
        auroraRays: 1,
        auroraGrain: false,
        useBloom: true,
        bloomStrengthScale: 1.0,
        msaaSamples: 0,
        dprMax: 1.35,
        auroraOctaves: 2,
        recognizeHz: 30
      },
      low: {
        label: '流畅',
        treeParticles: 60000, // 高档 63.2%（严格 >=60%，优先削减特效与后处理，绝不让树体变稀发暗）
        ribbonParticles: 7800,
        topperParticles: 1800,
        snowParticles: 180,
        starCount: 120,
        santaParticles: 1400,
        santaTrailParticles: 320,
        groundDustParticles: 1600,
        baubleCount: 13,
        bellCount: 5,
        candyCount: 4,
        berryCount: 0,
        snowflakeCount: 0,
        fireflyCount: 40,
        auroraRays: 1,
        auroraGrain: false,
        useBloom: true,
        bloomStrengthScale: 1.0,
        msaaSamples: 0,
        dprMax: 1.15,
        auroraOctaves: 2,
        auroraResolutionScale: 0.5,
        recognizeHz: 30
      }
    }
  },

  lighting: {
    // 统一亮度总控：仅保留唯一 baseLight（默认 1.0），只有熄灯能降至 0.20，20 秒自动恢复
    defaultBaseLight: 1.0,
    lightsOffLevel: 0.20,
    lightsOffAutoRestoreSec: 20.0,
    maxPulseDurationSec: 2.0
  },

  bloom: {
    // 精修 B 双层液态辉光：阈值 0.55，窄辉光（约 4px、强度 0.90）贴合针叶核心 + 宽辉光（约 24px、强度 0.35）柔化树外缘，严控纯白饱和像素 <= 3%
    threshold: 0.55,
    smoothWidth: 0.08,
    strength: 0.27,
    radius: 0.0,
    narrowStrength: 0.90,
    wideStrength: 0.35
  },

  colorGrade: {
    // 精修 B 第 4 项：轻微粉紫电影调色（暗部偏梅紫 #1a0a1a、高光偏暖白、饱和度 <= 110%、0.15 电影颗粒、0.30 柔暗角；绿色极光独立保护不变色）
    enabled: true,
    shadowPlum: '#1a0a1a',
    saturation: 1.06,
    grainStrength: 0.15,
    vignetteStrength: 0.30
  },

  crystalShards: {
    // 精修 B 补丁：中空玻璃/冰晶碎片（开场 40–60 片随光球彗尾飘散；炸开态 60–100 片常驻星云；90% 为 6–18px，10% 为 20–28px 前景）
    introCounts: {
      high: 52,
      medium: 46,
      low: 40
    },
    explodedCounts: {
      high: 84,
      medium: 72,
      low: 60
    },
    fadeInSec: 0.3,
    fadeOutSec: 0.5,
    implodeRippleDurationSec: 0.8
  },

  giftBox: {
    // 盒子全程原地不动不缩放：永久停留在树底正中，入口特写由相机近景拉远完成
    entryPosition: [0, 0.20, 0.42],
    basePosition: [0, 0.20, 0.42],
    baseScale: 0.33,
    floatAmplitude: 0.028,
    floatSpeed: 1.35,
    swayAngle: 0.1,
    orbitDustCount: 220,
    fountainCount: 680,
    fountainLife: 2.0,
    boxColor: '#fde9f1',
    ribbonColor: '#f4a3c4'
  },

  transition: {
    // 精修 B 电影感转场（总长 12.0 秒，保留跳过）：
    // - 开盒冲击波 0.6s(1.5×屏宽) + 盒子原地不动、镜头平滑后拉 >=1.5s + 光球出盒推近 4%(0.8s)
    // - 光球 200 条景深速度线 + 镜头滚转 <=3° + 星尘盘粉色双环（聚拢收缩闪光）
    // - 树生长 3.4s(>=3s) + 成树后镜头缓慢后拉 6%(2s) + 螺旋光带自底向上「书写」 + 顶端爱心最后亮起
    totalDuration: 12.0,
    flightCarrier: 'orb', // 默认白粉光球，保留 'santa' 随时可切回
    phases: {
      openEnd: 1.75,
      pushInEnd: 2.55,
      spiralEnd: 5.0,
      discEnd: 6.3,
      growEnd: 9.7,
      pullbackEnd: 11.7,
      ribbonEnd: 11.2,
      heartEnd: 12.0,
      overlap: 0.3
    },
    skipButtonDelay: 1.4,
    skipFadeDuration: 0.95
  },

  tree: {
    // 总高 H = 10.0，底半径 R = 0.38H = 3.80（底宽 0.76H），r(h) = R * (1 - h)^0.8
    height: 10.0,
    baseY: 0.78,
    baseRadius: 3.80,
    layers: 9,
    branchesBottom: 36,
    branchesTop: 10,
    // 下垂量约为层间距的 1.4 倍，使上层枝尖自然盖住下层枝根
    droopFactor: 1.42,
    // 细密高级粉白星尘 + 30% 针叶刀片粒子（5:1 细长菱形，8–16px，白热芯+粉色柔边），纯白饱和严控 <= 3%
    needleBladeRatio: 0.30,
    needleBladeLengthPx: [8, 16],
    starGlintRatio: 0.035,
    champagneRatio: 0.035,
    whiteRatio: 0.015,
    // 主场景待机与交互严格弹簧锁定：最大呼吸位移 <= 0.010 单位（<= 粒子间距 20%），零扩散不走样
    idleMaxDisplacement: 0.010,
    idleHaloMaxDisplacement: 0.012,
    autoRotateSpeed: 0.1,
    // 开启螺旋光带与树顶爱心
    showRibbon: true,
    showTopper: true,
    topper: {
      type: 'heart', // 可切换 'heart' | 'star'，默认 'heart'
      width: 0.86,
      height: 0.72,
      offsetY: 0.08,
      orbitDotCount: 28,
      heartbeatPeriodSec: 1.6,
      brightness: 0.96
    },
    ribbon: {
      turns: 3.5,
      startH: 0.04,
      endH: 0.95,
      radiusOffset: 1.055,
      widthBottom: 0.28,
      widthTop: 0.10,
      flowSpeed: 0.2,
      brightness: 1.38
    }
  },

  groundHalo: {
    // 地面星尘盘提亮到约树体平均亮度 30%，直径保持 1.25× 树底直径（半径 4.75），外缘渐隐
    rootGlowRadius: 2.5,
    rootGlowPeak: 0.28,
    dustMaxRadius: 4.75,
    dustBrightness: 0.86,
    rotSpeedRad: 0.22,
    ripplePeak: 0.036
  },

  ornaments: {
    // 玻璃球：数量减少约 35%（高档 22 / 中档 16 / 低档 13），间距加宽并避开螺旋光带，让树的光成为绝对主角
    baubleBaseRadius: 0.112,
    baubleLargeScale: 1.42,
    baubleMinDistFactor: 3.15,
    baublePalette: ['#ffb3cf', '#e8b4a0', '#f7e3b5'],
    // 金铃铛放大到原 1.6 倍（0.16 * 1.6 = 0.256），圆顶+外翻钟形+小舌
    bellScale: 0.256,
    bellSwingAmp: 0.13,
    bellSwingSpeed: 1.85,
    // 拐杖糖与红浆果放大 1.5 倍
    accentScale: 1.5,
    fireflySpeed: 0.26,
    fireflyPalette: ['#ffe9b8', '#ffc4df', '#fff4e0'],
    // 树底伴随礼盒：严格统一三色（粉 #ffb3cf / 玫瑰金 #e8b4a0 / 香槟 #f7e3b5），大小错落 + 柔和粉色微光
    baseGifts: [
      { pos: [-1.24, 0.165, 0.62], scale: [0.34, 0.31, 0.32], rotY: 0.42, boxColor: '#ffb3cf', ribbonColor: '#f7e3b5' },
      { pos: [1.18, 0.145, 0.72], scale: [0.27, 0.27, 0.27], rotY: -0.52, boxColor: '#f7e3b5', ribbonColor: '#ffb3cf' },
      { pos: [-1.66, 0.135, -0.26], scale: [0.29, 0.24, 0.26], rotY: 1.02, boxColor: '#e8b4a0', ribbonColor: '#f7e3b5' },
      { pos: [1.58, 0.175, -0.16], scale: [0.31, 0.35, 0.30], rotY: -1.12, boxColor: '#ffb3cf', ribbonColor: '#e8b4a0' }
    ]
  },

  photos: {
    manifestUrl: './photos/manifest.json',
    placeholderCount: 15,
    demoCount: 15,
    maxThumbConcurrency: 4,
    // 常驻可见：默认距离(>=1.0·d0)宽约树高 6%(0.60)，放大至近处(<=0.55·d0)宽约树高 10%(1.00)，任何距离不消失
    scaleFarRatio: 1.0,
    scaleNearRatio: 0.55,
    albumZoomRatio: 0.52,
    cardMinWidth: 0.60,
    cardMaxWidth: 1.0,
    cardBaseWidth: 1.0,
    mobileCardScale: 0.88,
    cardOutwardOffset: 1.04,
    heightMin: 0.15,
    heightMax: 0.82,
    hitScale: 1.3,
    flyDurationSec: 0.9,
    returnDurationSec: 0.72,
    flyDistance: 4.0,
    tapMaxMovePx: 6,
    tapMaxDurationMs: 300,
    lightboxParticleRatio: 0.25,
    hintDelayMs: 4000
  },

  snow: {
    // 常态飘雪保持冻结视觉；暴雪 v2 / 吹气特效参数集中于此方便调参（手机取桌面 50% 数量，保留三层景深层次）
    minSizePx: 1.2,
    maxSizePx: 2.4,
    brightness: 1.32,
    color: '#ffe6f0',
    stormColor: '#fff0f6',
    stormRampInSec: 1.5,
    stormFadeOutSec: 3.2,
    topMistMaxAlpha: 0.15,
    stormCounts: {
      high: 1350,
      medium: 950,
      low: 680
    },
    mistCount: {
      high: 260,
      medium: 190,
      low: 130
    }
  },

  aurora: {
    // 极光精修：峰值亮度压至树亮点的 ~30%，色调向粉紫靠拢（主体 #4ae8b8 -> 底边 #ff9ad0），0 时完全关闭停渲
    defaultBrightness: 0.30,
    gateBrightness: 0.06,
    autoEnabledDefault: true,
    autoMusicGain: 0.18,
    autoMicGain: 0.22,
    autoHandGain: 0.24,
    autoSmoothing: 4.5,
    bottomMistAlpha: 0.25
  },

  audio: {
    masterVolume: 0.82,
    musicVolume: 0.62,
    sfxVolume: 0.38,
    reverbWet: 0.28,
    reverbDurationSec: 1.45,
    reverbDecay: 2.6,
    fadeDurationSec: 0.6,
    musicHintBlinkMs: 8000,
    schedulerIntervalMs: 25,
    scheduleAheadSec: 0.1,
    songGapSec: 2.0,
    silentNightDottedBpm: 60,
    jingleBellsBpm: 112
  },

  mic: {
    fftSize: 2048,
    calibrationMs: 1000,
    noiseFloorMin: 0.008,
    noiseFloorAdaptRate: 0.015,
    clapRatioThreshold: 3.6,
    clapMinRms: 0.055,
    clapHighFreqRatio: 0.28,
    clapCooldownMs: 400,
    doubleClapWindowMs: 1000,
    blowMinDurationMs: 300,
    blowLowFreqRatio: 0.55,
    blowMinRmsRatio: 1.9,
    blowMinRms: 0.022,
    blowMaxPitchConfidence: 0.52,
    humMinFreqHz: 80,
    humMaxFreqHz: 1000,
    humMinConfidence: 0.68,
    humMinRmsRatio: 1.75,
    humMinRms: 0.018,
    speechLang: 'zh-CN',
    wishListenTimeoutMs: 8000,
    snowStormDurationSec: 9.0
  },

  fireworks: {
    // 声音特效强化 v2：烟花一次 5–8 朵连发（间隔 0.15–0.3s），每朵 400–800 粒子（手机 50%），粉/金/青绿三色，余烬 2s+
    burstCountMin: 5,
    burstCountMax: 8,
    burstIntervalMinSec: 0.15,
    burstIntervalMaxSec: 0.30,
    durationSec: 2.65,
    particlesPerBurst: {
      high: 680,
      medium: 500,
      low: 340
    },
    // 拍手重击 300–600 金色火花，受重力下落 1.2s（手机 50%）
    clapSparkCount: {
      high: 540,
      medium: 390,
      low: 270
    },
    clapSparkDurationSec: 1.2,
    igniteSparkCount: {
      high: 280,
      medium: 200,
      low: 140
    },
    blowTrailCount: {
      high: 200,
      medium: 145,
      low: 100
    },
    colors: ['#ff74ba', '#ffc2e0', '#ffd25a', '#ffebb0', '#38f0b0', '#78ffe0']
  },

  wish: {
    maxLength: 20,
    maxStars: 12,
    storageKey: 'xmas-tree-wishes-v1',
    flightDurationSec: 2.7,
    bubbleAutoHideMs: 5500,
    particleCount: {
      high: 2200,
      medium: 1600,
      low: 1100
    }
  },

  gestures: {
    // MediaPipe 本地静态托管路径（严禁请求外网 CDN / Google Storage）
    wasmPath: './mediapipe/wasm',
    gestureModelPath: './models/gesture_recognizer.task',
    selfieModelPath: './models/selfie_segmenter.tflite',

    // 摄像头采集与 Web Worker 30Hz 推理 + One Euro Filter + 40ms 速度外推
    videoIdealWidth: 640,
    videoIdealHeight: 480,
    videoIdealFps: 30,
    maxRecognizeHz: 30, // Worker 内稳定 30Hz 推理
    oneEuroMinCutoff: 1.2, // One Euro 最低截止频率（静止强消抖）
    oneEuroBeta: 0.02, // One Euro 速度响应斜率（高速零拖沓）
    cursorExtrapolateSec: 0.040, // 光标按速度向前外推 40ms 补偿管线延迟
    idlePreloadDelayMs: 3000, // 主场景稳定 3 秒后在 requestIdleCallback 中预热 Worker
    handHeightEmaAlpha: 0.28, // 传给自动极光的手部高度平滑系数

    // 通用防误触 + 充能预反馈（手势成立首帧 <100ms 立刻出光环聚拢+状态条+星尘涌动，充能满完成特效）
    holdDurationSec: 0.25, // 通用静态手势保持时长（比耶/竖拇指/合十/握拳收回）
    holdDropoutGraceSec: 0.10, // 单帧抖动容错：短暂丢检 <=0.10s 不清空蓄力进度
    releaseGraceSec: 0.12, // 边沿锁释放时长：手势离开当前姿态满 0.12s 才允许再次触发
    firstOpenHelpAutoHideMs: 5000, // 首次开摄像头自动展开 ? 面板，5 秒后自动收起

    // 组合防误触过滤（适配真实笔记本桌距 60-90cm 与 4:3/16:9 掌面比例，既灵敏触发又防远处杂手误触）
    antiFalseTrigger: {
      minHandSize: 0.055, // 张开手最小归一化掌长（适配常见 60–90cm 笔记本距离）
      generalMinHandSize: 0.045, // 竖拇指/比耶/合十/比心等通用掌长下限
      minFacingRatio: 0.12, // 张开手掌面(0-5-17)正对面积比下限（兼容自然轻斜手掌与 16:9 画面）
      minConfidence: 0.40 // 张开手分类置信度下限（室内弱光友好）
    },

    // 1. 张开手 Open_Palm：保持 0.35s 炸开，成立首帧即出充能光环预反馈，挥动过快时让位给挥手
    openPalm: {
      minConfidence: 0.40,
      holdDurationSec: 0.35, // 保持时间 0.35s（带充能预反馈）
      maxHoldMoveSpeed: 0.95,
      cooldownSec: 0.85,
      bloomDurationSec: 1.45
    },

    // 宇宙炸开 & 闭合收回参数（常驻粉紫星云 + 远景闪烁星点 + 2× 悬浮卡片 + 20s 无操作自动收回）
    explode: {
      blastDurationSec: 0.92, // 炸开外冲时长（前 0.25s 极速爆发，后段减速悬浮）
      implodeDurationSec: 0.88, // 闭合内吸凝聚回树时长（加速内吸 + 成形亮度脉冲）
      flashPeak: 0.85, // 炸开瞬间中心强闪光强度
      implodePulsePeak: 0.62, // 凝聚成树瞬间的收束亮度脉冲强度
      spreadRadiusXZ: 10.5, // 星云盘横向半径（主星云占屏宽 ~70%）
      spreadHeightY: 7.4, // 星云盘纵向高度跨度
      nebulaCoreCount: {
        high: 11500, // 桌面常驻缓慢旋转粉紫星云主粒数（8000–12000）
        medium: 8500,
        low: 5800
      },
      distantStarCount: {
        high: 2000, // 桌面 2000 远景闪烁星点（手机取 50%）
        medium: 1450,
        low: 1000
      },
      steadyBrightnessRatio: 0.72, // 炸开稳态保持在炸开瞬间 >=60% 亮度，绝不衰减变黑
      cardScaleDesktop: 2.15, // 炸开态卡片放大至原 ~2 倍（屏宽 7%–11%）
      cardScaleMobile: 1.65,
      floatDriftSpeed: 0.28, // 炸开悬浮时缓慢漂移速度
      cosmicPanSensitivityX: 4.2, // 炸开态食指左右滑动 -> 星空旋转/平移灵敏度（跟手低延迟）
      cosmicPanSensitivityY: 2.5, // 炸开态食指上下滑动 -> 星空俯仰/起伏灵敏度
      cosmicPanInertiaDecay: 2.4, // 炸开态滑动停止后的惯性滑行阻尼（越小滑行越丝滑）
      slideMinVelocity: 0.055, // 判定为有效滑动的最低指尖速度（归一化屏宽/秒）
      closedHandGatherRatio: 0.94, // 自然握拳四指收拢几何阈值（兼容自然握拳且不误判食指指向）
      implodeCooldownSec: 0.75,
      autoImplodeIdleSec: 20.0, // 防误触：炸开后 20 秒无任何手势/交互操作自动收回成树
      lightboxOpenProtectSec: 1.0, // 大图打开后 1 秒保护期：期间不响应任何关闭手势，杜绝刚打开就自动退出
      lightboxFistHoldSec: 0.22, // 大图内仅认明确握拳持续 >= 0.22s 关闭，拒绝识别抖动误触发
      lightboxArrowHitPadPx: 28, // 大图浮层中食指指向左右箭头/关闭按钮的命中扩边像素
      postExplodeDwellGraceSec: 0.55, // 炸开瞬间短暂缓冲，避免刚炸开就误选正中央照片
      postLightboxGraceSec: 0.55 // 关闭大图后短暂防误触缓冲，避免指尖立刻二次打开同一张照片
    },

    // 状态提示条自动淡出时长（ms）
    bannerDurationMs: 800,

    // 2. 握拳 / 五指收拢 Closed_Fist（仅两个动作：炸开态收回成树；大图打开时持续>=0.22s关闭大图。已取消树态变暗）
    closedFist: {
      minConfidence: 0.40,
      cooldownSec: 0.75
    },

    // 3. 合手祈祷（双手掌心靠拢：阈值放宽一倍，确保真机轻松测出）
    prayer: {
      wristMaxDist: 0.36, // 两手腕归一化距离上限（由 0.18 放宽一倍至 0.36）
      palmMaxDist: 0.32, // 两掌心归一化距离上限（由 0.16 放宽一倍至 0.32）
      fingerTipMaxDist: 0.34, // 两中指尖归一化距离上限
      minFingersUpDot: 0.22, // 指尖朝上程度放宽（允许自然微微前倾）
      cooldownSec: 2.2,
      gatherDurationSec: 0.78,
      regrowDurationSec: 1.45
    },

    // 4. 挥手（张开手掌快速横向摆动，树态与炸开态均可触发）与 5. 手掌缓慢左右移动（纯相机惯性旋转）
    motion: {
      waveVelocityThreshold: 0.78, // 归一化屏宽/秒（可调）：张开手掌横向速度高于此阈值即触发挥手
      waveBurstMinSec: 0.045, // 持续高速横向摆动最小窗口（约 2 帧），防单帧跳变误触
      panMinVelocity: 0.075, // 低于挥手阈值且高于此值判定为「缓慢移动旋转」
      panMaxVelocity: 0.72,
      waveCooldownSec: 0.65,
      orbitSensitivity: 2.85, // 手掌/手指水平位移 -> 相机方位角转动弧度倍率
      orbitInertiaDecay: 3.4 // 松手后相机旋转惯性阻尼衰减速率
    },

    // 6. 捏合缩放（实验项：拇指+食指伸出、其余三指蜷起，稳定 0.28s 进入缩放模式；不稳时可调此区块）
    pinch: {
      enterHoldSec: 0.28, // 稳定保持进入缩放模式
      curledMaxRatio: 1.15, // 中/无名/小指指尖到手腕距离 / 掌宽上限（越小判定蜷曲越严）
      extendedMinRatio: 1.15, // 拇指/食指伸出判定下限
      minSpan: 0.035, // 捏紧时拇指-食指最小归一化间距（拉远）
      maxSpan: 0.24, // 张开时拇指-食指最大归一化间距（拉近）
      zoomSensitivity: 1.4, // 间距变化映射为相机缩放平滑度
      deadzone: 0.008 // 静止微抖死区，防止缩放抖动
    },

    // 7. 食指指向（不再依赖严格 Pointing_Up：食指伸出其余蜷起即算指向；指尖直接映射光标）
    pointing: {
      minConfidence: 0.38, // 辅助分类阈值（主要以几何食指伸出判定为准）
      indexExtendedMinRatio: 1.18, // 食指指尖到手腕 / 掌宽下限（越大越严）
      curledOthersMaxRatio: 1.28, // 中/无名/小指蜷起判定上限（越小越严）
      ornamentCooldownSec: 1.2,
      maxDynamicOrnaments: 30,
      photoDwellSec: 0.75, // 指尖停留在某张照片上 0.75 秒即打开大图（移开即取消）
      photoHitPadPx: 26, // 屏幕空间照片命中扩边容错像素（炸开态与树态共用，指尖轻松对准）
      hoverScale: 1.15, // 指尖悬停照片时的放大倍率
      cursorSizePx: 30, // 食指发光光标直径（>= 28px）
      cursorTrailMs: 300, // 食指发光光标拖尾时长（0.3 秒）
      dwellMaxSpeed: 0.32, // 停留选图允许的指尖自然微晃速度上限（超过即顺滑切入星空滑动，不卡顿）
      cursorMoveTolerancePx: 54 // 停留计时内允许指尖轻微晃动像素半径
    },

    // 8. 竖大拇指 Thumb_Up：树顶爱心爆闪 + 右侧本地字体圣诞祝福重播
    thumbUp: {
      minConfidence: 0.45,
      holdDurationSec: 0.25,
      cooldownSec: 3.2,
      textStaySec: 3.0,
      textParticles: {
        high: 2000,
        medium: 1400,
        low: 920
      }
    },

    // 9. 比耶 Victory：3-2-1 倒计时 + 1080×1440 竖版合照合成
    victory: {
      minConfidence: 0.46,
      holdDurationSec: 0.25,
      cooldownSec: 4.5,
      countdownSec: 3,
      posterWidth: 1080,
      posterHeight: 1440
    },

    // 10. 双手比心（两拇指尖距离 <0.08、两食指尖距离 <0.10、食指在拇指上方，保持 0.3s）：
    //     树态：心形粒子绕树绽放；炸开态：所有照片卡片 1.2s 排成大爱心，停留 3s 后散回
    heart: {
      thumbTipMaxDist: 0.08, // 两拇指尖最大归一化距离（<0.08）
      indexTipMaxDist: 0.10, // 两食指尖最大归一化距离（<0.10）
      minVerticalGap: 0.015, // 食指尖高于拇指尖的最小垂直跨度（y 轴向下，故 thumbY - indexY >= 0.015）
      minArchWidth: 0.12, // 两掌心或两手腕最小张开间距（形成心形拱洞，避免把贴紧的双手合十误判为比心）
      holdDurationSec: 0.30, // 保持 0.3 秒触发（首帧 <100ms 即出充能预反馈）
      cosmicPhotoFormSec: 1.2, // 炸开态照片排成大爱心耗时（1.2s）
      cosmicPhotoHoldSec: 3.0, // 炸开态大爱心停留时长（3.0s）
      cosmicPhotoScatterSec: 0.95, // 炸开态大爱心散回原位耗时
      cooldownSec: 3.8,
      particles: {
        high: 1500,
        medium: 1250,
        low: 1050
      }
    }
  },

  camera: {
    // 入口特写机位对准原地小礼盒；开盒平滑后拉过渡机位；星尘盘机位俯角 25.1°；主场景相机略低后拉下移
    fov: 35.5,
    diveFov: 40,
    near: 0.05,
    far: 200,
    entryPos: [0, 0.66, 2.52],
    entryTarget: [0, 0.25, 0.42],
    pullbackPos: [0, 2.15, 7.6],
    pullbackTarget: [0, 1.25, 0.25],
    discPos: [0, 8.75, 15.6],
    discTarget: [0, 1.45, 0],
    mainPos: [0, 2.45, 20.1],
    mainTarget: [0, 5.45, 0],
    orbit: {
      // minDistance 严格 <= 0.35 * d0（桌面 d0=20.32 -> 0.35*d0=7.11；手机 d0=30.89 -> 0.35*d0=10.81）
      minDistance: 5.5,
      maxDistance: 36,
      // 收紧俯仰安全区间（71°–102.5°），避免俯拍压扁成圆盘；松手后弹簧平滑回正至标准观景俯仰角
      minPolarAngle: 1.24,
      maxPolarAngle: 1.79,
      polarSpringRate: 2.4,
      rotateSpeed: 1.05,
      dampingFactor: 0.06
    }
  },

  ui: {
    desktopCodeMinWidth: 1000,
    mainHintDelayMs: 3000,
    toastDurationMs: 2600
  }
};
