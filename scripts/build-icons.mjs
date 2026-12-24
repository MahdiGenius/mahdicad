/**
 * Build the MahdiCAD app icons from assets/branding/*.svg:
 *   public/icons/icon-192.png          rounded app icon
 *   public/icons/icon-512.png          rounded app icon
 *   public/icons/icon-maskable-512.png full-bleed maskable icon
 *   public/icons/apple-touch-icon.png  full-bleed 180 px icon
 *   public/favicon.ico                 multi-size favicon
 *   assets/icon.png, assets/icon-128.png
 *
 * Run: npm run icons   (needs the sharp devDependency: npm i -D sharp)
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const branding = join(root, 'assets', 'branding');
const out = join(root, 'public', 'icons');

const anySvg = await readFile(join(branding, 'icon-any.svg'));
const fullSvg = await readFile(join(branding, 'icon-maskable.svg'));

const png = (svg, size) => sharp(svg, { density: 384 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer();

await mkdir(out, { recursive: true });
await mkdir(join(root, 'assets'), { recursive: true });

const targets = [
  [anySvg, 192, join(out, 'icon-192.png')],
  [anySvg, 512, join(out, 'icon-512.png')],
  [anySvg, 1024, join(root, 'assets', 'icon.png')],
  [anySvg, 128, join(root, 'assets', 'icon-128.png')],
  [fullSvg, 512, join(out, 'icon-maskable-512.png')],
  [fullSvg, 180, join(out, 'apple-touch-icon.png')],
];
for (const [svg, size, file] of targets) {
  await writeFile(file, await png(svg, size));
  console.log('wrote', file.slice(root.length + 1));
}

// favicon.ico: a small container of PNG images (16, 32, 48, 64).
const icoSizes = [16, 32, 48, 64];
const images = await Promise.all(icoSizes.map((s) => png(anySvg, s)));
const header = Buffer.alloc(6 + 16 * icoSizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoSizes.length, 4);
let offset = header.length;
icoSizes.forEach((size, i) => {
  const e = 6 + i * 16;
  header.writeUInt8(size === 256 ? 0 : size, e);
  header.writeUInt8(size === 256 ? 0 : size, e + 1);
  header.writeUInt8(0, e + 2);
  header.writeUInt8(0, e + 3);
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(images[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
await writeFile(join(root, 'public', 'favicon.ico'), Buffer.concat([header, ...images]));
console.log('wrote public/favicon.ico');
