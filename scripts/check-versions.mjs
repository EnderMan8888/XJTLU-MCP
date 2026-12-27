import { readFileSync } from 'node:fs'

const read = path => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'))
const { version } = read('package.json')
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Use a three-part desktop release version.')
const lock = read('package-lock.json')
const manifests = [
  ['package-lock.json', lock.version],
  ['package-lock.json (root package)', lock.packages?.['']?.version],
  ...['codex-plugin/plugins/xjtlu-campus/.codex-plugin/plugin.json',
      'src/main/assets/deepseek-harness/xjtlu-mcp/package.json'].map(path => [path, read(path).version])
]
for (const [path, actual] of manifests) {
  if (version !== actual) throw new Error(path + ' has version ' + actual + '. Expected ' + version + '.')
}
console.log('XJTLU-MCP v' + version + ' matches the lockfile and bundled plugins.')
