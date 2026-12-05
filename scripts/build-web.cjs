// Builds the web trial into dist-web/: the same page as the desktop window, opened with BITLING_WEB set.
// Usage: node scripts/build-web.cjs   (then serve dist-web/ as static files, e.g. GitHub Pages)
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), SRC = path.join(ROOT, 'src'), OUT = path.join(ROOT, 'dist-web');
const version = require(path.join(ROOT, 'package.json')).version;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
for (const f of ['pet.css', 'pet.js', 'engine.js', 'board.js', 'journal.html', 'journal.js', 'journal.css']) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
fs.copyFileSync(path.join(SRC, 'assets', 'tray@2x.png'), path.join(OUT, 'assets', 'icon.png'));
fs.writeFileSync(path.join(OUT, 'web.js'), `window.BITLING_WEB = true; window.BITLING_VERSION = ${JSON.stringify(version)};\n`);
let html = fs.readFileSync(path.join(SRC, 'pet.html'), 'utf8');
const swap = (from, to) => { if (!html.includes(from)) throw new Error('pet.html changed: ' + from); html = html.replace(from, to); };
swap('<title>Bitling</title>', [
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '  <meta name="description" content="Bitling · 一小缸生命：从一个字节开始、在你电脑的电路板上自由进化的人工生命。网页试玩版。">',
  '  <link rel="icon" href="assets/icon.png">',
  `  <title>Bitling · 一小缸生命（网页试玩 ${version}）</title>`].join('\n'));
swap('<script src="engine.js" defer></script>', '<script src="web.js" defer></script>\n  <script src="engine.js" defer></script>');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
const size = fs.readdirSync(OUT).reduce((a, f) => { const p = path.join(OUT, f); return a + (fs.statSync(p).isFile() ? fs.statSync(p).size : 0); }, 0);
console.log(`dist-web/ ready (${(size / 1024).toFixed(0)} KB) — version ${version}`);
