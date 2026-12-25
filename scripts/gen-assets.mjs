import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

function crc32(buf) {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (~c) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

function makePng(size, color, dotColor) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const o = y * (size * 4 + 1) + 1 + x * 4
      let [r, g, b, a] = color
      if (size > 4) {
        const pad = Math.floor(size * 0.18)
        if (x < pad || y < pad || x >= size - pad || y >= size - pad) [r, g, b, a] = [13, 17, 23, 255]
      }
      if (dotColor) {
        const cx = size * 0.68
        const cy = size * 0.32
        const rad = Math.max(1.5, size * 0.26)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rad ** 2) [r, g, b, a] = dotColor
      }
      raw[o] = r
      raw[o + 1] = g
      raw[o + 2] = b
      raw[o + 3] = a
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'resources')
fs.mkdirSync(out, { recursive: true })
fs.writeFileSync(path.join(out, 'tray.png'), makePng(16, [31, 111, 235, 255]))
fs.writeFileSync(path.join(out, 'tray-alert.png'), makePng(16, [31, 111, 235, 255], [248, 81, 73, 255]))
fs.writeFileSync(path.join(out, 'icon.png'), makePng(256, [31, 111, 235, 255], [255, 255, 255, 255]))
console.log('assets generated')
