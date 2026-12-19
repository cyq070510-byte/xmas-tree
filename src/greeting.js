/**
 * 圣诞树右侧祝福语配置（本地字体渲染，零外网请求）
 * 修改这里的文字后，如需新增未包含的生僻汉字，可重新运行字体子集化或沿用已内置的 450+ 常用祝福汉字。
 */
export const GREETING = {
  // 第一行手写英文大标题（Great Vibes 64px，白色带粉色光晕，逐字书写 2 秒）
  title: 'Merry Christmas',

  // 下面 3–4 行中文祝福（Noto Serif SC 22px，行距 1.9，逐字打出 + 光标闪烁）
  lines: [
    '愿这一树星光，替我照亮你每个冬夜。',
    '不必追赶时间，愿你岁岁平安，事事顺心，',
    '所有温柔与美好，都如期落在你身旁。'
  ],

  // 末尾手写签名（Great Vibes 28px）
  signature: 'With love, always',

  // 动画节奏参数
  titleDurationSec: 2.0,
  charIntervalMs: 85,
  linePauseMs: 360,
  signatureDelayMs: 320,
  autoPlayDelayMs: 1100
};
