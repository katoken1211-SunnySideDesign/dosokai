import { copyFile, mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/admin', { recursive: true });
for (const file of [
  'index.html', 'dosokai.png', 'farmers-table-private-room.jpg', 'kamakoOGP.png', 'katoken.JPG',
  'admin/index.html', 'admin/style.css',
]) {
  await copyFile(file, 'dist/' + file);
}
await build({ entryPoints: ['admin/app.js'], outfile: 'dist/admin/app.js', bundle: true,
  format: 'esm', minify: true, target: ['es2022', 'safari16.4'] });
