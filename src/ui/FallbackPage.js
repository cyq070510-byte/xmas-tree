/**
 * WebGL2 不可用时的友好静态降级页（纯 CSS 飘雪 + 内联 SVG 圣诞树）
 */
export function renderFallbackPage(root) {
  const page = document.createElement('div');
  page.className = 'fallback-page';

  const snow = document.createElement('div');
  snow.className = 'fallback-snow';
  for (let i = 0; i < 36; i += 1) {
    const flake = document.createElement('span');
    flake.className = 'fallback-flake';
    const size = 3 + (i % 5) * 1.4;
    flake.style.width = `${size}px`;
    flake.style.height = `${size}px`;
    flake.style.left = `${(i * 29) % 100}%`;
    flake.style.animationDuration = `${7 + (i % 6) * 1.6}s`;
    flake.style.animationDelay = `-${(i * 0.9) % 9}s`;
    snow.appendChild(flake);
  }

  const card = document.createElement('div');
  card.className = 'fallback-card';
  card.innerHTML = `
    <svg viewBox="0 0 64 64" fill="none" aria-hidden="true">
      <path d="M32 6L18 24H25L14 39H23L12 54H52L41 39H50L39 24H46L32 6Z" fill="url(#treeGrad)" opacity="0.9"/>
      <circle cx="32" cy="7" r="2.6" fill="#ffe9b8"/>
      <defs>
        <linearGradient id="treeGrad" x1="32" y1="6" x2="32" y2="54" gradientUnits="userSpaceOnUse">
          <stop stop-color="#ffffff"/>
          <stop offset="0.6" stop-color="#ffd9e8"/>
          <stop offset="1" stop-color="#ffe9b8"/>
        </linearGradient>
      </defs>
    </svg>
    <h1>当前浏览器暂不支持 3D 星空渲染</h1>
    <p>这棵圣诞树需要浏览器支持 WebGL2。<br />请尝试使用最新版 Chrome、Edge 或 Safari 浏览器打开。</p>
  `;

  page.appendChild(snow);
  page.appendChild(card);
  root.appendChild(page);
}
