/* Run with Node and Playwright Chromium to regenerate all Fetch icons from the approved master image. */
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const assets = path.resolve(__dirname, '../desktop/ui/assets');
const icons = path.resolve(__dirname, '../browser/extension/icons');
async function generate() {
  const browser = await chromium.launch({channel: 'chromium', headless: true});
  try {
    const page = await browser.newPage();
    const master = fs.readFileSync(path.join(assets, 'fetch-logo-master.png')).toString('base64');
    const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
    const header = Buffer.alloc(6 + 16 * sizes.length);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(sizes.length, 4);
    const frames = [header];
    let offset = header.length;
    for (const size of [...sizes, 512]) {
      const data = await page.evaluate(async ({master, size}) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + master;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        const crop = Math.min(image.width, image.height);
        ctx.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, size, size);
        return canvas.toDataURL().split(',')[1];
      }, {master, size});
      const png = Buffer.from(data, 'base64');
      if ([16, 32, 48, 128].includes(size)) fs.writeFileSync(path.join(icons, 'icon-' + size + '.png'), png);
      if (size === 512) {
        fs.writeFileSync(path.join(assets, 'app-icon.png'), png);
        break;
      }
      const pos = 6 + 16 * (frames.length - 1);
      header[pos] = header[pos + 1] = size % 256;
      header.writeUInt16LE(1, pos + 4);
      header.writeUInt16LE(32, pos + 6);
      header.writeUInt32LE(png.length, pos + 8);
      header.writeUInt32LE(offset, pos + 12);
      offset += png.length;
      frames.push(png);
    }
    fs.writeFileSync(path.join(assets, 'app-icon.ico'), Buffer.concat(frames));
  } finally {
    await browser.close();
  }
}
generate().catch(error => { console.error(error); process.exitCode = 1; });
