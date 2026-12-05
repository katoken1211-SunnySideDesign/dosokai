import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('dist/admin', { recursive: true });
for (const file of [
  'index.html', 'dosokai.png', 'farmers-table-private-room.jpg', 'kamakoOGP.png', 'katoken.JPG',
  'admin/index.html', 'admin/app.js', 'admin/style.css', 'admin/model.js',
]) {
  await copyFile(file, 'dist/' + file);
}
