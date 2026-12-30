import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import react from '@vitejs/plugin-react'
import { type Plugin, defineConfig } from 'vite'

/** Writes sw.js with the list of files that make up this build. */
function offlineApp(): Plugin {
  return {
    name: 'offline-app', apply: 'build', enforce: 'post',
    generateBundle(_options, bundle) {
      const web = join(import.meta.dirname, 'src/web')
      const kept = readdirSync(join(web, 'public')).map((name) => ({ path: `/${name}`, data: readFileSync(join(web, 'public', name)) }))
      const built = Object.values(bundle).map((f) => ({ path: f.fileName === 'index.html' ? '/' : `/${f.fileName}`, data: f.type === 'chunk' ? f.code : f.source }))
      const files = [...kept, ...built].sort((a, b) => a.path.localeCompare(b.path))
      const template = readFileSync(join(web, 'sw.js'), 'utf8')
      const hash = createHash('sha256').update(template)
      for (const f of files) hash.update(f.path).update(f.data)
      this.emitFile({
        type: 'asset', fileName: 'sw.js',
        source: template.replace('__VERSION__', `family-dash-${hash.digest('hex').slice(0, 16)}`).replace("['__FILES__']", JSON.stringify(files.map((f) => f.path))),
      })
    },
  }
}

export default defineConfig({
  root: 'src/web',
  plugins: [react(), offlineApp()],
  // Nothing inlined as data: URLs, because the server's content security policy blocks them for fonts and scripts.
  build: { outDir: '../../dist', emptyOutDir: true, assetsInlineLimit: 0 },
  server: { proxy: { '/api': 'http://127.0.0.1:3000' } },
})
