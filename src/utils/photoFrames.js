import * as THREE from 'three';

/**
 * 8 种程序绘制（Canvas 2D）带透明窗口的圣诞相框纹理：
 * 0: 松枝花环框（松针 + 红浆果）
 * 1: 雪花框（霜白边 + 四角雪花晶体）
 * 2: 铃铛框（顶部金铃铛 + 蝴蝶结）
 * 3: 拐杖糖框（红白斜纹边）
 * 4: 星星框（金色星星点缀）
 * 5: 姜饼框（波浪边 + 糖霜圆点）
 * 6: 彩灯框（边缘发光小灯泡）
 * 7: 礼盒丝带框（丝带包边 + 一角蝴蝶结）
 *
 * 比例自适应约定（3D 树卡与大图浮层完全共用）：
 * - 极端比例（>2:1 或 <1:2）统一居中裁切到 [0.5, 2.0]
 * - 边框宽度固定（不随照片长宽比拉伸），内窗口宽高比严格等于裁切后的照片宽高比
 * - 卡片长边严格不超过 maxLongEdge，照片填满窗口无任何黑边/灰边
 */
export const FRAME_STYLES = [
  { id: 0, key: 'pine', name: '松枝花环框' },
  { id: 1, key: 'snowflake', name: '雪花框' },
  { id: 2, key: 'bell', name: '铃铛框' },
  { id: 3, key: 'candy', name: '拐杖糖框' },
  { id: 4, key: 'star', name: '星星框' },
  { id: 5, key: 'gingerbread', name: '姜饼框' },
  { id: 6, key: 'lights', name: '彩灯框' },
  { id: 7, key: 'ribbon', name: '礼盒丝带框' }
];

const PALETTE = {
  frostWhite: '#fbf5f8',
  creamCard: '#f7eef2',
  champagne: '#ebd197',
  champagneDeep: '#c8a35a',
  champagneBright: '#fff2cc',
  softRed: '#c85a74',
  berryRed: '#b44864',
  inkGreen: '#2f5949',
  pineLight: '#4e7c69',
  softPink: '#f4b6cf',
  ginger: '#b67d56',
  gingerDark: '#8b5a39'
};

// 8 种相框各自协调的浅色内衬纸（白/米/浅粉，严禁黑色，宽度严格 <= 窗口短边 3%）
const FRAME_MAT_COLORS = [
  '#fcf7f9', // 0 松枝花环框：柔雪白
  '#ffffff', // 1 雪花框：纯霜白
  '#fdf6ee', // 2 铃铛框：暖米白
  '#fff8fb', // 3 拐杖糖框：糖霜白
  '#fef6f9', // 4 星星框：浅粉米
  '#fff7f1', // 5 姜饼框：奶油米白
  '#faf0f6', // 6 彩灯框：柔珠浅粉白
  '#fff1f7'  // 7 礼盒丝带框：浅樱花粉
];

export const MIN_PHOTO_ASPECT = 0.5; // 1:2
export const MAX_PHOTO_ASPECT = 2.0; // 2:1

export function clampPhotoAspect(rawWidth, rawHeight) {
  const w = Math.max(1, Number(rawWidth) || 1000);
  const h = Math.max(1, Number(rawHeight) || 1000);
  return Math.max(MIN_PHOTO_ASPECT, Math.min(MAX_PHOTO_ASPECT, w / h));
}

/**
 * 统一相框与内窗比例计算器（3D 卡片与大图浮层共用同一套几何比例）：
 * - 边框物理宽度固定（border = maxLongEdge * borderFrac），不随照片扁长拉伸变形
 * - 窗口比例 winW / winH 严格等于 clamp(rawW / rawH, 0.5, 2.0)
 * - 外框长边严格等于 maxLongEdge
 */
export function computeAdaptiveFrameLayout(rawWidth, rawHeight, maxLongEdge = 1.0, borderFrac = 0.088) {
  const winAspect = clampPhotoAspect(rawWidth, rawHeight);
  const bSide = maxLongEdge * borderFrac;
  const bTop = bSide;
  const bBottom = bSide * 1.1;

  let outerW;
  let outerH;
  let winW;
  let winH;

  if (winAspect >= 1.0) {
    outerW = maxLongEdge;
    winW = Math.max(maxLongEdge * 0.2, outerW - bSide * 2);
    winH = winW / winAspect;
    outerH = winH + bTop + bBottom;
    if (outerH > maxLongEdge) {
      const s = maxLongEdge / outerH;
      outerW *= s;
      outerH *= s;
      winW *= s;
      winH *= s;
    }
  } else {
    outerH = maxLongEdge;
    winH = Math.max(maxLongEdge * 0.2, outerH - bTop - bBottom);
    winW = winH * winAspect;
    outerW = winW + bSide * 2;
    if (outerW > maxLongEdge) {
      const s = maxLongEdge / outerW;
      outerW *= s;
      outerH *= s;
      winW *= s;
      winH *= s;
    }
  }

  const padLeft = (outerW - winW) * 0.5;
  const padRight = padLeft;
  const padSumY = outerH - winH;
  const padTop = padSumY * (bTop / (bTop + bBottom));
  const padBottom = padSumY - padTop;

  return {
    winAspect,
    outerW,
    outerH,
    outerAspect: outerW / Math.max(1e-5, outerH),
    winW,
    winH,
    padLeft,
    padRight,
    padTop,
    padBottom,
    // 窗口中心相对外框中心的归一化偏移（Y 轴朝上为正）
    winOffsetX: 0,
    winOffsetY: (padBottom - padTop) * 0.5
  };
}

