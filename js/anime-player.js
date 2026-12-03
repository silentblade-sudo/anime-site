/* ANIME FAN.TV — плеер аниме (pages/player.html). Открывает ЛЮБОЙ тайтл каталога сайта.
 *
 * Откуда берётся видео:
 *   1) data/player-episodes.json — серии с любыми озвучками и источниками: официальные каналы (Crunchyroll Россия, TMS,
 *      Ani-One), озвучки AniLibria, Dream Cast, AniDub, StudioBand и др., субтитры; сериал связан с каталогом полем catalogId;
 *   2) data/anime-trailers.json  — официальный трейлер тайтла (AniList → YouTube), если серий в открытом доступе нет;
 *   3) иначе — понятная карточка и ссылки на легальные площадки (список из js/watch-platforms.js).
 *
 * Ссылки на плеер:
 *   player.html?anime=<id из data/anime.json>   — тайтл из каталога (кнопка «Смотреть» на странице тайтла);
 *   player.html?q=<название>                    — найти тайтл по названию (пункт «ANIME FAN.TV» в окне «Где посмотреть»);
 *   player.html?series=<id>&ep=<n>&voice=<ru|en…>&server=<s1|s2> — сериал из data/player-episodes.json.
 *
 * Источник серии в озвучке: "ID ролика YouTube" (серверы Server 1/2)
 *   | { type: 'video', src }  — прямая ссылка на файл или поток: .mp4 / .webm / .m3u8 (HLS — через hls.js);
 *   | { type: 'hls', src }    — HLS-поток, если у ссылки нет расширения .m3u8;
 *   | { type: 'iframe', src } — встраиваемый плеер любого видеохостинга (https);
 *   | { type: 'youtube', id } | [ серверы… ] — несколько серверов одной озвучки.
 * У файла/потока можно задать subtitles: [{ src: '….vtt', lang, label, default }].
 * Запоминается: для каждого тайтла серия, озвучка, сервер и позиция просмотра; общий выбор — «любимая озвучка» для новых тайтлов.
 */
