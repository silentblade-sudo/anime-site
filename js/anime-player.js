/* ANIME FAN.TV — плеер аниме-серий (pages/player.html).
 *
 * Серии и источники — data/player-episodes.json (см. поле about там же).
 * Типы серверов:
 *   youtube           — официальный ролик YouTube (IFrame API: свои кнопки play/pause, шкала, звук, полный экран);
 *   youtube-nocookie  — тот же ролик через youtube-nocookie.com (режим без cookie);
 *   video             — свой файл: { type: 'video', src: '…mp4|webm' } через <video controls>.
 * Ссылки: player.html?series=heavy-knight&ep=3&server=s2 — открыть конкретную серию и сервер.
 * Прогресс (последняя серия и сервер) запоминается в localStorage этого браузера.
 */
(function () {
  'use strict';

  var DATA_URL = new URL('../data/player-episodes.json', document.currentScript.src).href;
  var NEXT_DELAY = 8;                         // секунд до автоперехода на следующую серию
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('apStage'), msg = $('apMessage'), list = $('apEpisodes');
  var state = { series: null, ep: 0, server: 0, yt: null, video: null, countdown: null, loadTimer: null };

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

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

  // ───────── источники ─────────
  function episode() { return state.series.episodes[state.ep]; }
  function servers() {
    var ep = episode();
    if (Array.isArray(ep.servers) && ep.servers.length) return ep.servers;
    return (state.series.servers || []).map(function (s) { return Object.assign({}, s, { videoId: ep.youtube }); });
  }
  function watchUrl() {
    var s = servers()[state.server] || {};
    var id = s.videoId || s.id || episode().youtube;
    return s.type === 'video' ? s.src : 'https://www.youtube.com/watch?v=' + encodeURIComponent(id || '');
  }
  function errorActions() {
    var acts = [];
    var n = servers().length;
    if (n > 1) acts.push({ label: 'Переключить на ' + servers()[(state.server + 1) % n].label, primary: true, onClick: function () { selectServer((state.server + 1) % n, true); } });
    if (state.ep + 1 < state.series.episodes.length) acts.push({ label: 'Следующая серия', onClick: function () { selectEpisode(state.ep + 1, true); } });
    acts.push({ label: 'Открыть на YouTube ↗', href: watchUrl() });
    return acts;
  }
  var YT_ERRORS = {
    2: 'Неверный идентификатор ролика.',
    5: 'Браузер не может воспроизвести этот ролик.',
    100: 'Ролик удалён или скрыт правообладателем.',
    101: 'Правообладатель запретил показ на других сайтах или в вашем регионе.',
    150: 'Правообладатель запретил показ на других сайтах или в вашем регионе.',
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
  }

  // Запустить текущую серию на текущем сервере (startAt — секунды, autoplay — сразу играть)
  function play(startAt, autoplay) {
    destroyPlayers();
    hideMessage();
    var s = servers()[state.server];
    if (!s) { showMessage('Нет источника', 'Для этой серии не задан ни один сервер.', errorActions()); return; }
    updateUi();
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
            showMessage('Не удалось показать серию', YT_ERRORS[e.data] || ('Ошибка плеера YouTube (код ' + e.data + ').'), errorActions());
          }
        }
      });
    }).catch(function () {
      clearTimeout(state.loadTimer);
      stage.classList.remove('is-loading');
      showMessage('YouTube недоступен', 'Не удалось загрузить плеер YouTube — проверьте подключение или блокировщик.', errorActions());
    });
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

  // ───────── выбор серии и сервера ─────────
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

  function remember() {
    store('animefantv_' + state.series.id, JSON.stringify({ ep: state.ep, server: state.server }));
    var u = new URL(location.href);
    u.searchParams.set('series', state.series.id);
    u.searchParams.set('ep', String(episode().n));
    u.searchParams.set('server', (servers()[state.server] || {}).id || String(state.server + 1));
    history.replaceState(null, '', u.pathname + u.search);
  }

  // ───────── интерфейс ─────────
  function updateUi() {
    var ep = episode(), sr = state.series;
    $('apEpTitle').textContent = 'Серия ' + String(ep.n).padStart(2, '0') + (ep.title ? ': ' + ep.title : '');
    $('apSeries').textContent = sr.title;
    $('apOriginal').textContent = sr.titleOriginal || '';
    $('apPrev').disabled = state.ep === 0;
    $('apNext').disabled = state.ep + 1 >= sr.episodes.length;
    $('apYoutube').href = watchUrl();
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
      li.querySelector('button').setAttribute('aria-current', i === state.ep ? 'true' : 'false');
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
      thumb.appendChild(el('span', 'ap-thumb-n', String(ep.n).padStart(2, '0')));
      var txt = el('span', 'ap-ep-text');
      txt.append(el('b', null, 'Серия ' + String(ep.n).padStart(2, '0')), el('small', null, ep.title || sr.titleOriginal || sr.title));
      b.append(thumb, txt);
      b.addEventListener('click', function () { selectEpisode(i, true); });
      li.appendChild(b);
      list.appendChild(li);
    });
    $('apCount').textContent = sr.episodes.length + ' серий';
    $('apSource').replaceChildren();
    if (sr.source) {
      var a = el('a', null, sr.source.name + ' ↗');
      a.href = sr.source.playlist || sr.source.url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      $('apSource').append('Официальный источник: ', a, '. ' + (sr.source.note || ''));
    }
    $('apDesc').textContent = sr.description || '';
    if (sr.info) { $('apInfo').href = sr.info; $('apInfo').hidden = false; }
  }

  function start(data) {
    var all = (data && data.series) || [];
    if (!all.length) { showMessage('Серий пока нет', 'Добавьте сериал в data/player-episodes.json.'); return; }
    var q = new URLSearchParams(location.search);
    state.series = all.filter(function (s) { return s.id === q.get('series'); })[0] || all[0];
    var saved = {};
    try { saved = JSON.parse(store('animefantv_' + state.series.id) || '{}') || {}; } catch (e) {}
    var epN = parseInt(q.get('ep'), 10);
    var idx = state.series.episodes.findIndex(function (e) { return e.n === epN; });
    state.ep = idx >= 0 ? idx : (saved.ep >= 0 && saved.ep < state.series.episodes.length ? saved.ep : 0);
    var sid = q.get('server');
    var sIdx = servers().findIndex(function (s) { return s.id === sid; });
    state.server = sIdx >= 0 ? sIdx : (saved.server >= 0 && saved.server < servers().length ? saved.server : 0);
    buildList();
    play(0, false);                         // ролик готов к запуску — играет по нажатию ▶ в плеере
    var active = list.children[state.ep];
    if (active && active.scrollIntoView && state.ep > 2) active.scrollIntoView({ block: 'nearest' });
  }

  // Небольшой публичный интерфейс (для расширений и проверки): текущая серия/сервер/время, перемотка, выбор серии
  window.AnimeFanTV = {
    state: function () { return state.series ? { series: state.series.id, ep: episode().n, server: (servers()[state.server] || {}).id, time: currentTime() } : null; },
    seek: function (t) { try { if (state.yt && state.yt.seekTo) state.yt.seekTo(t, true); else if (state.video) state.video.currentTime = t; } catch (e) {} },
    duration: function () { try { return state.yt && state.yt.getDuration ? state.yt.getDuration() : (state.video ? state.video.duration : 0); } catch (e) { return 0; } },
    episode: function (n) { var i = state.series.episodes.findIndex(function (e) { return e.n === n; }); if (i >= 0) selectEpisode(i, true); }
  };

  $('apPrev').addEventListener('click', function () { selectEpisode(state.ep - 1, true); });
  $('apNext').addEventListener('click', function () { selectEpisode(state.ep + 1, true); });
  $('apAutoNext').checked = store('animefantv_autonext') !== '0';
  $('apAutoNext').addEventListener('change', function () { store('animefantv_autonext', this.checked ? '1' : '0'); });

  fetch(DATA_URL, { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
    .then(start)
    .catch(function () { showMessage('Список серий не загрузился', 'Обновите страницу — файл data/player-episodes.json недоступен.'); });
})();
