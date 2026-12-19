/**
 * 无 ?f= 参数或参数不存在时的专属提示页：
 * - 不加载、不探测、不泄露任何朋友的照片、祝福语或链接
 * - 延续暗夜星尘与粉白氛围，提供温和清晰的指引
 */
export function renderFriendNoticePage(rootEl, { reason = 'missing' } = {}) {
  const isInvalid = reason === 'invalid' || reason === 'not-found';
  const isNoCrypto = reason === 'no-crypto';

  const heading = isNoCrypto
    ? '需要在安全连接下解锁礼物'
    : isInvalid
      ? '没有找到这棵专属圣诞树'
      : '请通过专属链接打开这份礼物';

  const subtitle = isNoCrypto
    ? '浏览器加密解密功能需要 HTTPS（或本机 localhost）环境，请使用完整的 HTTPS 专属链接打开。'
    : isInvalid
      ? '这条专属链接可能已失效或有字符遗漏，请核对完整链接后再打开。'
      : '每一棵圣诞树都为不同的朋友单独加密珍藏，请使用发给你的专属链接进入。';

  rootEl.innerHTML = '';

  const page = document.createElement('main');
  page.className = 'mobile-notice-page friend-notice-page';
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
      <h1 class="friend-notice-title">${heading}</h1>
      <p class="mobile-notice-text">${subtitle}</p>
      <p class="friend-notice-sub">所有照片均经过独立端侧加密，未经专属链接与密码无法查看。</p>
    </div>
  `;

  rootEl.appendChild(page);
}
