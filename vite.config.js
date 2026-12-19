import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

export default defineConfig(({ command, mode }) => {
  const isHttps = mode === 'https';
  // GitHub Pages 子路径部署时使用 /xmas-tree/（由工作流 VITE_BASE 或 GITHUB_ACTIONS 触发）；
  // 本地开发/预览或手动静态托管保持 './' 相对路径
  const base =
    process.env.VITE_BASE ||
    (command === 'build' && process.env.GITHUB_ACTIONS ? '/xmas-tree/' : './');

  return {
    base,
    plugins: isHttps ? [basicSsl()] : [],
    server: {
      host: true,
      port: 5173
    },
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      target: ['es2019', 'safari14'],
      sourcemap: false,
      chunkSizeWarningLimit: 720,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'three-vendor',
                test: /[\\/]node_modules[\\/]three[\\/]/,
                priority: 20
              }
            ]
          }
        }
      }
    }
  };
});
