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
  // «Раунд дня»: одинаковые 10 вопросов у всех (зерно — дата), очки ×1.5, опыт — один раз в день и сверх DAILY_XP
  var DAILY_MULT = 1.5, DAILY_XP_RIGHT = 5, DAILY_XP_PERFECT = 15, DAILY_TZ = 3;
  var BOARD = 'quiz_leaderboard', BOARD_TOP = 10;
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
  function shuffle(a, rnd) {
    rnd = rnd || Math.random;
    for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  // Детерминированный генератор (xmur3 → mulberry32): одна строка-зерно — одна и та же последовательность у всех
  function seeded(str) {
    var h = 1779033703 ^ str.length;
    for (var i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = h << 13 | h >>> 19; }
    var s = h >>> 0;
    return function () {
      s = s + 0x6D2B79F5 | 0;
      var t = Math.imul(s ^ s >>> 15, 1 | s);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function todayKey() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  // «Раунд дня» меняется в полночь по Москве — так у всех игроков (и в таблице «Сегодня») один и тот же день
  function dailyKey() { return new Date(Date.now() + DAILY_TZ * 3600e3).toISOString().slice(0, 10); }
  function dailyLeft() {
    var ms = 86400e3 - (Date.now() + DAILY_TZ * 3600e3) % 86400e3;
    var h = Math.floor(ms / 3600e3), m = Math.floor(ms % 3600e3 / 60e3);
    return h + ' ч ' + String(m).padStart(2, '0') + ' мин';
  }
  function popular(n) { return catalog.slice().sort(function (a, b) { return (b.popularity || 0) - (a.popularity || 0); }).slice(0, n); }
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
  function emptyStats() { return { games: 0, answered: 0, correct: 0, bestScore: { openings: 0, posters: 0 }, bestStreak: 0, bestDaily: 0, day: '', xpToday: 0, xpTotal: 0, daily: null }; }
  function normStats(s) {
    var e = emptyStats();
    s = s && typeof s === 'object' ? s : {};
    Object.keys(e).forEach(function (k) { if (e[k] !== null && typeof s[k] === typeof e[k]) e[k] = s[k]; });
    e.bestScore = { openings: (s.bestScore && +s.bestScore.openings) || 0, posters: (s.bestScore && +s.bestScore.posters) || 0 };
    // результат «Раунда дня» — первая попытка дня: { day, score, correct, streak, xp }
    var d = s.daily && typeof s.daily === 'object' ? s.daily : {};
    e.daily = { day: typeof d.day === 'string' ? d.day : '', score: +d.score || 0, correct: +d.correct || 0, streak: +d.streak || 0, xp: +d.xp || 0 };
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
        window.AnimePlayer.load(user.uid).then(function (p) {
          profile = p || {};
          // уже игравшие до появления таблицы — попадают в неё при первом заходе
          var once = 'aft_quiz_board:' + user.uid;
          var synced = false;
          try { synced = sessionStorage.getItem(once) === dailyKey(); sessionStorage.setItem(once, dailyKey()); } catch (e) {}
          if (!synced && profile.quiz && profile.quiz.games) pushBoard(profile).then(function () { if (!game) renderMenu(); }, function () {});
          if (!game) renderMenu();
        }).catch(function () { profile = null; if (!game) renderMenu(); });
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

    app.appendChild(dailyCard(st));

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
    app.appendChild(renderBoard(st));
  }

  // ───────── «Раунд дня» ─────────
  function dailyMax() { return ROUNDS * DAILY_XP_RIGHT + DAILY_XP_PERFECT; }
  function dailyXpFor(correct, total) { return correct * DAILY_XP_RIGHT + (correct === total ? DAILY_XP_PERFECT : 0); }
  function dailyCard(st) {
    var day = dailyKey();
    var done = st.daily && st.daily.day === day;
    var card = el('article', 'qz-daily' + (done ? ' is-done' : ''));
    var head = el('div', 'qz-daily-head');
    head.appendChild(el('span', 'qz-daily-icon', '☀'));
    var t = el('div');
    var date = new Date(day + 'T12:00:00Z').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    t.appendChild(el('h3', null, 'Раунд дня · ' + date));
    t.appendChild(el('p', null, ROUNDS + ' вопросов, одинаковых сегодня для всех: опенинги и постеры популярных тайтлов. Очки ×' + DAILY_MULT + ', бонус до +' + dailyMax() + ' EXP — один раз в день и сверх дневного лимита.'));
    head.appendChild(t);
    card.appendChild(head);

    var status = el('div', 'qz-daily-status');
    if (done) {
      var d = st.daily;
      status.appendChild(el('span', 'qz-badge is-done', '✔ Пройден'));
      status.appendChild(el('span', null, 'Результат дня: '));
      status.appendChild(el('b', null, d.score + ' очков'));
      status.appendChild(el('span', null, '· ' + d.correct + ' / ' + ROUNDS + ' · серия ' + d.streak + (d.xp ? ' · +' + d.xp + ' EXP' : '')));
    } else {
      status.appendChild(el('span', 'qz-badge', 'Не пройден'));
      status.appendChild(el('span', null, user ? 'Опыт начислится за первую попытку дня.' : 'Гостям опыт не начисляется — результат сохранится в этом браузере.'));
    }
    card.appendChild(status);

    var row = el('div', 'qz-row');
    row.appendChild(btn(done ? '↺ Сыграть ещё раз · без опыта' : '☀ Играть раунд дня', done ? null : 'is-main', function () { startGame('daily'); }));
    row.appendChild(el('span', 'qz-daily-next', 'Новый раунд через ' + dailyLeft()));
    card.appendChild(row);
    return card;
  }
  // 10 раундов дня: зерно — дата (по Москве), половина — опенинги, половина — постеры из популярных, без повторов франшиз
  function dailyRounds(day) {
    var rnd = seeded('aft-quiz:' + day);
    var used = {}, ops = [], pos = [];
    var wantOps = tracks.length >= 8 ? Math.floor(ROUNDS / 2) : 0;
    shuffle(tracks.slice(), rnd).forEach(function (t) {
      var a = byId[t.catalogId];
      if (ops.length >= wantOps || !a) return;
      var f = franchise(a);
      if (!used[f]) { used[f] = 1; ops.push({ mode: 'openings', track: t, answer: a }); }
    });
    var top = popular(EASY_TOP);
    shuffle(top.slice(), rnd).forEach(function (a) {
      if (pos.length >= ROUNDS - ops.length) return;
      var f = franchise(a);
      if (!used[f]) { used[f] = 1; pos.push({ mode: 'posters', answer: a }); }
    });
    var rounds = [];
    while (ops.length || pos.length) { if (pos.length) rounds.push(pos.shift()); if (ops.length) rounds.push(ops.shift()); }
    var posterPool = popular(EASY_TOP * 2);
    rounds.forEach(function (r) { r.options = options(r.answer, r.mode === 'posters' ? posterPool : catalog, rnd); });
    return rounds;
  }

  // ───────── таблица лидеров ─────────
  // Публичная витрина: quiz_leaderboard/{uid} — каждый пишет только свою строку (правило — блок quiz_leaderboard в firestore.rules).
  // Профили users/{uid} закрыты правилами для чужих глаз, поэтому топ строится по этой коллекции.
  function boardRow(p, uid) {
    var q = normStats(p.quiz);
    var chip = window.AnimePlayer.chipData(uid, p, user);
    var daily = q.daily.day === dailyKey() ? q.daily : null;
    return {
      uid: uid,
      name: chip.name,
      level: chip.level || 1,
      best: Math.max(q.bestScore.openings, q.bestScore.posters, q.bestDaily || 0),
      bestOpenings: q.bestScore.openings,
      bestPosters: q.bestScore.posters,
      bestDaily: q.bestDaily || 0,
      bestStreak: q.bestStreak,
      games: q.games,
      dailyDay: daily ? daily.day : '',
      dailyScore: daily ? daily.score : 0,
      dailyStreak: daily ? daily.streak : 0
    };
  }
  function pushBoard(p) {
    if (!user || !window.AnimeChat) return Promise.reject(new Error('guest'));
    var uid = user.uid;
    return window.AnimeChat.services().then(function (s) {
      var row = boardRow(p, uid);
      row.updatedAt = s.firebase.firestore.FieldValue.serverTimestamp();
      return s.db.collection(BOARD).doc(uid).set(row);
    });
  }
  function num(v) { v = +v; return isFinite(v) && v > 0 ? Math.round(v) : 0; }
  // пустые и старые поля не ломают сортировку: нет best — берём лучший из режимов, ничья — по серии и уровню
  function scoreOf(d, tab) {
    if (tab === 'today') return num(d.dailyScore);
    return num(d.best) || Math.max(num(d.bestOpenings), num(d.bestPosters), num(d.bestDaily));
  }
  function streakOf(d, tab) { return tab === 'today' ? num(d.dailyStreak) : num(d.bestStreak); }
  function sortBoard(list, tab) {
    return list.filter(function (d) { return scoreOf(d, tab) > 0; }).sort(function (a, b) {
      return scoreOf(b, tab) - scoreOf(a, tab) || streakOf(b, tab) - streakOf(a, tab) || num(b.level) - num(a.level);
    }).slice(0, BOARD_TOP);
  }
  function fetchBoard(tab) {
    if (!window.AnimeChat || !window.AnimeChat.services) return Promise.reject(new Error('offline'));
    return window.AnimeChat.services().then(function (s) {
      var col = s.db.collection(BOARD);
      var q = tab === 'today' ? col.where('dailyDay', '==', dailyKey()).limit(100) : col.orderBy('best', 'desc').limit(BOARD_TOP * 3);
      return q.get().catch(function (err) {
        if (err && err.code === 'permission-denied') throw err;
        return col.limit(100).get(); // нет индекса/поля — берём что есть и сортируем на клиенте
      });
    }).then(function (snap) {
      var list = [];
      snap.forEach(function (doc) { var d = doc.data() || {}; d.uid = d.uid || doc.id; list.push(d); });
      return sortBoard(list, tab);
    });
  }
  var boardTab = 'all';
  function renderBoard(st) {
    var box = el('details', 'qz-board');
    // на телефоне таблица свёрнута — меню режимов остаётся коротким
    box.open = !(window.matchMedia && matchMedia('(max-width: 640px)').matches);
    var sum = el('summary');
    sum.appendChild(el('span', null, '🏆 Таблица лидеров'));
    sum.appendChild(el('small', null, 'топ-' + BOARD_TOP));
    box.appendChild(sum);
    var tabs = el('div', 'qz-board-tabs');
    tabs.setAttribute('role', 'tablist');
    var list = el('ol', 'qz-board-list');
    var note = el('p', 'qz-board-note');
    [['all', 'Рекорды'], ['today', 'Раунд дня · сегодня']].forEach(function (t) {
      var b = btn(t[1], 'qz-tab' + (boardTab === t[0] ? ' is-on' : ''), function () {
        boardTab = t[0];
        tabs.querySelectorAll('.qz-tab').forEach(function (x) { x.classList.toggle('is-on', x === b); x.setAttribute('aria-selected', String(x === b)); });
        load();
      });
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(boardTab === t[0]));
      tabs.appendChild(b);
    });
    box.append(tabs, list, note);

    function own() {
      var tab = boardTab;
      var d = tab === 'today' ? (st.daily.day === dailyKey() ? { dailyScore: st.daily.score, dailyStreak: st.daily.streak } : {}) :
        { bestOpenings: st.bestScore.openings, bestPosters: st.bestScore.posters, bestDaily: st.bestDaily, bestStreak: st.bestStreak };
      return { score: scoreOf(d, tab), streak: streakOf(d, tab) };
    }
    function load() {
      var tab = boardTab;
      list.replaceChildren(el('li', 'qz-board-empty', 'Загружаем…'));
      note.textContent = '';
      fetchBoard(tab).then(function (rows) {
        if (tab !== boardTab) return;
        list.replaceChildren();
        if (!rows.length) list.appendChild(el('li', 'qz-board-empty', tab === 'today' ? 'Сегодня раунд дня ещё никто не прошёл — будьте первым!' : 'Пока пусто — сыграйте партию и откройте таблицу.'));
        var mine = false;
        rows.forEach(function (d, i) {
          var me = user && d.uid === user.uid;
          if (me) mine = true;
          list.appendChild(rowEl(i + 1, d.name, num(d.level), scoreOf(d, tab), streakOf(d, tab), me));
        });
        var o = own();
        if (!mine && o.score) list.appendChild(rowEl('—', user ? 'Вы' : 'Вы (гость)', 0, o.score, o.streak, true));
        if (!user) note.textContent = 'Чтобы попасть в таблицу, войдите в аккаунт и сыграйте партию.';
      }).catch(function (err) {
        if (tab !== boardTab) return;
        list.replaceChildren();
        var o = own();
        if (o.score) list.appendChild(rowEl('—', 'Ваш результат', 0, o.score, o.streak, true));
        else list.appendChild(el('li', 'qz-board-empty', 'Ваших результатов пока нет.'));
        note.textContent = err && err.code === 'permission-denied'
          ? 'Общая таблица скоро откроется — ваши результаты уже сохраняются и появятся в ней.'
          : 'Не удалось загрузить таблицу — проверьте подключение.';
        if (err && err.code === 'permission-denied' && window.AnimeOwner && window.AnimeOwner.isOwner())
          note.textContent += ' (Владельцу: опубликуйте firestore.rules из репозитория в Firebase Console → Firestore → Rules.)';
      });
    }
    var loaded = false;
    if (box.open) { loaded = true; load(); }
    box.addEventListener('toggle', function () { if (box.open && !loaded) { loaded = true; load(); } });
    return box;
  }
  function rowEl(place, name, level, score, streak, me) {
    var li = el('li', 'qz-board-row' + (me ? ' is-me' : '') + (place === 1 ? ' is-gold' : place === 2 ? ' is-silver' : place === 3 ? ' is-bronze' : ''));
    li.appendChild(el('span', 'qz-place', String(place)));
    var who = el('span', 'qz-who');
    who.appendChild(el('b', null, String(name || 'Игрок').slice(0, 24)));
    if (level) who.appendChild(el('small', null, 'LV. ' + level));
    li.appendChild(who);
    var sc = el('span', 'qz-score');
    sc.append(el('b', null, String(score)), el('small', null, 'очков'));
    li.appendChild(sc);
    var sk = el('span', 'qz-streak', '🔥 ' + streak);
    sk.title = 'Лучшая серия верных ответов подряд';
    li.appendChild(sk);
    return li;
  }

  // ───────── варианты ответа ─────────
  function options(answer, pool, rnd) {
    var fr = franchise(answer);
    var near = pool.filter(function (a) {
      return a.id !== answer.id && franchise(a) !== fr && norm(a.title) !== norm(answer.title) &&
        a.genres.some(function (g) { return answer.genres.indexOf(g) !== -1; });
    });
    if (near.length < 12) near = pool.filter(function (a) { return a.id !== answer.id && franchise(a) !== fr; });
    var picked = [], seen = {};
    seen[fr] = 1;
    shuffle(near.slice(), rnd).forEach(function (a) {
      var f = franchise(a);
      if (picked.length < 3 && !seen[f]) { seen[f] = 1; picked.push(a); }
    });
    return shuffle(picked.concat([answer]), rnd);
  }

  // ───────── партия ─────────
  function startGame(mode, level) {
    stopGame();
    var rounds;
    if (mode === 'daily') {
      rounds = dailyRounds(dailyKey());
    } else if (mode === 'openings') {
      rounds = shuffle(tracks.filter(function (t) { return byId[t.catalogId]; }).slice()).slice(0, ROUNDS).map(function (t) { return { track: t, answer: byId[t.catalogId] }; });
    } else {
      var pool = level === 'easy' ? catalog.slice().sort(function (a, b) { return b.popularity - a.popularity; }).slice(0, EASY_TOP) : catalog;
      var used = {};
      rounds = shuffle(pool.slice()).filter(function (a) { var f = franchise(a); if (used[f]) return false; used[f] = 1; return true; }).slice(0, ROUNDS).map(function (a) { return { answer: a }; });
    }
    var optPool = mode === 'posters' && level === 'easy' ? catalog.slice().sort(function (a, b) { return b.popularity - a.popularity; }).slice(0, EASY_TOP * 2) : catalog;
    if (mode !== 'daily') rounds.forEach(function (r) { r.mode = mode; r.options = options(r.answer, optPool); });
    game = { kind: mode, day: mode === 'daily' ? dailyKey() : '', mode: rounds[0] ? rounds[0].mode : mode, level: level, rounds: rounds, i: -1, score: 0, streak: 0, bestStreak: 0, correct: 0, yt: null, timer: null, tick: null };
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
    game.mode = r.mode; // в «Раунде дня» режим меняется от раунда к раунду
    r.hints = 0;
    r.started = false;
    r.left = game.mode === 'openings' ? OPENING_TIME : POSTER_TIME;
    renderRound(r);
    if (game.mode === 'posters') startClock(r);
  }

  function renderRound(r) {
    app.replaceChildren();
    var bar = el('div', 'qz-bar');
    if (game.kind === 'daily') bar.appendChild(el('span', 'qz-badge is-daily', '☀ Раунд дня · ×' + DAILY_MULT));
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
    spare.mode = game.mode;
    spare.options = options(spare.answer, catalog);
    game.rounds[game.i] = spare;
    game.i--;
    nextRound();
  }
  function nextRoundSoon(ms) { setTimeout(function () { if (game) nextRound(); }, ms); }

  // start — секунда начала фрагмента (data/openings-quiz.json). Строка, пусто, 0, отрицательное число или выход
  // за длину ролика не ломают раунд: приводим к числу и держим фрагмент целиком внутри ролика.
  function fixStart(t) {
    var dur = Math.floor(Number(t.duration)) || 0;
    var s = t.start === null || t.start === '' || t.start === undefined ? NaN : Math.floor(Number(t.start));
    // нет таймкода, мусор или первые секунды (тихое интро) — середина ролика, где в TV-версии обычно припев
    if (!isFinite(s) || s < 5) s = dur ? Math.round(dur * 0.45) : 40;
    if (dur && s + FRAGMENT > dur) s = Math.max(0, dur - FRAGMENT - 1);
    t.start = s;
    return t;
  }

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
    // некоторые браузеры и плееры (iOS, медленная сеть, буферизация) игнорируют startSeconds и стартуют с 0 —
    // до ответа возвращаем фрагмент на его таймкод
    if (playing && !r.done) {
      try {
        var t = game.yt.getCurrentTime();
        if (t < r.track.start - 2 || t > r.track.start + FRAGMENT + 1) game.yt.seekTo(r.track.start, true);
      } catch (e) {}
    }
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
      // фрагмент не дольше FRAGMENT секунд, даже если плеер проигнорировал endSeconds (касание кнопки ▶ самого плеера)
      else if (game.yt && r.track && game.yt.getCurrentTime) {
        try { if (game.yt.getCurrentTime() > r.track.start + FRAGMENT + 0.5 && game.yt.getPlayerState() === 1) game.yt.pauseVideo(); } catch (e) {}
      }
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
      gained = Math.round((100 + 50 * speed) * Math.pow(0.75, r.hints) * comboMult() * (game.kind === 'daily' ? DAILY_MULT : 1));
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
    var bar = app.querySelectorAll('.qz-bar > b')[1];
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
    var daily = g.kind === 'daily';
    // в «Раунде дня» в зачёт идёт только первая попытка дня — повторы тренировочные
    var firstDaily = daily && st.daily.day !== g.day;
    var newRecord = daily ? firstDaily && st.bestDaily > 0 && g.score > st.bestDaily : g.score > (st.bestScore[g.mode] || 0);
    var xpWanted = daily ? (firstDaily ? dailyXpFor(g.correct, g.rounds.length) : 0) : Math.min(XP_GAME_MAX, g.correct * XP_PER_RIGHT + (g.correct === g.rounds.length ? XP_PERFECT : 0));
    // xp(s) — сколько опыта дать по свежей статистике: обычная партия — в пределах дневного лимита, раунд дня — сверх него, один раз
    var grant = function (s) {
      if (!user) return 0;
      if (daily) return s.daily.day === g.day ? 0 : xpWanted;
      return Math.max(0, Math.min(xpWanted, DAILY_XP - s.xpToday));
    };
    var xp = grant(st);

    app.replaceChildren();
    var box = el('div', 'qz-final');
    box.appendChild(el('div', 'qz-vinyl is-spinning'));
    box.appendChild(el('h2', null, newRecord ? '🏆 Новый рекорд!' : daily ? (firstDaily ? '☀ Раунд дня пройден' : 'Тренировка раунда дня') : 'Партия окончена'));
    box.appendChild(el('p', null, 'Верных ответов: ' + g.correct + ' из ' + g.rounds.length));
    var ul = el('ul', 'qz-stats');
    ul.appendChild(statItem(g.score, 'очков'));
    ul.appendChild(statItem(g.bestStreak, 'лучшая серия'));
    if (daily) ul.appendChild(statItem(firstDaily ? g.score : st.daily.score, 'результат дня'));
    else ul.appendChild(statItem(Math.max(g.score, st.bestScore[g.mode] || 0), 'рекорд режима'));
    box.appendChild(ul);
    var xpLine = el('p', 'qz-xp');
    if (daily && !firstDaily) xpLine.textContent = 'Результат дня уже засчитан (' + st.daily.score + ' очков) — повтор без опыта. Новый раунд через ' + dailyLeft() + '.';
    else if (!user) xpLine.textContent = 'Войдите, чтобы получать опыт (до ' + (daily ? dailyMax() + ' EXP за раунд дня' : XP_GAME_MAX + ' EXP за партию') + ').';
    else if (!xpWanted) xpLine.textContent = 'Опыт начисляется за верные ответы.';
    else if (!xp) xpLine.textContent = 'Дневной лимит опыта (' + DAILY_XP + ' EXP) уже набран — приходите завтра.';
    else xpLine.textContent = 'Сохраняем +' + xp + ' EXP…';
    box.appendChild(xpLine);
    var row = el('div', 'qz-row');
    row.append(btn(daily ? '↺ Ещё раз · без опыта' : 'Ещё раз', daily ? null : 'is-main', function () { startGame(g.kind, g.level); }), btn(daily ? 'В меню' : 'Другой режим', daily ? 'is-main' : null, renderMenu));
    box.appendChild(row);
    app.appendChild(box);
    game = null;

    var upd = function (s, gained) {
      s = normStats(s);
      s.games++;
      s.answered += g.rounds.length;
      s.correct += g.correct;
      s.bestStreak = Math.max(s.bestStreak, g.bestStreak);
      if (!daily) s.bestScore[g.mode] = Math.max(s.bestScore[g.mode] || 0, g.score);
      else if (s.daily.day !== g.day) {
        s.daily = { day: g.day, score: g.score, correct: g.correct, streak: g.bestStreak, xp: gained || 0 };
        s.bestDaily = Math.max(s.bestDaily || 0, g.score);
      }
      if (gained) { if (!daily) s.xpToday += gained; s.xpTotal += gained; }
      return s;
    };
    if (!user) {
      try { localStorage.setItem(LOCAL_KEY, JSON.stringify(upd(localStats(), 0))); } catch (e) {}
      return;
    }
    var label = daily ? 'Раунд дня: ' + g.score + ' очков, ' + g.correct + ' / ' + g.rounds.length + '.' : 'Рекорд режима «' + (g.mode === 'openings' ? 'опенинги' : 'постеры') + '»: ';
    saveProfile(upd, grant, daily ? function () { return label; } : function (q) { return label + q.bestScore[g.mode] + ' очков.'; }).then(function (res) {
      pushBoard(profile).catch(function () {}); // таблица лидеров — без ожидания; закрытые правила не мешают игре
      if (!res.xp) { if (xp) xpLine.textContent = daily ? 'Результат дня уже был засчитан на другом устройстве — опыт не начислен.' : 'Дневной лимит опыта (' + DAILY_XP + ' EXP) уже набран — приходите завтра.'; return; }
      xpLine.textContent = '+' + res.xp + ' EXP в профиль Игрока' + (res.after > res.before ? ' · LEVEL UP! LV. ' + res.before + ' → LV. ' + res.after : '') + (daily ? ' · бонус раунда дня' : ' · сегодня ' + res.today + ' / ' + DAILY_XP);
    }).catch(function (err) {
      xpLine.textContent = 'Не удалось сохранить результат: ' + (err && err.code === 'permission-denied' ? 'нет доступа к профилю.' : 'проверьте подключение.');
    });
  }

  // Свежий профиль → статистика и опыт (лимит пересчитывается по свежим данным) → set({ merge: true })
  function saveProfile(upd, grant, text) {
    var P = window.AnimePlayer;
    var uid = user.uid;
    var xp = 0, quiz = null, before = 1;
    // статистика и опыт считаются от свежего документа в транзакции (P.mutate) — параллельные начисления
    // (квест в профиле, другая вкладка) не теряются; fn может выполниться повторно, поэтому без побочных эффектов
    var build = function (p) {
      p = p || {};
      xp = grant(normStats(p.quiz));
      quiz = upd(p.quiz, xp);
      before = P.levelInfo(p.exp).level;
      var patch = { quiz: quiz };
      if (xp) {
        P.setViewer(uid);
        patch.exp = (p.exp || 0) + xp;
        patch.level = P.levelInfo(patch.exp).level;
        patch.unlockedRewards = P.computeUnlocked(Object.assign({}, p, patch));
      }
      return patch;
    };
    var run = P.mutate ? P.mutate(uid, build) : P.load(uid).then(function (p) {
      var patch = build(p);
      return P.save(uid, patch).then(function () { return { patch: patch, data: p || {} }; });
    });
    return run.then(function (res) {
      var p = res.data, patch = res.patch;
      return Promise.resolve().then(function () {
        profile = Object.assign({}, p, patch);
        var after = P.levelInfo(profile.exp).level;
        if (xp) {
          try { P.publish(P.chipData(uid, profile, user)); } catch (e) {}
          if (window.AnimeNotify) {
            var t = new Date().toISOString();
            var list = [{ id: 'quiz:' + todayKey() + ':' + quiz.games, cat: 'reward', icon: '🎵', title: 'Угадайка: +' + xp + ' EXP', text: text(quiz), href: 'pages/quiz.html', at: t }];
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
    tracks = (res[1].tracks || []).filter(function (t) { return byId[t.catalogId] && t.youtube; }).map(fixStart);
    renderMenu();
    watchAuth();
  }).catch(function () {
    app.replaceChildren(el('p', 'qz-guest', 'Не удалось загрузить каталог. Обновите страницу.'));
  });
})();
