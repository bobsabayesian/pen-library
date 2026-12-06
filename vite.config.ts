import { defineConfig } from 'vite';

// vitest reads this file too, so the page's root is set for the build only
export default defineConfig(({ command, mode }) => (command === 'build' && mode !== 'test' ? { root: 'web', build: { outDir: '../dist', emptyOutDir: true } } : {}));
