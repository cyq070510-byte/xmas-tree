import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const PHOTOS_SRC_ROOT = path.join(ROOT, 'photos-src');
const PUBLIC_FRIENDS_ROOT = path.join(ROOT, 'public', 'friends');
const LOCAL_REGISTRY_PATH = path.join(ROOT, 'friends-local.json');

const SUPPORTED_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const HEIC_EXT = new Set(['.heic', '.heif']);
const SLUG_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const FRAME_COUNT = 8;
const DEFAULT_ITERATIONS = 310000;
const PAYLOAD_MAGIC = 'xmas-tree-friend-v1';
const SITE_BASE_URL = 'https://cyq070510-byte.github.io/xmas-tree/';

const DEFAULT_GREETING = {
  title: 'Merry Christmas',
  lines: [
    '愿这一树星光，替我照亮你每个冬夜。',
    '不必追赶时间，愿你岁岁平安，事事顺心，',
    '所有温柔与美好，都如期落在你身旁。'
  ],
  signature: 'With love, always'
};

function generateRandomSlug(len = 10) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function normalizePassword(raw) {
  return String(raw || '').trim().toLowerCase();
}

function probeImageDimensions(buf) {
  try {
    if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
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
    // 忽略解析异常
  }
  return { width: 1080, height: 1080 };
}

function extToMime(ext) {
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  return 'image/jpeg';
}

/**
 * 使用 AES-256-GCM 加密字节流，输出格式与浏览器 Web Crypto API 严格一致：
 * [12 字节随机 IV || 密文 || 16 字节 GCM 认证标签]
 */
function encryptBufferAesGcm(plainBuf, keyBuf) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyBuf, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, encrypted, authTag]);
}

