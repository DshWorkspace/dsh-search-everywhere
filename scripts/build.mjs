import { build } from 'esbuild'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }

// 沿用 DSH Web 的模块工厂。React、状态存储、控件均由宿主提供。
const client = await build({
  write: false,
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['src/client.jsx'], outfile: 'dist/client.js',
  bundle: true, platform: 'browser', format: 'cjs', jsx: 'automatic',
  external: pkg.dsh.client.external,
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => { const module = { exports: {} };` },
  footer: { js: 'return module.exports; }' },
})
// 与 dsh-for-codex 使用相同的模块元数据，由 DSH 随插件挂载、卸载原生 CSS Modules。
const entry = client.outputFiles.find(file => file.path.endsWith('.js'))
const styles = client.outputFiles.find(file => file.path.endsWith('.css'))
await mkdir(new URL('../dist/', import.meta.url), { recursive: true })
const meta = `, meta: () => ({ stylesheets: { 'client.css': { text: () => ${JSON.stringify(styles.text)} } } })`
await writeFile(entry.path, entry.text.trimEnd() + meta + ' });\n')

const licenses = {
  DSH: '@deepseek-ai/dsh-client-ui-workspace', 'pinyin-pro': 'pinyin-pro', fuzzysort: 'fuzzysort',
  'use-sync-external-store': 'use-sync-external-store', zod: 'zod',
}
for (const [name, dir] of Object.entries(licenses)) {
  await copyFile(new URL('../node_modules/' + dir + '/LICENSE', import.meta.url),
    new URL('../dist/LICENSE-' + name + '.txt', import.meta.url))
}
