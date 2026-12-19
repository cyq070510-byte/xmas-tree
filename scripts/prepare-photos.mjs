import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const SRC_DIR = path.join(ROOT, 'photos-src');
const OUT_DIR = path.join(ROOT, 'public', 'photos');
const FULL_DIR = path.join(OUT_DIR, 'full');
const THUMB_DIR = path.join(OUT_DIR, 'thumb');
const MANIFEST_PATH = path.join(OUT_DIR, 'manifest.json');

const SUPPORTED_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const HEIC_EXT = new Set(['.heic', '.heif']);
const FRAME_COUNT = 8;

/**
 * 纯 Node 简易读取常见图片尺寸（当 sharp 不可用回退复制时保证 manifest 仍有准确宽高）
 */
function probeImageDimensions(buf) {
  try {
    // PNG: 8-byte signature + IHDR width(16..19) height(20..23)
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
    // WebP (RIFF....WEBP)
    if (
      buf.length > 30 &&
      buf.toString('ascii', 0, 4) === 'RIFF' &&
      buf.toString('ascii', 8, 12) === 'WEBP'
    ) {
      const chunk = buf.toString('ascii', 12, 16);
      if (chunk === 'VP8X' && buf.length >= 30) {
        const w = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const h = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && buf.length >= 30) {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (chunk === 'VP8L' && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    // JPEG SOF0/SOF2
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        const marker = buf[offset + 1];
        if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
          return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) };
        }
        const segLen = buf.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        offset += 2 + segLen;
      }
    }
  } catch {
    // 忽略解析异常，回退默认比例
  }
  return { width: 1080, height: 1080 };
}

function toSafeSlug(fileName, index) {
  const base = path.parse(fileName).name;
  const cleaned = base
    .normalize('NFKC')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const prefix = String(index + 1).padStart(2, '0');
  return cleaned ? `${prefix}-${cleaned}` : `photo-${prefix}`;
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

async function cleanDirectory(dir, keepNames) {
  try {
    const existing = await fs.readdir(dir);
    for (const name of existing) {
      if (!keepNames.has(name)) {
        await fs.unlink(path.join(dir, name)).catch(() => {});
      }
    }
  } catch {
    // 忽略不存在目录
  }
}

async function loadExistingManifestMap() {
  const map = new Map();
  try {
    const raw = await fs.readFile(MANIFEST_PATH, 'utf8');
    const json = JSON.parse(raw);
    if (Array.isArray(json.photos)) {
      for (const item of json.photos) {
        if (item && item.sourceFile) {
          map.set(item.sourceFile, item);
        }
      }
    }
  } catch {
    // 首次运行无旧 manifest
  }
  return map;
}

async function main() {
  await ensureDir(SRC_DIR);
  await ensureDir(FULL_DIR);
  await ensureDir(THUMB_DIR);

  // 确保使用说明文件存在（扫描时自动跳过 .txt/.md）
  const readmePath = path.join(SRC_DIR, 'README.txt');
  try {
    await fs.access(readmePath);
  } catch {
    await fs.writeFile(
      readmePath,
      '把你的照片（jpg / png / webp）放进这个文件夹，然后运行 npm run photos 即可自动压缩并生成清单。\n如使用 iPhone 拍摄的 .heic 照片，请先转为 .jpg 后再放入。\n',
      'utf8'
    );
  }

  let sharpMod = null;
  try {
    const loaded = await import('sharp');
    sharpMod = loaded.default || loaded;
  } catch (err) {
    console.warn('⚠️ [prepare-photos] 未检测到可用的 sharp 图像处理库，已自动回退为直接复制原图。');
    console.warn('   提示：直接复制不会压缩为 WebP，移动端加载会稍慢；如需开启压缩请重新执行 npm install -D sharp。');
    console.warn(`   具体原因：${err?.message || err}`);
  }

  const entries = await fs.readdir(SRC_DIR, { withFileTypes: true });
  const heicFiles = [];
  const imageFiles = [];

  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (HEIC_EXT.has(ext)) {
      heicFiles.push(ent.name);
      continue;
    }
    if (SUPPORTED_EXT.has(ext)) {
      imageFiles.push(ent.name);
    }
  }

  imageFiles.sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));

  if (heicFiles.length > 0) {
    console.warn('⚠️ [prepare-photos] 检测到以下 HEIC/HEIF 照片，浏览器与脚本无法直接处理，请先转为 JPG 后再运行 npm run photos：');
    for (const f of heicFiles) {
      console.warn(`   - photos-src/${f}`);
    }
  }

  const prevMap = await loadExistingManifestMap();
  const keepFull = new Set();
  const keepThumb = new Set();
  const manifestPhotos = [];

  for (let i = 0; i < imageFiles.length; i += 1) {
    const srcName = imageFiles[i];
    const srcPath = path.join(SRC_DIR, srcName);
    const slug = toSafeSlug(srcName, i);
    const prev = prevMap.get(srcName);

    let fullName;
    let thumbName;
    let width = 1080;
    let height = 1080;

    if (sharpMod) {
      fullName = `${slug}.webp`;
      thumbName = `${slug}.webp`;
      const fullOut = path.join(FULL_DIR, fullName);
      const thumbOut = path.join(THUMB_DIR, thumbName);

      const fullInfo = await sharpMod(srcPath)
        .rotate()
        .resize({ width: 1080, height: 1080, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 84 })
        .toFile(fullOut);

      await sharpMod(srcPath)
        .rotate()
        .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78 })
        .toFile(thumbOut);

      width = fullInfo.width || 1080;
      height = fullInfo.height || 1080;
    } else {
      const ext = path.extname(srcName).toLowerCase();
      fullName = `${slug}${ext}`;
      thumbName = `${slug}${ext}`;
      const fullOut = path.join(FULL_DIR, fullName);
      const thumbOut = path.join(THUMB_DIR, thumbName);
      const buf = await fs.readFile(srcPath);
      const dim = probeImageDimensions(buf);
      width = dim.width;
      height = dim.height;
      await fs.writeFile(fullOut, buf);
      await fs.writeFile(thumbOut, buf);
    }

    keepFull.add(fullName);
    keepThumb.add(thumbName);

    const frameIndex =
      prev && Number.isInteger(prev.frame) && prev.frame >= 0 && prev.frame < FRAME_COUNT
        ? prev.frame
        : i % FRAME_COUNT;
    const caption = prev && typeof prev.caption === 'string' ? prev.caption : '';

    manifestPhotos.push({
      id: slug,
      sourceFile: srcName,
      file: fullName,
      thumb: `./photos/thumb/${thumbName}`,
      full: `./photos/full/${fullName}`,
      width,
      height,
      frame: frameIndex,
      caption
    });
  }

  await cleanDirectory(FULL_DIR, keepFull);
  await cleanDirectory(THUMB_DIR, keepThumb);

  const manifest = {
    generatedAt: new Date().toISOString(),
    mode: sharpMod ? 'sharp-webp' : 'fallback-copy',
    count: manifestPhotos.length,
    photos: manifestPhotos
  };

  await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  if (manifestPhotos.length === 0) {
    console.log('ℹ️ [prepare-photos] photos-src/ 中暂无照片，已生成空清单（页面将显示 3 个默认占位相框）。');
  } else {
    console.log(
      `✅ [prepare-photos] 已处理 ${manifestPhotos.length} 张照片（模式：${manifest.mode}），清单写入 public/photos/manifest.json。`
    );
  }
}

main().catch((err) => {
  console.error('❌ [prepare-photos] 处理照片时发生错误：', err);
  process.exitCode = 1;
});
