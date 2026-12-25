// Map data for the proxies page, from the desktop app's sources and node_modules:
//   node tools/gen-geo.cjs <desktop repo> <htdocs resources dir>
// Writes clash-caesar/world.json: country outlines already projected (geoNaturalEarth1, like the
// desktop map) so the router needs no d3, plus projected marker points for countries and
// mainland provinces. Antarctica is left out, as on the desktop.
//
// The flag sprite (clash-caesar/flags.png) is made from flag-icons with --flags <work dir>:
// this writes <work dir>/sheet.html (every flag at 40x30) and prints the code order for
// tools/clash_caesar_geo.js; screenshot it with a headless browser at 800x<rows*30> and
// quantize to 256 colours (PIL: im.quantize(256, method=MEDIANCUT, dither=NONE)).
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')

const [desktop, outDir, flagsFlag, flagsDir] = process.argv.slice(2)
const nm = path.join(desktop, 'node_modules/.pnpm')
const pkg = (name) => {
  const dir = fs.readdirSync(nm).find((d) => d.startsWith(name.replace('/', '+') + '@'))
  return path.join(nm, dir, 'node_modules', name)
}

function parseTsRecord(file, name) {
  const text = fs.readFileSync(path.join(desktop, file), 'utf8')
  const start = text.indexOf(name)
  const body = text.slice(text.indexOf('{', start), text.indexOf('\n}', start) + 2)
  return Function('return ' + body)()
}

const countryPoints = parseTsRecord('src/renderer/src/utils/country-points.ts', 'COUNTRY_POINTS')
const provincePoints = parseTsRecord('src/shared/nodeGeo.ts', 'CHINA_PROVINCE_POINTS')

if (flagsFlag === '--flags') {
  const dir = path.join(pkg('flag-icons'), 'flags/4x3')
  const codes = Object.keys(countryPoints).filter((c) => fs.existsSync(path.join(dir, c.toLowerCase() + '.svg')))
  const W = 40, H = 30, COLS = 20
  let html = '<html><body style="margin:0"><div style="position:relative">'
  codes.forEach((c, i) => {
    const svg = fs.readFileSync(path.join(dir, c.toLowerCase() + '.svg')).toString('base64')
    html += `<img style="position:absolute;left:${(i % COLS) * W}px;top:${Math.floor(i / COLS) * H}px;width:${W}px;height:${H}px" src="data:image/svg+xml;base64,${svg}">`
  })
  fs.writeFileSync(path.join(flagsDir, 'sheet.html'), html + '</div></body></html>')
  console.log(`${codes.length} flags, ${W * COLS}x${Math.ceil(codes.length / COLS) * H}`)
  console.log(codes.join(''))
  process.exit(0)
}

;(async () => {
  const d3 = await import(pathToFileURL(path.join(pkg('d3-geo'), 'src/index.js')).href)
  const topojson = require(pkg('topojson-client'))
  const topology = require(path.join(pkg('world-atlas'), 'countries-110m.json'))
  const world = topojson.feature(topology, topology.objects.countries)
  world.features = world.features.filter((f) => f.id !== '010')

  const W = 1000
  const H = 520
  const projection = d3.geoNaturalEarth1().fitSize([W, H], world)
  // scale and offset, so the 3D globe can turn the outlines back into longitude and latitude
  const proj = [projection.scale(), ...projection.translate()].map((v) => Math.round(v * 1000) / 1000)
  const geoPath = d3.geoPath(projection).digits(1)
  const round = (p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]

  const countries = world.features.map((f) => [String(f.id), geoPath(f)]).filter((c) => c[1])
  const points = {}
  for (const [code, [lon, lat, id]] of Object.entries(countryPoints)) points[code] = [...round(projection([lon, lat])), id]
  const provinces = {}
  for (const [name, p] of Object.entries(provincePoints)) provinces[name] = round(projection(p))

  const out = path.join(outDir, 'clash-caesar/world.json')
  fs.writeFileSync(out, JSON.stringify({ w: W, h: H, proj, countries, points, provinces }))
  console.log(`${countries.length} countries, ${fs.statSync(out).size} bytes -> ${out}`)
})()
