import { normalizePassword } from './sha256.js';

const SLUG_RE = /^[a-zA-Z0-9_-]{4,64}$/;
const IV_BYTES = 12;
const MIN_ITERATIONS = 100000;
const PAYLOAD_MAGIC = 'xmas-tree-friend-v1';

export function hasWebCryptoSubtle() {
  return Boolean(
    typeof window !== 'undefined' &&
      window.crypto &&
      window.crypto.subtle &&
      typeof window.crypto.subtle.importKey === 'function' &&
      typeof window.crypto.subtle.deriveKey === 'function' &&
      typeof window.crypto.subtle.decrypt === 'function'
  );
}

/**
 * 读取并校验 URL 中的 ?f=<随机字符> 参数，防路径穿越
 */
export function getFriendSlugFromUrl(search = window.location.search) {
  const raw = new URLSearchParams(search).get('f');
  if (!raw) return { raw: '', slug: '', status: 'missing' };
  const trimmed = raw.trim();
  if (!SLUG_RE.test(trimmed)) {
    return { raw: trimmed, slug: '', status: 'invalid' };
  }
  return { raw: trimmed, slug: trimmed, status: 'present' };
}

function base64ToBytes(b64) {
  const bin = atob(String(b64 || ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * 加载某位朋友的公开加密元数据（仅含 KDF 盐、迭代次数、密文入口名，不含密码/哈希/照片/祝福明文）
 */
export async function loadFriendConfig(slug) {
  if (!SLUG_RE.test(String(slug || ''))) {
    return null;
  }
  const basePath = `./friends/${slug}/`;
  try {
    const res = await fetch(`${basePath}config.json`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const cfg = await res.json();
    if (
      !cfg ||
      cfg.version !== 1 ||
      cfg.cipher !== 'AES-GCM' ||
      !cfg.kdf ||
      cfg.kdf.name !== 'PBKDF2' ||
      typeof cfg.kdf.salt !== 'string' ||
      !cfg.kdf.salt ||
      Number(cfg.kdf.iterations) < MIN_ITERATIONS ||
      typeof cfg.payload !== 'string' ||
      !/^[a-zA-Z0-9._-]+\.enc$/.test(cfg.payload)
    ) {
      return null;
    }
    return {
      slug,
      basePath,
      version: cfg.version,
      cipher: cfg.cipher,
      kdf: {
        name: 'PBKDF2',
        hash: cfg.kdf.hash === 'SHA-512' ? 'SHA-512' : 'SHA-256',
        iterations: Math.floor(Number(cfg.kdf.iterations)),
        saltBytes: base64ToBytes(cfg.kdf.salt)
      },
      payloadUrl: `${basePath}${cfg.payload}`
    };
  } catch {
    return null;
  }
}

/**
 * 通过 PBKDF2-SHA256 从用户输入密码派生非导出 AES-256-GCM 密钥（全部在浏览器本地完成，密码永不上传）
 */
export async function deriveAesGcmKey(rawPassword, kdf) {
  if (!hasWebCryptoSubtle()) {
    throw new Error('WEB_CRYPTO_UNAVAILABLE');
  }
  const normalized = normalizePassword(rawPassword);
  const encoder = new TextEncoder();
  const baseKey = await window.crypto.subtle.importKey(
    'raw',
    encoder.encode(normalized),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );

  return window.crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: kdf.saltBytes,
      iterations: kdf.iterations,
      hash: kdf.hash || 'SHA-256'
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
}

/**
 * 解密二进制 .enc 文件（格式：[12 字节随机 IV || AES-256-GCM 密文 || 16 字节认证标签]）
 */
export async function decryptEncBuffer(encArrayBuffer, aesKey) {
  const bytes = new Uint8Array(encArrayBuffer);
  if (bytes.byteLength <= IV_BYTES + 16) {
    throw new Error('CORRUPT_CIPHERTEXT');
  }
  const iv = bytes.subarray(0, IV_BYTES);
  const cipherAndTag = bytes.subarray(IV_BYTES);
  return window.crypto.subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, cipherAndTag);
}

/**
 * 某位朋友的专属解密会话：
 * - 输错密码时 AES-GCM 认证标签校验失败，不泄露任何照片或祝福语，允许重试
 * - 输对密码后缓存派生密钥与已解密 blob URL，每张缩略图/大图整个会话仅解密一次
 */
export class FriendDecryptSession {
  constructor(friendConfig) {
    this.config = friendConfig;
    this._manifestRawPromise = null;
    this._aesKey = null;
    this._blobPromiseCache = new Map();
    this._createdUrls = new Set();
    this._disposed = false;
  }

  _fetchManifestCipher() {
    if (!this._manifestRawPromise) {
      this._manifestRawPromise = fetch(this.config.payloadUrl, { cache: 'no-cache' }).then((res) => {
        if (!res.ok) throw new Error('MANIFEST_FETCH_FAILED');
        return res.arrayBuffer();
      });
    }
    return this._manifestRawPromise;
  }

  /**
   * 尝试使用用户输入密码解密该朋友的 manifest.enc
   * @returns {Promise<{ greeting: object, photos: Array, session: FriendDecryptSession } | null>}
   */
  async unlock(rawPassword) {
    if (this._disposed) return null;
    if (!hasWebCryptoSubtle()) {
      throw new Error('WEB_CRYPTO_UNAVAILABLE');
    }

    const normalized = normalizePassword(rawPassword);
    if (!normalized) return null;

    const [aesKey, encBuf] = await Promise.all([
      deriveAesGcmKey(normalized, this.config.kdf),
      this._fetchManifestCipher()
    ]);

    let plainBuf;
    try {
      plainBuf = await decryptEncBuffer(encBuf, aesKey);
    } catch {
      // 密码错误或密文不匹配：GCM 标签校验不通过，温和返回 null
      return null;
    }

    let payload;
    try {
      const text = new TextDecoder().decode(plainBuf);
      payload = JSON.parse(text);
    } catch {
      return null;
    }

    if (!payload || payload.magic !== PAYLOAD_MAGIC || !Array.isArray(payload.photos)) {
      return null;
    }

    this._aesKey = aesKey;
    const basePath = this.config.basePath;

    const photos = payload.photos.map((p, idx) => {
      const thumbFile = typeof p.thumb === 'string' ? p.thumb : '';
      const fullFile = typeof p.full === 'string' ? p.full : thumbFile;
      const mime = typeof p.mime === 'string' && p.mime.startsWith('image/') ? p.mime : 'image/webp';
      const thumbEncUrl = thumbFile ? `${basePath}${thumbFile}` : '';
      const fullEncUrl = fullFile ? `${basePath}${fullFile}` : thumbEncUrl;

      return {
        id: p.id || `p${String(idx + 1).padStart(2, '0')}`,
        thumbEncUrl,
        fullEncUrl,
        mime,
        thumb: '',
        full: '',
        width: Number(p.width) > 0 ? Number(p.width) : 1000,
        height: Number(p.height) > 0 ? Number(p.height) : 1000,
        frame: Number.isInteger(p.frame) ? p.frame : idx % 8,
        caption: typeof p.caption === 'string' ? p.caption : '',
        isPlaceholder: false,
        isDemo: false,
        isEncrypted: true,
        resolveThumb: () => this.decryptAssetToBlobUrl(thumbEncUrl, mime),
        resolveFull: () => this.decryptAssetToBlobUrl(fullEncUrl, mime)
      };
    });

    return {
      greeting: payload.greeting || null,
      photos,
      session: this
    };
  }

  /**
   * 按 URL 缓存一次性解密 .enc 资源并生成内存 blob: URL
   */
  decryptAssetToBlobUrl(encUrl, mime = 'image/webp') {
    if (this._disposed || !this._aesKey || !encUrl) {
      return Promise.resolve('');
    }
    if (this._blobPromiseCache.has(encUrl)) {
      return this._blobPromiseCache.get(encUrl);
    }

    const job = (async () => {
      try {
        // 用 no-cache 向服务器校验（ETag 未变时 304 秒回），避免替换照片重新加密后浏览器仍用旧密文导致解密失败
        const res = await fetch(encUrl, { cache: 'no-cache' });
        if (!res.ok) return '';
        const encBuf = await res.arrayBuffer();
        if (this._disposed || !this._aesKey) return '';
        const plainBuf = await decryptEncBuffer(encBuf, this._aesKey);
        if (this._disposed) return '';
        const blob = new Blob([plainBuf], { type: mime });
        const blobUrl = URL.createObjectURL(blob);
        this._createdUrls.add(blobUrl);
        return blobUrl;
      } catch {
        this._blobPromiseCache.delete(encUrl);
        return '';
      }
    })();

    this._blobPromiseCache.set(encUrl, job);
    return job;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._aesKey = null;
    this._blobPromiseCache.clear();
    for (const url of this._createdUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // 忽略释放异常
      }
    }
    this._createdUrls.clear();
  }
}
