import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/admin', { recursive: true });
for (const file of [
  'dosokai.png', 'kama-sheep.png', 'farmers-table-private-room.jpg', 'kamakoOGP.png', 'katoken.JPG',
  'transfer.html', 'admin/index.html', 'admin/style.css',
]) {
  await copyFile(file, 'dist/' + file);
}
const photoLinks = await readFile('photo-links.private.json', 'utf8').then(JSON.parse).catch(error => {
  if (error.code === 'ENOENT' && !process.argv.includes('--require-photo-links')) return null;
  if (error.code === 'ENOENT') throw new Error('写真・動画リンクの設定ファイルがありません。README を参照してください。');
  throw error;
});
let index = await readFile('index.html', 'utf8');
if (photoLinks) {
  const links = [
    ['__REUNION_MEDIA_UPLOAD__', photoLinks.upload],
    ['__REUNION_MEDIA_VIEW__', photoLinks.view],
  ];
  for (const [placeholder, value] of links) {
    if (typeof value !== 'string') throw new Error('写真・動画リンクを設定してください。');
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('写真・動画リンクには HTTPS の共有 URL を設定してください。');
    }
    const escaped = url.href.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    index = index.replace(placeholder, () => escaped);
  }
  index = index.replace('aria-labelledby="reunion-media-title" hidden', 'aria-labelledby="reunion-media-title"');
}
await writeFile('dist/index.html', index);
await build({ entryPoints: ['admin/app.js'], outfile: 'dist/admin/app.js', bundle: true,
  format: 'esm', minify: true, target: ['es2022', 'safari16.4'] });
