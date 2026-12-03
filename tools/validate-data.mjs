#!/usr/bin/env node
/**
 * Проверка JSON-данных сайта перед публикацией на Firebase Hosting.
 *
 *   node tools/validate-data.mjs            — проверить data/*.json
 *   node tools/validate-data.mjs --strict   — считать предупреждения ошибками
 *
 * Запускается автоматически перед `firebase deploy --only hosting` (firebase.json → hosting.predeploy):
 * при ошибке деплой отменяется, и битый файл не попадёт на сайт.
 *
 * Что проверяется:
 *   • все data/*.json — валидный JSON;
 *   • data/anime.json — каталог: массив anime, уникальные id, названия;
 *   • data/anime-synonyms.json — синонимы только для тайтлов из каталога;
 *   • data/schedule.json — расписание (tools/build-schedule.mjs): поля, даты, номера серий,
 *     ссылки catalogId на каталог, свежесть файла (лента уведомлений js/player-notify.js и pages/news.html);
 *   • data/site-events.json — события сайта для ленты уведомлений: уникальные id «site:…», даты, страницы.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'data');
const STRICT = process.argv.includes('--strict');
const errors = [], warnings = [];
const err = (f, m) => errors.push(`${f}: ${m}`);
const warn = (f, m) => warnings.push(`${f}: ${m}`);
const NOW = Date.now() / 1000;
const isInt = (v) => Number.isInteger(v);
const isStr = (v) => typeof v === 'string' && v.trim().length > 0;
const validIso = (v) => isStr(v) && !Number.isNaN(Date.parse(v));

async function readJson(file) {
  const full = path.join(DATA, file);
  try {
    return JSON.parse(await readFile(full, 'utf8'));
  } catch (e) {
    err(file, e.code === 'ENOENT' ? 'файл не найден' : 'невалидный JSON — ' + e.message);
    return null;
  }
}

async function pageExists(page) {
  const clean = decodeURI(String(page).split(/[?#]/)[0]);
  if (!clean || /^https?:/i.test(page)) return true;
  try { return (await stat(path.join(ROOT, clean))).isFile(); } catch { return false; }
}

// ───────── каталог ─────────
function checkCatalog(cat) {
  const f = 'anime.json';
  const ids = new Set();
  if (!cat || !Array.isArray(cat.anime)) { err(f, 'нет массива anime'); return ids; }
  cat.anime.forEach((a, i) => {
    if (!a || !isStr(a.id)) { err(f, `anime[${i}]: нет id`); return; }
    if (ids.has(a.id)) err(f, `повторяется id «${a.id}»`);
    ids.add(a.id);
    if (!isStr(a.title)) err(f, `«${a.id}»: пустое название`);
  });
  return ids;
}

function checkSynonyms(syn, ids) {
  const f = 'anime-synonyms.json';
  if (!syn || typeof syn !== 'object') { err(f, 'ожидается объект { id: [синонимы] }'); return; }
  const extra = Object.keys(syn).filter((k) => !ids.has(k) && !k.startsWith('_'));
  if (extra.length) warn(f, `синонимы для ${extra.length} тайтлов, которых нет в каталоге (например «${extra[0]}»)`);
}

// ───────── расписание ─────────
function checkSchedule(s, ids) {
  const f = 'schedule.json';
  if (!s) return;
  if (!validIso(s.generatedAt)) err(f, 'generatedAt — не дата ISO');
  else {
    const ageDays = (Date.now() - Date.parse(s.generatedAt)) / 86400000;
    if (ageDays > 7) warn(f, `файлу ${Math.floor(ageDays)} дн. — обновите: node tools/build-schedule.mjs`);
    if (ageDays < -1) err(f, 'generatedAt в будущем');
  }
  for (const sec of ['ongoing', 'premieres', 'sequels']) {
    if (!Array.isArray(s[sec])) { err(f, `нет массива ${sec}`); continue; }
    if (!s[sec].length) warn(f, `${sec}: пусто`);
    const seen = new Set();
    s[sec].forEach((it, i) => {
      const at = `${sec}[${i}]`;
      if (!it || !isInt(it.anilistId)) { err(f, `${at}: нет anilistId`); return; }
      const name = `${sec} «${it.title || it.anilistId}»`;
      if (seen.has(it.anilistId)) err(f, `${name}: повтор anilistId ${it.anilistId}`);
      seen.add(it.anilistId);
      if (!isStr(it.title)) err(f, `${at}: пустое название`);
      if (it.catalogId != null && !ids.has(it.catalogId)) err(f, `${name}: catalogId «${it.catalogId}» нет в data/anime.json`);
      if (it.startDate != null) {
        const d = it.startDate;
        if (!isInt(d.year) || (d.month != null && !(d.month >= 1 && d.month <= 12)) || (d.day != null && !(d.day >= 1 && d.day <= 31)))
          err(f, `${name}: некорректная startDate ${JSON.stringify(d)}`);
      }
      if (it.episodes != null && !(isInt(it.episodes) && it.episodes > 0)) err(f, `${name}: episodes должно быть > 0`);
      if (sec === 'ongoing') {
        if (!isInt(it.nextEpisode) || it.nextEpisode < 1) err(f, `${name}: nextEpisode должно быть ≥ 1`);
        if (!isInt(it.airingAt)) err(f, `${name}: airingAt — время в секундах (Unix)`);
        else if (it.airingAt > 1e11) err(f, `${name}: airingAt похоже в миллисекундах, нужны секунды`);
        else if (it.airingAt < NOW - 14 * 86400) warn(f, `${name}: серия ${it.nextEpisode} должна была выйти больше 2 недель назад`);
        if (it.episodes && it.nextEpisode > it.episodes) err(f, `${name}: серия ${it.nextEpisode} больше, чем всего серий (${it.episodes})`);
      } else if (it.airingAt != null && !isInt(it.airingAt)) err(f, `${name}: airingAt — время в секундах (Unix)`);
      if (sec === 'sequels' && it.prequel && it.prequel.catalogId && !ids.has(it.prequel.catalogId))
        err(f, `${name}: prequel.catalogId «${it.prequel.catalogId}» нет в каталоге`);
    });
  }
}

// ───────── события сайта ─────────
async function checkSiteEvents(se) {
  const f = 'site-events.json';
  if (!se) return;
  if (!Array.isArray(se.events)) { err(f, 'нет массива events'); return; }
  const seen = new Set();
  for (const [i, e] of se.events.entries()) {
    const at = `events[${i}]`;
    if (!e || !isStr(e.id) || !/^site:[a-z0-9_-]{1,60}$/.test(e.id)) { err(f, `${at}: id должен быть вида «site:имя» (латиница, цифры, - и _)`); continue; }
    if (seen.has(e.id)) err(f, `повторяется id «${e.id}» — у нового события должен быть новый id`);
    seen.add(e.id);
    if (!isStr(e.title) || e.title.length > 120) err(f, `«${e.id}»: title обязателен, до 120 символов`);
    if (e.text != null && (typeof e.text !== 'string' || e.text.length > 240)) err(f, `«${e.id}»: text — строка до 240 символов`);
    if (!validIso(e.at)) err(f, `«${e.id}»: at — дата ISO 8601, например 2026-11-27T12:00:00Z`);
    else if (Date.parse(e.at) > Date.now()) warn(f, `«${e.id}»: дата в будущем — появится в ленте ${e.at}`);
    if (e.page != null && !(await pageExists(e.page))) err(f, `«${e.id}»: страница «${e.page}» не найдена`);
    if (e.icon != null && (typeof e.icon !== 'string' || [...e.icon].length > 4)) warn(f, `«${e.id}»: icon — один эмодзи`);
  }
}

// ───────── серии плеера ANIME FAN.TV ─────────
function checkPlayer(pl, ids) {
  const f = 'player-episodes.json';
  if (!pl) return;
  if (!Array.isArray(pl.series) || !pl.series.length) { err(f, 'нет массива series'); return; }
  // Проверяется только структура: внешние сайты, плееры и хосты НЕ ограничиваются
  const TYPES = ['youtube', 'youtube-nocookie', 'video', 'hls', 'iframe'];
  const KINDS = ['dub', 'sub', 'orig'];
  const YT = /^[\w-]{11}$/;
  const urlOf = (u) => { try { return new URL(u, 'https://site.local/pages/'); } catch { return null; } };
  const isLink = (u) => isStr(u) && !/\s/.test(u) && !!urlOf(u) && /^(https?:\/\/|\/|\.\.?\/)/.test(u);
  const httpWarn = (at, u) => { if (/^http:\/\//.test(u)) warn(f, `${at}: ссылка http:// — на https-сайте браузер её заблокирует, нужна https://`); };
  const types = pl.voiceTypes || {};
  if (typeof types !== 'object' || Array.isArray(types)) err(f, 'voiceTypes — объект { id: { label, short, lang, kind } }');
  for (const [id, t] of Object.entries(types)) {
    if (!/^[a-z0-9-]+$/.test(id)) err(f, `voiceTypes: id «${id}» — латиница, цифры и дефис`);
    if (!isStr(t.label)) err(f, `voiceTypes.${id}: нет label`);
    if (t.kind != null && !KINDS.includes(t.kind)) err(f, `voiceTypes.${id}: kind — ${KINDS.join(' | ')}`);
  }
  // один сервер: youtube с ID | video/hls со ссылкой на файл или поток | iframe со ссылкой на плеер любого сайта
  const checkServer = (at, sv) => {
    if (!sv || typeof sv !== 'object') { err(f, `${at}: сервер — объект { type, … }`); return; }
    if (!TYPES.includes(sv.type)) { err(f, `${at}: неизвестный тип «${sv.type}» (можно: ${TYPES.join(', ')})`); return; }
    if (sv.type.startsWith('youtube')) { if (!YT.test(sv.id || sv.videoId || '')) err(f, `${at}: у сервера ${sv.label || ''} нет ID ролика YouTube (11 символов)`); return; }
    if (!isLink(sv.src)) { err(f, `${at}: ${sv.type}.src — ссылка (https://…) или путь сайта (../video/…)`); return; }
    httpWarn(at, sv.src);
    if (sv.type === 'iframe' && !/^https?:\/\//.test(sv.src)) err(f, `${at}: iframe.src — полная ссылка на плеер (https://…)`);
    if (sv.subtitles != null) {
      if (!Array.isArray(sv.subtitles)) err(f, `${at}: subtitles — массив [{ src, lang, label }]`);
      else sv.subtitles.forEach((t, i) => { if (!t || !isLink(t.src)) err(f, `${at}: subtitles[${i}].src — ссылка на .vtt`); });
    }
  };
  // источник серии в озвучке: "ID YouTube" | { type, … } | [серверы]
  const checkSource = (at, src) => {
    if (typeof src === 'string') { if (!YT.test(src)) err(f, `${at}: строка — это ID ролика YouTube (11 символов); для других ссылок — { "type": "video" | "iframe", "src": … }`); return; }
    if (Array.isArray(src)) {
      if (!src.length) err(f, `${at}: пустой список серверов`);
      const sid = new Set();
      src.forEach((sv, i) => { if (!isStr(sv && sv.id)) err(f, `${at}, сервер ${i + 1}: нет id`); else if (sid.has(sv.id)) err(f, `${at}: id сервера «${sv.id}» повторяется`); else sid.add(sv.id); checkServer(`${at}, сервер ${(sv && sv.id) || i + 1}`, sv); });
      return;
    }
    if (src && typeof src === 'object') { checkServer(at, src.type === 'youtube' && !src.id ? { ...src, id: src.videoId } : src); return; }
    err(f, `${at}: источник — ID YouTube, { type: "video" | "hls" | "iframe", src } или список серверов`);
  };
  const linked = new Set();
  const seriesIds = new Set();
  for (const s of pl.series) {
    const name = `сериал «${s.id || '?'}»`;
    if (seriesIds.has(s.id)) err(f, `${name}: id повторяется`);
    seriesIds.add(s.id);
    if (s.catalogId != null && !ids.has(s.catalogId)) err(f, `${name}: catalogId «${s.catalogId}» нет в data/anime.json`);
    if (s.catalogId) { if (linked.has(s.catalogId)) err(f, `${name}: тайтл ${s.catalogId} уже связан с другим сериалом`); linked.add(s.catalogId); }
    if (!isStr(s.id) || !/^[a-z0-9-]+$/.test(s.id)) err(f, `${name}: id — латиница, цифры и дефис`);
    if (!isStr(s.title)) err(f, `${name}: нет title`);
    if (!Array.isArray(s.episodes) || !s.episodes.length) { err(f, `${name}: нет episodes`); continue; }
    // servers сериала — шаблоны для строковых ID YouTube (Server 1 / Server 2)
    (s.servers || []).forEach((sv) => { if (!['youtube', 'youtube-nocookie'].includes(sv.type)) err(f, `${name}: servers сериала — шаблоны YouTube (youtube | youtube-nocookie); другие источники задаются в voices серии`); });
    // озвучки сериала
    const voiceIds = [];
    if (s.voices != null) {
      if (!Array.isArray(s.voices) || !s.voices.length) err(f, `${name}: voices — непустой массив`);
      else s.voices.forEach((v) => {
        const id = typeof v === 'string' ? v : v && v.id;
        if (!isStr(id) || !/^[a-z0-9-]+$/.test(id)) { err(f, `${name}: у озвучки нет id (латиница, цифры, дефис)`); return; }
        if (voiceIds.includes(id)) err(f, `${name}: озвучка «${id}» повторяется`);
        voiceIds.push(id);
        if (!types[id] && !(v && isStr(v.label))) err(f, `${name}: озвучка «${id}» — нет в voiceTypes, задайте label`);
        if (v && v.source && !(isStr(v.source.name) && isLink(v.source.url))) err(f, `${name}: у озвучки «${id}» source — { name, url }`);
      });
    }
    const used = new Set();
    const seen = new Set();
    s.episodes.forEach((e) => {
      const at = `${name}, серия ${e.n}`;
      if (!isInt(e.n) || e.n < 1) err(f, `${at}: n — номер серии от 1`);
      if (seen.has(e.n)) err(f, `${at}: номер повторяется`);
      seen.add(e.n);
      if (e.voices != null) {
        if (typeof e.voices !== 'object' || Array.isArray(e.voices) || !Object.keys(e.voices).length) { err(f, `${at}: voices — объект { озвучка: источник }`); return; }
        if (!voiceIds.length) err(f, `${at}: у серии есть voices, а у сериала нет списка voices`);
        for (const [vid, src] of Object.entries(e.voices)) {
          if (voiceIds.length && !voiceIds.includes(vid)) err(f, `${at}: озвучки «${vid}» нет в voices сериала`);
          used.add(vid);
          checkSource(`${at} [${vid}]`, src);
        }
        return;
      }
      // старый формат: youtube / servers — первая озвучка сериала
      if (voiceIds[0]) used.add(voiceIds[0]);
      if (e.youtube != null && !YT.test(e.youtube)) err(f, `${at}: youtube — ID ролика из 11 символов`);
      if (Array.isArray(e.servers)) e.servers.forEach((sv) => checkServer(at, sv));
      else if (!e.youtube) err(f, `${at}: нужен voices, youtube или servers`);
    });
    voiceIds.filter((v) => !used.has(v)).forEach((v) => warn(f, `${name}: озвучка «${v}» не используется ни в одной серии`));
  }
}

// ───────── трейлеры тайтлов каталога (tools/build-trailers.mjs) ─────────
function checkTrailers(t, ids) {
  const f = 'anime-trailers.json';
  if (!t) return;
  if (!t.trailers || typeof t.trailers !== 'object') { err(f, 'нет объекта trailers'); return; }
  const YT = /^[\w-]{11}$/;
  for (const [cid, yt] of Object.entries(t.trailers)) {
    if (!ids.has(cid)) err(f, `трейлер для «${cid}» — такого тайтла нет в data/anime.json`);
    if (!YT.test(yt)) err(f, `«${cid}»: ID ролика YouTube — 11 символов`);
  }
  if (validIso(t.generatedAt) && (Date.now() - Date.parse(t.generatedAt)) / 86400000 > 60) warn(f, 'трейлерам больше 60 дней — обновите: node tools/build-trailers.mjs');
}

// Угадайка (pages/quiz.html): официальные опенинги/эндинги — id каталога, ролик YouTube, таймкод фрагмента
function checkQuiz(q, ids) {
  const F = 'openings-quiz.json';
  if (!q) return;
  if (!Array.isArray(q.tracks)) { err(F, 'нужен массив tracks'); return; }
  const seen = new Set();
  q.tracks.forEach((t, i) => {
    const at = `tracks[${i}]`;
    if (!isStr(t.catalogId) || !ids.has(t.catalogId)) err(F, `${at}: catalogId «${t.catalogId}» нет в каталоге`);
    if (!/^[\w-]{11}$/.test(t.youtube || '')) err(F, `${at}: youtube — ID ролика из 11 символов`);
    else if (seen.has(t.youtube)) err(F, `${at}: ролик ${t.youtube} повторяется`);
    seen.add(t.youtube);
    if (!['OP', 'ED'].includes(t.kind)) err(F, `${at}: kind — OP или ED`);
    if (!isInt(t.start) || t.start < 0) err(F, `${at}: start — секунда начала фрагмента`);
    if (isInt(t.duration) && t.start + 20 > t.duration) err(F, `${at}: фрагмент (start + 20 с) выходит за конец ролика (${t.duration} с)`);
    if (!isStr(t.channel)) warn(F, `${at}: не указан канал правообладателя (channel)`);
  });
  if (q.tracks.length < 4) err(F, 'нужно хотя бы 4 трека');
}

async function main() {
  const files = (await readdir(DATA)).filter((n) => n.endsWith('.json'));
  const parsed = {};
  for (const n of files) parsed[n] = await readJson(n);
  const ids = checkCatalog(parsed['anime.json']);
  checkSynonyms(parsed['anime-synonyms.json'], ids);
  checkSchedule(parsed['schedule.json'], ids);
  await checkSiteEvents(parsed['site-events.json']);
  checkPlayer(parsed['player-episodes.json'], ids);
  checkTrailers(parsed['anime-trailers.json'], ids);
  checkQuiz(parsed['openings-quiz.json'], ids);
  if (!parsed['schedule.json']) err('schedule.json', 'нужен для «Графика выхода» и ленты уведомлений');

  const s = parsed['schedule.json'];
  console.log(`• data/: ${files.join(', ')}`);
  if (s && Array.isArray(s.ongoing)) console.log(`• расписание от ${s.generatedAt}: онгоингов ${s.ongoing.length}, премьер ${(s.premieres || []).length}, продолжений ${(s.sequels || []).length}`);
  if (parsed['anime-trailers.json']) console.log(`• трейлеров для плеера: ${Object.keys(parsed['anime-trailers.json'].trailers || {}).length} из ${ids.size} тайтлов`);
  if (parsed['player-episodes.json']) {
    const ser = parsed['player-episodes.json'].series || [];
    const ru = ser.filter((s) => (s.voices || []).some((v) => ((parsed['player-episodes.json'].voiceTypes || {})[typeof v === 'string' ? v : v.id] || v).lang === 'ru'));
    console.log(`• плеер ANIME FAN.TV: тайтлов с сериями ${ser.length} (с русской озвучкой/субтитрами ${ru.length}), серий ${ser.reduce((n, s) => n + (s.episodes || []).length, 0)}`);
  }
  if (parsed['openings-quiz.json']) console.log(`• угадайка: опенингов/эндингов ${parsed['openings-quiz.json'].tracks.length} из ${new Set(parsed['openings-quiz.json'].tracks.map((t) => t.catalogId)).size} тайтлов`);
  if (parsed['site-events.json']) console.log(`• событий сайта: ${(parsed['site-events.json'].events || []).length}`);
  warnings.forEach((w) => console.log('⚠️ ', w));
  errors.forEach((e) => console.error('❌', e));
  const fail = errors.length || (STRICT && warnings.length);
  console.log(fail ? `✖ данные не прошли проверку (ошибок: ${errors.length}, предупреждений: ${warnings.length})` : `✔ данные в порядке${warnings.length ? ` (предупреждений: ${warnings.length})` : ''}`);
  process.exitCode = fail ? 1 : 0;
}

main().catch((e) => { console.error('❌', e.message); process.exitCode = 1; });