function roundRectPath(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawFourPointStar(ctx, cx, cy, rOuter, rInner, color) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 8; i += 1) {
    const a = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? rOuter : rInner;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawFivePointStar(ctx, cx, cy, rOuter, rInner, color, rot = -Math.PI / 2) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let i = 0; i < 10; i += 1) {
    const a = rot + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? rOuter : rInner;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawSnowflakeCrystal(ctx, cx, cy, radius, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1.5, radius * 0.11);
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i += 1) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -radius);
    ctx.stroke();

    const b1 = -radius * 0.56;
    const b2 = -radius * 0.78;
    ctx.beginPath();
    ctx.moveTo(0, b1);
    ctx.lineTo(-radius * 0.28, b1 - radius * 0.22);
    ctx.moveTo(0, b1);
    ctx.lineTo(radius * 0.28, b1 - radius * 0.22);
    ctx.moveTo(0, b2);
    ctx.lineTo(-radius * 0.18, b2 - radius * 0.14);
    ctx.moveTo(0, b2);
    ctx.lineTo(radius * 0.18, b2 - radius * 0.14);
    ctx.stroke();
    ctx.restore();
  }
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(0, 0, radius * 0.16, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawMiniBow(ctx, cx, cy, scale, ribbonColor, highlightColor) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);

  ctx.strokeStyle = ribbonColor;
  ctx.lineWidth = 10;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-4, 4);
  ctx.quadraticCurveTo(-18, 22, -24, 38);
  ctx.moveTo(4, 4);
  ctx.quadraticCurveTo(18, 22, 24, 38);
  ctx.stroke();

  const drawLoop = (dir) => {
    const grad = ctx.createRadialGradient(dir * 16, -6, 2, dir * 18, 0, 30);
    grad.addColorStop(0, highlightColor);
    grad.addColorStop(1, ribbonColor);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(dir * 16, -24, dir * 42, -16, dir * 36, 4);
    ctx.bezierCurveTo(dir * 32, 18, dir * 12, 14, 0, 3);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  drawLoop(-1);
  drawLoop(1);

  ctx.fillStyle = highlightColor;
  roundRectPath(ctx, -8, -7, 16, 15, 6);
  ctx.fill();
  ctx.strokeStyle = ribbonColor;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
}

function drawGoldenBell(ctx, cx, cy, scale, tilt = 0) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(tilt);
  ctx.scale(scale, scale);

  const grad = ctx.createLinearGradient(-18, -12, 18, 24);
  grad.addColorStop(0, PALETTE.champagneBright);
  grad.addColorStop(0.45, PALETTE.champagne);
  grad.addColorStop(1, PALETTE.champagneDeep);

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -20);
  ctx.bezierCurveTo(14, -20, 18, -2, 24, 16);
  ctx.quadraticCurveTo(0, 23, -24, 16);
  ctx.bezierCurveTo(-18, -2, -14, -20, 0, -20);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 248, 224, 0.72)';
  ctx.lineWidth = 1.8;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255,255,255,0.75)';
  ctx.lineWidth = 3;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(-7, -10);
  ctx.quadraticCurveTo(-11, 0, -13, 10);
  ctx.stroke();

  ctx.fillStyle = PALETTE.champagneDeep;
  ctx.beginPath();
  ctx.arc(0, 20, 5.2, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
}

function drawPineCluster(ctx, x, y, angle, size) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  for (let i = -3; i <= 3; i += 1) {
    const a = i * 0.24;
    ctx.strokeStyle = i % 2 === 0 ? PALETTE.inkGreen : PALETTE.pineLight;
    ctx.lineWidth = Math.max(1.8, size * 0.12);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * size, Math.sin(a) * size);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBerryCluster(ctx, x, y, r) {
  const pts = [
    [-r * 0.75, 0],
    [r * 0.75, r * 0.15],
    [0, -r * 0.75]
  ];
  for (const [dx, dy] of pts) {
    ctx.fillStyle = PALETTE.berryRed;
    ctx.beginPath();
    ctx.arc(x + dx, y + dy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 232, 240, 0.72)';
    ctx.beginPath();
    ctx.arc(x + dx - r * 0.3, y + dy - r * 0.3, r * 0.3, 0, Math.PI * 2);
    ctx.fill();
  }
}

/**
 * 内部共享相框外框绘制逻辑（供正面透明窗口相框与背面浅色雪花背板共同复用）
 */
