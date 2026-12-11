import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function exportHTML() {
  const base = path.dirname(fileURLToPath(import.meta.url));
  const read = (name) => fs.readFileSync(path.join(base, name), 'utf8');
  const gear =
    'data:image/png;base64,' + fs.readFileSync(path.join(base, 'gear.png')).toString('base64');
  const inlineAssets = (text) => text.replaceAll('gear.png', gear);
  let html = read('index.html');
  const scripts = [...html.matchAll(/<script\b[^>]*src="([^"]+)"[^>]*>\s*<\/script>/g)].map((m) => [
    m[0],
    m[1],
  ]);
  if (!scripts.length) throw new Error('入口缺少可内联的脚本。');
  for (const [element] of scripts) html = html.replace(element, '');
  html = html.replace(/\n(?:[ \t]*\n){2,}/g, '\n\n');
  const styles = /<link\b[^>]*rel="stylesheet"[^>]*href="style\.css"[^>]*>/;
  if (!styles.test(html)) throw new Error('未找到样式入口。');
  html = html.replace(styles, () => '<style>\n' + read('style.css') + '\n</style>');
  const body = scripts
    .map(
      ([, name]) => '<script>\n' + read(name).replace(/<\/script/gi, '<\\/script') + '\n</script>',
    )
    .join('\n');
  html = inlineAssets(html.replace('</body>', () => body + '\n</body>'));
  const filename = '疯狂水世界-竖屏原型.html';
  fs.writeFileSync(path.join(base, filename), html);
  console.log(filename + ' · ' + Math.round(Buffer.byteLength(html) / 1024) + ' KiB');
}

exportHTML();
