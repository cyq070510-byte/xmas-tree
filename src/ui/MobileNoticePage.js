/**
 * 手机 / 平板端轻量提示页（不加载任何 Three.js 或 3D 场景资源）：
 * 判定条件：触屏且屏宽 < 900px，或 UA 为移动端/平板
 */
export function isMobileOrTabletDevice() {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isMobileUa =
    /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|HarmonyOS|Mobile|Tablet|Silk|Kindle/i.test(ua) ||
    (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
  const hasTouch =
    'ontouchstart' in window ||
    (navigator.maxTouchPoints || 0) > 0 ||
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
  const narrowTouch = hasTouch && window.innerWidth < 900;
  return isMobileUa || narrowTouch;
}

async function copyCurrentLink() {
  const url = window.location.href;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(url);
      return true;
    } catch {
      // 非 HTTPS 或受限环境下回退到 execCommand
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

export function renderMobileNoticePage(rootEl) {
  rootEl.innerHTML = '';

  const page = document.createElement('main');
  page.className = 'mobile-notice-page';
  page.innerHTML = `
    <div class="mobile-notice-card">
      <div class="css-tree-icon" aria-hidden="true">
        <span class="css-tree-topper"></span>
        <span class="css-tree-tier css-tree-tier-1"></span>
        <span class="css-tree-tier css-tree-tier-2"></span>
        <span class="css-tree-tier css-tree-tier-3"></span>
        <span class="css-tree-trunk"></span>
        <span class="css-tree-glow"></span>
      </div>
      <p class="mobile-notice-text">这份礼物在电脑上体验最好，请用电脑浏览器打开</p>
      <button type="button" class="mobile-copy-btn">复制链接</button>
      <p class="mobile-copy-feedback" aria-live="polite"></p>
    </div>
  `;

  const copyBtn = page.querySelector('.mobile-copy-btn');
  const feedbackEl = page.querySelector('.mobile-copy-feedback');
  let resetTimer = null;

  copyBtn.addEventListener('click', async () => {
    const ok = await copyCurrentLink();
    if (resetTimer) clearTimeout(resetTimer);
    if (ok) {
      copyBtn.textContent = '已复制链接 ✓';
      copyBtn.classList.add('is-copied');
      feedbackEl.textContent = '发到电脑浏览器打开即可完整体验 ✨';
    } else {
      feedbackEl.textContent = '请手动复制浏览器地址栏链接，用电脑打开';
    }
    resetTimer = setTimeout(() => {
      copyBtn.textContent = '复制链接';
      copyBtn.classList.remove('is-copied');
      feedbackEl.textContent = '';
    }, 2800);
  });

  rootEl.appendChild(page);
}