function _drawFrameBody(ctx, idx, width, height, pad, { cutWindow = true } = {}) {
  const padL = pad.padLeft;
  const padR = pad.padRight;
  const padT = pad.padTop;
  const padB = pad.padBottom;
  const win = {
    x: padL,
    y: padT,
    w: Math.max(8, width - padL - padR),
    h: Math.max(8, height - padT - padB)
  };
  const borderUnit = Math.max(16, (padL + padT) * 0.5);
  const margin = Math.max(4, Math.round(borderUnit * 0.14));
  const outerR = Math.round(borderUnit * 0.58);
  const innerR = Math.max(2, Math.round(borderUnit * 0.16));
  // 统一浅色衬纸（mat）：宽度严格 <= 窗口短边的 3%（取 2.5%），杜绝任何深色或黑色内边
  const matW = Math.max(2, Math.min(Math.min(win.w, win.h) * 0.025, borderUnit * 0.24));
  const matColor = FRAME_MAT_COLORS[idx] || '#fff8fb';

  const cutInnerWindow = () => {
    if (!cutWindow) return;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000000';
    roundRectPath(ctx, win.x, win.y, win.w, win.h, innerR);
    ctx.fill();
    ctx.restore();
  };

  // 先铺设浅色内衬纸（紧贴窗口外缘，宽 <= 窗口短边 3%），再裁清透明窗口并勾勒细金边，彻底消除窗口内黑边
  const drawLightMatAndTrim = (trimColor = PALETTE.champagne, lw = Math.max(1.8, borderUnit * 0.052)) => {
    ctx.save();
    ctx.fillStyle = matColor;
    roundRectPath(ctx, win.x - matW, win.y - matW, win.w + matW * 2, win.h + matW * 2, innerR + matW * 0.5);
    ctx.fill();
    ctx.restore();

    cutInnerWindow();

    ctx.save();
    ctx.strokeStyle = trimColor;
    ctx.lineWidth = lw;
    roundRectPath(ctx, win.x - matW, win.y - matW, win.w + matW * 2, win.h + matW * 2, innerR + matW * 0.5);
    ctx.stroke();
    ctx.restore();
  };

  const strokeInnerGold = (color = PALETTE.champagne, lw = Math.max(1.8, borderUnit * 0.052)) => {
    drawLightMatAndTrim(color, lw);
  };

  if (idx === 0) {
    // 0. 松枝花环框
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#f4edf0');
    grad.addColorStop(1, '#e7dde3');
    ctx.fillStyle = grad;
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.fill();
    cutInnerWindow();

    const stepPx = Math.max(26, borderUnit * 0.72);
    const nX = Math.max(4, Math.round((width - borderUnit * 1.1) / stepPx));
    const nY = Math.max(4, Math.round((height - borderUnit * 1.1) / stepPx));
    const needleSz = borderUnit * 0.58;
    for (let i = 0; i <= nX; i += 1) {
      const k = i / nX;
      const px = padL * 0.65 + k * (width - padL * 1.3);
      drawPineCluster(ctx, px, padT * 0.52, 0.12, needleSz);
      drawPineCluster(ctx, px, padT * 0.52, Math.PI + 0.12, needleSz * 0.88);
      drawPineCluster(ctx, px, height - padB * 0.52, Math.PI + 0.12, needleSz);
      drawPineCluster(ctx, px, height - padB * 0.52, 0.12, needleSz * 0.88);
    }
    for (let i = 1; i < nY; i += 1) {
      const k = i / nY;
      const py = padT * 0.65 + k * (height - padT * 0.65 - padB * 0.65);
      drawPineCluster(ctx, padL * 0.52, py, -Math.PI * 0.5 + 0.12, needleSz);
      drawPineCluster(ctx, padL * 0.52, py, Math.PI * 0.5 + 0.12, needleSz * 0.88);
      drawPineCluster(ctx, width - padR * 0.52, py, Math.PI * 0.5 + 0.12, needleSz);
      drawPineCluster(ctx, width - padR * 0.52, py, -Math.PI * 0.5 + 0.12, needleSz * 0.88);
    }
    const br = borderUnit * 0.15;
    drawBerryCluster(ctx, padL * 0.62, padT * 0.62, br);
    drawBerryCluster(ctx, width - padR * 0.62, padT * 0.62, br);
    drawBerryCluster(ctx, padL * 0.62, height - padB * 0.58, br);
    drawBerryCluster(ctx, width - padR * 0.62, height - padB * 0.58, br);
    drawBerryCluster(ctx, width * 0.5, padT * 0.52, br * 1.08);
    drawBerryCluster(ctx, width * 0.5, height - padB * 0.52, br * 1.08);
    cutInnerWindow();
    strokeInnerGold(PALETTE.champagne);
  } else if (idx === 1) {
    // 1. 雪花框
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#ffffff');
    grad.addColorStop(0.5, '#f4eff8');
    grad.addColorStop(1, '#eae4f2');
    ctx.fillStyle = grad;
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.fill();
    cutInnerWindow();

    const inset = Math.round(borderUnit * 0.34);
    ctx.strokeStyle = 'rgba(235, 209, 151, 0.72)';
    ctx.lineWidth = Math.max(2, borderUnit * 0.055);
    roundRectPath(ctx, inset, inset, width - inset * 2, height - inset * 2, outerR * 0.72);
    ctx.stroke();

    const sr = borderUnit * 0.52;
    const corners = [
      [padL * 0.68, padT * 0.68],
      [width - padR * 0.68, padT * 0.68],
      [padL * 0.68, height - padB * 0.66],
      [width - padR * 0.68, height - padB * 0.66]
    ];
    for (const [cx, cy] of corners) {
      drawSnowflakeCrystal(ctx, cx, cy, sr, '#b8c8e2');
      drawSnowflakeCrystal(ctx, cx, cy, sr * 0.72, '#ffffff');
    }
    drawFourPointStar(ctx, width * 0.5, padT * 0.5, sr * 0.38, sr * 0.13, PALETTE.champagne);
    drawFourPointStar(ctx, width * 0.5, height - padB * 0.5, sr * 0.38, sr * 0.13, PALETTE.champagne);
    strokeInnerGold('#d9e3f4');
  } else if (idx === 2) {
    // 2. 铃铛框
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, '#fcf6f8');
    grad.addColorStop(1, '#f3e7dc');
    ctx.fillStyle = grad;
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.fill();
    cutInnerWindow();

    const inset = Math.round(borderUnit * 0.30);
    ctx.strokeStyle = PALETTE.champagne;
    ctx.lineWidth = Math.max(2.5, borderUnit * 0.08);
    roundRectPath(ctx, inset, inset, width - inset * 2, height - inset * 2, outerR * 0.78);
    ctx.stroke();
    strokeInnerGold(PALETTE.champagneDeep);

    const sc = borderUnit / 52;
    drawGoldenBell(ctx, width * 0.5 - 15 * sc, padT * 0.72, sc * 0.80, 0.28);
    drawGoldenBell(ctx, width * 0.5 + 15 * sc, padT * 0.72, sc * 0.80, -0.28);
    drawMiniBow(ctx, width * 0.5, padT * 0.42, sc * 0.84, PALETTE.softRed, '#f2a4ba');
  } else if (idx === 3) {
    // 3. 拐杖糖框
    ctx.save();
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.clip();
    ctx.fillStyle = PALETTE.frostWhite;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = PALETTE.softRed;
    const stripeW = Math.max(10, Math.round(borderUnit * 0.50));
    const span = width + height;
    for (let x = -height; x < span; x += stripeW * 2) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + stripeW, 0);
      ctx.lineTo(x + stripeW - height, height);
      ctx.lineTo(x - height, height);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255, 245, 249, 0.24)';
    ctx.fillRect(0, 0, width, height);
    ctx.restore();

    cutInnerWindow();
    strokeInnerGold(PALETTE.champagneBright, Math.max(3, borderUnit * 0.09));
    ctx.strokeStyle = 'rgba(255,255,255,0.75)';
    ctx.lineWidth = 2;
    roundRectPath(ctx, margin + 2, margin + 2, width - (margin + 2) * 2, height - (margin + 2) * 2, outerR);
    ctx.stroke();
  } else if (idx === 4) {
    // 4. 星星框
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#fdf3f7');
    grad.addColorStop(1, '#f4e8f0');
    ctx.fillStyle = grad;
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.fill();
    cutInnerWindow();

    const inset = Math.round(borderUnit * 0.32);
    ctx.strokeStyle = 'rgba(235, 209, 151, 0.65)';
    ctx.lineWidth = Math.max(2, borderUnit * 0.048);
    roundRectPath(ctx, inset, inset, width - inset * 2, height - inset * 2, outerR * 0.78);
    ctx.stroke();

    const nX = Math.max(4, Math.round((width - borderUnit) / (borderUnit * 1.45)));
    const nY = Math.max(3, Math.round((height - borderUnit) / (borderUnit * 1.55)));
    const rBig = borderUnit * 0.30;
    const rSmall = borderUnit * 0.20;
    for (let i = 0; i <= nX; i += 1) {
      const px = padL * 0.75 + (i / nX) * (width - padL * 1.5);
      if (i % 2 === 0) {
        drawFivePointStar(ctx, px, padT * 0.50, rBig, rBig * 0.44, PALETTE.champagne);
        drawFivePointStar(ctx, px, height - padB * 0.50, rBig, rBig * 0.44, PALETTE.champagne);
      } else {
        drawFourPointStar(ctx, px, padT * 0.50, rSmall * 1.15, rSmall * 0.34, PALETTE.champagneDeep);
        drawFourPointStar(ctx, px, height - padB * 0.50, rSmall * 1.15, rSmall * 0.34, PALETTE.champagneDeep);
      }
    }
    for (let i = 1; i < nY; i += 1) {
      const py = padT * 0.75 + (i / nY) * (height - padT * 0.75 - padB * 0.75);
      if (i % 2 === 0) {
        drawFivePointStar(ctx, padL * 0.50, py, rBig * 0.88, rBig * 0.38, PALETTE.champagne);
        drawFivePointStar(ctx, width - padR * 0.50, py, rBig * 0.88, rBig * 0.38, PALETTE.champagne);
      } else {
        drawFourPointStar(ctx, padL * 0.50, py, rSmall * 1.05, rSmall * 0.32, PALETTE.champagneDeep);
        drawFourPointStar(ctx, width - padR * 0.50, py, rSmall * 1.05, rSmall * 0.32, PALETTE.champagneDeep);
      }
    }
    strokeInnerGold(PALETTE.champagne);
  } else if (idx === 5) {
    // 5. 姜饼框
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#c89167');
    grad.addColorStop(1, '#9d6944');
    ctx.fillStyle = grad;
    const gbMargin = Math.round(borderUnit * 0.28);
    roundRectPath(ctx, gbMargin, gbMargin, width - gbMargin * 2, height - gbMargin * 2, outerR);
    ctx.fill();

    const bumpR = borderUnit * 0.31;
    ctx.fillStyle = '#bc845b';
    const topCount = Math.max(4, Math.floor((width - borderUnit) / (bumpR * 1.55)));
    for (let i = 0; i <= topCount; i += 1) {
      const bx = borderUnit * 0.5 + (i / topCount) * (width - borderUnit);
      ctx.beginPath();
      ctx.arc(bx, gbMargin + bumpR * 0.25, bumpR, 0, Math.PI * 2);
      ctx.arc(bx, height - gbMargin - bumpR * 0.25, bumpR, 0, Math.PI * 2);
      ctx.fill();
    }
    const sideCount = Math.max(4, Math.floor((height - borderUnit) / (bumpR * 1.55)));
    for (let i = 0; i <= sideCount; i += 1) {
      const by = borderUnit * 0.5 + (i / sideCount) * (height - borderUnit);
      ctx.beginPath();
      ctx.arc(gbMargin + bumpR * 0.25, by, bumpR, 0, Math.PI * 2);
      ctx.arc(width - gbMargin - bumpR * 0.25, by, bumpR, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.fillStyle = PALETTE.frostWhite;
    const dotR = Math.max(2.6, borderUnit * 0.11);
    for (let i = 0; i <= topCount; i += 1) {
      const bx = borderUnit * 0.5 + (i / topCount) * (width - borderUnit);
      ctx.beginPath();
      ctx.arc(bx, gbMargin + bumpR * 0.42, dotR, 0, Math.PI * 2);
      ctx.arc(bx, height - gbMargin - bumpR * 0.42, dotR, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 1; i < sideCount; i += 1) {
      const by = borderUnit * 0.5 + (i / sideCount) * (height - borderUnit);
      ctx.beginPath();
      ctx.arc(gbMargin + bumpR * 0.42, by, dotR, 0, Math.PI * 2);
      ctx.arc(width - gbMargin - bumpR * 0.42, by, dotR, 0, Math.PI * 2);
      ctx.fill();
    }

    cutInnerWindow();
    strokeInnerGold('#fff4f8', Math.max(3, borderUnit * 0.08));
  } else if (idx === 6) {
    // 6. 彩灯框（柔雅暮紫梅色边框 + 暖浅粉白内衬纸，发光彩灯清晰通透且绝无发黑内边）
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#5a4366');
    grad.addColorStop(0.5, '#4b3858');
    grad.addColorStop(1, '#3e2e4c');
    ctx.fillStyle = grad;
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.fill();
    cutInnerWindow();

    ctx.strokeStyle = 'rgba(244, 218, 168, 0.55)';
    ctx.lineWidth = 2;
    roundRectPath(ctx, padL * 0.5, padT * 0.5, width - (padL + padR) * 0.5, height - (padT + padB) * 0.5, outerR * 0.65);
    ctx.stroke();

    const bulbColors = ['#ffe9b8', '#ffb3d4', '#a8ebd0', '#ffd0a8'];
    const bulbR = borderUnit * 0.17;
    const pts = [];
    const nX = Math.max(4, Math.round((width - borderUnit) / (borderUnit * 1.15)));
    const nY = Math.max(4, Math.round((height - borderUnit) / (borderUnit * 1.15)));
    for (let i = 0; i <= nX; i += 1) {
      pts.push([padL * 0.55 + (i / nX) * (width - padL * 0.55 - padR * 0.55), padT * 0.50]);
      pts.push([padL * 0.55 + (i / nX) * (width - padL * 0.55 - padR * 0.55), height - padB * 0.50]);
    }
    for (let i = 1; i < nY; i += 1) {
      pts.push([padL * 0.50, padT * 0.55 + (i / nY) * (height - padT * 0.55 - padB * 0.55)]);
      pts.push([width - padR * 0.50, padT * 0.55 + (i / nY) * (height - padT * 0.55 - padB * 0.55)]);
    }
    pts.forEach(([bx, by], k) => {
      const col = bulbColors[k % bulbColors.length];
      const glow = ctx.createRadialGradient(bx, by, 1, bx, by, bulbR * 2.4);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.38, col);
      glow.addColorStop(1, 'rgba(255,230,242,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(bx, by, bulbR * 2.4, 0, Math.PI * 2);
      ctx.fill();
    });
    strokeInnerGold(PALETTE.champagne);
  } else {
    // 7. 礼盒丝带框
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#fff7fa');
    grad.addColorStop(1, '#f7e9f0');
    ctx.fillStyle = grad;
    roundRectPath(ctx, margin, margin, width - margin * 2, height - margin * 2, outerR);
    ctx.fill();

    const insetMid = Math.round(borderUnit * 0.42);
    ctx.strokeStyle = PALETTE.softPink;
    ctx.lineWidth = Math.max(8, Math.round(borderUnit * 0.34));
    roundRectPath(ctx, insetMid, insetMid, width - insetMid * 2, height - insetMid * 2, outerR * 0.72);
    ctx.stroke();

    const insetEdge = Math.round(borderUnit * 0.24);
    ctx.strokeStyle = PALETTE.champagne;
    ctx.lineWidth = 2;
    roundRectPath(ctx, insetEdge, insetEdge, width - insetEdge * 2, height - insetEdge * 2, outerR * 0.8);
    ctx.stroke();

    cutInnerWindow();
    strokeInnerGold(PALETTE.champagne);

    const sc = borderUnit / 52;
    ctx.save();
    ctx.translate(width - padR * 0.68, padT * 0.68);
    ctx.rotate(0.55);
    drawMiniBow(ctx, 0, 0, sc * 0.90, '#e88eb4', '#ffd8e9');
    ctx.restore();
  }

  return { win, innerR, outerR, borderUnit };
}

function _resolvePixelPads(width, height, padSpec = null) {
  if (padSpec && Number.isFinite(padSpec.padLeft)) {
    return {
      padLeft: Math.round(padSpec.padLeft),
      padRight: Math.round(padSpec.padRight ?? padSpec.padLeft),
      padTop: Math.round(padSpec.padTop ?? padSpec.padLeft),
      padBottom: Math.round(padSpec.padBottom ?? padSpec.padLeft * 1.1)
    };
  }
  const ref = Math.max(width, height);
  const b = Math.round(ref * 0.088);
  return {
    padLeft: b,
    padRight: b,
    padTop: b,
    padBottom: Math.round(b * 1.1)
  };
}

/**
 * 在指定尺寸的离屏 Canvas 上绘制带透明中间照片窗口的相框（边框宽度固定、窗口比例精确匹配照片比例）
 */
export function renderPhotoFrameCanvas(styleIndex, width = 512, height = 600, padSpec = null) {
  const idx = ((Number(styleIndex) || 0) % FRAME_STYLES.length + FRAME_STYLES.length) % FRAME_STYLES.length;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const pad = _resolvePixelPads(width, height, padSpec);
  const { win } = _drawFrameBody(ctx, idx, width, height, pad, { cutWindow: true });
  return { canvas, windowRect: win };
}

/**
 * 绘制与正面同款的相框背面（带柔和浅色粉白底 + 精致雪花暗纹，绝非纯灰背板）
 */
export function renderPhotoFrameBackCanvas(styleIndex, width = 512, height = 600, padSpec = null) {
  const idx = ((Number(styleIndex) || 0) % FRAME_STYLES.length + FRAME_STYLES.length) % FRAME_STYLES.length;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const pad = _resolvePixelPads(width, height, padSpec);
  const { win, innerR, borderUnit } = _drawFrameBody(ctx, idx, width, height, pad, { cutWindow: false });

  // 给背面同款外框叠加一层极柔和的粉白暖纱，确保任意款白色边框在低透明下也呈现柔和粉白而非冷灰
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  ctx.fillStyle = 'rgba(255, 198, 228, 0.24)';
  ctx.fillRect(0, 0, width, height);
  ctx.restore();

  // 内区填充柔和粉白底 + 清晰高辨识浅色雪花暗纹（在线性/sRGB 低透明状态下依然呈现温润粉白雪花，绝不发灰变白板）
  ctx.save();
  roundRectPath(ctx, win.x, win.y, win.w, win.h, innerR);
  ctx.clip();

  const backGrad = ctx.createLinearGradient(win.x, win.y, win.x + win.w, win.y + win.h);
  backGrad.addColorStop(0, '#ffd4e7');
  backGrad.addColorStop(0.5, '#f9bad6');
  backGrad.addColorStop(1, '#efa5c8');
  ctx.fillStyle = backGrad;
  ctx.fillRect(win.x, win.y, win.w, win.h);

  // 中心粉白柔晕提亮
  const radCenter = ctx.createRadialGradient(
    win.x + win.w * 0.5,
    win.y + win.h * 0.5,
    4,
    win.x + win.w * 0.5,
    win.y + win.h * 0.5,
    Math.max(win.w, win.h) * 0.62
  );
  radCenter.addColorStop(0, 'rgba(255, 245, 250, 0.52)');
  radCenter.addColorStop(1, 'rgba(255, 178, 214, 0.08)');
  ctx.fillStyle = radCenter;
  ctx.fillRect(win.x, win.y, win.w, win.h);

  // 内框香槟金细线
  const lineInset = Math.max(8, Math.round(borderUnit * 0.22));
  ctx.strokeStyle = 'rgba(255, 238, 198, 0.82)';
  ctx.lineWidth = Math.max(2.4, borderUnit * 0.055);
  roundRectPath(ctx, win.x + lineInset, win.y + lineInset, win.w - lineInset * 2, win.h - lineInset * 2, innerR * 0.7);
  ctx.stroke();

  // 中央加粗清透纯白主雪花 + 四角浅色雪花暗纹（即使缩到远距 25px 卡片依然清晰可见，绝不糊成灰块）
  const minWin = Math.min(win.w, win.h);
  const cx = win.x + win.w * 0.5;
  const cy = win.y + win.h * 0.5;
  drawSnowflakeCrystal(ctx, cx, cy, minWin * 0.34, 'rgba(255, 255, 255, 0.98)');
  drawSnowflakeCrystal(ctx, cx, cy, minWin * 0.25, '#ffffff');

  const subFlakes = [
    [0.23, 0.23, 0.12],
    [0.77, 0.23, 0.12],
    [0.23, 0.77, 0.12],
    [0.77, 0.77, 0.12]
  ];
  for (const [fx, fy, fr] of subFlakes) {
    drawSnowflakeCrystal(ctx, win.x + win.w * fx, win.y + win.h * fy, minWin * fr, 'rgba(255, 248, 252, 0.92)');
  }

  // 点缀香槟金小星点
  const starPts = [
    [0.5, 0.15],
    [0.5, 0.85],
    [0.15, 0.5],
    [0.85, 0.5]
  ];
  for (const [fx, fy] of starPts) {
    drawFourPointStar(ctx, win.x + win.w * fx, win.y + win.h * fy, minWin * 0.062, minWin * 0.022, '#fff0c8');
  }
  ctx.restore();

  // 叠加一条内框细金边衔接同款边框
  ctx.save();
  ctx.strokeStyle = PALETTE.champagne;
  ctx.lineWidth = Math.max(2, borderUnit * 0.06);
  roundRectPath(ctx, win.x - 1, win.y - 1, win.w + 2, win.h + 2, innerR);
  ctx.stroke();
  ctx.restore();

  return { canvas, windowRect: win };
}

/**
 * 生成默认渐变占位相框内图（photos-src 为空或加载失败时自动使用，优雅降级不报错）
 */
export function createPlaceholderPhotoCanvas(index = 0, width = 512, height = 640) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const palettes = [
    ['#2a1829', '#5e2c4a', '#c97da0'],
    ['#1b2136', '#463152', '#c89ab5'],
    ['#291e2b', '#663c54', '#dfba98'],
    ['#162231', '#2d4b5a', '#9fc8c0'],
    ['#2e1c2e', '#764162', '#eba7c4'],
    ['#231b2e', '#523862', '#d7b0cb']
  ];
  const [c0, c1, c2] = palettes[index % palettes.length];
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, c0);
  grad.addColorStop(0.55, c1);
  grad.addColorStop(1, c2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 42; i += 1) {
    const sx = ((Math.sin(i * 12.9898 + index) * 43758.5453) % 1 + 1) % 1;
    const sy = ((Math.sin(i * 78.233 + index * 3) * 19341.231) % 1 + 1) % 1;
    const r = 1.5 + (i % 4) * 1.4;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 233, 184, 0.55)' : 'rgba(255, 224, 238, 0.45)';
    ctx.beginPath();
    ctx.arc(sx * width, sy * height, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const minSide = Math.min(width, height);
  drawSnowflakeCrystal(ctx, width * 0.5, height * 0.36, minSide * 0.11, 'rgba(255, 240, 247, 0.78)');

  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff5f9';
  ctx.font = `600 ${Math.round(minSide * 0.082)}px "PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",sans-serif`;
  ctx.fillText('把照片放进来吧', width * 0.5, height * 0.60);

  ctx.fillStyle = 'rgba(255, 233, 184, 0.86)';
  ctx.font = `400 ${Math.round(minSide * 0.044)}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
  ctx.fillText('photos-src/ → npm run photos', width * 0.5, height * 0.69);

  return canvas;
}

/**
 * 演示模式 (?demo=1) 程序生成 15 张涵盖竖图/横图/方图及极端比例的占位照片
 */
export function createDemoPhotoCanvas(index = 0, width = 640, height = 800) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const num = index + 1;

  const palettes = [
    ['#1d1532', '#5b2b58', '#d988b0'],
    ['#102135', '#215466', '#72c8b8'],
    ['#2c1828', '#7a3c56', '#e9ba96'],
    ['#1f1c3d', '#543c78', '#cf96c6'],
    ['#182630', '#3d5866', '#d8b7c4'],
    ['#331d2c', '#884c5e', '#f0c9a8'],
    ['#131932', '#2f3d72', '#a896e4'],
    ['#2a1a2e', '#6f365c', '#e89ec0'],
    ['#15252e', '#2d5c62', '#9cd8bc'],
    ['#2c1f2e', '#6e4756', '#e6c69c'],
    ['#1d1836', '#4c3468', '#de9cb8'],
    ['#251828', '#683450', '#f0b8cf'],
    ['#161f36', '#394f78', '#c6b2e8'],
    ['#2d1b2c', '#7c405c', '#f2c8b2'],
    ['#172830', '#38626e', '#b9ded2']
  ];
  const [c0, c1, c2] = palettes[index % palettes.length];
  const grad = ctx.createLinearGradient(0, 0, width * 0.85, height);
  grad.addColorStop(0, c0);
  grad.addColorStop(0.52, c1);
  grad.addColorStop(1, c2);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const radGlow = ctx.createRadialGradient(width * 0.5, height * 0.42, 10, width * 0.5, height * 0.42, Math.max(width, height) * 0.48);
  radGlow.addColorStop(0, 'rgba(255, 240, 248, 0.24)');
  radGlow.addColorStop(1, 'rgba(255, 240, 248, 0)');
  ctx.fillStyle = radGlow;
  ctx.fillRect(0, 0, width, height);

  for (let i = 0; i < 48; i += 1) {
    const sx = ((Math.sin(i * 19.13 + index * 7.3) * 43758.5453) % 1 + 1) % 1;
    const sy = ((Math.sin(i * 67.71 + index * 3.1) * 19341.231) % 1 + 1) % 1;
    const r = i % 5 === 0 ? Math.min(width, height) * 0.022 : 2 + (i % 4) * 1.5;
    ctx.fillStyle = i % 3 === 0 ? 'rgba(255, 233, 184, 0.36)' : 'rgba(255, 232, 244, 0.32)';
    ctx.beginPath();
    ctx.arc(sx * width, sy * height, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const minSide = Math.min(width, height);
  drawSnowflakeCrystal(ctx, width * 0.5, height * 0.22, minSide * 0.075, 'rgba(255, 244, 249, 0.72)');

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(255, 250, 252, 0.96)';
  ctx.shadowColor = 'rgba(18, 8, 22, 0.45)';
  ctx.shadowBlur = 16;
  ctx.font = `700 ${Math.round(minSide * 0.28)}px "PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",sans-serif`;
  ctx.fillText(String(num).padStart(2, '0'), width * 0.5, height * 0.49);

  ctx.fillStyle = '#ffe9b8';
  ctx.font = `600 ${Math.round(minSide * 0.11)}px "PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",sans-serif`;
  ctx.fillText(`照片 ${num}`, width * 0.5, height * 0.71);

  const orientTag = width > height * 1.05 ? '横图' : height > width * 1.05 ? '竖图' : '方图';
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255, 236, 244, 0.82)';
  ctx.font = `400 ${Math.round(minSide * 0.052)}px "PingFang SC","HarmonyOS Sans SC","Microsoft YaHei",sans-serif`;
  ctx.fillText(`${orientTag} · ${width}×${height}`, width * 0.5, height * 0.84);

  return canvas;
}

const frameTextureCache = new Map();
const frameBackTextureCache = new Map();

function _buildFrameCacheKey(styleIndex, winAspect) {
  const idx = ((Number(styleIndex) || 0) % FRAME_STYLES.length + FRAME_STYLES.length) % FRAME_STYLES.length;
  const clamped = Math.max(MIN_PHOTO_ASPECT, Math.min(MAX_PHOTO_ASPECT, winAspect));
  const bucket = Math.round(clamped * 100);
  return { idx, clamped, key: `${idx}_${bucket}` };
}

/**
 * 获取缓存的 Three.js 正面透明相框纹理（按精确照片比例 [0.5, 2.0] 与固定边框宽度生成）
 */
export function getPhotoFrameTexture(styleIndex, photoAspect = 0.8) {
  const { idx, clamped, key } = _buildFrameCacheKey(styleIndex, photoAspect);
  if (frameTextureCache.has(key)) {
    return frameTextureCache.get(key);
  }

  const maxSide = 512;
  const layout = computeAdaptiveFrameLayout(clamped * 1000, 1000, maxSide);
  const w = Math.max(64, Math.round(layout.outerW));
  const h = Math.max(64, Math.round(layout.outerH));
  const { canvas, windowRect } = renderPhotoFrameCanvas(idx, w, h, layout);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;

  const entry = {
    texture: tex,
    width: w,
    height: h,
    windowRect,
    layout,
    aspect: w / h
  };
  frameTextureCache.set(key, entry);
  return entry;
}

/**
 * 获取缓存的 Three.js 同款相框背面纹理（带浅色雪花花纹，绝非纯灰背板）
 */
export function getPhotoFrameBackTexture(styleIndex, photoAspect = 0.8) {
  const { idx, clamped, key } = _buildFrameCacheKey(styleIndex, photoAspect);
  if (frameBackTextureCache.has(key)) {
    return frameBackTextureCache.get(key);
  }

  const maxSide = 512;
  const layout = computeAdaptiveFrameLayout(clamped * 1000, 1000, maxSide);
  const w = Math.max(64, Math.round(layout.outerW));
  const h = Math.max(64, Math.round(layout.outerH));
  const { canvas } = renderPhotoFrameBackCanvas(idx, w, h, layout);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;

  const entry = {
    texture: tex,
    width: w,
    height: h,
    layout,
    aspect: w / h
  };
  frameBackTextureCache.set(key, entry);
  return entry;
}

export function disposePhotoFrameCache() {
  for (const entry of frameTextureCache.values()) {
    entry.texture.dispose();
  }
  frameTextureCache.clear();
  for (const entry of frameBackTextureCache.values()) {
    entry.texture.dispose();
  }
  frameBackTextureCache.clear();
}