(function () {
  'use strict';

  var BASE = new URL('../', document.currentScript.src).href;
  var NEXT_DELAY = 8;                         // секунд до автоперехода на следующую серию
  var DEFAULT_SERVERS = [
    { id: 's1', label: 'Server 1', hint: 'YouTube', type: 'youtube' },
    { id: 's2', label: 'Server 2', hint: 'YouTube без cookie', type: 'youtube-nocookie' }
  ];
  // HLS (.m3u8) в Chrome/Firefox играется через hls.js — грузится только когда нужен
  var HLS_JS = 'https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.20/hls.min.js';
  var HLS_SRI = 'sha384-V5ruNBgmYcC3SJRUQeNykAAAgde5gOFq/Hu0CZj7bygDP0yRIhkvX8+w0u/7mRvr';
  var isHls = function (s) { return s.type === 'hls' || /\.m3u8(\?|#|$)/i.test(s.src || ''); };
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('apStage'), msg = $('apMessage'), list = $('apEpisodes');
  var SKIP_OPENING = 85;   // «Пропустить опенинг» — секунд вперёд
  var state = { series: null, ep: 0, voice: null, server: 0, yt: null, video: null, hls: null, countdown: null, loadTimer: null, saveTimer: null };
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

  // ───────── каталог (лениво: нужен для поиска, постеров и описаний) ─────────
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
  // Сериал для любого тайтла каталога: серии на сайте → трейлер → пустой список с объяснением
  function seriesFromCatalog(a) {
    var cur = curatedFor(a.id);
    if (cur) return cur;
    var tid = db.trailers[a.id];
    return {
      id: 'cat-' + a.id,
      catalogId: a.id,
      title: a.title,
      titleOriginal: a.titleEnglish || a.titleOriginal || '',
      poster: a.poster,
      kind: tid ? 'trailer' : 'none',
      voices: [{ id: 'trailer', label: 'Трейлер', short: 'PV', source: { name: 'AniList → YouTube', url: a.url, note: 'Официальный трейлер, связанный с тайтлом на AniList.' } }],
      episodes: tid ? [{ n: 1, title: 'Официальный трейлер', youtube: tid, trailer: true }] : []
    };
  }

  // ───────── озвучки и источники ─────────
  // Озвучки сериала: [{ id, label, short, lang, source }] — объединяются с готовыми типами из voiceTypes
  function voicesOf(sr) {
    if (sr._voices) return sr._voices;
    var types = (db.config && db.config.voiceTypes) || {};
    var raw = Array.isArray(sr.voices) && sr.voices.length ? sr.voices : [{ id: 'main', label: 'Оригинал' }];
    sr._voices = raw.map(function (v) {
      if (typeof v === 'string') v = { id: v };
      var t = types[v.id] || {};
      return {
        id: v.id,
        label: v.label || t.label || v.id,
        short: v.short || t.short || '',
        lang: v.lang || t.lang || '',
        kind: v.kind || t.kind || (/sub/.test(v.id) ? 'sub' : 'dub'),
        source: v.source || t.source || sr.source || null
      };
    });
    return sr._voices;
  }
  // Источники серии по озвучкам: { voiceId: источник }. Старый формат (youtube / servers) — это первая озвучка.
  function tracksOf(ep) {
    if (!ep) return {};
    if (ep.voices && typeof ep.voices === 'object') return ep.voices;
    var first = voicesOf(state.series)[0].id, t = {};
    t[first] = Array.isArray(ep.servers) && ep.servers.length ? ep.servers : ep.youtube;
    return t;
  }
  function epVoices(ep) {
    var tr = tracksOf(ep);
    return voicesOf(state.series).filter(function (v) { return tr[v.id] != null; });
  }
  // Какую озвучку включить: желаемая → любимая (общая) → русская → первая доступная
  function pickVoice(ep, want) {
    var av = epVoices(ep);
    if (!av.length) return null;
    var fav = store('animefantv_voice');
    var by = function (id) { return av.filter(function (v) { return v.id === id; })[0]; };
    var ru = av.filter(function (v) { return v.lang === 'ru'; })[0];
    return (by(want) || by(fav) || ru || av[0]).id;
  }
  function episode() { return state.series && state.series.episodes[state.ep]; }
  function voice() { var ep = episode(); return ep ? epVoices(ep).filter(function (v) { return v.id === state.voice; })[0] || null : null; }
  function host(u) { try { var h = new URL(u, location.href); return h.origin === location.origin ? 'на сайте' : h.hostname.replace(/^www\./, ''); } catch (e) { return 'плеер'; } }
  // Серверы текущей серии в текущей озвучке
  function serversFor(src) {
    if (src == null) return [];
    if (Array.isArray(src)) return src;
    if (typeof src === 'string') src = { type: 'youtube', id: src };
    if (src.type === 'video' || src.type === 'hls') return [Object.assign({ id: 'file', label: src.label || (isHls(src) ? 'Поток' : 'Файл'), hint: src.hint || (isHls(src) ? 'HLS · ' : '') + host(src.src) }, src)];
    if (src.type === 'iframe') return [Object.assign({ id: 'embed', label: src.label || 'Плеер', hint: src.hint || host(src.src) }, src)];
    var id = src.id || src.videoId;
    return (state.series.servers || DEFAULT_SERVERS).map(function (s) { return Object.assign({}, s, { videoId: id }); });
  }
  function servers() { var ep = episode(); return ep && state.voice ? serversFor(tracksOf(ep)[state.voice]) : []; }
  function ytIdOf(src) {
    if (typeof src === 'string') return src;
    if (Array.isArray(src)) { for (var i = 0; i < src.length; i++) if (src[i].videoId || (src[i].type || '').indexOf('youtube') === 0) return src[i].videoId || src[i].id; return null; }
    return src && src.type === 'youtube' ? (src.id || src.videoId) : null;
  }
  function thumbOf(ep) {
    var tr = tracksOf(ep), ids = Object.keys(tr);
    for (var i = 0; i < ids.length; i++) { var y = ytIdOf(tr[ids[i]]); if (y) return y; }
    return null;
  }
  function watchUrl() {
    var s = servers()[state.server] || {};
    if (s.type === 'video' || s.type === 'hls' || s.type === 'iframe') return s.src;
    return 'https://www.youtube.com/watch?v=' + encodeURIComponent(s.videoId || s.id || '');
  }

  // ───────── сообщения поверх плеера ─────────
  function showMessage(title, text, actions, opts) {
    opts = opts || {};
    msg.replaceChildren();
    msg.className = 'ap-msg' + (opts.card ? ' is-card' : '');
    var body = msg;
    if (opts.card) {
      var card = el('div', 'ap-card');
      if (opts.poster) { var p = el('img', 'ap-card-poster'); p.src = opts.poster; p.alt = ''; card.appendChild(p); }
      body = el('div', 'ap-card-body');
      card.appendChild(body);
      msg.appendChild(card);
    }
    body.append(el('b', null, title), el('p', null, text));
    if (actions && actions.length) {
      var row = el('div', 'ap-msg-actions');
      actions.forEach(function (a) {
        var b = el(a.href ? 'a' : 'button', 'ap-btn' + (a.primary ? ' is-primary' : ''), a.label);
        if (a.href) { b.href = a.href; b.target = '_blank'; b.rel = 'noopener noreferrer'; } else { b.type = 'button'; b.addEventListener('click', a.onClick); }
        row.appendChild(b);
      });
      body.appendChild(row);
    }
    msg.hidden = false;
  }
  function hideMessage() { msg.hidden = true; msg.replaceChildren(); }
  var pickAction = { label: 'Выбрать другое аниме', onClick: function () { focusPicker(); } };

  function errorActions() {
    var acts = [];
    var n = servers().length;
    if (n > 1) acts.push({ label: 'Переключить на ' + servers()[(state.server + 1) % n].label, primary: true, onClick: function () { selectServer((state.server + 1) % n, true); } });
    var other = epVoices(episode()).filter(function (v) { return v.id !== state.voice; })[0];
    if (other) acts.push({ label: 'Озвучка: ' + other.label, primary: n < 2, onClick: function () { selectVoice(other.id); } });
    if (state.ep + 1 < state.series.episodes.length) acts.push({ label: 'Следующая серия', onClick: function () { selectEpisode(state.ep + 1, true); } });
    acts.push(pickAction);
    var s = servers()[state.server] || {};
    acts.push({ label: (s.type === 'video' || s.type === 'hls' ? 'Открыть ссылку' : s.type === 'iframe' ? 'Открыть на ' + host(s.src) : 'Открыть на YouTube') + ' ↗', href: watchUrl() });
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
    clearInterval(state.saveTimer);
    if (state.hls) { try { state.hls.destroy(); } catch (e) {} state.hls = null; }
    if (state.video) { state.video.pause(); state.video.removeAttribute('src'); state.video.load(); }
    state.video = null;
    stage.replaceChildren();
    stage.classList.remove('is-loading');
  }

  // Запустить текущую серию в текущей озвучке на текущем сервере (startAt — секунды, autoplay — сразу играть)
  function play(startAt, autoplay) {
    destroyPlayers();
    hideMessage();
    updateUi();
    if (!episode()) {
      showPoster();
      showMessage('Видео для «' + state.series.title + '» пока нет',
        'Серий и официального трейлера в открытом доступе нет. Тайтл можно посмотреть легально на площадках под плеером — или выберите другое аниме.',
        [Object.assign({}, pickAction, { primary: true })], { card: true, poster: posterOf(state.series) });
      return;
    }
    var s = servers()[state.server];
    if (!s) { showMessage('Нет источника', 'Для этой серии не задан ни один сервер.', errorActions()); return; }
    if (s.type === 'video' || s.type === 'hls') return playFile(s, startAt, autoplay);
    if (s.type === 'iframe') return playEmbed(s, startAt);
    var ytHost = s.type === 'youtube-nocookie' ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com';
    var holder = el('div', 'ap-frame');
    stage.appendChild(holder);
    stage.classList.add('is-loading');
    // если API или ролик не отвечают — не «висим», а предлагаем другой сервер или озвучку
    state.loadTimer = setTimeout(function () {
      stage.classList.remove('is-loading');
      showMessage('Видео не загрузилось', 'Источник не ответил за 15 секунд — возможно, его блокирует сеть или браузер.', errorActions());
    }, 15000);
    loadYouTubeApi().then(function (YT) {
      state.yt = new YT.Player(holder, {
        host: ytHost,
        videoId: s.videoId || s.id,
        width: '100%',
        height: '100%',
        // rel=0 — похожие ролики только с того же канала, iv_load_policy=3 — без аннотаций, modestbranding устарел, но не мешает;
        // плеер ничем не перекрыт: метка озвучки и номер серии — в шапке над экраном
        playerVars: { autoplay: autoplay ? 1 : 0, start: Math.floor(startAt || 0), rel: 0, iv_load_policy: 3, modestbranding: 1, playsinline: 1, fs: 1, enablejsapi: 1, origin: location.origin, widget_referrer: location.href },
        events: {
          onReady: function (e) {
            clearTimeout(state.loadTimer);
            stage.classList.remove('is-loading');
            if (autoplay) { try { e.target.playVideo(); } catch (err) {} }
          },
          onStateChange: function (e) {
            if (e.data === YT.PlayerState.PLAYING) { clearTimeout(state.loadTimer); stage.classList.remove('is-loading'); hideMessage(); remember(); startSaving(); }
            if (e.data === YT.PlayerState.ENDED) { saveTime(0); onEnded(); }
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

  function posterOf(sr) { return sr.poster || (db.byId[sr.catalogId] || {}).poster || ''; }
  function showPoster() {
    var src = posterOf(state.series);
    if (!src) return;
    var img = el('img', 'ap-poster-bg');
    img.alt = '';
    img.src = src;
    stage.appendChild(img);
  }

  // Прямая ссылка: файл .mp4/.webm или поток .m3u8 (Safari играет HLS сам, остальные браузеры — через hls.js)
  function playFile(s, startAt, autoplay) {
    var v = el('video', 'ap-video');
    v.controls = true;
    v.playsInline = true;
    v.preload = 'metadata';
    if (s.poster) v.poster = s.poster;
    (s.subtitles || []).forEach(function (t) {
      var tr = el('track');
      tr.kind = 'subtitles';
      tr.src = t.src;
      tr.srclang = t.lang || 'ru';
      tr.label = t.label || t.lang || 'Субтитры';
      if (t.default) tr.default = true;
      v.appendChild(tr);
    });
    if (s.subtitles && s.subtitles.length) v.crossOrigin = 'anonymous';
    var started = false;
    function begin() {
      if (started) return;
      started = true;
      if (startAt) { try { v.currentTime = startAt; } catch (e) {} }
      if (autoplay) v.play().catch(function () {});
    }
    v.addEventListener('loadedmetadata', begin);
    v.addEventListener('playing', function () { stage.classList.remove('is-loading'); remember(); startSaving(); });
    v.addEventListener('ended', function () { saveTime(0); onEnded(); });
    var fail = function () {
      stage.classList.remove('is-loading');
      showMessage(isHls(s) ? 'Поток не загрузился' : 'Файл не загрузился', 'Источник недоступен, закрыт для других сайтов или его формат не поддерживается браузером. Попробуйте другой сервер или озвучку.', errorActions());
    };
    v.addEventListener('error', function () { if (!state.hls) fail(); });
    stage.appendChild(v);
    state.video = v;
    if (!isHls(s) || v.canPlayType('application/vnd.apple.mpegurl')) { v.src = s.src; return; }
    stage.classList.add('is-loading');
    loadHlsJs().then(function (Hls) {
      if (state.video !== v) return;                     // за это время включили другую серию
      if (!Hls.isSupported()) { fail(); return; }
      var h = new Hls({ startPosition: startAt || -1 });
      state.hls = h;
      h.on(Hls.Events.MANIFEST_PARSED, function () { stage.classList.remove('is-loading'); startAt = 0; begin(); });
      h.on(Hls.Events.ERROR, function (ev, d) {
        if (!d || !d.fatal) return;
        try { h.destroy(); } catch (e) {}
        if (state.hls === h) state.hls = null;
        fail();
      });
      h.loadSource(s.src);
      h.attachMedia(v);
    }).catch(fail);
  }
  var hlsReady = null;
  function loadHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsReady) return hlsReady;
    hlsReady = new Promise(function (resolve, reject) {
      var sc = document.createElement('script');
      sc.src = HLS_JS;
      sc.integrity = HLS_SRI;
      sc.crossOrigin = 'anonymous';
      sc.referrerPolicy = 'no-referrer';
      sc.onload = function () { if (window.Hls) resolve(window.Hls); else reject(new Error('hls.js')); };
      sc.onerror = function () { hlsReady = null; reject(new Error('hls.js')); };
      document.head.appendChild(sc);
    });
    return hlsReady;
  }

  // Встраиваемый плеер любого видеохостинга: позицию и конец серии он сайту не сообщает,
  // поэтому показываем, куда перемотать, и сохраняем место просмотра
  function playEmbed(s, startAt) {
    if (!/^https:\/\//.test(s.src || '')) { showMessage('Плеер не открылся', 'Ссылка встраиваемого плеера должна начинаться с https:// — иначе браузер её заблокирует.', errorActions()); return; }
    var f = el('iframe', 'ap-embed');
    f.src = s.src;
    f.title = state.series.title + ' — ' + ((voice() || {}).label || 'плеер');
    f.allow = 'autoplay; encrypted-media; fullscreen; picture-in-picture';
    f.allowFullscreen = true;
    f.referrerPolicy = s.referrerPolicy || 'strict-origin-when-cross-origin';
    stage.appendChild(f);
    var t = Math.floor(startAt || 0);
    if (t > 5) {
      var note = el('div', 'ap-note', 'Этот плеер начинает сначала — перемотайте на ' + clock(t) + ' ');
      var x = el('button', null, '✕');
      x.type = 'button';
      x.setAttribute('aria-label', 'Скрыть подсказку');
      x.addEventListener('click', function () { note.remove(); });
      note.appendChild(x);
      stage.appendChild(note);
      setTimeout(function () { note.remove(); }, 15000);
      saveTime(t);
    }
    remember();
  }
  function clock(t) { t = Math.floor(t); var h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, sec = t % 60; return (h ? h + ':' + pad(m) : String(m)) + ':' + pad(sec); }

  // ───────── позиция просмотра: сохраняется каждые 5 с и при смене серии, восстанавливается при открытии ─────────
  function startSaving() {
    clearInterval(state.saveTimer);
    state.saveTimer = setInterval(function () { var t = currentTime(); if (t > 0) saveTime(t); }, 5000);
  }
  function saveTime(t) {
    if (!state.series || !episode() || episode().trailer) return;
    var key = 'animefantv_' + state.series.id, saved = {};
    try { saved = JSON.parse(store(key) || '{}') || {}; } catch (e) {}
    var d = 0;
    try { d = state.yt && state.yt.getDuration ? state.yt.getDuration() : (state.video ? state.video.duration : 0); } catch (e) {}
    saved.ep = state.ep;
    saved.n = episode().n;
    saved.voice = state.voice;
    saved.server = state.server;
    saved.t = d && t > d - 30 ? 0 : Math.floor(t);       // досмотрено — в следующий раз с начала
    writeSaved(state.series.id, saved);
  }

  // ───────── прогресс в профиле: Firestore users/{uid}.watch[тайтл] = { ep, n, voice, server, t, at } ─────────
  // localStorage — основное хранилище (работает и без входа); у вошедшего игрока записи раз в 20 с уходят в профиль,
  // а при открытии плеера более свежие записи из профиля подтягиваются в localStorage (другое устройство/браузер).
  var cloud = { uid: null, db: null, timer: null, dirty: {} };
  function readSaved(id) { try { return JSON.parse(store('animefantv_' + id) || '{}') || {}; } catch (e) { return {}; } }
  function writeSaved(id, rec) {
    rec.at = Date.now();
    store('animefantv_' + id, JSON.stringify(rec));
    if (!cloud.uid) return;
    cloud.dirty[id] = rec;
    if (!cloud.timer) cloud.timer = setTimeout(flushCloud, 20000);
  }
  function flushCloud() {
    clearTimeout(cloud.timer);
    cloud.timer = null;
    var ids = Object.keys(cloud.dirty);
    if (!cloud.uid || !ids.length) return;
    var patch = { watch: {} };
    ids.forEach(function (id) { patch.watch[id] = cloud.dirty[id]; });
    cloud.dirty = {};
    cloud.db.collection('users').doc(cloud.uid).set(patch, { merge: true }).catch(function () {});
  }
  function cloudInit() {
    if (!window.AnimeChat || !window.AnimeChat.services) return Promise.resolve();
    var p = window.AnimeChat.services().then(function (s) {
      return new Promise(function (resolve) {
        var off = s.auth.onAuthStateChanged(function (u) { try { off(); } catch (e) {} resolve({ s: s, u: u }); });
      });
    }).then(function (r) {
      if (!r.u) return;
      cloud.uid = r.u.uid;
      cloud.db = r.s.db;
      return r.s.db.collection('users').doc(r.u.uid).get().then(function (snap) {
        var w = (snap.exists && snap.data().watch) || {};
        Object.keys(w).forEach(function (id) {
          if (w[id] && (w[id].at || 0) > (readSaved(id).at || 0)) store('animefantv_' + id, JSON.stringify(w[id]));
        });
      });
    }).catch(function () {});
    // профиль не ответил за 3 с — играем по localStorage, синхронизация догонит позже
    return Promise.race([p, new Promise(function (r) { setTimeout(r, 3000); })]);
  }
  function persistNow() { var t = currentTime(); if (t > 0) saveTime(t); flushCloud(); }
  window.addEventListener('pagehide', persistNow);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') persistNow(); });

  // ───────── «Продолжаем с ММ:СС» и перемотка ─────────
  function showResume(t) {
    var box = $('apResume');
    box.hidden = !(t > 0);
    if (t > 0) $('apResumeText').textContent = '▶ Продолжаем с ' + clock(t) + ' — ' + (episode() ? 'серия ' + pad(episode().n) : '') + (voice() ? ', ' + (voice().short || voice().label) : '');
  }
  function seekTo(t) {
    try {
      if (state.yt && state.yt.seekTo) { state.yt.seekTo(t, true); return true; }
      if (state.video) { state.video.currentTime = t; return true; }
    } catch (e) {}
    return false;
  }
  // «Пропустить опенинг»: +85 с через YouTube IFrame API (seekTo(getCurrentTime() + 85, true)) или у файлового плеера
  function skipAhead(sec) {
    var cur = currentTime(), d = 0;
    try { d = state.yt && state.yt.getDuration ? state.yt.getDuration() : (state.video ? state.video.duration : 0); } catch (e) {}
    var t = cur + sec;
    if (d) t = Math.min(t, d - 1);
    if (seekTo(t)) saveTime(t);
  }

  // позиция для переключения: из плеера, а у встроенных плееров (они её не сообщают) — последняя сохранённая
  function lastTime() {
    var t = currentTime();
    if (t > 0) return t;
    try { var sv = JSON.parse(store('animefantv_' + state.series.id) || '{}') || {}; return sv.ep === state.ep ? sv.t || 0 : 0; } catch (e) { return 0; }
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

  // ───────── выбор тайтла, серии, озвучки и сервера ─────────
  function openSeries(series, opts) {
    opts = opts || {};
    state.series = series;
    var saved = {};
    try { saved = JSON.parse(store('animefantv_' + series.id) || '{}') || {}; } catch (e) {}
    // серия из памяти — по номеру (n), если список серий с тех пор пополнился
    if (saved.n != null) { var byN = series.episodes.findIndex(function (e) { return e.n === saved.n; }); if (byN >= 0) saved.ep = byN; }
    var idx = opts.ep ? series.episodes.findIndex(function (e) { return e.n === opts.ep; }) : -1;
    state.ep = idx >= 0 ? idx : (saved.ep >= 0 && saved.ep < series.episodes.length ? saved.ep : 0);
    state.voice = pickVoice(episode(), opts.voice || saved.voice);
    var sIdx = opts.server ? servers().findIndex(function (s) { return s.id === opts.server; }) : -1;
    var keep = opts.voice == null && saved.voice === state.voice;   // сервер из памяти — только для той же озвучки
    state.server = sIdx >= 0 ? sIdx : (keep && saved.server >= 0 && saved.server < servers().length ? saved.server : 0);
    buildList();
    renderPicker($('apPickInput').value);
    // продолжить с того места, где остановились (и после перезагрузки, когда серия уже в адресе)
    var resume = saved.ep === state.ep && saved.t > 10 && !(episode() || {}).trailer ? saved.t : 0;
    play(resume, !!opts.autoplay);
    showResume(resume);
    if (!opts.keepUrl) remember(true);
    var active = list.children[state.ep];
    if (active && active.scrollIntoView && state.ep > 2) active.scrollIntoView({ block: 'nearest' });
    if (series.catalogId && !db.byId[series.catalogId]) loadCatalog().then(function () { if (state.series === series) { fillMeta(); if (!episode()) play(0, false); } });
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
    var cur = currentTime();
    if (cur > 0) saveTime(cur);
    state.ep = i;
    showResume(0);
    var was = state.voice;
    state.voice = pickVoice(episode(), was);
    if (state.voice !== was || state.server >= servers().length) state.server = 0;
    play(0, autoplay);
    var item = list.children[i];
    if (item && item.scrollIntoView) item.scrollIntoView({ block: 'nearest' });
  }
  function selectServer(i, keepTime) {
    if (i === state.server && !keepTime) return;
    var t = keepTime ? lastTime() : 0;
    state.server = i;
    play(t, true);
  }
  // Сменить озвучку той же серии: продолжаем с того же места, выбор запоминаем как «любимый»
  function selectVoice(id) {
    if (id === state.voice || !epVoices(episode()).some(function (v) { return v.id === id; })) return;
    var t = lastTime();
    state.voice = id;
    state.server = 0;
    store('animefantv_voice', id);
    play(t, true);
  }

  function remember(urlOnly) {
    if (!state.series) return;
    if (!urlOnly && episode()) {
      var prev = {};
      try { prev = JSON.parse(store('animefantv_' + state.series.id) || '{}') || {}; } catch (e) {}
      writeSaved(state.series.id, { ep: state.ep, n: episode().n, voice: state.voice, server: state.server, t: prev.ep === state.ep ? prev.t || 0 : 0 });
    }
    var u = new URL(location.href);
    ['series', 'anime', 'q', 'ep', 'voice', 'server'].forEach(function (k) { u.searchParams.delete(k); });
    if (String(state.series.id).indexOf('cat-') === 0) u.searchParams.set('anime', state.series.catalogId);
    else {
      u.searchParams.set('series', state.series.id);
      if (episode()) u.searchParams.set('ep', String(episode().n));
      if (state.voice) u.searchParams.set('voice', state.voice);
      u.searchParams.set('server', (servers()[state.server] || {}).id || String(state.server + 1));
    }
    history.replaceState(null, '', u.pathname + u.search);
  }

  // ───────── интерфейс ─────────
  function pad(n) { return String(n).padStart(2, '0'); }
  function chipButton(cls, label, hint, pressed, onClick) {
    var b = el('button', cls, label);
    b.type = 'button';
    if (hint) { b.appendChild(el('small', null, hint)); b.title = label + ' — ' + hint; }
    b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', onClick);
    return b;
  }
  function updateUi() {
    var ep = episode(), sr = state.series, v = voice();
    $('apEpTitle').textContent = !ep ? 'Видео пока нет' : (ep.trailer ? 'Официальный трейлер' : 'Серия ' + pad(ep.n) + (ep.title && ep.title !== 'Серия ' + ep.n ? ': ' + ep.title : ''));
    $('apSeries').textContent = sr.title;
    $('apOriginal').textContent = sr.titleOriginal || '';
    $('apPrev').disabled = !ep || state.ep === 0;
    $('apNext').disabled = !ep || state.ep + 1 >= sr.episodes.length;
    var s = servers()[state.server] || {};
    // перемотка доступна там, где плеер её поддерживает: YouTube IFrame API и файлы; у чужих встроенных плееров — нет
    $('apSkip').disabled = !ep || s.type === 'iframe';
    $('apYoutube').hidden = !ep;
    if (ep) { $('apYoutube').href = watchUrl(); $('apYoutube').textContent = (s.type === 'video' || s.type === 'hls' ? 'Ссылка' : s.type === 'iframe' ? host(s.src) : 'YouTube') + ' ↗'; }

    // озвучка
    var vb = $('apVoices'), vrow = $('apVoiceRow');
    vb.replaceChildren();
    var av = ep && !ep.trailer ? epVoices(ep) : [];
    vrow.hidden = !av.length;
    av.forEach(function (x) {
      var b = chipButton('ap-voice' + (x.lang === 'ru' ? ' is-ru' : ''), x.label, x.source ? x.source.name : '', x.id === state.voice, function () { selectVoice(x.id); });
      var tg = x.short && x.short !== x.label ? x.short : (x.lang || '').toUpperCase();   // у студий метка — язык, у дорожек — RU SUB / EN…
      if (tg) b.insertBefore(el('i', 'ap-voice-tag', tg), b.firstChild);
      vb.appendChild(b);
    });
    // сервер
    var sv = $('apServers');
    sv.replaceChildren();
    var list_ = servers();
    $('apServerRow').hidden = !ep || list_.length < 1;
    list_.forEach(function (x, i) { sv.appendChild(chipButton('ap-server', x.label, x.hint, i === state.server, function () { selectServer(i, true); })); });

    // метка в углу экрана
    var tag = $('apTag');
    tag.hidden = !ep;
    tag.className = 'ap-tag' + (ep && ep.trailer ? ' is-trailer' : v && v.lang === 'ru' ? ' is-ru' : '');
    tag.textContent = !ep ? '' : ep.trailer ? 'ТРЕЙЛЕР' : v ? (v.short || v.label) : '';
    if (!tag.textContent) tag.hidden = true;
    $('apNow').textContent = !ep ? '' : (ep.trailer ? 'Трейлер' : 'Серия ' + pad(ep.n)) + (ep.title && !ep.trailer && !/^(серия|episode|ep\.?)\s*\d+$/i.test(ep.title.trim()) ? ' · ' + ep.title : '');

    Array.prototype.forEach.call(list.children, function (li, i) {
      li.classList.toggle('is-active', i === state.ep);
      var b = li.querySelector('button');
      if (b) b.setAttribute('aria-current', i === state.ep ? 'true' : 'false');
    });
    renderStatus();
    renderSource();
  }

  // Статус тайтла: серии на сайте / только трейлер / видео нет + легальные площадки и страница тайтла
  function renderStatus() {
    var sr = state.series, box = $('apStatus');
    box.replaceChildren();
    var full = sr.episodes.some(function (e) { return !e.trailer; });
    box.className = 'ap-status ' + (full ? 'is-full' : sr.episodes.length ? 'is-trailer' : 'is-none');
    var head = full ? '▶ Серий на сайте: ' + sr.episodes.length : sr.episodes.length ? '🎞 Только официальный трейлер' : '⛔ Видео в открытом доступе нет';
    box.appendChild(el('b', null, head));
    if (full) {
      var vv = voicesOf(sr).map(function (x) { return x.label; }).join(' · ');
      box.appendChild(el('span', null, 'Озвучки: ' + vv + '. Продолжение — легально на площадках:'));
    } else box.appendChild(el('span', null, 'Серии этого тайтла правообладатели бесплатно не выкладывали — смотрите их легально:'));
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
  function renderSource() {
    var v = voice(), src = (v && v.source) || state.series.source, box = $('apSource');
    box.replaceChildren();
    if (!src || !episode()) return;
    var a = el('a', null, src.name + ' ↗');
    a.href = src.playlist || src.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    box.append('Источник' + (v && v.id !== 'trailer' && v.id !== 'main' ? ' («' + v.label + '»)' : '') + ': ', a, '. ' + (src.note || ''));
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
  function fillMeta() {
    var sr = state.series, a = db.byId[sr.catalogId] || {};
    $('apDesc').textContent = sr.description || a.synopsis || a.synopsisEn || '';
  }

  function buildList() {
    var sr = state.series;
    list.replaceChildren();
    sr.episodes.forEach(function (ep, i) {
      var li = el('li', 'ap-ep');
      var b = el('button', 'ap-ep-btn');
      b.type = 'button';
      var thumb = el('span', 'ap-thumb');
      var yt = thumbOf(ep);
      if (yt) {
        var img = new Image();
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.src = 'https://i.ytimg.com/vi/' + encodeURIComponent(yt) + '/mqdefault.jpg';
        thumb.appendChild(img);
      }
      thumb.appendChild(el('span', 'ap-thumb-n', ep.trailer ? 'PV' : pad(ep.n)));
      var txt = el('span', 'ap-ep-text');
      txt.append(el('b', null, ep.trailer ? 'Трейлер' : 'Серия ' + pad(ep.n)), el('small', null, ep.title || sr.titleOriginal || sr.title));
      if (!ep.trailer) {
        var tags = el('span', 'ap-ep-voices');
        epVoices(ep).forEach(function (v) { tags.appendChild(el('i', v.lang === 'ru' ? 'is-ru' : '', v.short || v.label)); });
        txt.appendChild(tags);
      }
      b.append(thumb, txt);
      b.addEventListener('click', function () { selectEpisode(i, true); });
      li.appendChild(b);
      list.appendChild(li);
    });
    if (!sr.episodes.length) list.appendChild(el('li', 'ap-empty', 'Видео для этого тайтла пока нет.'));
    var full = sr.episodes.some(function (e) { return !e.trailer; });
    $('apCount').textContent = full ? sr.episodes.length + ' ' + plural(sr.episodes.length, 'серия', 'серии', 'серий') : (sr.episodes.length ? 'трейлер' : '—');
    $('apJump').hidden = sr.episodes.length < 20;          // в длинных сериалах — переход к серии по номеру
    $('apJump').value = '';
    fillMeta();
  }
  function plural(n, one, few, many) { var m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many; }

  // ───────── выбор аниме: поиск по всему каталогу, группы по наличию видео ─────────
  function ruKind(s) {
    var vs = voicesOf(s);
    if (vs.some(function (v) { return v.lang === 'ru' && v.kind !== 'sub'; })) return 'dub';
    if (vs.some(function (v) { return v.lang === 'ru'; })) return 'sub';
    return '';
  }
  function badges(id) {
    var cur = curatedFor(id);
    if (cur) {
      var n = cur.episodes.length, out = [{ cls: 'is-full', text: n + ' ' + plural(n, 'серия', 'серии', 'серий') }];
      var rk = ruKind(cur);
      if (rk) out.push({ cls: 'is-ru', text: rk === 'dub' ? 'RU озвучка' : 'RU субтитры' });
      var others = voicesOf(cur).filter(function (v) { return v.lang !== 'ru' || /[a-zа-я]{4,}/i.test(v.short); }).map(function (v) { return v.short; }).filter(Boolean);
      if (others.length) out.push({ cls: 'is-voice', text: others.join(' · ') });
      return out;
    }
    return [db.trailers[id] ? { cls: 'is-trailer', text: 'трейлер' } : { cls: 'is-none', text: 'нет видео' }];
  }
  function pickItem(id, title, sub, poster) {
    var li = el('li', 'ap-pick-item' + (state.series && state.series.catalogId === id ? ' is-active' : ''));
    var b = el('button', 'ap-pick-btn');
    b.type = 'button';
    var img = el('span', 'ap-pick-poster');
    if (poster) { var i = new Image(); i.alt = ''; i.loading = 'lazy'; i.decoding = 'async'; i.src = poster; img.appendChild(i); }
    var t = el('span', 'ap-pick-text');
    var bd = el('span', 'ap-badges');
    badges(id).forEach(function (x) { bd.appendChild(el('em', 'ap-badge ' + x.cls, x.text)); });
    t.append(el('b', null, title), el('small', null, sub || ''), bd);
    b.append(img, t);
    b.addEventListener('click', function () { openCatalogTitle(id, true); if (window.matchMedia('(max-width: 1000px)').matches) $('apStage').scrollIntoView({ block: 'start' }); });
    li.appendChild(b);
    return li;
  }
  function groupHead(box, text, count) {
    var h = el('li', 'ap-pick-group', text);
    if (count != null) h.appendChild(el('span', null, String(count)));
    box.appendChild(h);
  }
  function curatedItem(s) {
    var a = db.byId[s.catalogId] || {};
    return pickItem(s.catalogId, s.title, [s.titleOriginal, a.year].filter(Boolean).join(' · '), a.poster);
  }
  function renderPicker(query) {
    var box = $('apPickList');
    if (!box) return;
    var q = norm(query);
    if (!q) {
      // без запроса — тайтлы с сериями: сначала русская озвучка, потом русские субтитры, потом остальные
      box.replaceChildren();
      var all = (db.config.series || []).filter(function (s) { return s.catalogId; });
      var groups = [['dub', 'Русская озвучка'], ['sub', 'Русские субтитры'], ['', 'Другие языки']];
      groups.forEach(function (g) {
        var items = all.filter(function (s) { return ruKind(s) === g[0]; }).sort(function (x, y) { return y.episodes.length - x.episodes.length; });
        if (!items.length) return;
        groupHead(box, g[1], items.length);
        items.forEach(function (s) { box.appendChild(curatedItem(s)); });
      });
      $('apPickHint').textContent = 'Тайтлы с сериями на сайте (' + all.length + '). Начните вводить название — поиск по всему каталогу (' + (db.catalog ? db.catalog.length : '1000+') + ' тайтлов).';
      return;
    }
    loadCatalog().then(function (cat) {
      if (norm($('apPickInput').value) !== q) return;    // пользователь уже ввёл другое
      var words = q.split(' ');
      var found = cat.filter(function (c) { return words.every(function (w) { return c.key.indexOf(w) !== -1; }); })
        .sort(function (x, y) { return (y.a.popularity || 0) - (x.a.popularity || 0); });
      var full = found.filter(function (c) { return curatedFor(c.a.id); });
      var trl = found.filter(function (c) { return !curatedFor(c.a.id) && db.trailers[c.a.id]; });
      var none = found.filter(function (c) { return !curatedFor(c.a.id) && !db.trailers[c.a.id]; });
      var item = function (c) { return pickItem(c.a.id, c.a.title, [c.a.titleEnglish || c.a.titleOriginal, c.a.year].filter(Boolean).join(' · '), c.a.poster); };
      box.replaceChildren();
      if (full.length) { groupHead(box, 'Серии на сайте', full.length); full.forEach(function (c) { box.appendChild(item(c)); }); }
      if (trl.length) { groupHead(box, 'Официальные трейлеры', trl.length); trl.slice(0, 30).forEach(function (c) { box.appendChild(item(c)); }); }
      if (none.length) {
        groupHead(box, 'Без видео — только легальные площадки', none.length);
        var more = el('li', 'ap-pick-more');
        var mb = el('button', 'ap-btn', 'Показать (' + Math.min(none.length, 20) + ')');
        mb.type = 'button';
        mb.addEventListener('click', function () { more.replaceWith.apply(more, none.slice(0, 20).map(item)); });
        more.appendChild(mb);
        // если других результатов нет — сразу показываем
        if (!full.length && !trl.length) none.slice(0, 20).forEach(function (c) { box.appendChild(item(c)); });
        else box.appendChild(more);
      }
      $('apPickHint').textContent = found.length ? 'Найдено: ' + found.length + ' · с сериями: ' + full.length + ' · с трейлером: ' + trl.length : 'Ничего не найдено — попробуйте другое написание.';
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
    var p = { series: q.get('series'), anime: q.get('anime'), q: q.get('q'), ep: parseInt(q.get('ep'), 10) || 0, voice: q.get('voice'), server: q.get('server') };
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
    openSeries(s, { ep: p.ep, voice: p.voice, server: p.server, keepUrl: !p.series });
  }

  // Публичный интерфейс (для расширений и проверки)
  window.AnimeFanTV = {
    state: function () {
      if (!state.series) return null;
      var s = servers()[state.server] || {};
      return { series: state.series.id, catalogId: state.series.catalogId || null, ep: episode() ? episode().n : null, trailer: !!(episode() || {}).trailer, voice: state.voice, voices: episode() ? epVoices(episode()).map(function (v) { return v.id; }) : [], server: s.id || null, type: s.type || null, time: currentTime() };
    },
    seek: function (t) { try { if (state.yt && state.yt.seekTo) state.yt.seekTo(t, true); else if (state.video) state.video.currentTime = t; } catch (e) {} },
    duration: function () { try { return state.yt && state.yt.getDuration ? state.yt.getDuration() : (state.video ? state.video.duration : 0); } catch (e) { return 0; } },
    episode: function (n) { var i = state.series.episodes.findIndex(function (e) { return e.n === n; }); if (i >= 0) selectEpisode(i, true); },
    voice: function (id) { selectVoice(id); },
    open: function (catalogId) { return openCatalogTitle(catalogId, true); }
  };

  $('apPrev').addEventListener('click', function () { selectEpisode(state.ep - 1, true); });
  $('apNext').addEventListener('click', function () { selectEpisode(state.ep + 1, true); });
  $('apSkip').addEventListener('click', function () { skipAhead(SKIP_OPENING); });
  $('apRestart').addEventListener('click', function () { showResume(0); if (!seekTo(0)) play(0, true); saveTime(0); });
  $('apAutoNext').checked = store('animefantv_autonext') !== '0';
  $('apAutoNext').addEventListener('change', function () { store('animefantv_autonext', this.checked ? '1' : '0'); });
  var t;
  $('apPickInput').addEventListener('input', function () { clearTimeout(t); var v = this.value; t = setTimeout(function () { renderPicker(v); }, 180); });
  $('apPickBtn').addEventListener('click', focusPicker);
  $('apJump').addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var n = parseInt(this.value, 10), eps = state.series ? state.series.episodes : [];
    var i = eps.findIndex(function (x) { return x.n === n; });
    if (i < 0) i = eps.findIndex(function (x) { return x.n > n; });   // такой серии нет — ближайшая следующая
    if (i >= 0) selectEpisode(i, true);
  });

  function boot() {
    cloudInit().then(function () { return Promise.all([
      getJson('data/player-episodes.json'),
      getJson('data/anime-trailers.json').catch(function () { return null; })
    ]); }).then(function (r) { start(r[0], r[1]); })
      .catch(function () { showMessage('Список видео не загрузился', 'Обновите страницу — файл data/player-episodes.json недоступен.'); });
  }

  // Раздел пока закрыт для публики: плеер запускается только у владельца (js/owner-access.js),
  // остальным — заглушка «готовится к запуску». Пока идёт проверка, плеер скрыт (body.owner-check).
  function locked() {
    var wrap = document.querySelector('.ap-wrap');
    var box = el('section', 'ap-locked');
    box.setAttribute('aria-labelledby', 'apLockedTitle');
    box.appendChild(el('p', 'ap-brand', 'ANIME '));
    box.firstChild.appendChild(el('span', null, 'FAN.TV'));
    var h = el('h1', null, 'Раздел плеера готовится к запуску');
    h.id = 'apLockedTitle';
    box.appendChild(h);
    box.appendChild(el('p', null, 'Мы наполняем каталог серий и скоро откроем плеер для всех. А пока — загляните в каталог, поиграйте в «Угадайку» или зайдите в чат.'));
    var row = el('div', 'ap-locked-actions');
    [['На главную', '../index.html', 'ap-btn is-primary'], ['Каталог', 'movies.html', 'ap-btn'], ['Аниме игры', 'games.html', 'ap-btn']].forEach(function (x) {
      var a = el('a', x[2], x[0]);
      a.href = x[1];
      row.appendChild(a);
    });
    box.appendChild(row);
    if (wrap) wrap.replaceWith(box); else document.body.appendChild(box);
    document.title = 'ANIME FAN.TV — скоро — Anime Fan Club';
  }
  function gate() {
    var check = window.AnimeOwner ? window.AnimeOwner.verify() : Promise.resolve(false);
    check.then(function (ok) {
      document.body.classList.remove('owner-check');
      if (ok) boot(); else locked();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', gate); else gate();
})();
