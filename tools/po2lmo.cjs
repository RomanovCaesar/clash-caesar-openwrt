// Minimal port of LuCI's po2lmo (modules/luci-base/src/po2lmo.c) for local testing without the SDK.
// Handles plain msgid/msgstr pairs (no msgctxt or plurals), which is all this app uses.
// Usage: node po2lmo.cjs <in.po> <out.lmo>
const fs = require('fs')

function sfh(buf) {
  let len = buf.length
  let hash = len >>> 0
  let i = 0
  const s8 = (b) => (b << 24) >> 24 // (signed char)
  const get16 = (p) => buf[p] | (buf[p + 1] << 8)
  const rem = len & 3
  for (let n = len >> 2; n > 0; n--) {
    hash = (hash + get16(i)) >>> 0
    const tmp = ((get16(i + 2) << 11) ^ hash) >>> 0
    hash = ((hash << 16) ^ tmp) >>> 0
    i += 4
    hash = (hash + (hash >>> 11)) >>> 0
  }
  switch (rem) {
    case 3:
      hash = (hash + get16(i)) >>> 0
      hash = (hash ^ (hash << 16)) >>> 0
      hash = (hash ^ (s8(buf[i + 2]) << 18)) >>> 0
      hash = (hash + (hash >>> 11)) >>> 0
      break
    case 2:
      hash = (hash + get16(i)) >>> 0
      hash = (hash ^ (hash << 11)) >>> 0
      hash = (hash + (hash >>> 17)) >>> 0
      break
    case 1:
      hash = (hash + s8(buf[i])) >>> 0
      hash = (hash ^ (hash << 10)) >>> 0
      hash = (hash + (hash >>> 1)) >>> 0
  }
  hash = (hash ^ (hash << 3)) >>> 0
  hash = (hash + (hash >>> 5)) >>> 0
  hash = (hash ^ (hash << 4)) >>> 0
  hash = (hash + (hash >>> 17)) >>> 0
  hash = (hash ^ (hash << 25)) >>> 0
  hash = (hash + (hash >>> 6)) >>> 0
  return hash
}

// po string literal body, as po2lmo's extract_string keeps it: \" and \\ unescaped, other escapes kept.
const unq = (line) => line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')).replace(/\\(["\\])/g, '$1')

const [input, output] = process.argv.slice(2)
const pairs = []
let id = null, val = null, cur = null
const flush = () => { if (id && val) pairs.push([id, val]); id = val = null }
for (const line of fs.readFileSync(input, 'utf8').split('\n')) {
  if (line.startsWith('msgid "')) { flush(); id = unq(line); cur = 'id' }
  else if (line.startsWith('msgstr "')) { val = unq(line); cur = 'val' }
  else if (line.startsWith('"')) { if (cur === 'id') id += unq(line); else if (cur === 'val') val += unq(line) }
}
flush()

const chunks = [], index = []
let offset = 0
for (const [k, v] of pairs) {
  const kb = Buffer.from(k, 'utf8'), vb = Buffer.from(v, 'utf8')
  const keyId = sfh(kb), valId = sfh(vb)
  if (keyId === valId) continue
  const pad = (4 - (vb.length % 4)) % 4
  chunks.push(vb, Buffer.alloc(pad))
  index.push([keyId, 1, offset, vb.length])
  offset += vb.length + pad
}
index.sort((a, b) => a[0] - b[0])
const idx = Buffer.alloc(index.length * 16)
index.forEach((e, n) => e.forEach((x, j) => idx.writeUInt32BE(x >>> 0, n * 16 + j * 4)))
const tail = Buffer.alloc(4)
tail.writeUInt32BE(offset)
fs.writeFileSync(output, Buffer.concat([...chunks, idx, tail]))
console.log(`${index.length} entries -> ${output}`)
