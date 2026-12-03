/* Доступ владельца к закрытым разделам (сейчас — плеер ANIME FAN.TV, pages/player.html).
 *
 * Владелец — аккаунт из OWNER_UIDS (тот же UID, что у администратора чата, js/chat-core.js → ADMIN_UIDS).
 * Резервный вход без авторизации: открыть любую страницу с ?dev=1 — флаг сохраняется в localStorage;
 * ?dev=0 — снять флаг.
 *
 * ВАЖНО: это скрытие в интерфейсе, а не защита данных. Файлы сайта (страница плеера, data/player-episodes.json)
 * по-прежнему отдаются хостингом любому, кто знает адрес.
 *
 * API:
 *   AnimeOwner.isOwner()     → true/false по последней известной проверке (сразу, без ожидания)
 *   AnimeOwner.verify()      → Promise<boolean>: ?dev-флаг или вход под аккаунтом владельца
 *   AnimeOwner.onChange(fn)  → fn(isOwner) после проверки входа
 * Элементы с атрибутом data-owner-only видны только владельцу.
 */
(function () {
  var OWNER_UIDS = ['rZMCKbIfA3NZX7Nj1YiXCB4aib22'];
  var KEY = 'aft_owner', DEV = 'aft_owner_dev';

  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function put(k, v) { try { if (v) localStorage.setItem(k, '1'); else localStorage.removeItem(k); } catch (e) {} }

  try {
    var q = new URLSearchParams(location.search).get('dev');
    if (q === '1') put(DEV, true);
    if (q === '0') { put(DEV, false); put(KEY, false); }
  } catch (e) {}

  var state = get(DEV) === '1' || get(KEY) === '1';
  var listeners = [];
  var pending = null;

  function apply() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-owner-only]'), function (el) {
      el.hidden = !state;
      el.style.display = state ? '' : 'none';
    });
  }
  function set(v) {
    var changed = v !== state;
    state = v;
    apply();
    if (changed) listeners.forEach(function (f) { try { f(state); } catch (e) {} });
  }

  // chat-core.js подключается с defer — ждём его, но не дольше загрузки страницы
  function whenChat() {
    return new Promise(function (resolve) {
      if (window.AnimeChat && window.AnimeChat.services) return resolve(window.AnimeChat);
      var done = function () { resolve(window.AnimeChat && window.AnimeChat.services ? window.AnimeChat : null); };
      if (document.readyState === 'complete') return done();
      document.addEventListener('DOMContentLoaded', function () { setTimeout(done, 0); });
    });
  }

  function verify() {
    if (get(DEV) === '1') { set(true); return Promise.resolve(true); }
    if (pending) return pending;
    pending = whenChat().then(function (chat) {
      if (!chat) return get(KEY) === '1';
      return Promise.race([
        chat.services().then(function (s) {
          return new Promise(function (resolve) {
            var off = s.auth.onAuthStateChanged(function (u) {
              try { off(); } catch (e) {}
              var ok = !!(u && OWNER_UIDS.indexOf(u.uid) !== -1);
              put(KEY, ok);
              resolve(ok);
            });
          });
        }),
        // Firebase не ответил — решаем по последней успешной проверке
        new Promise(function (resolve) { setTimeout(function () { resolve(get(KEY) === '1'); }, 8000); })
      ]);
    }).catch(function () { return get(KEY) === '1'; }).then(function (ok) { pending = null; set(ok); return ok; });
    return pending;
  }

  window.AnimeOwner = {
    isOwner: function () { return state; },
    verify: verify,
    onChange: function (fn) { listeners.push(fn); }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply);
  else apply();
  verify();
})();
