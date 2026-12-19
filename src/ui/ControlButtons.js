import { CONFIG } from '../config.js';

/**
 * 主场景界面控件：
 * - 右下角按钮堆叠（从下到上：摄像头、音乐、麦克风）
 * - 右上角「相册」按钮 + 「?」面板（含极光亮度滑杆+自动开关、文字/语音许愿、互动说明）
 */

const CAMERA_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M23 7l-7 5 7 5V7z"/>
    <rect x="1" y="5" width="15" height="14" rx="3" ry="3"/>
  </svg>
`;

const MUSIC_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M9 18V5l11-2v13"/>
    <circle cx="6" cy="18" r="3"/>
    <circle cx="17" cy="16" r="3"/>
  </svg>
`;

const MIC_SVG = `
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="9" y="2" width="6" height="11" rx="3"/>
    <path d="M5 10v1a7 7 0 0 0 14 0v-1"/>
    <line x1="12" y1="18" x2="12" y2="22"/>
    <line x1="8" y1="22" x2="16" y2="22"/>
  </svg>
`;

const MIC_SMALL_SVG = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="9" y="2" width="6" height="11" rx="3"/>
    <path d="M5 10v1a7 7 0 0 0 14 0v-1"/>
    <line x1="12" y1="18" x2="12" y2="22"/>
    <line x1="8" y1="22" x2="16" y2="22"/>
  </svg>
`;

const STAR_SMALL_SVG = `
  <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3L12 2z"/>
  </svg>
`;

const HELP_SVG = `
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="12" cy="12" r="9.5"/>
    <path d="M9.6 9.2a2.6 2.6 0 0 1 4.9 1.1c0 1.8-2.5 2.3-2.5 3.7"/>
    <circle cx="12" cy="17.2" r="0.8" fill="currentColor" stroke="none"/>
  </svg>
`;

const ALBUM_SVG = `
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5"/>
    <circle cx="8.5" cy="9.5" r="1.5"/>
    <path d="M21 16l-5.2-5.2a1.2 1.2 0 0 0-1.7 0L6 19"/>
  </svg>
`;

const STARDUST_SVG = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6-5.6-1.9 5.6-1.9L12 3z"/>
    <path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/>
  </svg>
`;

const GATHER_TREE_SVG = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M12 3l5.5 7h-3l4 6H5.5l4-6h-3L12 3z"/>
    <line x1="12" y1="16" x2="12" y2="21"/>
  </svg>
`;

const GREETING_SVG = `
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M20.24 12.24a6 6 0 0 0-8.49-8.49L5 10.5V19h8.5z"/>
    <line x1="16" y1="8" x2="2" y2="22"/>
    <line x1="17.5" y1="15" x2="9" y2="15"/>
  </svg>
`;

const BULB_ON_SVG = `
  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M9 18h6"/>
    <path d="M10 22h4"/>
    <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z" fill="currentColor" fill-opacity="0.22"/>
  </svg>
`;

const BULB_OFF_SVG = `
  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M9 18h6"/>
    <path d="M10 22h4"/>
    <path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>
    <line x1="3" y1="3" x2="21" y2="21"/>
  </svg>
