/* ANIME FAN.TV — плеер аниме (pages/player.html). Открывает ЛЮБОЙ тайтл каталога сайта.
 *
 * Откуда берётся видео (только официальные легальные источники):
 *   1) data/player-episodes.json — полные серии с каналов правообладателей; сериал связан с каталогом полем catalogId;
 *   2) data/anime-trailers.json  — официальный трейлер тайтла (AniList → YouTube), если полных серий в открытом доступе нет;
 *   3) иначе — понятное сообщение и ссылки на легальные площадки (список из js/watch-platforms.js).
 *
 * Ссылки на плеер:
 *   player.html?anime=<id из data/anime.json>   — тайтл из каталога (кнопка «Смотреть» на странице тайтла);
 *   player.html?q=<название>                    — найти тайтл по названию (пункт «ANIME FAN.TV» в окне «Где посмотреть»);
 *   player.html?series=<id>&ep=<n>&server=<s1|s2> — сериал из data/player-episodes.json, серия и сервер.
 *
 * Типы серверов: youtube | youtube-nocookie (подставляется ID серии) | video (свой файл: src = .mp4/.webm).
 * Прогресс (последняя серия и сервер каждого тайтла) запоминается в localStorage этого браузера.
 */
(function () {
  'use strict';

  var BASE = new URL('../', document.currentScript.src).href;
  var NEXT_DELAY = 8;                         // секунд до автоперехода на следующую серию
  var DEFAULT_SERVERS = [
    { id: 's1', label: 'Server 1', hint: 'YouTube', type: 'youtube' },
    { id: 's2', label: 'Server 2', hint: 'YouTube без cookie', type: 'youtube-nocookie' }
  ];
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('apStage'), msg = $('apMessage'), list = $('apEpisodes');
  var state = { series: null, ep: 0, server: 0, yt: null, video: null, countdown: null, loadTimer: null };
  var db = { config: null, trailers: {}, catalog: null, byId: {} };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }
  var norm = function (t) { return String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); };
  function getJson(path) { return fetch(BASE + path, { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error(path + ' ' + r.status); return r.json(); }); }

  // ───────── YouTube IFrame API (грузится один раз, по требованию) ─────────
  var ytReady = null;
  function loadYouTubeApi() {
    if (ytReady) return ytReady;
    ytReady = new Promise(function (resolve, reject) {
      if (window.YT && window.YT.Player) { resolve(window.YT); return; }
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) prev(); resolve(window.YT); };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.async = true;
      s.onerror = function () { ytReady = null; reject(new Error('YouTube недоступен')); };
      document.head.appendChild(s);
    });
    return ytReady;
  }

  // ───────── каталог (лениво: нужен для поиска и для тайтлов без полных серий) ─────────
  var catalogReady = null;
  function loadCatalog() {
    if (catalogReady) return catalogReady;
    catalogReady = getJson('data/anime.json').then(function (d) {
      db.catalog = (d.anime || []).map(function (a) {
        db.byId[a.id] = a;
        return { a: a, key: norm([a.title, a.titleEnglish, a.titleOriginal].join(' ')) };
      });
      return db.catalog;
    }).catch(function () { catalogReady = null; return []; });
    return catalogReady;
  }
  function curatedFor(catalogId) { return (db.config.series || []).filter(function (s) { return s.catalogId === catalogId; })[0] || null; }
  // Сериал для любого тайтла каталога: полные серии → трейлер → пустой список с объяснением
  function seriesFromCatalog(a) {
    var cur = curatedFor(a.id);
    if (cur) return cur;
    var tid = db.trailers[a.id];
    return {
      id: 'cat-' + a.id,
      catalogId: a.id,
      title: a.title,
      titleOriginal: a.titleEnglish || a.titleOriginal || '',
      description: a.synopsis || a.synopsisEn || '',
      poster: a.poster,
      kind: tid ? 'trailer' : 'none',
      source: tid ? { name: 'AniList → YouTube', url: a.url, note: 'Официальный трейлер, связанный с тайтлом на AniList.' } : null,
      servers: DEFAULT_SERVERS,
      episodes: tid ? [{ n: 1, title: 'Официальный трейлер', youtube: tid, trailer: true }] : []
    };
  }

  // ───────── сообщения поверх плеера ─────────
  function showMessage(title, text, actions) {
    msg.replaceChildren();
    msg.append(el('b', null, title), el('p', null, text));
    if (actions && actions.length) {
      var row = el('div', 'ap-msg-actions');
      actions.forEach(function (a) {
        var b = el(a.href ? 'a' : 'button', 'ap-btn' + (a.primary ? ' is-primary' : ''), a.label);
        if (a.href) { b.href = a.href; b.target = '_blank'; b.rel = 'noopener noreferrer'; } else { b.type = 'button'; b.addEventListener('click', a.onClick); }
        row.appendChild(b);
      });
      msg.appendChild(row);
    }
    msg.hidden = false;
  }
  function hideMessage() { msg.hidden = true; msg.replaceChildren(); }
  var pickAction = { label: 'Выбрать другое аниме', onClick: function () { focusPicker(); } };

  // ───────── источники ─────────
  function episode() { return state.series.episodes[state.ep]; }
  function servers() {
    var ep = episode();
    if (!ep) return [];
    if (Array.isArray(ep.servers) && ep.servers.length) return ep.servers;
    return (state.series.servers || DEFAULT_SERVERS).map(function (s) { return Object.assign({}, s, { videoId: ep.youtube }); });
  }
  function watchUrl() {
    var s = servers()[state.server] || {};
    var id = s.videoId || s.id || (episode() || {}).youtube;
    return s.type === 'video' ? s.src : 'https://www.youtube.com/watch?v=' + encodeURIComponent(id || '');
  }
  function errorActions() {
    var acts = [];
    var n = servers().length;
    if (n > 1) acts.push({ label: 'Переключить на ' + servers()[(state.server + 1) % n].label, primary: true, onClick: function () { selectServer((state.server + 1) % n, true); } });
    if (state.ep + 1 < state.series.episodes.length) acts.push({ label: 'Следующая серия', onClick: function () { selectEpisode(state.ep + 1, true); } });
    acts.push(pickAction);
    acts.push({ label: 'Открыть на YouTube ↗', href: watchUrl() });
    return acts;
  }
  var YT_ERRORS = {
    2: 'Неверный идентификатор ролика.',
    5: 'Браузер не может воспроизвести этот ролик.',
    100: 'Ролик удалён или скрыт правообладателем.',
    101: 'Правообладатель запретил показ на других сайтах или в вашем регионе (ошибка 101).',
    150: 'Правообладатель запретил показ на других сайтах или в вашем регионе (ошибка 150).',
    153: 'Плеер YouTube не получил данные о странице — откройте ролик на YouTube.'
  };

  function destroyPlayers() {
    clearTimeout(state.loadTimer);
    cancelCountdown();
    if (state.yt && state.yt.destroy) { try { state.yt.destroy(); } catch (e) {} }
    state.yt = null;
    if (state.video) { state.video.pause(); state.video.removeAttribute('src'); state.video.load(); }
    state.video = null;
    stage.replaceChildren();
    stage.classList.remove('is-loading');
  }

  // Запустить текущую серию на текущем сервере (startAt — секунды, autoplay — сразу играть)
  function play(startAt, autoplay) {
    destroyPlayers();
    hideMessage();
    updateUi();
    if (!episode()) {
      showPoster();
      showMessage('Видео для «' + state.series.title + '» пока нет',
        'Полных серий и официального трейлера в открытом доступе нет. Ниже — легальные площадки, где можно посмотреть тайтл, или выберите другое аниме.',
        [Object.assign({}, pickAction, { primary: true })]);
      return;
    }
    var s = servers()[state.server];
    if (!s) { showMessage('Нет источника', 'Для этой серии не задан ни один сервер.', errorActions()); return; }
    if (s.type === 'video') return playFile(s, startAt, autoplay);
    var host = s.type === 'youtube-nocookie' ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
    var holder = el('div', 'ap-frame');
    stage.appendChild(holder);
    stage.classList.add('is-loading');
    // если API или ролик не отвечают — не «висим», а предлагаем другой сервер
    state.loadTimer = setTimeout(function () {
      stage.classList.remove('is-loading');
      showMessage('Видео не загрузилось', 'Источник не ответил за 15 секунд — возможно, его блокирует сеть или браузер.', errorActions());
    }, 15000);
    loadYouTubeApi().then(function (YT) {
      state.yt = new YT.Player(holder, {
        host: host,
        videoId: s.videoId || s.id,
        width: '100%',
        height: '100%',
        playerVars: { autoplay: autoplay ? 1 : 0, start: Math.floor(startAt || 0), rel: 0, playsinline: 1, modestbranding: 1, origin: location.origin },
        events: {
          onReady: function (e) {
            clearTimeout(state.loadTimer);
            stage.classList.remove('is-loading');
            if (autoplay) { try { e.target.playVideo(); } catch (err) {} }
          },
          onStateChange: function (e) {
            if (e.data === YT.PlayerState.PLAYING) { clearTimeout(state.loadTimer); stage.classList.remove('is-loading'); hideMessage(); remember(); }
            if (e.data === YT.PlayerState.ENDED) onEnded();
          },
          onError: function (e) {
            clearTimeout(state.loadTimer);
            stage.classList.remove('is-loading');
            showMessage('Не удалось показать ' + (episode().trailer ? 'трейлер' : 'серию'), YT_ERRORS[e.data] || ('Ошибка плеера YouTube (код ' + e.data + ').'), errorActions());
          }
        }
      });
    }).catch(function () {
      clearTimeout(state.loadTimer);
      stage.classList.remove('is-loading');
      showMessage('YouTube недоступен', 'Не удалось загрузить плеер YouTube — проверьте подключение или блокировщик.', errorActions());
    });
  }

  function showPoster() {
    if (!state.series.poster) return;
    var img = el('img', 'ap-poster-bg');
    img.alt = '';
    img.src = state.series.poster;
    stage.appendChild(img);
  }

  function playFile(s, startAt, autoplay) {
    var v = el('video', 'ap-video');
    v.controls = true;
    v.playsInline = true;
    v.preload = 'metadata';
    v.src = s.src;
    if (s.poster) v.poster = s.poster;
    v.addEventListener('loadedmetadata', function () { if (startAt) v.currentTime = startAt; if (autoplay) v.play().catch(function () {}); });
    v.addEventListener('playing', remember);
    v.addEventListener('ended', onEnded);
    v.addEventListener('error', function () { showMessage('Файл не загрузился', 'Видеофайл недоступен или его формат не поддерживается браузером.', errorActions()); });
    stage.appendChild(v);
    state.video = v;
  }

  function currentTime() {
    try {
      if (state.yt && state.yt.getCurrentTime) return state.yt.getCurrentTime() || 0;
      if (state.video) return state.video.currentTime || 0;
    } catch (e) {}
    return 0;
  }

  // ───────── автопереход ─────────
  function onEnded() {
    if (!$('apAutoNext').checked || state.ep + 1 >= state.series.episodes.length) return;
    var left = NEXT_DELAY;
    var next = state.ep + 1;
    function tick() {
      showMessage('Следующая серия через ' + left + ' с', 'Серия ' + state.series.episodes[next].n + ' начнётся автоматически.', [
        { label: 'Смотреть сейчас', primary: true, onClick: function () { selectEpisode(next, true); } },
        { label: 'Отмена', onClick: function () { cancelCountdown(); hideMessage(); } }
      ]);
      if (left-- <= 0) { cancelCountdown(); selectEpisode(next, true); }
    }
    tick();
    state.countdown = setInterval(tick, 1000);
  }
  function cancelCountdown() { clearInterval(state.countdown); state.countdown = null; }

  // ───────── выбор тайтла, серии и сервера ─────────
  function openSeries(series, opts) {
    opts = opts || {};
    state.series = series;
    var saved = {};
    try { saved = JSON.parse(store('animefantv_' + series.id) || '{}') || {}; } catch (e) {}
    var idx = opts.ep ? series.episodes.findIndex(function (e) { return e.n === opts.ep; }) : -1;
    state.ep = idx >= 0 ? idx : (saved.ep >= 0 && saved.ep < series.episodes.length ? saved.ep : 0);
    var sIdx = opts.server ? servers().findIndex(function (s) { return s.id === opts.server; }) : -1;
    state.server = sIdx >= 0 ? sIdx : (saved.server >= 0 && saved.server < Math.max(1, servers().length) ? saved.server : 0);
    buildList();
    renderPicker($('apPickInput').value);
    play(0, !!opts.autoplay);
    if (!opts.keepUrl) remember(true);
    var active = list.children[state.ep];
    if (active && active.scrollIntoView && state.ep > 2) active.scrollIntoView({ block: 'nearest' });
  }
  function openCatalogTitle(id, autoplay) {
    var cur = curatedFor(id);
    if (cur) { openSeries(cur, { autoplay: autoplay }); return Promise.resolve(); }
    return loadCatalog().then(function () {
      var a = db.byId[id];
      if (!a) { showMessage('Тайтл не найден', 'В каталоге нет тайтла с таким адресом — выберите аниме из списка.', [Object.assign({}, pickAction, { primary: true })]); return; }
      openSeries(seriesFromCatalog(a), { autoplay: autoplay });
    });
  }
  function selectEpisode(i, autoplay) {
    if (i < 0 || i >= state.series.episodes.length) return;
    state.ep = i;
    if (state.server >= servers().length) state.server = 0;
    play(0, autoplay);
    var item = list.children[i];
    if (item && item.scrollIntoView) item.scrollIntoView({ block: 'nearest' });
  }
  function selectServer(i, keepTime) {
    if (i === state.server && !keepTime) return;
    var t = keepTime ? currentTime() : 0;
    state.server = i;
    play(t, true);
  }

  function remember(urlOnly) {
    if (!state.series) return;
    if (!urlOnly && episode()) store('animefantv_' + state.series.id, JSON.stringify({ ep: state.ep, server: state.server }));
    var u = new URL(location.href);
    ['series', 'anime', 'q', 'ep', 'server'].forEach(function (k) { u.searchParams.delete(k); });
    if (String(state.series.id).indexOf('cat-') === 0) u.searchParams.set('anime', state.series.catalogId);
    else {
      u.searchParams.set('series', state.series.id);
      if (episode()) u.searchParams.set('ep', String(episode().n));
      u.searchParams.set('server', (servers()[state.server] || {}).id || String(state.server + 1));
    }
    history.replaceState(null, '', u.pathname + u.search);
  }

  // ───────── интерфейс ─────────
  function pad(n) { return String(n).padStart(2, '0'); }
  function updateUi() {
    var ep = episode(), sr = state.series;
    $('apEpTitle').textContent = !ep ? 'Видео пока нет' : (ep.trailer ? 'Официальный трейлер' : 'Серия ' + pad(ep.n) + (ep.title && ep.title !== 'Серия ' + ep.n ? ': ' + ep.title : ''));
    $('apSeries').textContent = sr.title;
    $('apOriginal').textContent = sr.titleOriginal || '';
    $('apPrev').disabled = !ep || state.ep === 0;
    $('apNext').disabled = !ep || state.ep + 1 >= sr.episodes.length;
    $('apYoutube').hidden = !ep;
    if (ep) $('apYoutube').href = watchUrl();
    var sv = $('apServers');
    sv.replaceChildren();
    servers().forEach(function (s, i) {
      var b = el('button', 'ap-server', s.label);
      b.type = 'button';
      if (s.hint) { b.appendChild(el('small', null, s.hint)); b.title = s.hint; }
      b.setAttribute('aria-pressed', String(i === state.server));
      b.addEventListener('click', function () { selectServer(i, true); });
      sv.appendChild(b);
    });
    Array.prototype.forEach.call(list.children, function (li, i) {
      li.classList.toggle('is-active', i === state.ep);
      var b = li.querySelector('button');
      if (b) b.setAttribute('aria-current', i === state.ep ? 'true' : 'false');
    });
    renderStatus();
  }

  // Статус тайтла: полные серии / только трейлер / видео нет + легальные площадки и страница тайтла
  function renderStatus() {
    var sr = state.series, box = $('apStatus');
    box.replaceChildren();
    var full = sr.episodes.some(function (e) { return !e.trailer; });
    box.className = 'ap-status ' + (full ? 'is-full' : sr.episodes.length ? 'is-trailer' : 'is-none');
    box.appendChild(el('b', null, full ? '▶ Полные серии: ' + sr.episodes.length : sr.episodes.length ? '🎞 Только официальный трейлер' : '⛔ Видео в открытом доступе нет'));
    if (!full) box.appendChild(el('span', null, 'Полные серии этого тайтла правообладатели бесплатно не выкладывали — смотрите их легально:'));
    var links = el('div', 'ap-status-links');
    platformsFor(sr).forEach(function (p) {
      var a = el('a', 'ap-chip', p.name);
      a.href = p.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      links.appendChild(a);
    });
    if (sr.catalogId) {
      var page = el('a', 'ap-chip is-page', 'Страница тайтла');
      page.href = 'content.html?anime=' + encodeURIComponent(sr.catalogId);
      links.appendChild(page);
    }
    box.appendChild(links);
  }
  function platformsFor(sr) {
    var all = window.WATCH_PLATFORMS || [];
    var a = db.byId[sr.catalogId] || {};
    var names = { ru: sr.title, en: a.titleEnglish || sr.titleOriginal || sr.title, orig: a.titleOriginal || sr.titleOriginal || sr.title };
    var want = ['Кинопоиск', 'Okko', 'Crunchyroll', 'VK Видео', 'Шикимори'];
    return all.filter(function (p) { return want.indexOf(p.name) !== -1; }).map(function (p) {
      var q = (names[p.query] || names.ru) + (p.suffix ? ' ' + p.suffix : '');
      return { name: p.name, url: p.url.replace('{q}', encodeURIComponent(q)) };
    });
  }

  function buildList() {
    var sr = state.series;
    list.replaceChildren();
    sr.episodes.forEach(function (ep, i) {
      var li = el('li', 'ap-ep');
      var b = el('button', 'ap-ep-btn');
      b.type = 'button';
      var thumb = el('span', 'ap-thumb');
      if (ep.youtube) {
        var img = new Image();
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(ep.youtube) + '/mqdefault.jpg';
        thumb.appendChild(img);
      }
      thumb.appendChild(el('span', 'ap-thumb-n', ep.trailer ? 'PV' : pad(ep.n)));
      var txt = el('span', 'ap-ep-text');
      txt.append(el('b', null, ep.trailer ? 'Трейлер' : 'Серия ' + pad(ep.n)), el('small', null, ep.title || sr.titleOriginal || sr.title));
      b.append(thumb, txt);
      b.addEventListener('click', function () { selectEpisode(i, true); });
      li.appendChild(b);
      list.appendChild(li);
    });
    if (!sr.episodes.length) list.appendChild(el('li', 'ap-empty', 'Видео для этого тайтла пока нет.'));
    $('apCount').textContent = sr.episodes.some(function (e) { return !e.trailer; }) ? sr.episodes.length + ' серий' : (sr.episodes.length ? 'трейлер' : '—');
    $('apSource').replaceChildren();
    if (sr.source) {
      var a = el('a', null, sr.source.name + ' ↗');
      a.href = sr.source.playlist || sr.source.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      $('apSource').append('Источник: ', a, '. ' + (sr.source.note || ''));
    }
    $('apDesc').textContent = sr.description || '';
  }

  // ───────── выбор аниме: поиск по всему каталогу ─────────
  function badge(id) {
    var cur = curatedFor(id);
    if (cur) return cur.episodes.length > 1 ? cur.episodes.length + ' серий' : '1 серия';
    return db.trailers[id] ? 'трейлер' : 'нет видео';
  }
  function pickItem(id, title, sub, poster) {
    var li = el('li', 'ap-pick-item' + (state.series && state.series.catalogId === id ? ' is-active' : ''));
    var b = el('button', 'ap-pick-btn');
    b.type = 'button';
    var img = el('span', 'ap-pick-poster');
    if (poster) { var i = new Image(); i.alt = ''; i.loading = 'lazy'; i.decoding = 'async'; i.src = poster; img.appendChild(i); }
    var t = el('span', 'ap-pick-text');
    var bd = badge(id);
    t.append(el('b', null, title), el('small', null, sub || ''), el('em', 'ap-badge is-' + (bd === 'трейлер' ? 'trailer' : bd === 'нет видео' ? 'none' : 'full'), bd));
    b.append(img, t);
    b.addEventListener('click', function () { openCatalogTitle(id, true); if (window.matchMedia('(max-width: 1000px)').matches) $('apStage').scrollIntoView({ block: 'start' }); });
    li.appendChild(b);
    return li;
  }
  function renderPicker(query) {
    var box = $('apPickList');
    if (!box) return;
    box.replaceChildren();
    var q = norm(query);
    if (!q) {
      // без запроса — тайтлы с полными сериями
      (db.config.series || []).forEach(function (s) {
        if (!s.catalogId) return;
        var a = db.byId[s.catalogId] || {};
        box.appendChild(pickItem(s.catalogId, s.title, s.titleOriginal, a.poster));
      });
      $('apPickHint').textContent = 'С полными сериями. Начните вводить название — поиск по всему каталогу (' + (db.catalog ? db.catalog.length : '1000+') + ' тайтлов).';
      return;
    }
    loadCatalog().then(function (cat) {
      if (norm($('apPickInput').value) !== q) return;    // пользователь уже ввёл другое
      var words = q.split(' ');
      var found = cat.filter(function (c) { return words.every(function (w) { return c.key.indexOf(w) !== -1; }); })
        .sort(function (x, y) {
          var rank = function (c) { return (curatedFor(c.a.id) ? 0 : db.trailers[c.a.id] ? 1 : 2) * 1e9 - (c.a.popularity || 0); };
          return rank(x) - rank(y);
        }).slice(0, 40);
      box.replaceChildren();
      found.forEach(function (c) { box.appendChild(pickItem(c.a.id, c.a.title, [c.a.titleEnglish || c.a.titleOriginal, c.a.year].filter(Boolean).join(' · '), c.a.poster)); });
      $('apPickHint').textContent = found.length ? 'Найдено: ' + found.length + (found.length === 40 ? '+' : '') : 'Ничего не найдено — попробуйте другое написание.';
    });
  }
  function focusPicker() {
    var i = $('apPickInput');
    if (i.scrollIntoView) i.scrollIntoView({ block: 'center' });
    i.focus();
  }

  function start(config, trailers) {
    db.config = config || { series: [] };
    db.trailers = (trailers && trailers.trailers) || {};
    var q = new URLSearchParams(location.search);
    var p = { series: q.get('series'), anime: q.get('anime'), q: q.get('q'), ep: parseInt(q.get('ep'), 10) || 0, server: q.get('server') };
    var all = db.config.series || [];
    loadCatalog().then(function () { renderPicker($('apPickInput').value); });
    if (p.anime) return openCatalogTitle(p.anime, false);
    if (p.q) {
      $('apPickInput').value = p.q;
      return loadCatalog().then(function (cat) {
        var nq = norm(p.q);
        var exact = cat.filter(function (c) { return [c.a.title, c.a.titleEnglish, c.a.titleOriginal].some(function (t) { return norm(t) === nq; }); })[0];
        if (exact) { $('apPickInput').value = ''; return openCatalogTitle(exact.a.id, false); }
        openSeries(all[0], { keepUrl: true });
        renderPicker(p.q);
        showMessage('Выберите тайтл', 'Точного совпадения для «' + p.q + '» нет — посмотрите результаты поиска в списке «Выбрать аниме».', [Object.assign({}, pickAction, { primary: true })]);
      });
    }
    var s = all.filter(function (x) { return x.id === p.series; })[0] || all[0];
    if (!s) { showMessage('Серий пока нет', 'Добавьте сериал в data/player-episodes.json или выберите аниме из каталога.', [pickAction]); return; }
    openSeries(s, { ep: p.ep, server: p.server, keepUrl: !p.series });
  }

  // Публичный интерфейс (для расширений и проверки)
  window.AnimeFanTV = {
    state: function () { return state.series ? { series: state.series.id, catalogId: state.series.catalogId || null, ep: episode() ? episode().n : null, trailer: !!(episode() || {}).trailer, server: (servers()[state.server] || {}).id || null, time: currentTime() } : null; },
    seek: function (t) { try { if (state.yt && state.yt.seekTo) state.yt.seekTo(t, true); else if (state.video) state.video.currentTime = t; } catch (e) {} },
    duration: function () { try { return state.yt && state.yt.getDuration ? state.yt.getDuration() : (state.video ? state.video.duration : 0); } catch (e) { return 0; } },
    episode: function (n) { var i = state.series.episodes.findIndex(function (e) { return e.n === n; }); if (i >= 0) selectEpisode(i, true); },
    open: function (catalogId) { return openCatalogTitle(catalogId, true); }
  };

  $('apPrev').addEventListener('click', function () { selectEpisode(state.ep - 1, true); });
  $('apNext').addEventListener('click', function () { selectEpisode(state.ep + 1, true); });
  $('apAutoNext').checked = store('animefantv_autonext') !== '0';
  $('apAutoNext').addEventListener('change', function () { store('animefantv_autonext', this.checked ? '1' : '0'); });
  var t;
  $('apPickInput').addEventListener('input', function () { clearTimeout(t); var v = this.value; t = setTimeout(function () { renderPicker(v); }, 180); });
  $('apPickBtn').addEventListener('click', focusPicker);

  Promise.all([
    getJson('data/player-episodes.json'),
    getJson('data/anime-trailers.json').catch(function () { return null; })
  ]).then(function (r) { start(r[0], r[1]); })
    .catch(function () { showMessage('Список видео не загрузился', 'Обновите страницу — файл data/player-episodes.json недоступен.'); });
})();
