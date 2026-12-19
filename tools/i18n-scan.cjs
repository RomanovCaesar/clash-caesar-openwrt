// Collects _('...') msgids from the LuCI app plus menu titles; prints them as JSON.
const fs = require('fs'), path = require('path')
const root = process.argv[2]
const ids = new Set()
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
  const p = path.join(d, e.name)
  if (e.isDirectory()) return walk(p)
  const t = fs.readFileSync(p, 'utf8')
  if (p.endsWith('.js')) for (const m of t.matchAll(/_\('((?:[^'\\]|\\.)*)'\)/g)) ids.add(m[1].replace(/\\'/g, "'"))
  if (p.endsWith('.json') && p.includes('menu.d')) for (const v of Object.values(JSON.parse(t))) ids.add(v.title)
})
walk(path.join(root, 'htdocs')); walk(path.join(root, 'root'))
console.log(JSON.stringify([...ids].sort(), null, 1))
