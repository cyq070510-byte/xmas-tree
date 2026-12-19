import './styles/main.css';
import { hasWebGL2 } from './utils/capabilities.js';
import { getFriendSlugFromUrl, hasWebCryptoSubtle, loadFriendConfig } from './utils/friendCrypto.js';
import { renderFallbackPage } from './ui/FallbackPage.js';
import { renderFriendNoticePage } from './ui/FriendNoticePage.js';
import { isMobileOrTabletDevice, renderMobileNoticePage } from './ui/MobileNoticePage.js';

const rootEl = document.getElementById('app');
const bootEl = document.getElementById('boot-loader');
const bootFill = document.getElementById('boot-bar-fill');
const bootPct = document.getElementById('boot-pct');

function setBootProgress(pct) {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (bootFill) bootFill.style.width = `${clamped}%`;
  if (bootPct) bootPct.textContent = `${clamped}%`;
}

function dismissBootLoader(immediate = false) {
  if (!bootEl || bootEl.classList.contains('is-done')) return;
  setBootProgress(100);
  bootEl.classList.add('is-done');
  if (immediate) {
    bootEl.remove();
    return;
  }
  setTimeout(() => {
    if (bootEl && bootEl.parentNode) {
      bootEl.remove();
    }
  }, 520);
}

async function bootstrap() {
  // 手机或平板（触屏且屏宽 <900px，或 UA 为移动端）：直接显示简洁提示页，绝不加载任何 Three.js / 3D 场景
  if (isMobileOrTabletDevice()) {
    dismissBootLoader(true);
    renderMobileNoticePage(rootEl);
    return;
  }
  if (!hasWebGL2()) {
    dismissBootLoader(true);
    renderFallbackPage(rootEl);
    return;
  }

  const searchParams = new URLSearchParams(window.location.search);
  const demoMode = searchParams.get('demo') === '1';
  const friendQuery = getFriendSlugFromUrl(window.location.search);

  let friendConfig = null;
  if (!demoMode) {
    if (friendQuery.status === 'missing') {
      dismissBootLoader(true);
      renderFriendNoticePage(rootEl, { reason: 'missing' });
      return;
    }
    if (friendQuery.status === 'invalid') {
      dismissBootLoader(true);
      renderFriendNoticePage(rootEl, { reason: 'invalid' });
      return;
    }
    if (!hasWebCryptoSubtle()) {
      dismissBootLoader(true);
      renderFriendNoticePage(rootEl, { reason: 'no-crypto' });
      return;
    }
    setBootProgress(14);
    friendConfig = await loadFriendConfig(friendQuery.slug);
    if (!friendConfig) {
      dismissBootLoader(true);
      renderFriendNoticePage(rootEl, { reason: 'not-found' });
      return;
    }
  }

  setBootProgress(24);
  const { AppController } = await import('./scenes/AppController.js');
  setBootProgress(42);
  new AppController(rootEl, {
    friendConfig,
    onProgress: (p) => setBootProgress(p),
    onFirstFrame: () => dismissBootLoader(false)
  });
}

bootstrap();
