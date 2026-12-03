/* «Угадайка: опенинги и постеры» — pages/quiz.html.
 *
 * Режимы:
 *   openings — фрагмент опенинга/эндинга с официального YouTube-канала (data/openings-quiz.json).
 *              Плеер YouTube остаётся видимым (правила YouTube API запрещают прятать видео и играть только звук);
 *              фрагмент идёт с таймкода start на FRAGMENT секунд. Подсказки: «год и жанры», «размытый постер».
 *   posters  — постер из каталога (data/anime.json, все 1062 тайтла с обложками) постепенно проясняется;
 *              подсказка — описание без названия. Сложность: «популярные» (топ-300) или «весь каталог».
 * Очки: 100 за ответ + до 50 за скорость, ×0.75 за каждую подсказку, × комбо (+0.25 за каждый ответ серии подряд, до ×3).
 * Опыт (EXP) — в профиль Игрока (users/{uid}, set с merge через AnimePlayer.save): 3 за верный ответ,
 * +10 за партию без ошибок; не больше DAILY_XP в день — чтобы угадайка не ломала баланс рангов.
 * Статистика: users/{uid}.quiz = { games, answered, correct, bestScore: { openings, posters }, bestStreak, day, xpToday, xpTotal };
 * у гостя — только локально (localStorage animequiz_stats), без опыта.
 */