`;

export class ControlButtons {
  constructor(
    parent,
    toast,
    {
      onExplodeToggle = null,
      onAlbumToggle = null,
      onGreetingReplay = null,
      onLightsToggle = null,
      onCameraToggle = null,
      onMusicToggle = null,
      onSfxToggle = null,
      onMicToggle = null,
      onAuroraSliderChange = null,
      onAuroraAutoChange = null,
      onWishSubmit = null,
      onVoiceWishToggle = null,
      speechSupported = false,
      initialAurora = CONFIG.aurora.defaultBrightness,
      initialAuroraAuto = CONFIG.aurora.autoEnabledDefault,
      initialSfxEnabled = true
    } = {}
  ) {
    this.toast = toast;
    this.onExplodeToggle = onExplodeToggle;
    this.onAlbumToggle = onAlbumToggle;
    this.onGreetingReplay = onGreetingReplay;
    this.onLightsToggle = onLightsToggle;
    this.onCameraToggle = onCameraToggle;
    this.onMusicToggle = onMusicToggle;
    this.onSfxToggle = onSfxToggle;
    this.onMicToggle = onMicToggle;
    this.onAuroraSliderChange = onAuroraSliderChange;
    this.onAuroraAutoChange = onAuroraAutoChange;
    this.onWishSubmit = onWishSubmit;
    this.onVoiceWishToggle = onVoiceWishToggle;
    this.speechSupported = Boolean(speechSupported);

    this.states = {
      camera: 'off',
      music: false,
      sfx: Boolean(initialSfxEnabled),
      mic: 'off',
      album: false,
      exploded: false,
      lightsOn: true,
      auroraAuto: Boolean(initialAuroraAuto),
      voiceWishListening: false
    };

    this._musicHintTimer = null;
    this._helpAutoHideTimer = null;

    // 右下角堆叠容器（flex-direction: column-reverse，DOM 顺序即从下到上：摄像头 → 音乐 → 麦克风）
    this.stack = document.createElement('div');
    this.stack.className = 'control-stack';

    this.cameraBtn = this._createCircleBtn('切换摄像头手势', CAMERA_SVG, () => {
      if (this.onCameraToggle) {
        this.onCameraToggle();
      }
    });

    this.musicBtn = this._createCircleBtn('切换背景音乐', MUSIC_SVG, () => {
      this._clearMusicHintBlink();
      if (this.onMusicToggle) {
        this.onMusicToggle();
      }
    });

    this.micBtn = this._createCircleBtn('切换麦克风声音互动', MIC_SVG, () => {
      if (this.onMicToggle) {
        this.onMicToggle();
      }
    });

    // 右下角小灯泡开关：实时显示当前亮/灭状态，点击即可一键点灯或熄灯
    this.lightBtn = this._createCircleBtn('关闭圣诞树灯光', BULB_ON_SVG, () => {
      if (this.onLightsToggle) {
        this.onLightsToggle();
      }
    });
    this.lightBtn.classList.add('light-bulb-btn', 'is-active');
    this.lightBtn.setAttribute('aria-pressed', 'true');
    this.lightBtn.title = '点亮 / 熄灭圣诞树灯光';

    this.stack.appendChild(this.cameraBtn);
    this.stack.appendChild(this.musicBtn);
    this.stack.appendChild(this.micBtn);
    this.stack.appendChild(this.lightBtn);
    parent.appendChild(this.stack);

    // 右上角横向弹性栏（星尘/聚树 + 相册 + ?，全部热区 >=44px，横竖屏自适应零重叠）
    this.topRightBar = document.createElement('div');
    this.topRightBar.className = 'top-right-bar';

    // 触摸/无权限主线入口：一键炸开星尘 / 收回成树
    this.explodeBtn = document.createElement('button');
    this.explodeBtn.type = 'button';
    this.explodeBtn.className = 'glass-pill-btn explode-btn';
    this.explodeBtn.setAttribute('aria-label', '炸开成漫天星尘');
    this.explodeBtn.setAttribute('aria-pressed', 'false');
    this.explodeBtn.innerHTML = `${STARDUST_SVG}<span>星尘</span>`;
    this.explodeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.onExplodeToggle) {
        this.onExplodeToggle();
      }
    });

    // 右上角「相册」按钮（位于 ? 旁边，一键推近看照片，键盘 P 键同步触发）
    this.albumBtn = document.createElement('button');
    this.albumBtn.type = 'button';
    this.albumBtn.className = 'glass-pill-btn album-btn';
    this.albumBtn.setAttribute('aria-label', '切换相册视角');
    this.albumBtn.setAttribute('aria-pressed', 'false');
    this.albumBtn.innerHTML = `${ALBUM_SVG}<span>相册</span>`;
    this.albumBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.onAlbumToggle) {
        this.onAlbumToggle();
      }
    });

    // 右上角「祝福」按钮：一键重新播放右侧手写与打字祝福时刻
    this.greetingBtn = document.createElement('button');
    this.greetingBtn.type = 'button';
    this.greetingBtn.className = 'glass-pill-btn greeting-btn';
    this.greetingBtn.setAttribute('aria-label', '重播圣诞祝福语');
    this.greetingBtn.innerHTML = `${GREETING_SVG}<span>祝福</span>`;
    this.greetingBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.onGreetingReplay) {
        this.onGreetingReplay();
      }
    });

    // 右上角 ? 按钮与互动/许愿/极光控制面板
    this.helpBtn = document.createElement('button');
    this.helpBtn.type = 'button';
    this.helpBtn.className = 'glass-icon-btn help-btn';
    this.helpBtn.setAttribute('aria-label', '打开互动与许愿面板');
    this.helpBtn.setAttribute('aria-expanded', 'false');
    this.helpBtn.innerHTML = HELP_SVG;

    this.helpPopover = document.createElement('div');
    this.helpPopover.className = 'help-popover';
    this.helpPopover.setAttribute('role', 'dialog');
    this.helpPopover.setAttribute('aria-label', '互动控制与许愿面板');

    const maxLen = CONFIG.wish.maxLength;
    const voiceBtnHtml = this.speechSupported
      ? `<button type="button" class="help-wish-voice-btn" aria-label="语音输入愿望" title="语音输入愿望">${MIC_SMALL_SVG}</button>`
      : '';
    const micVoiceGuide = this.speechSupported
      ? '拍手亮灯（连拍两下放烟花）、吹气吹雪、哼唱变色，或说出「圣诞快乐 / 下雪 / 点灯 / 关灯 / 许愿」。'
      : '拍手亮灯（连拍两下放烟花）、吹气吹雪、哼唱随音高变色。';

    this.helpPopover.innerHTML = `
      <div class="help-section">
        <div class="help-section-head">
          <h3>${STAR_SMALL_SVG}<span>向圣诞树许愿</span></h3>
          <span class="help-wish-count">0/${maxLen}</span>
        </div>
        <form class="help-wish-form" novalidate>
          <div class="help-wish-input-wrap">
            <input
              type="text"
              class="help-wish-input"
              maxlength="${maxLen}"
              placeholder="写下你的愿望…"
              autocomplete="off"
              autocapitalize="off"
              autocorrect="off"
              spellcheck="false"
              aria-label="输入圣诞愿望（最多 ${maxLen} 字）"
            />
            ${voiceBtnHtml}
          </div>
          <button type="submit" class="help-wish-submit">许愿</button>
        </form>
      </div>

      <div class="help-divider"></div>

      <div class="help-section">
        <div class="help-section-head">
          <h3>极光亮度</h3>
          <button
            type="button"
            class="help-auto-switch"
            role="switch"
            aria-checked="${this.states.auroraAuto ? 'true' : 'false'}"
            aria-label="切换极光自动亮度"
          >
            <span class="help-auto-dot"></span>
            <span>自动</span>
          </button>
        </div>
        <div class="help-aurora-row">
          <input
            type="range"
            class="help-aurora-range"
            min="0"
            max="100"
            step="1"
            aria-label="极光亮度滑杆"
          />
          <span class="help-aurora-val">35%</span>
        </div>
      </div>

      <div class="help-divider"></div>

      <div class="help-section">
        <div class="help-section-head">
          <h3>交互音效</h3>
          <button
            type="button"
            class="help-auto-switch help-sfx-switch ${this.states.sfx ? 'is-on' : ''}"
            role="switch"
            aria-checked="${this.states.sfx ? 'true' : 'false'}"
            aria-label="切换手势与特效音效"
          >
            <span class="help-auto-dot"></span>
            <span class="help-sfx-label">${this.states.sfx ? '开启' : '关闭'}</span>
          </button>
        </div>
        <p class="help-sfx-desc">炸开、收回、铃铛、烟花等手势与特效音效（与背景音乐独立）</p>
      </div>

      <div class="help-divider"></div>

      <div class="help-section help-guide">
        <h3>手势互动（开摄像头可用）</h3>
        <ul class="help-gestures-list is-compact">
          <li><span>✋</span><strong>张开手</strong>：保持 0.35 秒炸开成粉紫星云</li>
          <li><span>✊</span><strong>握拳合拢</strong>：炸开时收回成树，看大图时关闭</li>
          <li><span>☝️</span><strong>食指指向</strong>：滑动拨动星空，停照片 0.75 秒打开</li>
          <li><span>🤏</span><strong>捏合缩放</strong>：捏紧拉远视角，张开拉近赏图</li>
          <li><span>👋</span><strong>挥手 / 移掌</strong>：快挥吹雪，慢移旋转视角</li>
          <li><span>👍</span><strong>竖大拇指</strong>：树顶爱心闪耀并重播祝福语</li>
          <li><span>✌️</span><strong>比耶 / 🫶 比心</strong>：倒计时拍合照 / 绽放粉色爱心</li>
        </ul>
      </div>

      <div class="help-divider"></div>

      <div class="help-section help-guide">
        <h3>其他互动</h3>
        <ul>
          <li><strong>视角与星尘</strong>：拖动旋转、双指/滚轮缩放，点右上角「星尘 / 聚树」可无权限体验宇宙漫游，轻点相框看大图、点金铃铛和许愿星互动。</li>
          <li><strong>背景音乐</strong>：右下角音符键仅开/关背景音乐（开音乐时声音互动自动暂停）；交互音效默认开启，可在上方单独开关。</li>
          <li><strong>声音互动</strong>：开启右下角麦克风，${micVoiceGuide}</li>
        </ul>
      </div>
    `;

    // 阻止面板内点击、输入、拖滑杆穿透到底层 WebGL 画布；用户触碰面板时取消自动收起定时
    const stopPropagation = (e) => {
      e.stopPropagation();
      this._clearHelpAutoHide();
    };
    this.helpPopover.addEventListener('pointerdown', stopPropagation);
    this.helpPopover.addEventListener('mousedown', stopPropagation);
    this.helpPopover.addEventListener('touchstart', stopPropagation, { passive: true });
    this.helpPopover.addEventListener('wheel', stopPropagation, { passive: true });

    // 绑定许愿表单
    this.wishForm = this.helpPopover.querySelector('.help-wish-form');
    this.wishInput = this.helpPopover.querySelector('.help-wish-input');
    this.wishCountEl = this.helpPopover.querySelector('.help-wish-count');
    this.voiceWishBtn = this.helpPopover.querySelector('.help-wish-voice-btn');

    this.wishInput.addEventListener('input', () => {
      this._updateWishCounter();
    });

    this.wishForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = (this.wishInput.value || '').trim().slice(0, maxLen);
      if (!text) {
        if (this.toast) this.toast.show('先写下一句愿望吧~');
        this.wishInput.focus();
        return;
      }
      this.wishInput.value = '';
      this._updateWishCounter();
      this.toggleHelp(false);
      if (this.onWishSubmit) {
        this.onWishSubmit(text);
      }
    });

    if (this.voiceWishBtn) {
      this.voiceWishBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this.onVoiceWishToggle) {
          this.onVoiceWishToggle();
        }
      });
    }

    // 绑定极光亮度滑杆与自动开关
    this.auroraRange = this.helpPopover.querySelector('.help-aurora-range');
    this.auroraValEl = this.helpPopover.querySelector('.help-aurora-val');
    this.auroraAutoBtn = this.helpPopover.querySelector('.help-auto-switch');

    // 绑定独立交互音效开关（与背景音乐解绑，默认开启）
    this.sfxSwitchBtn = this.helpPopover.querySelector('.help-sfx-switch');
    this.sfxLabelEl = this.helpPopover.querySelector('.help-sfx-label');
    if (this.sfxSwitchBtn) {
      this.sfxSwitchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const next = !this.states.sfx;
        this.setSfxEnabledUI(next);
        if (this.onSfxToggle) {
          this.onSfxToggle(next);
        }
      });
    }

    // 摄像头开启期间，用户移出面板或结束输入后重新启动 3 秒自动收起，防止遮挡画面
    this.helpPopover.addEventListener('pointerleave', () => {
      if (this.helpOpen && this.states.camera === 'active' && document.activeElement !== this.wishInput) {
        this.scheduleHelpAutoHide(3000);
      }
    });
    this.wishInput.addEventListener('focus', () => {
      this._clearHelpAutoHide();
    });
    this.wishInput.addEventListener('blur', () => {
      if (this.helpOpen && this.states.camera === 'active') {
        this.scheduleHelpAutoHide(3000);
      }
    });

    this.auroraRange.addEventListener('input', () => {
      const pct = Math.max(0, Math.min(100, Number(this.auroraRange.value) || 0));
      this._renderAuroraVal(pct);
      if (this.onAuroraSliderChange) {
        this.onAuroraSliderChange(pct / 100);
      }
    });

    this.auroraAutoBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const next = !this.states.auroraAuto;
      this.setAuroraAutoUI(next);
      if (this.onAuroraAutoChange) {
        this.onAuroraAutoChange(next);
      }
    });

    this.setAuroraBrightnessUI(initialAurora);
    this.setAuroraAutoUI(initialAuroraAuto);
    this.setSfxEnabledUI(initialSfxEnabled);

    this.helpOpen = false;
    this.helpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleHelp(!this.helpOpen);
    });

    this._onDocPointerDown = (e) => {
      if (
        this.helpOpen &&
        !this.helpPopover.contains(e.target) &&
        !this.helpBtn.contains(e.target)
      ) {
        this.toggleHelp(false);
      }
    };
    document.addEventListener('pointerdown', this._onDocPointerDown);

    this.topRightBar.appendChild(this.explodeBtn);
    this.topRightBar.appendChild(this.albumBtn);
    this.topRightBar.appendChild(this.greetingBtn);
    this.topRightBar.appendChild(this.helpBtn);
    parent.appendChild(this.topRightBar);
    parent.appendChild(this.helpPopover);
  }

  _createCircleBtn(ariaLabel, svgHtml, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'glass-icon-btn';
    btn.setAttribute('aria-label', ariaLabel);
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = svgHtml;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (onClick) onClick();
    });
    return btn;
  }

  _updateWishCounter() {
    const len = [...(this.wishInput.value || '')].length;
    this.wishCountEl.textContent = `${Math.min(len, CONFIG.wish.maxLength)}/${CONFIG.wish.maxLength}`;
  }

  _renderAuroraVal(pct) {
    const rounded = Math.round(Math.max(0, Math.min(100, pct)));
    this.auroraRange.value = String(rounded);
    this.auroraRange.style.setProperty('--aurora-pct', `${rounded}%`);
    this.auroraValEl.textContent = `${rounded}%`;
  }

  _clearMusicHintBlink() {
    if (this._musicHintTimer) {
      clearTimeout(this._musicHintTimer);
      this._musicHintTimer = null;
    }
    this.musicBtn.classList.remove('is-hint-blink');
  }

  /**
   * 进入主场景后音乐按钮轻轻闪烁 8 秒作提示
   */
  triggerMusicHintBlink(durationMs = CONFIG.audio.musicHintBlinkMs) {
    if (this.states.music) return;
    this._clearMusicHintBlink();
    this.musicBtn.classList.add('is-hint-blink');
    this._musicHintTimer = setTimeout(() => {
      this._clearMusicHintBlink();
    }, Math.max(1000, durationMs));
  }

  setMusicActive(active) {
    const next = Boolean(active);
    this.states.music = next;
    if (next) this._clearMusicHintBlink();
    this.musicBtn.classList.toggle('is-active', next);
    this.musicBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
  }

  /**
   * 摄像头按钮状态：'off' | 'loading' | 'active'
   */
  setCameraState(state) {
    const valid = ['off', 'loading', 'active'].includes(state) ? state : 'off';
    this.states.camera = valid;
    this.cameraBtn.classList.toggle('is-active', valid === 'active' || valid === 'loading');
    this.cameraBtn.classList.toggle('is-calibrating', valid === 'loading');
    this.cameraBtn.setAttribute('aria-pressed', valid === 'off' ? 'false' : 'true');
  }

  _clearHelpAutoHide() {
    if (this._helpAutoHideTimer) {
      clearTimeout(this._helpAutoHideTimer);
      this._helpAutoHideTimer = null;
    }
  }

  /**
   * 计划在指定毫秒后自动收起已展开的帮助面板（不主动展开；若未展开则忽略）
   */
  scheduleHelpAutoHide(durationMs = 3000) {
    this._clearHelpAutoHide();
    if (!this.helpOpen) return;
    this._helpAutoHideTimer = setTimeout(() => {
      this._helpAutoHideTimer = null;
      if (this.helpOpen && document.activeElement !== this.wishInput) {
        this.toggleHelp(false);
      }
    }, Math.max(500, Number(durationMs) || 3000));
  }

  /**
   * 返回当前展开的帮助面板屏幕占位矩形（未展开时返回 null），供炸开态照片安全区动态避让
   */
  getHelpBlockedRect() {
    if (!this.helpOpen || !this.helpPopover) return null;
    const rect = this.helpPopover.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return rect;
  }

  /**
   * 兼容保留方法（摄像头开启时不再自动调用）
   */
  openHelpBriefly(durationMs = 3000) {
    this.toggleHelp(true);
    this.scheduleHelpAutoHide(durationMs);
  }

  setSfxEnabledUI(enabled) {
    const next = Boolean(enabled);
    this.states.sfx = next;
    if (!this.sfxSwitchBtn) return;
    this.sfxSwitchBtn.classList.toggle('is-on', next);
    this.sfxSwitchBtn.setAttribute('aria-checked', next ? 'true' : 'false');
    if (this.sfxLabelEl) {
      this.sfxLabelEl.textContent = next ? '开启' : '关闭';
    }
  }

  /**
   * 麦克风按钮状态：'off' | 'calibrating' | 'active' | 'paused'
   */
  setMicState(state) {
    const valid = ['off', 'calibrating', 'active', 'paused'].includes(state) ? state : 'off';
    this.states.mic = valid;
    this.micBtn.classList.toggle('is-active', valid === 'active' || valid === 'calibrating');
    this.micBtn.classList.toggle('is-calibrating', valid === 'calibrating');
    this.micBtn.classList.toggle('is-paused', valid === 'paused');
    this.micBtn.setAttribute('aria-pressed', valid === 'off' ? 'false' : 'true');
  }

  setAuroraBrightnessUI(brightness01) {
    const clamped = Math.max(0, Math.min(1, Number(brightness01) || 0));
    this._renderAuroraVal(clamped * 100);
  }

  setAuroraAutoUI(enabled) {
    const next = Boolean(enabled);
    this.states.auroraAuto = next;
    this.auroraAutoBtn.classList.toggle('is-on', next);
    this.auroraAutoBtn.setAttribute('aria-checked', next ? 'true' : 'false');
  }

  setVoiceWishListening(active) {
    const next = Boolean(active);
    this.states.voiceWishListening = next;
    if (this.voiceWishBtn) {
      this.voiceWishBtn.classList.toggle('is-listening', next);
      this.voiceWishBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
    }
  }

  setWishInputText(text) {
    if (!this.wishInput) return;
    this.wishInput.value = String(text || '').slice(0, CONFIG.wish.maxLength);
    this._updateWishCounter();
  }

  toggleHelp(open) {
    this._clearHelpAutoHide();
    this.helpOpen = Boolean(open);
    this.helpPopover.classList.toggle('is-open', this.helpOpen);
    this.helpBtn.classList.toggle('is-active', this.helpOpen);
    this.helpBtn.setAttribute('aria-expanded', this.helpOpen ? 'true' : 'false');
    // 摄像头已开启时，即使手动展开面板也默认 3 秒后自动收起（用户触碰面板或聚焦输入时暂停）
    if (this.helpOpen && this.states.camera === 'active') {
      this.scheduleHelpAutoHide(3000);
    }
  }

  setAlbumActive(active) {
    const next = Boolean(active);
    this.states.album = next;
    this.albumBtn.classList.toggle('is-active', next);
    this.albumBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
  }

  setLightsOnUI(lightsOn) {
    const isOn = Boolean(lightsOn);
    this.states.lightsOn = isOn;
    if (!this.lightBtn) return;
    this.lightBtn.classList.toggle('is-active', isOn);
    this.lightBtn.classList.toggle('is-lights-off', !isOn);
    this.lightBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    this.lightBtn.setAttribute('aria-label', isOn ? '关闭圣诞树灯光' : '点亮圣诞树灯光');
    this.lightBtn.innerHTML = isOn ? BULB_ON_SVG : BULB_OFF_SVG;
  }

  setExplodedActive(exploded) {
    const next = Boolean(exploded);
    this.states.exploded = next;
    this.explodeBtn.classList.toggle('is-active', next);
    this.explodeBtn.setAttribute('aria-pressed', next ? 'true' : 'false');
    this.explodeBtn.setAttribute('aria-label', next ? '收回凝聚成圣诞树' : '炸开成漫天星尘');
    this.explodeBtn.innerHTML = next ? `${GATHER_TREE_SVG}<span>聚树</span>` : `${STARDUST_SVG}<span>星尘</span>`;
  }

  show() {
    this.stack.classList.add('is-visible');
    this.topRightBar.classList.add('is-visible');
    this.explodeBtn.classList.add('is-visible');
    this.albumBtn.classList.add('is-visible');
    this.greetingBtn.classList.add('is-visible');
    this.helpBtn.classList.add('is-visible');
  }

  hide() {
    this.stack.classList.remove('is-visible');
    this.topRightBar.classList.remove('is-visible');
    this.explodeBtn.classList.remove('is-visible');
    this.albumBtn.classList.remove('is-visible');
    this.greetingBtn.classList.remove('is-visible');
    this.helpBtn.classList.remove('is-visible');
    this._clearMusicHintBlink();
    this.toggleHelp(false);
  }

  dispose() {
    this._clearMusicHintBlink();
    this._clearHelpAutoHide();
    document.removeEventListener('pointerdown', this._onDocPointerDown);
    this.stack.remove();
    this.topRightBar.remove();
    this.helpPopover.remove();
  }
}
