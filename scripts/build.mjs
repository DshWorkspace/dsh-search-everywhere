import { build } from 'esbuild'
import { copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }

// 沿用 DSH Web 的模块工厂。React、状态存储、控件均由宿主提供。
await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  entryPoints: ['src/client.jsx'], outfile: 'dist/client.js',
  bundle: true, platform: 'browser', format: 'cjs', jsx: 'automatic',
  external: pkg.dsh.client.external,
  banner: { js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => { const module = { exports: {} };` },
  footer: { js: 'return module.exports; } });' },
})
for (const [name, dir] of Object.entries({ DSH: '@deepseek-ai/dsh-client-ui-workspace', 'pinyin-pro': 'pinyin-pro', fuzzysort: 'fuzzysort' })) {
  await copyFile(new URL('../node_modules/' + dir + '/LICENSE', import.meta.url),
    new URL('../dist/LICENSE-' + name + '.txt', import.meta.url))
}
