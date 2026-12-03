// Подбор таймкодов start для «Угадайки» (data/openings-quiz.json) по графику YouTube «Most replayed».
//   node tools/tune-openings-start.mjs           — показать, что изменилось бы (было → стало)
//   node tools/tune-openings-start.mjs --apply   — записать в data/openings-quiz.json
// Для каждого клипа берётся 20-секундное окно с наибольшей средней «пересматриваемостью» (обычно припев),
// не раньше MIN_START секунд и с запасом TAIL секунд до конца ролика. start меняется, только если новое окно
// заметно лучше старого (на MIN_GAIN), — ручные правки с близким результатом остаются.
// Заодно duration сверяется с длиной ролика (lengthSeconds). Формат файла (отступ 1, CRLF) сохраняется.
import { readFileSync, writeFileSync } from 'node:fs';

const FILE = 'data/openings-quiz.json';
const FRAG = 20, MIN_START = 10, TAIL = 3, MIN_GAIN = 0.03;
const apply = process.argv.includes('--apply');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function heatmap(id) {
  const r = await fetch('https://www.youtube.com/watch?v=' + id, { headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+1' } });
  const s = await r.text();
  const len = +((s.match(/"lengthSeconds":"(\d+)"/) || [])[1] || 0);
  const i = s.indexOf('"markerType":"MARKER_TYPE_HEATMAP"');
  if (i < 0) return { len, markers: null };
  const j = s.indexOf('"markers":[', i);
  const markers = JSON.parse(s.slice(j + 10, s.indexOf(']', j) + 1))
    .map((m) => [+m.startMillis / 1000, +m.durationMillis / 1000, +m.intensityScoreNormalized]);
  return { len, markers };
}

function bestWindow(markers, len) {
  const step = 0.5, n = Math.ceil(len / step), arr = new Array(n).fill(0);
  // первый отрезок графика завышен самим открытием ролика — не учитываем
  markers.forEach(([s, d, v], k) => { if (k) for (let x = s; x < s + d; x += step) { const q = Math.floor(x / step); if (q < n) arr[q] = v; } });
  const score = (s) => { let a = 0, c = 0; for (let x = s; x < s + FRAG; x += step) { a += arr[Math.floor(x / step)] || 0; c++; } return a / c; };
  let best = MIN_START, bs = -1;
  for (let s = MIN_START; s <= len - FRAG - TAIL; s++) { const v = score(s); if (v > bs + 1e-9) { bs = v; best = s; } }
  return { best, bs, score };
}

const raw = readFileSync(FILE, 'utf8');
const data = JSON.parse(raw);
let changed = 0;
for (const t of data.tracks) {
  const h = await heatmap(t.youtube).catch(() => ({ len: 0, markers: null }));
  await sleep(1200);
  const len = h.len || t.duration;
  if (h.len && h.len !== t.duration) { console.log(`${t.catalogId}: duration ${t.duration} → ${h.len}`); t.duration = h.len; changed++; }
  if (!h.markers) { console.log(`${t.catalogId}: нет графика — start ${t.start} без изменений`); continue; }
  const w = bestWindow(h.markers, len);
  const old = w.score(+t.start || 0);
  if (w.best !== t.start && w.bs - old >= MIN_GAIN) {
    console.log(`${t.catalogId} ${t.kind}${t.no}: start ${t.start} → ${w.best} (окно ${old.toFixed(2)} → ${w.bs.toFixed(2)})`);
    t.start = w.best; changed++;
  }
}
if (apply && changed) {
  writeFileSync(FILE, JSON.stringify(data, null, 1).replace(/\n/g, '\r\n') + '\r\n');
  console.log('записано изменений:', changed);
} else console.log(apply ? 'изменений нет' : `изменений: ${changed} (запустите с --apply, чтобы записать)`);
