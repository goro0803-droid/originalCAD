import { defineConfig } from 'vite';

export default defineConfig({
  // Windows アプリ版（Tauri）の開発中に、Rust 側のエラー表示を消さない
  clearScreen: false,
  server: { port: 5173, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  test: { include: ['tests/**/*.test.ts'] },
} as never);
