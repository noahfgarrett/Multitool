import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'
import path from 'path'
import { readFileSync } from 'fs'
import { resolveViteBuildMode } from './src/utils/viteBuildMode'

const pkg = JSON.parse(readFileSync('package.json', 'utf-8')) as { version: string }

export default defineConfig(({ mode }) => {
  const buildMode = resolveViteBuildMode(mode)

  return {
    base: buildMode.base,
    plugins: [
      react(),
      ...(buildMode.singleFile ? [{
        // ONNX also resolves its default WASM URL in two fallback paths.
        // Share the same module as paddleEngine so Vite only inlines it once.
        name: 'share-ocr-wasm',
        apply: 'build',
        enforce: 'pre',
        transform(code, id) {
          if (!id.endsWith('/onnxruntime-web/dist/ort.wasm.bundle.min.mjs')) return
          const wasm = 'ort-wasm-simd-threaded.wasm'
          const asset = path.resolve(__dirname, 'src/utils/ocr/assets', wasm)
          const runtime = path.resolve(path.dirname(id), wasm)
          if (!readFileSync(asset).equals(readFileSync(runtime))) {
            this.error('The bundled OCR runtime does not match onnxruntime-web.')
          }
          const url = /new URL\(["']ort-wasm-simd-threaded\.wasm["'],\s*import\.meta\.url\)\.href/g
          const shared = code.replace(url, '__mtOcrWasmUrl')
          if (shared === code) return
          return `import __mtOcrWasmUrl from "/src/utils/ocr/assets/${wasm}?url";\n${shared}`
        },
      } satisfies import('vite').Plugin, viteSingleFile()] : []),
      ...(mode === 'pages' ? [{
        name: 'github-pages-static-assets',
        generateBundle() {
          // Jekyll otherwise drops generated chunks whose names start with an underscore.
          this.emitFile({ type: 'asset', fileName: '.nojekyll', source: '' })
        },
      } satisfies import('vite').Plugin] : []),
    ],
    define: {
      __APP_VERSION__: JSON.stringify(pkg.version),
    },
    resolve: {
      alias: [
        {
          find: '@/utils/ocr/runtime.ts',
          replacement: path.resolve(
            __dirname,
            buildMode.bundledOcr ? 'src/utils/ocr/runtime.ts' : 'src/utils/ocr/pwaRuntime.ts',
          ),
        },
        { find: '@', replacement: path.resolve(__dirname, 'src') },
        { find: 'onnxruntime-web', replacement: 'onnxruntime-web/wasm' },
      ],
    },
    build: {
      outDir: buildMode.outDir,
      target: 'esnext',
      cssCodeSplit: false,
      rollupOptions: buildMode.singleFile
        ? {
            output: {
              inlineDynamicImports: true,
              manualChunks: undefined,
            },
          }
        : undefined,
      chunkSizeWarningLimit: 10000,
    },
  }
})
