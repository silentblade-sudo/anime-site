// Генерирует sitemap.xml в корне сайта: публичные страницы + страницы тайтлов pages/content.html?anime=<id>.
// Запуск из корня репозитория: node tools/build-sitemap.mjs
// Не попадают: закрытый плеер (pages/player.html), MiSide-плеер (pages/video pleer.html),
// личные страницы (вход, профиль, избранное, AnimeVerse), 404 и служебные файлы.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const SITE = 'https://anime-world-3a951.web.app';

// [путь, changefreq, priority]
const PAGES = [
  ['index.html', 'daily', '1.0'],
  ['pages/movies.html', 'weekly', '0.9'],
  ['pages/quiz.html', 'weekly', '0.8'],
  ['pages/games.html', 'monthly', '0.7'],
  ['pages/news.html', 'weekly', '0.7'],
  ['pages/chat.html', 'daily', '0.5'],
  ['pages/contacts.html', 'yearly', '0.3'],
  // жанры
  ...['boevye-iskusstva', 'detektiv', 'drama', 'fantastika', 'fantasy-kids', 'obuchayushchee', 'povsednevnost',
    'priklyucheniya', 'psihologiya', 'realizm', 'sverhestestvennoe', 'syojo-muzyka', 'syojo-romantika',
    'syojo-shkola', 'uzhasy', 'zhivotnye'].map((g) => [`pages/${g}.html`, 'weekly', '0.6']),
  // игровые разделы
  ['pages/page.html', 'monthly', '0.6'],
  ['pages/page2.html', 'monthly', '0.5'],
  ['pages/page3.html', 'monthly', '0.5'],
  ['pages/page4.html', 'monthly', '0.5'],
  ['pages/honkai.html', 'monthly', '0.6'],
  ['pages/genshin.html', 'monthly', '0.6'],
  ['pages/ddlc.html', 'monthly', '0.6'],
];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const loc = (p) => SITE + '/' + (p === 'index.html' ? '' : p);
function lastmod(file) {
  try {
    const d = execFileSync('git', ['log', '-1', '--format=%cs', '--', file], { encoding: 'utf8' }).trim();
    if (d) return d;
  } catch {}
  return new Date().toISOString().slice(0, 10);
}

const rows = [];
for (const [p, freq, prio] of PAGES) {
  if (!existsSync(p)) throw new Error('нет страницы ' + p);
  rows.push(`  <url><loc>${esc(loc(p))}</loc><lastmod>${lastmod(p)}</lastmod><changefreq>${freq}</changefreq><priority>${prio}</priority></url>`);
}
const catalog = JSON.parse(readFileSync('data/anime.json', 'utf8'));
const catMod = lastmod('data/anime.json');
for (const a of catalog.anime || []) {
  if (!a.id) continue;
  rows.push(`  <url><loc>${esc(SITE + '/pages/content.html?anime=' + encodeURIComponent(a.id))}</loc><lastmod>${catMod}</lastmod><changefreq>monthly</changefreq><priority>0.5</priority></url>`);
}

writeFileSync('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${rows.join('\n')}
</urlset>
`);
console.log('sitemap.xml:', rows.length, 'адресов');
