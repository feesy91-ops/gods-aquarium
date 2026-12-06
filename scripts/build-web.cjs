// Builds the web trial into dist-web/: the same page as the desktop window, opened with BITLING_WEB set.
// Usage: node scripts/build-web.cjs   (then serve dist-web/ as static files, e.g. GitHub Pages)
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), SRC = path.join(ROOT, 'src'), OUT = path.join(ROOT, 'dist-web');
const version = require(path.join(ROOT, 'package.json')).version;
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
for (const f of ['pet.css', 'pet.js', 'engine.js', 'board.js', 'journal.html', 'journal.js', 'journal.css']) fs.copyFileSync(path.join(SRC, f), path.join(OUT, f));
fs.copyFileSync(path.join(SRC, 'assets', 'tray@2x.png'), path.join(OUT, 'assets', 'icon.png'));
fs.copyFileSync(path.join(ROOT, 'docs', 'images', 'social-preview.jpg'), path.join(OUT, 'assets', 'social-preview.jpg')); // (the card shown when the link is shared)
fs.writeFileSync(path.join(OUT, 'web.js'), `window.BITLING_WEB = true; window.BITLING_VERSION = ${JSON.stringify(version)};\n`);
let html = fs.readFileSync(path.join(SRC, 'pet.html'), 'utf8');
const swap = (from, to) => { if (!html.includes(from)) throw new Error('pet.html changed: ' + from); html = html.replace(from, to); };
swap('<title>Bitling</title>', [
  '<meta name="viewport" content="width=device-width, initial-scale=1">',
  '  <meta name="description" content="上帝的鱼缸 · Bitling：从一个字节开始、在你电脑的电路板上自由进化的数字生命。你只写规则，生命自己长。网页试玩版。">',
  '  <meta property="og:title" content="上帝的鱼缸 · God\'s Aquarium">',
  '  <meta property="og:description" content="一缸从一个字节开始进化的数字生命。你只写规则，生命自己长。打开就能投下第一个字节。">',
  '  <meta property="og:image" content="https://feesy91-ops.github.io/gods-aquarium/assets/social-preview.jpg">',
  '  <meta name="twitter:card" content="summary_large_image">',
  '  <link rel="icon" href="assets/icon.png">',
  `  <title>上帝的鱼缸 · Bitling（网页试玩 ${version}）</title>`].join('\n'));
swap('<script src="engine.js" defer></script>', '<script src="web.js" defer></script>\n  <script src="engine.js" defer></script>');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');
const size = fs.readdirSync(OUT).reduce((a, f) => { const p = path.join(OUT, f); return a + (fs.statSync(p).isFile() ? fs.statSync(p).size : 0); }, 0);
console.log(`dist-web/ ready (${(size / 1024).toFixed(0)} KB) — version ${version}`);
