import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { CONFIG } from '../config.js';

/**
 * 精修 B 第 4 项：全屏轻微粉紫电影调色 + 0.15 电影颗粒 + 0.30 柔暗角（运行在 OutputPass 之后 sRGB 显示空间，绝不污染辉光；独立保护绿色极光色相与亮度）
 */
function createCinematicGradeShader() {
  const cfg = CONFIG.colorGrade || {};
  return {
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0.0 },
      uShadowPlum: { value: new THREE.Vector3(26 / 255, 10 / 255, 26 / 255) }, // #1a0a1a
      uSaturation: { value: Math.min(1.10, Number(cfg.saturation ?? 1.06)) },
      uGrainStrength: { value: Number(cfg.grainStrength ?? 0.15) },
      uVignetteStrength: { value: Number(cfg.vignetteStrength ?? 0.30) }
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform vec3 uShadowPlum;
      uniform float uSaturation;
      uniform float uGrainStrength;
      uniform float uVignetteStrength;
      varying vec2 vUv;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      void main() {
        vec4 src = texture2D(tDiffuse, vUv);
        vec3 col = src.rgb;

        // 绿色/青绿极光保护遮罩：严禁调灰、偏色或压暗极光主色
        float greenLead = clamp((col.g - max(col.r, col.b * 0.94)) * 4.8, 0.0, 1.0);
        float cyanLead = clamp((min(col.g, col.b) - col.r) * 3.8, 0.0, 1.0);
        float auroraProtect = clamp(max(greenLead, cyanLead * 0.85), 0.0, 1.0);

        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));

        // 1) 暗部轻微偏梅紫 #1a0a1a（仅作用于非纯黑暗部与山影，不把纯黑夜空四角拉灰）
        float shadowMask = smoothstep(0.006, 0.068, luma) * (1.0 - smoothstep(0.11, 0.44, luma));
        vec3 plumTinted = col * vec3(1.06, 0.89, 1.06) + uShadowPlum * (0.12 * shadowMask);
        col = mix(col, plumTinted, shadowMask * 0.62 * (1.0 - auroraProtect));

        // 2) 高光轻微偏暖白（避免额外将粉白推入纯白过曝，严守纯白 <= 3%）
        float hiMask = smoothstep(0.50, 0.92, luma) * (1.0 - auroraProtect);
        vec3 warmHi = min(col * vec3(1.015, 0.996, 0.976), max(col, vec3(0.955)));
        col = mix(col, warmHi, hiMask * 0.46);

        // 3) 整体饱和度严格 <= 110%（默认 106%），绿色极光保持原饱和度与原亮度
        float luma2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
        float effSat = mix(uSaturation, 1.0, auroraProtect);
        col = max(vec3(0.0), mix(vec3(luma2), col, effSat));

        // 4) 0.30 电影柔暗角（聚焦中心圣诞树，边缘自然收暗，顶部绿色极光略作减免以免压暗）
        vec2 uvC = vUv - 0.5;
        float r2 = dot(uvC * vec2(1.06, 1.0), uvC * vec2(1.06, 1.0));
        float vig = 1.0 - smoothstep(0.18, 0.78, r2) * uVignetteStrength;
        float vigEff = mix(vig, mix(1.0, vig, 0.48), auroraProtect * 0.80);
        col *= vigEff;

        // 5) 0.15 细腻电影颗粒（随时间微动，纯黑与高光两端平滑退让，既出胶片呼吸感又不噪不发灰）
        float n1 = hash12(gl_FragCoord.xy + fract(uTime * 0.61) * 137.0);
        float n2 = hash12(gl_FragCoord.xy * 0.73 + fract(uTime * 0.37) * 211.0);
        float grain = ((n1 + n2) * 0.5 - 0.5) * (uGrainStrength * 0.088);
        float grainMask = (0.30 + 0.70 * smoothstep(0.012, 0.18, luma2)) * (1.0 - smoothstep(0.86, 0.98, luma2));
        col = clamp(col + vec3(grain * grainMask), 0.0, 1.0);

        gl_FragColor = vec4(col, src.a);
      }
    `
  };
}

/**
 * 渲染器、动态分辨率、半分辨率辉光与炸开态低分辨率离屏星云层管理：
 * - devicePixelRatio 硬上限 1.5，1080p 目标 >=55 FPS / p95 <=22ms
 * - 动态分辨率：帧时间连续 1 秒 >20ms 时每次下调 0.1（最低 0.75），稳定 5 秒后逐步上调回 1.0
 * - UnrealBloomPass 始终运行在半分辨率
 * - 炸开态全屏星云与远景碎片先渲染至 0.5× 低分辨率离屏 RenderTarget，再加色上采样合成至主画面
 */
export class PostProcessManager {
  constructor(canvas, scene, camera, initialQuality = 'high') {
    this.scene = scene;
    this.camera = camera;
    this.quality = initialQuality;

    const context = canvas.getContext('webgl2', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance'
    });

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      context: context || undefined,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance'
    });

    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);

    this.composer = null;
    this.bloomPass = null;
    this.gradePass = null;
    this._currentSamples = -1;
    this._contextLost = false;
    this._onLostCb = null;
    this._onRestoredCb = null;
    this._onDprChangeCb = null;
    this._canvas = canvas;
    this._width = window.innerWidth;
    this._height = window.innerHeight;

    // 动态分辨率状态
    this.renderScale = 1.0;
    this._overBudgetSec = 0;
    this._stableUnderBudgetSec = 0;
    this._baseDpr = Math.min(window.devicePixelRatio || 1, CONFIG.quality.dprMax ?? 1.5);
    this._dpr = this._baseDpr;

    // 炸开态 0.5× 低分辨率离屏星云层（常态零开销）
    this._lowResScene = null;
    this._lowResRt = null;
    this._lowResQuad = null;

    this._handleContextLost = (e) => {
      e.preventDefault();
      this._contextLost = true;
      if (this._onLostCb) this._onLostCb();
    };

    this._handleContextRestored = () => {
      this._contextLost = false;
      this.renderer.setClearColor(0x000000, 1);
      if (this.useBloom) {
        const tierCfg = CONFIG.quality.tiers[this.quality] || CONFIG.quality.tiers.high;
        this._rebuildComposer(tierCfg.msaaSamples ?? 2);
      }
      this.resize(this._width, this._height);
      if (this._onRestoredCb) this._onRestoredCb();
    };

    canvas.addEventListener('webglcontextlost', this._handleContextLost, false);
    canvas.addEventListener('webglcontextrestored', this._handleContextRestored, false);

    this.resize(this._width, this._height);
    this.setQuality(initialQuality);
  }

  attachContextHandlers({ onContextLost = null, onContextRestored = null, onDprChange = null } = {}) {
    this._onLostCb = onContextLost;
    this._onRestoredCb = onContextRestored;
    this._onDprChangeCb = onDprChange;
  }

  /**
   * 绑定炸开态全屏星云/远景碎片独立场景：以 0.5× 低分辨率离屏渲染后再平滑加色上采样到主画面
   */
  attachLowResNebulaScene(bgScene) {
    this._lowResScene = bgScene;
    if (!this._lowResRt) {
      const lw = Math.max(64, Math.floor(this._width * 0.5));
      const lh = Math.max(64, Math.floor(this._height * 0.5));
      this._lowResRt = new THREE.WebGLRenderTarget(lw, lh, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        type: THREE.UnsignedByteType
      });
    }
    if (!this._lowResQuad) {
      const geom = new THREE.PlaneGeometry(2, 2, 1, 1);
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          tDiffuse: { value: this._lowResRt.texture }
        },
        transparent: true,
        depthTest: false,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = position.xy * 0.5 + 0.5;
            gl_Position = vec4(position.xy, 0.999, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform sampler2D tDiffuse;
          varying vec2 vUv;
          void main() {
            vec4 c = texture2D(tDiffuse, vUv);
            if (c.r + c.g + c.b < 0.002) discard;
            gl_FragColor = vec4(c.rgb, 1.0);
          }
        `
      });
      this._lowResQuad = new THREE.Mesh(geom, mat);
      this._lowResQuad.frustumCulled = false;
      this._lowResQuad.visible = false;
      this._lowResQuad.renderOrder = -20;
      this.scene.add(this._lowResQuad);
    }
  }

  /**
   * 动态分辨率自适应：帧时间连续 1 秒 >20ms 下调 0.1（最低 0.75），稳定 5 秒后逐步上调至 1.0
   */
  updateDynamicResolution(frameTimeMs, dtSec, isActive = true) {
    if (!isActive || !(dtSec > 0 && dtSec < 0.25)) return;
    const dyn = CONFIG.quality.dynamicResolution;
    if (!dyn) return;

    const minScale = dyn.minScale ?? 0.75;
    const maxScale = dyn.maxScale ?? 1.0;
    const step = dyn.step ?? 0.1;
    const downMs = dyn.downgradeFrameMs ?? 20.0;
    const downDur = dyn.downgradeDurationSec ?? 1.0;
    const upMs = dyn.upgradeFrameMs ?? 17.5;
    const upDur = dyn.upgradeDurationSec ?? 5.0;

    if (frameTimeMs > downMs) {
      this._stableUnderBudgetSec = 0;
      if (this.renderScale > minScale + 0.001) {
        this._overBudgetSec += dtSec;
        if (this._overBudgetSec >= downDur) {
          this._overBudgetSec = 0;
          const next = Math.max(minScale, Number((this.renderScale - step).toFixed(2)));
          if (next !== this.renderScale) {
            this.renderScale = next;
            this._applyEffectivePixelRatio();
          }
        }
      }
    } else if (frameTimeMs <= upMs) {
      this._overBudgetSec = Math.max(0, this._overBudgetSec - dtSec * 0.5);
      if (this.renderScale < maxScale - 0.001) {
        this._stableUnderBudgetSec += dtSec;
        if (this._stableUnderBudgetSec >= upDur) {
          this._stableUnderBudgetSec = 0;
          const next = Math.min(maxScale, Number((this.renderScale + step).toFixed(2)));
          if (next !== this.renderScale) {
            this.renderScale = next;
            this._applyEffectivePixelRatio();
          }
        }
      }
    } else {
      // 滞回区间 (17.5ms .. 20ms]
      this._overBudgetSec = Math.max(0, this._overBudgetSec - dtSec * 0.4);
      this._stableUnderBudgetSec = Math.max(0, this._stableUnderBudgetSec - dtSec * 0.4);
    }
  }

  _applyEffectivePixelRatio() {
    const tierCfg = CONFIG.quality.tiers[this.quality] || CONFIG.quality.tiers.high;
    const maxDpr = Math.min(CONFIG.quality.dprMax ?? 1.5, tierCfg.dprMax ?? 1.5);
    this._baseDpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    this._dpr = Math.max(0.75, this._baseDpr * this.renderScale);

    this.renderer.setPixelRatio(this._dpr);
    this.renderer.setSize(this._width, this._height, false);
    if (this.composer) {
      this.composer.setPixelRatio(this._dpr);
      this.composer.setSize(this._width, this._height);
      this._syncBloomSize();
    }
    if (this._onDprChangeCb) {
      this._onDprChangeCb(this._dpr);
    }
  }

  _rebuildComposer(desiredSamples) {
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    const gl = this.renderer.getContext();
    let maxSamples = 0;
    let isSoftwareGl = false;
    try {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererName = dbg
        ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '')
        : String(gl.getParameter(gl.RENDERER) || '');
      isSoftwareGl = /swiftshader|llvmpipe|software/i.test(rendererName);
      maxSamples = isSoftwareGl ? 0 : gl.getParameter(gl.MAX_SAMPLES) || 0;
    } catch {
      maxSamples = 0;
    }
    const samples = Math.max(0, Math.min(desiredSamples, maxSamples));
    this._currentSamples = desiredSamples;

    if (samples > 0) {
      const rt = new THREE.WebGLRenderTarget(
        Math.max(1, Math.floor(this._width * this._dpr)),
        Math.max(1, Math.floor(this._height * this._dpr)),
        {
          type: THREE.HalfFloatType,
          samples
        }
      );
      this.composer = new EffectComposer(this.renderer, rt);
    } else {
      this.composer = new EffectComposer(this.renderer);
    }
    this.composer.setPixelRatio(this._dpr);
    this.composer.setSize(this._width, this._height);

    const renderPass = new RenderPass(this.scene, this.camera);
    const bloomScale = this.quality === 'low' ? 0.5 : 1.0;
    const bloomW = Math.max(64, Math.floor(this._width * bloomScale));
    const bloomH = Math.max(64, Math.floor(this._height * bloomScale));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(bloomW, bloomH),
      CONFIG.bloom.strength,
      CONFIG.bloom.radius ?? 0.0,
      CONFIG.bloom.threshold
    );
    this._configureDualLayerBloom();
    const outputPass = new OutputPass();
    this.gradePass = new ShaderPass(createCinematicGradeShader());
    this.gradePass.enabled = CONFIG.colorGrade?.enabled !== false;

    this.composer.addPass(renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(outputPass);
    this.composer.addPass(this.gradePass);
    this._syncBloomSize();
  }

  /**
   * 配置双层液态辉光（单次多级 Mip 合成，60fps 零额外全屏开销）：
   * - 阈值 0.55（平滑过渡带 0.08）
   * - 窄辉光层（mip0 约 4px 半径，相对权重 0.90）：白粉热芯贴合针叶，呈现液态发光
   * - 宽辉光层（mip2+mip3 约 24px 半径，相对权重 0.35）：柔粉大气光晕包裹树外缘，边缘不再生硬
   */
  _configureDualLayerBloom() {
    if (!this.bloomPass) return;
    const narrowS = CONFIG.bloom.narrowStrength ?? 0.90;
    const wideS = CONFIG.bloom.wideStrength ?? 0.35;

    this.bloomPass.threshold = CONFIG.bloom.threshold ?? 0.55;
    this.bloomPass.radius = CONFIG.bloom.radius ?? 0.0;
    if (this.bloomPass.highPassUniforms?.smoothWidth) {
      this.bloomPass.highPassUniforms.smoothWidth.value = CONFIG.bloom.smoothWidth ?? 0.08;
    }
    if (this.bloomPass.compositeMaterial?.uniforms?.bloomFactors) {
      // mip0 (~4px) 承载窄辉光 0.90，mip2+mip3 (~24px) 承载宽辉光 0.35，mip1 做极轻衔接消除光环断层
      this.bloomPass.compositeMaterial.uniforms.bloomFactors.value = [
        narrowS,
        narrowS * 0.14,
        wideS * 0.72,
        wideS * 0.28,
        0.0
      ];
    }
    if (this.bloomPass.bloomTintColors && this.bloomPass.bloomTintColors.length >= 5) {
      // 窄层暖白粉、宽层梦幻柔粉，避免双层叠加后树体或外缘发白发糊
      this.bloomPass.bloomTintColors[0].set(1.0, 0.86, 0.94);
      this.bloomPass.bloomTintColors[1].set(1.0, 0.78, 0.90);
      this.bloomPass.bloomTintColors[2].set(1.0, 0.68, 0.86);
      this.bloomPass.bloomTintColors[3].set(0.95, 0.58, 0.82);
      this.bloomPass.bloomTintColors[4].set(0.0, 0.0, 0.0);
    }
  }

  _syncBloomSize() {
    if (!this.bloomPass) return;
    // 高/中档使用 1× CSS 尺寸（mip0 = 0.5× 精准对应 ~4px 窄辉光，mip2 = 0.125× 精准对应 ~24px 宽辉光），低档回退 0.5×
    const bloomScale = this.quality === 'low' ? 0.5 : 1.0;
    const bw = Math.max(64, Math.floor(this._width * bloomScale));
    const bh = Math.max(64, Math.floor(this._height * bloomScale));
    this.bloomPass.setSize(bw, bh);
  }

  setQuality(tier) {
    this.quality = tier;
    const tierCfg = CONFIG.quality.tiers[tier] || CONFIG.quality.tiers.high;
    const maxDpr = Math.min(CONFIG.quality.dprMax ?? 1.5, tierCfg.dprMax ?? 1.5);
    this._baseDpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    this._dpr = Math.max(0.75, this._baseDpr * this.renderScale);

    this.renderer.setPixelRatio(this._dpr);
    this.renderer.setSize(this._width, this._height, false);
    this.useBloom = Boolean(tierCfg.useBloom);
    if (this.useBloom) {
      const targetSamples = tierCfg.msaaSamples ?? 2;
      if (!this.composer || this._currentSamples !== targetSamples) {
        this._rebuildComposer(targetSamples);
      }
      this.bloomPass.threshold = CONFIG.bloom.threshold;
      this.bloomPass.strength = CONFIG.bloom.strength * (tierCfg.bloomStrengthScale ?? 1.0);
      this.bloomPass.radius = CONFIG.bloom.radius ?? 0.0;
      this._configureDualLayerBloom();
      this.composer.setPixelRatio(this._dpr);
      this.composer.setSize(this._width, this._height);
      this._syncBloomSize();
    }
    if (this._onDprChangeCb) {
      this._onDprChangeCb(this._dpr);
    }
  }

  resize(width, height) {
    this._width = Math.max(1, width);
    this._height = Math.max(1, height);
    const tierCfg = CONFIG.quality.tiers[this.quality] || CONFIG.quality.tiers.high;
    const maxDpr = Math.min(CONFIG.quality.dprMax ?? 1.5, tierCfg.dprMax ?? 1.5);
    this._baseDpr = Math.min(window.devicePixelRatio || 1, maxDpr);
    this._dpr = Math.max(0.75, this._baseDpr * this.renderScale);

    this.renderer.setPixelRatio(this._dpr);
    this.renderer.setSize(this._width, this._height, false);

    if (this.composer) {
      this.composer.setPixelRatio(this._dpr);
      this.composer.setSize(this._width, this._height);
      this._syncBloomSize();
    }
    if (this._lowResRt) {
      this._lowResRt.setSize(
        Math.max(64, Math.floor(this._width * 0.5)),
        Math.max(64, Math.floor(this._height * 0.5))
      );
    }
  }

  render(timeSec = 0) {
    if (this._contextLost) return;
    if (this.gradePass?.uniforms?.uTime) {
      this.gradePass.uniforms.uTime.value = timeSec;
    }

    // 炸开态：先以 0.5× 低分辨率离屏渲染全屏星云与远景碎片，再由合成面片加色上采样到主画面
    if (this._lowResScene && this._lowResRt && this._lowResQuad) {
      const hasLowRes = Boolean(this._lowResScene.visible);
      this._lowResQuad.visible = hasLowRes;
      if (hasLowRes) {
        const prevTarget = this.renderer.getRenderTarget();
        this.renderer.setRenderTarget(this._lowResRt);
        this.renderer.clear(true, false, false);
        this.renderer.render(this._lowResScene, this.camera);
        this.renderer.setRenderTarget(prevTarget);
      }
    }

    if (this.useBloom && this.composer) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }

  getWebGLContext() {
    return this.renderer.getContext();
  }

  dispose() {
    if (this._canvas) {
      this._canvas.removeEventListener('webglcontextlost', this._handleContextLost, false);
      this._canvas.removeEventListener('webglcontextrestored', this._handleContextRestored, false);
    }
    if (this._lowResRt) {
      this._lowResRt.dispose();
      this._lowResRt = null;
    }
    if (this._lowResQuad) {
      this.scene.remove(this._lowResQuad);
      this._lowResQuad.geometry.dispose();
      this._lowResQuad.material.dispose();
      this._lowResQuad = null;
    }
    if (this.composer) {
      this.composer.dispose();
    }
    this.renderer.dispose();
    if (typeof this.renderer.forceContextLoss === 'function') {
      this.renderer.forceContextLoss();
    }
  }
}
