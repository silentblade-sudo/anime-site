# Firestore: коллекции сайта и правила доступа

Полный текст правил — `firestore.rules` в корне (вставляется в Firebase Console → Firestore Database → Rules целиком).
Файл не подключён в `firebase.json` и не публикуется на Hosting (`*.rules` в ignore). Раздел MiSide Firestore не использует.

Аудит по коду (`js/`, `pages/`, `tools/`), декабрь 2026. Других коллекций, Realtime Database и Storage на сайте нет.

## users/{uid} — личный документ пользователя

| Кто | Чтение | Создание / изменение | Удаление |
|---|---|---|---|
| владелец (`auth.uid == uid`) | ✔ | ✔ (любые поля) | ✔ |
| остальные и гости | ✘ | ✘ | ✘ |

Пишется всегда `set(..., { merge: true })` в свой документ:

- `pages/login.html` — `username, email, photoURL, provider, lastLogin, createdAt, anime, favoriteGenre`
- `pages/ssylky.html` (AnimeVerse) — `anime` (массив тайтлов), `createdAt, lastSync`
- `js/player-core.js` / `js/profile-page.js` — профиль Игрока: `exp, level, unlockedRewards, username, selectedAvatar, selectedFrame, selectedTitle, watched, watchedCount, visits, dailyStreak, dailyTotal, lastDailyClaim, claimedQuests, playerUpdatedAt`
- `js/player-notify.js` — `notifications, notificationsCleared`
- `js/anime-quiz.js` — `quiz { games, answered, correct, bestScore{openings,posters}, bestStreak, bestDaily, day, xpToday, xpTotal, daily{day,score,correct,streak,xp} }`, `exp, level, unlockedRewards`
- `js/anime-player.js` — `watch { <id>: { ep, n, voice, server, t, at } }` (прогресс просмотра)

Читают свой документ: `js/chat-core.js` (ник и аватарка для чата), `js/player-core.js`, `pages/ssylky.html`, `pages/login.html`, `js/anime-player.js`.
Поля не ограничены намеренно: документ видит только владелец, а набор полей меняется вместе с профилем.

## chat_messages/{id} — чат сообщества (`js/chat-core.js`)

| Кто | Чтение | Создание | Изменение | Удаление |
|---|---|---|---|---|
| все, включая гостей | ✔ | — | ✘ | — |
| вошедший | ✔ | ✔ от своего имени | ✘ | ✘ |
| админ (`isChatAdmin`) | ✔ | ✔ | ✘ | ✔ |

Поля: `text` (1–500 символов, не пустой после trim), `uid` (= auth.uid), `name` (1–40), `createdAt` (= серверное время),
необязательный `avatar` (`avatar_[a-z0-9_]{1,40}`; «Алая луна» — только админ). Других полей нет.
`js/player-core.js` читает `where('uid','==',uid).limit(10)` — подсчёт своих сообщений для наград.

## festivals/{id} — фестивали и премьеры (`js/news-page.js`)

Читают все, пишет только админ. Наполнение — `tools/festivals-seed.mjs` через Admin SDK (правила его не касаются).

## quiz_leaderboard/{uid} — таблица лидеров «Угадайки» (`js/anime-quiz.js`)

| Кто | Чтение | Создание / изменение | Удаление |
|---|---|---|---|
| все, включая гостей | ✔ | ✘ | ✘ |
| владелец строки | ✔ | ✔ только свою, все поля сразу | ✔ |
| админ | ✔ | ✘ | ✔ |

Документ пишется целиком `set(row)` (`boardRow` + `serverTimestamp`):

| Поле | Тип | Ограничение | Откуда |
|---|---|---|---|
| `uid` | string | = id документа = auth.uid | `user.uid` |
| `name` | string | 1–24 символа | `chipData().name` (ник или displayName, без почты) |
| `level` | int | 1–99 | `chipData().level` |
| `best` | int | 0–20000 | max рекордов |
| `bestOpenings`, `bestPosters`, `bestDaily` | int | 0–20000 | `quiz.bestScore.*`, `quiz.bestDaily` |
| `bestStreak` | int | 0–100 | `quiz.bestStreak` |
| `games` | int | 0–1 000 000 | `quiz.games` |
| `dailyDay` | string | `''` или `YYYY-MM-DD` | день «Раунда дня» по Москве |
| `dailyScore` | int | 0–20000 | результат дня |
| `dailyStreak` | int | 0–100 | серия дня |
| `updatedAt` | timestamp | = серверное время | `FieldValue.serverTimestamp()` |

Чтение: `orderBy('best','desc').limit(30)` и `where('dailyDay','==',день).limit(100)` — одиночные поля, составной индекс не нужен.
Очки считаются в браузере, поэтому правило ограничивает только формат и потолки значений, а не «честность» результата.
