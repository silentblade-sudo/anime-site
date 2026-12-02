#!/usr/bin/env node
/**
 * Официальные трейлеры тайтлов каталога → data/anime-trailers.json (плеер ANIME FAN.TV, pages/player.html).
 *
 *   node tools/build-trailers.mjs
 *
 * Источник — открытый GraphQL API AniList (ключ не нужен): поле trailer { id site } по anilistId из data/anime.json.
 * Берутся только трейлеры с YouTube. Это официальные PV/трейлеры, которые AniList связывает с тайтлом;
 * если правообладатель запретил показ на сайтах, плеер сам покажет причину и предложит другие варианты.
 * Формат файла: { generatedAt, source, trailers: { "<catalogId>": "<YouTube ID>" } }.
 * Запускайте после обновления каталога (tools/build-catalog.mjs, tools/add-titles.mjs).
 */
import { readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CATALOG = path.join(ROOT, 'data', 'anime.json');
const OUT = path.join(ROOT, 'data', 'anime-trailers.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUERY = `query ($ids: [Int], $page: Int) {
  Page(page: $page, perPage: 50) { media(id_in: $ids, type: ANIME) { id trailer { id site } } }
}`;

async function fetchBatch(ids) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ query: QUERY, variables: { ids, page: 1 } }),
    });
    if (res.status === 429) { await sleep(Number(res.headers.get('retry-after') || 30) * 1000); continue; }
    if (!res.ok) throw new Error('AniList HTTP ' + res.status);
    const json = await res.json();
    return json.data.Page.media;
  }
  throw new Error('AniList: слишком много запросов');
}

async function main() {
  const catalog = JSON.parse(await readFile(CATALOG, 'utf8')).anime;
  const byAnilist = new Map(catalog.filter((a) => a.anilistId).map((a) => [a.anilistId, a.id]));
  const ids = [...byAnilist.keys()];
  const trailers = {};
  for (let i = 0; i < ids.length; i += 50) {
    const media = await fetchBatch(ids.slice(i, i + 50));
    for (const m of media) {
      if (m.trailer && m.trailer.site === 'youtube' && /^[\w-]{11}$/.test(m.trailer.id || '')) trailers[byAnilist.get(m.id)] = m.trailer.id;
    }
    process.stdout.write(`\r• ${Math.min(i + 50, ids.length)} / ${ids.length}, трейлеров: ${Object.keys(trailers).length}`);
    await sleep(900);
  }
  const sorted = Object.fromEntries(Object.entries(trailers).sort(([a], [b]) => a.localeCompare(b)));
  const out = { generatedAt: new Date().toISOString(), source: { name: 'AniList GraphQL API', url: 'https://anilist.co', note: 'Официальные трейлеры (YouTube), связанные с тайтлом на AniList' }, trailers: sorted };
  await writeFile(OUT + '.tmp', JSON.stringify(out, null, 1) + '\n', 'utf8');
  await rename(OUT + '.tmp', OUT);
  console.log(`\nготово: ${Object.keys(sorted).length} трейлеров из ${ids.length} тайтлов → data/anime-trailers.json`);
}

main().catch((e) => { console.error('❌', e.message); process.exitCode = 1; });