(function () {
  'use strict';

  var ROUNDS = 10;
  var FRAGMENT = 20;             // секунд звучит фрагмент
  var OPENING_TIME = 30;         // секунд на ответ в режиме опенингов (с начала фрагмента)
  var POSTER_TIME = 20;          // секунд на ответ по постеру — за это время размытие сходит до нуля
  var BLUR_MAX = 28;             // px
  var XP_PER_RIGHT = 3, XP_PERFECT = 10, XP_GAME_MAX = 40, DAILY_XP = 100;
  var EASY_TOP = 300;            // «популярные» — столько самых популярных тайтлов каталога
  var LOCAL_KEY = 'animequiz_stats';
  var HINT_TITLE = 'подсказка снижает очки за раунд на 25%';
  var TOUCH = window.matchMedia && matchMedia('(pointer: coarse)').matches;

  var app = document.getElementById('qzApp');
  if (!app) return;
  var ROOT = new URL('../', document.currentScript ? document.currentScript.src : location.href).href;

  var catalog = [], byId = {}, genreNames = {}, tracks = [];
  var user = null, profile = null;
  var game = null;

  // ───────── утилиты ─────────
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(text, cls, onClick) {
    var b = el('button', 'qz-btn' + (cls ? ' ' + cls : ''));
    b.type = 'button';
    if (typeof text === 'string') b.textContent = text; else b.appendChild(text);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function todayKey() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  var norm = function (t) { return String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); };
  // «Франшиза» — чтобы среди вариантов не было второго сезона того же аниме
  function franchise(a) {
    var w = norm(a.titleEnglish || a.titleOriginal || a.title).split(' ');
    return w[0].length >= 5 ? w[0] : w.slice(0, 2).join(' ');
  }
  function toast(text) {
    var t = el('div', 'qz-toast', text);
    t.setAttribute('role', 'status');
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }
  function getJson(path) {
    return fetch(ROOT + path).then(function (r) { if (!r.ok) throw new Error(path + ': ' + r.status); return r.json(); });
  }
  function contentUrl(a) { return 'content.html?anime=' + encodeURIComponent(a.id); }
  function playerUrl(a) { return 'player.html?anime=' + encodeURIComponent(a.id); }

  // ───────── статистика ─────────
  function emptyStats() { return { games: 0, answered: 0, correct: 0, bestScore: { openings: 0, posters: 0 }, bestStreak: 0, day: '', xpToday: 0, xpTotal: 0 }; }
  function normStats(s) {
    var e = emptyStats();
    s = s && typeof s === 'object' ? s : {};
    Object.keys(e).forEach(function (k) { if (typeof s[k] === typeof e[k]) e[k] = s[k]; });
    e.bestScore = { openings: (s.bestScore && +s.bestScore.openings) || 0, posters: (s.bestScore && +s.bestScore.posters) || 0 };
    if (e.day !== todayKey()) { e.day = todayKey(); e.xpToday = 0; }
    return e;
  }
  function localStats() { try { return normStats(JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null')); } catch (e) { return normStats(null); } }
  function stats() { return user && profile ? normStats(profile.quiz) : localStats(); }

  // ───────── вход ─────────
  function watchAuth() {
    if (!window.AnimeChat || !window.AnimeChat.services || !window.AnimePlayer) return;
    window.AnimeChat.services().then(function (s) {
      s.auth.onAuthStateChanged(function (u) {
        user = u || null;
        profile = null;
        if (!user) { if (!game) renderMenu(); return; }
        window.AnimePlayer.load(user.uid).then(function (p) { profile = p || {}; if (!game) renderMenu(); }).catch(function () { profile = null; if (!game) renderMenu(); });
      });
    }).catch(function () {});
  }

  // ───────── меню ─────────
  function statItem(value, label) { var li = el('li'); li.appendChild(el('b', null, String(value))); li.appendChild(el('span', null, label)); return li; }
  function renderMenu() {
    stopGame();
    var st = stats();
    app.replaceChildren();
    var h = el('h2', 'g-title', 'Выберите режим');
    app.appendChild(h);
    var ul = el('ul', 'qz-stats');
    ul.appendChild(statItem(st.bestScore.openings, 'рекорд · опенинги'));
    ul.appendChild(statItem(st.bestScore.posters, 'рекорд · постеры'));
    ul.appendChild(statItem(st.bestStreak, 'лучшая серия'));
    ul.appendChild(statItem(user ? st.xpToday + ' / ' + DAILY_XP : '—', 'опыт сегодня'));
    app.appendChild(ul);
    if (!user) {
      var g = el('p', 'qz-guest');
      g.append('Играть можно и без входа, но опыт в профиль Игрока начисляется только ');
      var a = el('a', null, 'вошедшим');
      a.href = 'login.html?returnUrl=' + encodeURIComponent(location.pathname);
      g.append(a, '. Рекорды гостя хранятся в этом браузере.');
      app.appendChild(g);
    } else if (st.xpToday >= DAILY_XP) {
      app.appendChild(el('p', 'qz-guest', 'Дневной лимит опыта за угадайку (' + DAILY_XP + ' EXP) набран — рекорды и серия по-прежнему считаются, опыт — завтра.'));
    }

    var modes = el('div', 'qz-modes');
    var m1 = el('article', 'qz-mode');
    var head1 = el('div', 'qz-deck');
    head1.appendChild(el('div', 'qz-vinyl'));
    var eq = el('div', 'qz-eq is-playing');
    for (var i = 0; i < 9; i++) eq.appendChild(el('i'));
    head1.appendChild(eq);
    m1.appendChild(head1);
    m1.appendChild(el('h3', null, '🎵 Угадай по опенингу'));
    m1.appendChild(el('p', null, tracks.length + ' опенингов и эндингов с официальных каналов. Звучит ' + FRAGMENT + '-секундный фрагмент — выберите аниме из четырёх. Подсказки: год и жанры, размытый постер.'));
    var r1 = el('div', 'qz-row');
    r1.appendChild(btn('Играть · ' + ROUNDS + ' раундов', 'is-main', function () { startGame('openings'); }));
    if (tracks.length < 4) r1.firstChild.disabled = true;
    m1.appendChild(r1);
    modes.appendChild(m1);

    var m2 = el('article', 'qz-mode');
    m2.appendChild(el('h3', null, '🖼️ Угадай по постеру'));
    var withPosters = catalog.length;
    m2.appendChild(el('p', null, 'Постер проясняется ' + POSTER_TIME + ' секунд: чем раньше ответ, тем больше очков. Серия верных ответов поднимает комбо до ×3. Подсказка — описание без названия.'));
    var r2 = el('div', 'qz-row');
    r2.appendChild(btn('Популярные (' + Math.min(EASY_TOP, withPosters) + ')', 'is-main', function () { startGame('posters', 'easy'); }));
    r2.appendChild(btn('Весь каталог (' + withPosters + ')', null, function () { startGame('posters', 'all'); }));
    m2.appendChild(r2);
    modes.appendChild(m2);
    app.appendChild(modes);
  }

  // ───────── варианты ответа ─────────
  function options(answer, pool) {
    var fr = franchise(answer);
    var near = pool.filter(function (a) {
      return a.id !== answer.id && franchise(a) !== fr && norm(a.title) !== norm(answer.title) &&
        a.genres.some(function (g) { return answer.genres.indexOf(g) !== -1; });
    });
    if (near.length < 12) near = pool.filter(function (a) { return a.id !== answer.id && franchise(a) !== fr; });
    var picked = [], seen = {};
    seen[fr] = 1;
    shuffle(near.slice()).forEach(function (a) {
      var f = franchise(a);
      if (picked.length < 3 && !seen[f]) { seen[f] = 1; picked.push(a); }
    });
    return shuffle(picked.concat([answer]));
  }

  // ───────── партия ─────────
  function startGame(mode, level) {
    stopGame();
    var rounds;
    if (mode === 'openings') {
      rounds = shuffle(tracks.filter(function (t) { return byId[t.catalogId]; }).slice()).slice(0, ROUNDS).map(function (t) { return { track: t, answer: byId[t.catalogId] }; });
    } else {
      var pool = level === 'easy' ? catalog.slice().sort(function (a, b) { return b.popularity - a.popularity; }).slice(0, EASY_TOP) : catalog;
      var used = {};
      rounds = shuffle(pool.slice()).filter(function (a) { var f = franchise(a); if (used[f]) return false; used[f] = 1; return true; }).slice(0, ROUNDS).map(function (a) { return { answer: a }; });
    }
    var optPool = mode === 'posters' && level === 'easy' ? catalog.slice().sort(function (a, b) { return b.popularity - a.popularity; }).slice(0, EASY_TOP * 2) : catalog;
    rounds.forEach(function (r) { r.options = options(r.answer, optPool); });
    game = { mode: mode, level: level, rounds: rounds, i: -1, score: 0, streak: 0, bestStreak: 0, correct: 0, yt: null, timer: null, tick: null };
    nextRound();
    // на телефоне шапка и описание занимают весь экран — показываем саму игру
    var top = app.getBoundingClientRect().top;
    if (top < 0 || top > innerHeight * 0.35) app.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function stopGame() {
    if (!game) return;
    clearInterval(game.tick);
    clearTimeout(game.timer);
    if (game.yt) { try { game.yt.destroy(); } catch (e) {} }
    game = null;
  }

  function nextRound() {
    clearInterval(game.tick);
    game.i++;
    if (game.i >= game.rounds.length) return finish();
    var r = game.rounds[game.i];
    r.hints = 0;
    r.started = false;
    r.left = game.mode === 'openings' ? OPENING_TIME : POSTER_TIME;
    renderRound(r);
    if (game.mode === 'posters') startClock(r);
  }

  function renderRound(r) {
    app.replaceChildren();
    var bar = el('div', 'qz-bar');
    bar.append('Раунд ', el('b', null, (game.i + 1) + ' / ' + game.rounds.length), ' · Очки ', el('b', null, String(game.score)));
    var combo = el('span', 'qz-combo', comboText());
    bar.appendChild(combo);
    bar.appendChild(btn('Выйти', 'qz-quit', function () { if (confirm('Закончить партию? Опыт за неё не начислится.')) renderMenu(); }));
    app.appendChild(bar);
    var timer = el('div', 'qz-timer');
    var fill = el('i');
    timer.appendChild(fill);
    app.appendChild(timer);
    r.fill = fill;

    // сцена: клип/постер и вопрос с подсказками сверху, варианты 2×2 и итог раунда — под ними
    var stage = el('div', 'qz-stage is-' + game.mode);
    var media = el('div', 'qz-media');
    var side = el('div', 'qz-side');
    stage.append(media, side);
    app.appendChild(stage);
    r.media = media;
    r.side = side;

    if (game.mode === 'openings') {
      var player = el('div', 'qz-player');
      // обложка до ответа: прячет кадры, название ролика и канала; по центру — таймер
      var cover = el('div', 'qz-cover');
      cover.style.backgroundImage = 'url("' + ROOT + 'img/quiz-opening-cover.jpg")';
      var ring = el('div', 'qz-ring');
      r.coverNum = el('b', null, String(OPENING_TIME));
      ring.append(r.coverNum, el('small', null, 'сек'));
      cover.title = TOUCH ? 'Коснитесь, чтобы слушать' : 'Нажмите, чтобы слушать';
      cover.appendChild(ring);
      // на сенсорных экранах касание проходит к кнопке ▶ самого плеера под обложкой (звук без неё браузер не включит)
      if (!TOUCH) cover.addEventListener('click', function () { playFragment(r); });
      player.appendChild(cover);
      media.appendChild(player);
      r.playerBox = player; r.cover = cover; r.ring = ring;
      var deck = el('div', 'qz-deck');
      var vinyl = el('div', 'qz-vinyl');
      var eq = el('div', 'qz-eq');
      for (var i = 0; i < 9; i++) eq.appendChild(el('i'));
      var row = el('div', 'qz-row');
      var play = btn('▶ Фрагмент ' + FRAGMENT + ' с', 'is-main', function () { playFragment(r); });
      row.appendChild(play);
      deck.append(vinyl, row, eq);
      r.vinyl = vinyl; r.eq = eq; r.play = play;
      side.appendChild(el('p', 'qz-question', 'Из какого аниме этот ' + (r.track.kind === 'ED' ? 'эндинг' : 'опенинг') + '?'));
      side.appendChild(deck);
      // открытые подсказки — отдельным блоком под вариантами (см. ниже), чтобы карточки A–D не сдвигались
      r.clue = el('div', 'qz-clues');
      var hints = el('div', 'qz-hints');
      r.hintYear = btn('📅 Год и жанры', null, function () { useHint(r, 'year'); });
      r.hintPoster = btn('🖼️ Размытый', null, function () { useHint(r, 'poster'); });
      r.hintYear.title = r.hintPoster.title = HINT_TITLE;
      hints.append(r.hintYear, r.hintPoster);
      side.appendChild(hints);
      loadClip(r, false);
    } else {
      var box = el('div', 'qz-poster');
      var img = el('img');
      img.alt = 'Постер загаданного аниме';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      img.style.filter = 'blur(' + BLUR_MAX + 'px)';
      img.src = r.answer.poster;
      img.addEventListener('error', function () { if (!r.done) { toast('Постер не загрузился — раунд заменён'); swapRound(r); } });
      box.appendChild(img);
      media.appendChild(box);
      // таймер по центру постера — то же кольцо, что на обложке опенингов
      var pring = el('div', 'qz-ring');
      r.coverNum = el('b', null, String(POSTER_TIME));
      pring.append(r.coverNum, el('small', null, 'сек'));
      box.appendChild(pring);
      r.img = img; r.box = box; r.ring = pring;
      side.appendChild(el('p', 'qz-question', 'Что это за аниме?'));
      // описание-подсказка — под вариантами ответа (см. ниже), чтобы до ответов не нужно было прокручивать
      r.clue = el('div', 'qz-clues');
      var h2 = el('div', 'qz-hints');
      r.hintText = btn('📖 Описание', null, function () { useHint(r, 'text'); });
      r.hintText.title = 'Описание без названия: ' + HINT_TITLE;
      h2.appendChild(r.hintText);
      side.appendChild(h2);
    }

    var opts = el('div', 'qz-options');
    r.buttons = r.options.map(function (a) {
      var b = el('button', 'qz-opt');
      b.type = 'button';
      b.appendChild(el('span', 'qz-key', 'ABCD'.charAt(r.options.indexOf(a))));
      var txt = el('span', 'qz-opt-text');
      b.appendChild(txt);
      txt.appendChild(document.createTextNode(a.title));
      var sub = a.titleEnglish && norm(a.titleEnglish) !== norm(a.title) ? a.titleEnglish : (a.titleOriginal && norm(a.titleOriginal) !== norm(a.title) ? a.titleOriginal : '');
      if (sub) txt.appendChild(el('small', null, sub));
      b.addEventListener('click', function () { answer(r, a, b); });
      opts.appendChild(b);
      return b;
    });
    stage.appendChild(opts);
    stage.appendChild(r.clue);
    r.after = el('div', 'qz-after');
    stage.appendChild(r.after);
  }

  // раунд с недоступным клипом/постером — заменяем другим тайтлом того же режима
  function swapRound(r) {
    var have = {};
    game.rounds.forEach(function (x) { have[x.answer.id] = 1; });
    var spare;
    if (game.mode === 'openings') {
      var t = shuffle(tracks.slice()).filter(function (t) { return byId[t.catalogId] && !have[t.catalogId] && !t.broken; })[0];
      if (t) spare = { track: t, answer: byId[t.catalogId] };
    } else {
      var a = shuffle(catalog.slice()).filter(function (a) { return !have[a.id]; })[0];
      if (a) spare = { answer: a };
    }
    if (!spare) { r.done = true; nextRoundSoon(0); return; }
    spare.options = options(spare.answer, catalog);
    game.rounds[game.i] = spare;
    game.i--;
    nextRound();
  }
  function nextRoundSoon(ms) { setTimeout(function () { if (game) nextRound(); }, ms); }

  // ───────── опенинги: YouTube ─────────
  var ytReady = null;
  function loadYT() {
    if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
    if (ytReady) return ytReady;
    ytReady = new Promise(function (resolve, reject) {
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function () { if (prev) try { prev(); } catch (e) {} resolve(window.YT); };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = function () { ytReady = null; reject(new Error('YouTube')); };
      document.head.appendChild(s);
    });
    return ytReady;
  }
  // full=false — фрагмент под обложкой (без управления и клавиатуры), full=true — после ответа полноценный плеер
  function loadClip(r, full) {
    loadYT().then(function (YT) {
      if (!game || game.rounds[game.i] !== r) return;
      if (game.yt) { try { game.yt.destroy(); } catch (e) {} game.yt = null; }
      var old = r.playerBox.querySelector('iframe, #qzYt');
      if (old) old.remove();
      var slot = el('div');
      slot.id = 'qzYt';
      r.playerBox.insertBefore(slot, r.playerBox.firstChild);
      r.ready = false;
      // rel=0 — похожие ролики только с того же канала, iv_load_policy=3 — без аннотаций, cc_load_policy=0 — без субтитров,
      // modestbranding устарел, но не мешает; youtube-nocookie — без cookie до запуска
      var vars = { start: r.track.start, autoplay: 1, rel: 0, iv_load_policy: 3, modestbranding: 1, cc_load_policy: 0, playsinline: 1, origin: location.origin, widget_referrer: location.href };
      if (full) { vars.controls = 1; vars.fs = 1; }
      // на сенсорных экранах браузер может не дать запустить звук кнопкой сайта — нужна кнопка ▶ самого плеера (под обложкой)
      else { vars.end = r.track.start + FRAGMENT; vars.controls = TOUCH ? 1 : 0; vars.disablekb = 1; vars.fs = 0; }
      game.yt = new YT.Player(slot, {
        host: 'https://www.youtube-nocookie.com',
        videoId: r.track.youtube,
        playerVars: vars,
        events: {
          onReady: function (e) {
            r.ready = true;
            var f = e.target.getIframe && e.target.getIframe();
            if (f && !full) { f.tabIndex = -1; f.setAttribute('aria-hidden', 'true'); }
          },
          onStateChange: function (e) { onYtState(r, e.data); },
          onError: function () { if (!r.done) { r.track.broken = true; toast('Клип недоступен в вашей стране — раунд заменён'); swapRound(r); } }
        }
      });
    }).catch(function () { if (!r.done) { toast('YouTube не загрузился — сыграйте по постерам'); renderMenu(); } });
  }
  function onYtState(r, s) {
    if (!game || game.rounds[game.i] !== r) return;
    var playing = s === 1;
    r.vinyl.classList.toggle('is-spinning', playing);
    r.eq.classList.toggle('is-playing', playing);
    if (playing && !r.started) { r.started = true; startClock(r); }
    if (s === 0 && !r.done) r.play.textContent = '↺ Ещё раз';
  }
  function playFragment(r) {
    if (!game || !game.yt || !r.ready) return;
    var y = game.yt;
    if (r.done) { y.seekTo(r.track.start, true); y.playVideo(); return; }
    try { y.unMute(); } catch (e) {}
    y.loadVideoById({ videoId: r.track.youtube, startSeconds: r.track.start, endSeconds: r.track.start + FRAGMENT });
  }

  // ───────── таймер ─────────
  function startClock(r) {
    var total = r.left, started = Date.now();
    r.total = total;
    clearInterval(game.tick);
    game.tick = setInterval(function () {
      if (!game || game.rounds[game.i] !== r || r.done) return;
      r.left = Math.max(0, total - (Date.now() - started) / 1000);
      r.fill.style.transform = 'scaleX(' + (r.left / total) + ')';
      if (r.coverNum) { r.coverNum.textContent = String(Math.ceil(r.left)); r.ring.style.setProperty('--p', (r.left / total).toFixed(3)); }
      if (game.mode === 'posters') r.img.style.filter = 'blur(' + Math.round(BLUR_MAX * r.left / total) + 'px)';
      if (r.left <= 0) answer(r, null, null);
    }, 200);
  }

  // ───────── подсказки ─────────
  function useHint(r, kind) {
    if (r.done) return;
    var a = r.answer;
    if (kind === 'year' && !r.hintYear.disabled) {
      r.hintYear.disabled = true; r.hints++;
      r.clue.appendChild(el('p', 'qz-clue', a.year + ' · ' + a.genres.map(function (g) { return genreNames[g] || g; }).join(', ')));
    }
    if (kind === 'poster' && !r.hintPoster.disabled) {
      r.hintPoster.disabled = true; r.hints++;
      var box = el('div', 'qz-mini-poster');
      var img = el('img');
      img.alt = 'Размытый постер';
      img.referrerPolicy = 'no-referrer';
      img.src = a.poster;
      box.appendChild(img);
      r.clue.appendChild(box);
    }
    if (kind === 'text' && !r.hintText.disabled) {
      r.hintText.disabled = true; r.hints++;
      r.clue.appendChild(el('p', 'qz-synopsis', maskTitle(a)));
    }
  }
  // Описание без названия: слова из названий тайтла заменяются на «███»
  function maskTitle(a) {
    var text = String(a.synopsis || a.synopsisEn || 'Описания нет.').slice(0, 420);
    var words = {};
    [a.title, a.titleEnglish, a.titleOriginal].forEach(function (t) {
      String(t || '').split(/[^\p{L}\p{N}]+/u).forEach(function (w) { if (w.length >= 4) words[w.toLowerCase()] = 1; });
    });
    var re = Object.keys(words);
    if (!re.length) return text;
    var rx = new RegExp('(' + re.map(function (w) { return w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|') + ')[\\p{L}]*', 'giu');
    return text.replace(rx, '███') + (a.synopsis && a.synopsis.length > 420 ? '…' : '');
  }

  // ───────── ответ ─────────
  function comboMult() { return Math.min(3, 1 + 0.25 * Math.max(0, game.streak - 1)); }
  function comboText() { return game.streak > 1 ? 'Комбо ×' + comboMult().toFixed(2).replace(/\.?0+$/, '') + ' · серия ' + game.streak : ''; }

  function answer(r, picked, button) {
    if (r.done) return;
    r.done = true;
    clearInterval(game.tick);
    var right = picked && picked.id === r.answer.id;
    var gained = 0;
    if (right) {
      game.streak++;
      game.bestStreak = Math.max(game.bestStreak, game.streak);
      game.correct++;
      var speed = r.total ? r.left / r.total : 1;
      gained = Math.round((100 + 50 * speed) * Math.pow(0.75, r.hints) * comboMult());
      game.score += gained;
    } else {
      game.streak = 0;
    }
    r.buttons.forEach(function (b, i) {
      b.disabled = true;
      if (r.options[i].id === r.answer.id) b.classList.add('is-right');
    });
    if (button && !right) button.classList.add('is-wrong');
    if (r.img) { r.img.style.filter = 'none'; r.box.classList.add('is-open'); }
    [r.hintYear, r.hintPoster, r.hintText].forEach(function (h) { if (h) h.disabled = true; });
    if (game.mode === 'openings') {
      // после ответа — обложка уходит, клип целиком в полноценном плеере, с узнаваемого места
      r.cover.classList.add('is-gone');
      setTimeout(function () { r.cover.remove(); }, 450);
      loadClip(r, true);
      var again = btn('↺ С начала клипа', null, function () { try { game.yt.seekTo(0, true); game.yt.playVideo(); } catch (e) {} });
      r.play.replaceWith(again);
      r.play = again;
    }
    var bar = app.querySelector('.qz-bar b:nth-of-type(2)');
    if (bar) bar.textContent = String(game.score);
    var combo = app.querySelector('.qz-combo');
    if (combo) { combo.textContent = comboText(); combo.classList.remove('is-hot'); void combo.offsetWidth; if (right && game.streak > 1) combo.classList.add('is-hot'); }

    var rv = el('div', 'qz-reveal');
    var img = el('img');
    img.alt = '';
    img.referrerPolicy = 'no-referrer';
    img.src = r.answer.poster;
    rv.appendChild(img);
    var info = el('div');
    var verdict = el('p', 'qz-verdict ' + (right ? 'is-right' : 'is-wrong'), right ? '✔ Верно! +' + gained + ' очков' : picked ? '✘ Мимо' : '⏱ Время вышло');
    info.appendChild(verdict);
    info.appendChild(el('h3', null, r.answer.title));
    var meta = [r.answer.titleEnglish || r.answer.titleOriginal, r.answer.year].filter(Boolean).join(' · ');
    if (r.track) meta = (r.track.kind === 'ED' ? 'Эндинг' : 'Опенинг') + (r.track.no ? ' ' + r.track.no : '') + (r.track.song ? ' — «' + r.track.song + '»' + (r.track.artist ? ', ' + r.track.artist : '') : '') + ' · ' + meta;
    info.appendChild(el('p', null, meta));
    var row = el('div', 'qz-row');
    var page = el('a', 'qz-btn', 'Страница аниме');
    page.href = contentUrl(r.answer);
    var watch = el('a', 'qz-btn', '▶ В плеер');
    watch.href = playerUrl(r.answer);
    var last = game.i === game.rounds.length - 1;
    row.append(btn(last ? 'Итоги →' : 'Дальше →', 'is-main', function () { nextRound(); }), page);
    // плеер сайта пока закрыт для публики — кнопку видит только владелец (js/owner-access.js)
    if (window.AnimeOwner && window.AnimeOwner.isOwner()) row.appendChild(watch);
    info.appendChild(row);
    rv.appendChild(info);
    r.after.appendChild(rv);
    row.firstChild.focus({ preventScroll: true });
  }

  // ───────── итоги и опыт ─────────
  function finish() {
    var g = game;
    if (g.yt) { try { g.yt.destroy(); } catch (e) {} g.yt = null; }
    clearInterval(g.tick);
    var st = stats();
    var newRecord = g.score > (st.bestScore[g.mode] || 0);
    var xpWanted = Math.min(XP_GAME_MAX, g.correct * XP_PER_RIGHT + (g.correct === g.rounds.length ? XP_PERFECT : 0));
    var xp = user ? Math.max(0, Math.min(xpWanted, DAILY_XP - st.xpToday)) : 0;

    app.replaceChildren();
    var box = el('div', 'qz-final');
    box.appendChild(el('div', 'qz-vinyl is-spinning'));
    box.appendChild(el('h2', null, newRecord ? '🏆 Новый рекорд!' : 'Партия окончена'));
    box.appendChild(el('p', null, 'Верных ответов: ' + g.correct + ' из ' + g.rounds.length));
    var ul = el('ul', 'qz-stats');
    ul.appendChild(statItem(g.score, 'очков'));
    ul.appendChild(statItem(g.bestStreak, 'лучшая серия'));
    ul.appendChild(statItem(Math.max(g.score, st.bestScore[g.mode] || 0), 'рекорд режима'));
    box.appendChild(ul);
    var xpLine = el('p', 'qz-xp');
    if (!user) xpLine.textContent = 'Войдите, чтобы получать опыт (до ' + XP_GAME_MAX + ' EXP за партию).';
    else if (!xpWanted) xpLine.textContent = 'Опыт начисляется за верные ответы.';
    else if (!xp) xpLine.textContent = 'Дневной лимит опыта (' + DAILY_XP + ' EXP) уже набран — приходите завтра.';
    else xpLine.textContent = 'Сохраняем +' + xp + ' EXP…';
    box.appendChild(xpLine);
    var row = el('div', 'qz-row');
    row.append(btn('Ещё раз', 'is-main', function () { startGame(g.mode, g.level); }), btn('Другой режим', null, renderMenu));
    box.appendChild(row);
    app.appendChild(box);
    game = null;

    var upd = function (s) {
      s = normStats(s);
      s.games++;
      s.answered += g.rounds.length;
      s.correct += g.correct;
      s.bestScore[g.mode] = Math.max(s.bestScore[g.mode] || 0, g.score);
      s.bestStreak = Math.max(s.bestStreak, g.bestStreak);
      return s;
    };
    if (!user) {
      try { localStorage.setItem(LOCAL_KEY, JSON.stringify(upd(localStats()))); } catch (e) {}
      return;
    }
    saveProfile(upd, xp, g.mode).then(function (res) {
      if (!xp) return;
      xpLine.textContent = '+' + res.xp + ' EXP в профиль Игрока' + (res.after > res.before ? ' · LEVEL UP! LV. ' + res.before + ' → LV. ' + res.after : '') + ' · сегодня ' + res.today + ' / ' + DAILY_XP;
    }).catch(function (err) {
      xpLine.textContent = 'Не удалось сохранить результат: ' + (err && err.code === 'permission-denied' ? 'нет доступа к профилю.' : 'проверьте подключение.');
    });
  }

  // Свежий профиль → статистика и опыт (лимит пересчитывается по свежим данным) → set({ merge: true })
  function saveProfile(upd, xpWanted, mode) {
    var P = window.AnimePlayer;
    var uid = user.uid;
    return P.load(uid).then(function (p) {
      p = p || {};
      var quiz = upd(p.quiz);
      var xp = Math.max(0, Math.min(xpWanted, DAILY_XP - normStats(p.quiz).xpToday));
      quiz.xpToday += xp;
      quiz.xpTotal += xp;
      var before = P.levelInfo(p.exp).level;
      var patch = { quiz: quiz };
      if (xp) {
        P.setViewer(uid);
        patch.exp = (p.exp || 0) + xp;
        patch.level = P.levelInfo(patch.exp).level;
        patch.unlockedRewards = P.computeUnlocked(Object.assign({}, p, patch));
      }
      return P.save(uid, patch).then(function () {
        profile = Object.assign({}, p, patch);
        var after = P.levelInfo(profile.exp).level;
        if (xp) {
          try { P.publish(P.chipData(uid, profile, user)); } catch (e) {}
          if (window.AnimeNotify) {
            var t = new Date().toISOString();
            var list = [{ id: 'quiz:' + todayKey() + ':' + quiz.games, cat: 'reward', icon: '🎵', title: 'Угадайка: +' + xp + ' EXP', text: 'Рекорд режима «' + (mode === 'openings' ? 'опенинги' : 'постеры') + '»: ' + quiz.bestScore[mode] + ' очков.', href: 'pages/quiz.html', at: t }];
            if (after > before) list.push({ id: 'level:' + after, cat: 'reward', icon: '⚡', title: 'LEVEL UP! LV. ' + before + ' → LV. ' + after, text: 'Новый уровень Игрока.', href: 'pages/profile.html', at: t });
            try { window.AnimeNotify.push(list); } catch (e) {}
          }
        }
        return { xp: xp, before: before, after: after, today: quiz.xpToday };
      });
    });
  }

  // ───────── старт ─────────
  Promise.all([
    getJson('data/anime.json'),
    getJson('data/openings-quiz.json').catch(function () { return { tracks: [] }; })
  ]).then(function (res) {
    var d = res[0];
    Object.keys(d.genres || {}).forEach(function (k) { genreNames[k] = d.genres[k].name; });
    catalog = (d.anime || []).filter(function (a) { return a.poster && a.title && Array.isArray(a.genres); });
    catalog.forEach(function (a) { byId[a.id] = a; });
    tracks = (res[1].tracks || []).filter(function (t) { return byId[t.catalogId] && t.youtube; });
    renderMenu();
    watchAuth();
  }).catch(function () {
    app.replaceChildren(el('p', 'qz-guest', 'Не удалось загрузить каталог. Обновите страницу.'));
  });
})();
