import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const configPath = resolve(__dirname, '../src/config.js');

const rawArgs = process.argv.slice(2).filter((arg) => arg !== '--');
const rawPassword = rawArgs.join(' ');
const normalized = rawPassword.trim().toLowerCase();

if (!normalized) {
  console.error('用法: npm run set-password -- 新密码');
  process.exit(1);
}

const hash = createHash('sha256').update(normalized, 'utf8').digest('hex');
const content = readFileSync(configPath, 'utf8');
const pattern = /(passwordHash:\s*')([a-f0-9]{64})(')/i;

if (!pattern.test(content)) {
  console.error('未能在 src/config.js 中找到 passwordHash 字段');
  process.exit(1);
}

const updated = content.replace(pattern, `$1${hash}$3`);
writeFileSync(configPath, updated, 'utf8');
console.log(`已更新密码哈希 (${normalized.length} 位字符): ${hash}`);
