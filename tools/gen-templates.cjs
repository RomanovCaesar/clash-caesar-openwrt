// Extract BUILTIN_VARIANT_SPECS + builtinSubTemplateYAML from the desktop source and render cn/ru/ir.
const fs = require('fs')
const path = require('path')
const [src, yamlDir, outDir] = process.argv.slice(2)
const { stringify } = require(path.join(yamlDir, 'yaml'))
const text = fs.readFileSync(src, 'utf8')
const start = text.indexOf('const BUILTIN_VARIANT_SPECS')
const end = text.indexOf('// ---- 规则解析 ----')
let code = text.slice(start, end)
code = code
  .replace(/: Record<SubTemplateVariant, BuiltinVariantSpec>/, '')
  .replace(/export function builtinSubTemplateYAML\(variant: SubTemplateVariant\): string/, 'function builtinSubTemplateYAML(variant)')
const fn = new Function('stringify', code + '\nreturn builtinSubTemplateYAML')(stringify)
for (const v of ['cn', 'ru', 'ir']) {
  const head = '# Clash Caesar built-in template (' + v + '), generated from the desktop app; keep in sync with m-ui.\n'
  fs.writeFileSync(path.join(outDir, v + '.yaml'), head + fn(v))
}
console.log('ok')
