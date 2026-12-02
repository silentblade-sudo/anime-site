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
  const TYPES = ['youtube', 'youtube-nocookie', 'video'];
  const YT = /^[\w-]{11}$/;
  const linked = new Set();
  for (const s of pl.series) {
    const name = `сериал «${s.id || '?'}»`;
    if (s.catalogId != null && !ids.has(s.catalogId)) err(f, `${name}: catalogId «${s.catalogId}» нет в data/anime.json`);
    if (s.catalogId) { if (linked.has(s.catalogId)) err(f, `${name}: тайтл ${s.catalogId} уже связан с другим сериалом`); linked.add(s.catalogId); }
    if (!isStr(s.id) || !/^[a-z0-9-]+$/.test(s.id)) err(f, `${name}: id — латиница, цифры и дефис`);
    if (!isStr(s.title)) err(f, `${name}: нет title`);
    if (!Array.isArray(s.episodes) || !s.episodes.length) { err(f, `${name}: нет episodes`); continue; }
    (s.servers || []).forEach((sv) => { if (!['youtube', 'youtube-nocookie'].includes(sv.type)) err(f, `${name}: сервер сериала ${sv.label} — тип youtube или youtube-nocookie`); });
    const seen = new Set();
    s.episodes.forEach((e) => {
      const at = `${name}, серия ${e.n}`;
      if (!isInt(e.n) || e.n < 1) err(f, `${at}: n — номер серии от 1`);
      if (seen.has(e.n)) err(f, `${at}: номер повторяется`);
      seen.add(e.n);
      if (e.youtube != null && !YT.test(e.youtube)) err(f, `${at}: youtube — ID ролика из 11 символов`);
      if (Array.isArray(e.servers)) {
        e.servers.forEach((sv) => {
          if (!TYPES.includes(sv.type)) err(f, `${at}: неизвестный тип сервера «${sv.type}»`);
          if (sv.type === 'video' && !(isStr(sv.src) && /^(https:\/\/|\.\.\/|\/)/.test(sv.src))) err(f, `${at}: video.src — https-ссылка или путь сайта`);
          if (sv.type !== 'video' && !YT.test(sv.id || sv.videoId || '')) err(f, `${at}: у сервера ${sv.label} нет ID ролика`);
        });
      } else if (!e.youtube) err(f, `${at}: нужен youtube или servers`);
      else if (!(s.servers || []).length) err(f, `${at}: у сериала нет servers для поля youtube`);
    });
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
  if (!parsed['schedule.json']) err('schedule.json', 'нужен для «Графика выхода» и ленты уведомлений');

  const s = parsed['schedule.json'];
  console.log(`• data/: ${files.join(', ')}`);
  if (s && Array.isArray(s.ongoing)) console.log(`• расписание от ${s.generatedAt}: онгоингов ${s.ongoing.length}, премьер ${(s.premieres || []).length}, продолжений ${(s.sequels || []).length}`);
  if (parsed['anime-trailers.json']) console.log(`• трейлеров для плеера: ${Object.keys(parsed['anime-trailers.json'].trailers || {}).length} из ${ids.size} тайтлов`);
  if (parsed['player-episodes.json']) console.log(`• плеер ANIME FAN.TV: ${(parsed['player-episodes.json'].series || []).map((s) => s.id + ' — ' + (s.episodes || []).length + ' серий').join(', ')}`);
  if (parsed['site-events.json']) console.log(`• событий сайта: ${(parsed['site-events.json'].events || []).length}`);
  warnings.forEach((w) => console.log('⚠️ ', w));
  errors.forEach((e) => console.error('❌', e));
  const fail = errors.length || (STRICT && warnings.length);
  console.log(fail ? `✖ данные не прошли проверку (ошибок: ${errors.length}, предупреждений: ${warnings.length})` : `✔ данные в порядке${warnings.length ? ` (предупреждений: ${warnings.length})` : ''}`);
  process.exitCode = fail ? 1 : 0;
}

main().catch((e) => { console.error('❌', e.message); process.exitCode = 1; });
