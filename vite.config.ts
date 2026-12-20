import { defineConfig } from 'vite';

export default defineConfig({
  // Windows アプリ版（Tauri）の開発中に、Rust 側のエラー表示を消さない
  clearScreen: false,
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // DWG を読む Web Worker は、中で部品を後から読み込むので ES モジュールの形で作る
  worker: { format: 'es' },
  test: { include: ['tests/**/*.test.ts'] },
} as never);