function parseCliArgs(argv) {
  const opts = {
    slug: '',
    isNew: false,
    remove: false,
    password: '',
    label: '',
    role: '',
    isSample: null,
    title: '',
    lines: null,
    signature: '',
    iterations: DEFAULT_ITERATIONS
  };

  const args = argv.slice(2).filter((a) => a !== '--');
  for (let i = 0; i < args.length; i += 1) {
    const cur = args[i];
    if (cur === '--new') {
      opts.isNew = true;
    } else if (cur === '--remove') {
      opts.remove = true;
    } else if (cur === '--password' && args[i + 1]) {
      opts.password = args[++i];
    } else if (cur === '--label' && args[i + 1]) {
      opts.label = args[++i];
    } else if (cur === '--role' && args[i + 1]) {
      opts.role = args[++i].trim().toLowerCase();
    } else if (cur === '--sample') {
      opts.isSample = true;
    } else if (cur === '--real') {
      opts.isSample = false;
    } else if (cur === '--title' && args[i + 1]) {
      opts.title = args[++i];
    } else if (cur === '--lines' && args[i + 1]) {
      opts.lines = args[++i].split('|').map((s) => s.trim()).filter(Boolean);
    } else if (cur === '--signature' && args[i + 1]) {
      opts.signature = args[++i];
    } else if (cur === '--iterations' && args[i + 1]) {
      const n = Number(args[++i]);
      if (Number.isFinite(n) && n >= 100000) {
        opts.iterations = Math.floor(n);
      }
    } else if (!cur.startsWith('--') && !opts.slug) {
      opts.slug = cur.trim();
    }
  }
  return opts;
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

async function cleanStaleFiles(dir, keepNames) {
  try {
    const list = await fs.readdir(dir);
    for (const name of list) {
      if (!keepNames.has(name)) {
        await fs.unlink(path.join(dir, name)).catch(() => {});
      }
    }
  } catch {
    // 忽略目录不存在
  }
}

async function updateLocalRegistry(slug, entryOrNull) {
  const reg = (await readJsonSafe(LOCAL_REGISTRY_PATH, null)) || {
    note: '本文件仅留在本机（已被 .gitignore 忽略），绝不会提交到公开 GitHub 仓库。',
    friends: {}
  };
  if (!reg.friends || typeof reg.friends !== 'object') {
    reg.friends = {};
  }
  if (entryOrNull === null) {
    delete reg.friends[slug];
  } else {
    reg.friends[slug] = entryOrNull;
  }
  await fs.writeFile(LOCAL_REGISTRY_PATH, `${JSON.stringify(reg, null, 2)}\n`, 'utf8');
}

function printUsage() {
  console.log('用法：');
  console.log('  1) 生成新朋友随机目录：npm run friend -- --new');
  console.log('  2) 压缩并加密某位朋友：npm run friend -- <随机字符> [--password 密码]');
  console.log('  3) 移除某位朋友公开包：npm run friend -- <随机字符> --remove');
}

async function main() {
  const opts = parseCliArgs(process.argv);

  if (opts.isNew && !opts.slug) {
    opts.slug = generateRandomSlug(10);
  }

  if (!opts.slug) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  if (!SLUG_RE.test(opts.slug)) {
    console.error('❌ 随机字符格式无效：仅支持 4–64 位字母、数字、下划线或短横线。');
    process.exitCode = 1;
    return;
  }

  const slug = opts.slug;
  const srcDir = path.join(PHOTOS_SRC_ROOT, slug);
  const outDir = path.join(PUBLIC_FRIENDS_ROOT, slug);
  const localMetaPath = path.join(srcDir, 'friend.local.json');

  // 删除某位朋友的公开加密目录（不影响其他朋友，也不删本地原图）
  if (opts.remove) {
    await fs.rm(outDir, { recursive: true, force: true });
    await updateLocalRegistry(slug, null);
    console.log(`✅ 已移除公开加密目录 public/friends/${slug}/（本地原图保留，其他朋友不受影响）。`);
    return;
  }

  await fs.mkdir(srcDir, { recursive: true });

  const existingMeta = (await readJsonSafe(localMetaPath, null)) || {};
  const label = opts.label || existingMeta.label || '';
  const role = opts.role === 'owner' || opts.role === 'friend'
    ? opts.role
    : existingMeta.role === 'owner'
      ? 'owner'
      : 'friend';
  const isSample = typeof opts.isSample === 'boolean'
    ? opts.isSample
    : Boolean(existingMeta.isSample);
  let rawPassword = opts.password || existingMeta.password || '';
  const greeting = {
    title: opts.title || existingMeta.greeting?.title || DEFAULT_GREETING.title,
    lines:
      Array.isArray(opts.lines) && opts.lines.length > 0
        ? opts.lines.slice(0, 4)
        : Array.isArray(existingMeta.greeting?.lines) && existingMeta.greeting.lines.length > 0
          ? existingMeta.greeting.lines.slice(0, 4)
          : DEFAULT_GREETING.lines,
    signature: opts.signature || existingMeta.greeting?.signature || DEFAULT_GREETING.signature
  };

  // 若本地配置尚不存在，先写入模板方便主人日后维护
  if (!existingMeta.password && !opts.password && opts.isNew) {
    const template = {
      role,
      isSample: false,
      label: label || '填写朋友备注（仅本机可见）',
      password: '',
      greeting,
      captions: {}
    };
    await fs.writeFile(localMetaPath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
    console.log(`✅ 已创建新朋友本地目录：photos-src/${slug}/`);
    console.log(`   1. 把该朋友的照片（jpg/png/webp）放入 photos-src/${slug}/`);
    console.log(`   2. 在 photos-src/${slug}/friend.local.json 填写密码和专属祝福语（或命令行传 --password）`);
    console.log(`   3. 再次运行：npm run friend -- ${slug}`);
    return;
  }

  if (!rawPassword) {
    if (input.isTTY) {
      const rl = readline.createInterface({ input, output });
      try {
        rawPassword = await rl.question(`请输入该朋友的专属密码（仅存本机，不进公开仓库）：`);
      } finally {
        rl.close();
      }
    }
  }

  const normalizedPassword = normalizePassword(rawPassword);
  if (!normalizedPassword) {
    console.error(`❌ 未设置密码。请传 --password <密码> 或在 photos-src/${slug}/friend.local.json 中填写 password 字段。`);
    process.exitCode = 1;
    return;
  }

  // 保存本地私密配置（在 photos-src/ 内，已被 .gitignore 忽略）
  const nextLocalMeta = {
    role,
    isSample,
    label: label || existingMeta.label || '',
    password: rawPassword.trim(),
    greeting,
    captions: existingMeta.captions && typeof existingMeta.captions === 'object' ? existingMeta.captions : {}
  };
  await fs.writeFile(localMetaPath, `${JSON.stringify(nextLocalMeta, null, 2)}\n`, 'utf8');

  // 扫描本地原图
  const entries = await fs.readdir(srcDir, { withFileTypes: true });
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
    console.warn('⚠️ 检测到 HEIC/HEIF 照片，请先转为 JPG 后再运行：');
    for (const f of heicFiles) console.warn(`   - ${f}`);
  }

  if (imageFiles.length === 0) {
    console.error(`❌ 目录 photos-src/${slug}/ 中暂无支持的照片（jpg/png/webp）。请先放入照片后再运行。`);
    process.exitCode = 1;
    return;
  }

  let sharpMod = null;
  try {
    const loaded = await import('sharp');
    sharpMod = loaded.default || loaded;
  } catch (err) {
    console.warn(`⚠️ 未检测到 sharp，回退为加密原图字节：${err?.message || err}`);
  }

  // 生成随机 16 字节盐并通过 PBKDF2-SHA256 派生 AES-256 密钥
  const salt = crypto.randomBytes(16);
  const iterations = opts.iterations;
  const aesKey = crypto.pbkdf2Sync(normalizedPassword, salt, iterations, 32, 'sha256');

  await fs.mkdir(outDir, { recursive: true });
  const keepFiles = new Set(['config.json', 'manifest.enc']);
  const manifestPhotos = [];

  for (let i = 0; i < imageFiles.length; i += 1) {
    const srcName = imageFiles[i];
    const srcPath = path.join(srcDir, srcName);
    const num = String(i + 1).padStart(2, '0');
    const thumbFile = `t${num}.enc`;
    const fullFile = `f${num}.enc`;

    let fullPlainBuf;
    let thumbPlainBuf;
    let mime = 'image/webp';
    let width = 1080;
    let height = 1080;

    if (sharpMod) {
      const fullRes = await sharpMod(srcPath)
        .rotate()
        .resize({ width: 1080, height: 1080, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 84 })
        .toBuffer({ resolveWithObject: true });

      const thumbRes = await sharpMod(srcPath)
        .rotate()
        .resize({ width: 256, height: 256, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer({ resolveWithObject: true });

      fullPlainBuf = fullRes.data;
      thumbPlainBuf = thumbRes.data;
      width = fullRes.info.width || 1080;
      height = fullRes.info.height || 1080;
      mime = 'image/webp';
    } else {
      const ext = path.extname(srcName).toLowerCase();
      const rawBuf = await fs.readFile(srcPath);
      const dim = probeImageDimensions(rawBuf);
      fullPlainBuf = rawBuf;
      thumbPlainBuf = rawBuf;
      width = dim.width;
      height = dim.height;
      mime = extToMime(ext);
    }

    const thumbEnc = encryptBufferAesGcm(thumbPlainBuf, aesKey);
    const fullEnc = encryptBufferAesGcm(fullPlainBuf, aesKey);

    await fs.writeFile(path.join(outDir, thumbFile), thumbEnc);
    await fs.writeFile(path.join(outDir, fullFile), fullEnc);

    keepFiles.add(thumbFile);
    keepFiles.add(fullFile);

    const customCaption =
      nextLocalMeta.captions && typeof nextLocalMeta.captions[srcName] === 'string'
        ? nextLocalMeta.captions[srcName]
        : '';

    manifestPhotos.push({
      id: `p${num}`,
      thumb: thumbFile,
      full: fullFile,
      mime,
      width,
      height,
      frame: i % FRAME_COUNT,
      caption: customCaption
    });
  }

  // 加密清单（包含验证魔数、该朋友专属祝福语与匿名密文照片列表；密码不对则 GCM 解密直接失败）
  const manifestPayload = {
    magic: PAYLOAD_MAGIC,
    generatedAt: new Date().toISOString(),
    greeting,
    photos: manifestPhotos
  };
  const manifestPlainBuf = Buffer.from(JSON.stringify(manifestPayload), 'utf8');
  const manifestEncBuf = encryptBufferAesGcm(manifestPlainBuf, aesKey);
  await fs.writeFile(path.join(outDir, 'manifest.enc'), manifestEncBuf);

  // 写入公开 KDF 配置（仅含算法、迭代次数、随机盐与密文入口，不含任何密码、哈希、姓名或明文照片）
  const publicConfig = {
    version: 1,
    cipher: 'AES-GCM',
    kdf: {
      name: 'PBKDF2',
      hash: 'SHA-256',
      iterations,
      salt: salt.toString('base64')
    },
    payload: 'manifest.enc'
  };
  await fs.writeFile(path.join(outDir, 'config.json'), `${JSON.stringify(publicConfig, null, 2)}\n`, 'utf8');

  // 仅清理该朋友目录里的旧冗余文件，绝不影响其他朋友
  await cleanStaleFiles(outDir, keepFiles);

  const shareUrl = `${SITE_BASE_URL}?f=${slug}`;
  const doNotShare = role === 'owner' || isSample;
  const shareNotice =
    role === 'owner'
      ? '仅自己留存观看，请勿发给任何朋友'
      : isSample
        ? '示例包：替换 photos-src 对应目录中的真实照片并重新加密后再发给朋友'
        : '正式专属包：仅发给该位朋友，请勿混发给其他人';

  await updateLocalRegistry(slug, {
    role,
    isSample,
    doNotShare,
    shareNotice,
    label: nextLocalMeta.label || slug,
    slug,
    url: shareUrl,
    password: nextLocalMeta.password,
    photoDir: `photos-src/${slug}`,
    rebuildCommand: `npm run friend -- ${slug}`,
    photoCount: manifestPhotos.length,
    greetingTitle: greeting.title,
    updatedAt: new Date().toISOString()
  });

  console.log(`✅ 加密打包完成：共处理 ${manifestPhotos.length} 张照片（AES-256-GCM + PBKDF2-SHA256 × ${iterations}）`);
  console.log(`   公开密文目录：public/friends/${slug}/（仅含 config.json 与 .enc 密文，零明文照片/密码）`);
  console.log(`   本机档案已更新：friends-local.json（已加入 .gitignore，不会上传到仓库）`);
}

main().catch((err) => {
  console.error('❌ [friend] 执行失败：', err);
  process.exitCode = 1;
});
