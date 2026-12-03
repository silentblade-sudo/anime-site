# Карточки-превью для соцсетей и Telegram (OpenGraph, 1200×630): img/og/*.jpg
# Запуск из корня репозитория: python tools/make-og.py   (нужен Pillow)
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import json, os

W, H = 1200, 630
OUT = 'img/og'
os.makedirs(OUT, exist_ok=True)
F_BOLD = 'C:/Windows/Fonts/seguibl.ttf'  # Segoe UI Black (шрифты в fonts/ репозитория пустые)
F_SEMI = 'C:/Windows/Fonts/seguisb.ttf'
RED = (255, 36, 64)
PINK = (255, 179, 192)


def font(path, size):
    return ImageFont.truetype(path, size)


def backdrop():
    """Тёмно-алый фон сайта: радиальное свечение на почти чёрном."""
    bg = Image.new('RGB', (W, H), (10, 5, 6))
    glow = Image.new('RGB', (W, H), (0, 0, 0))
    d = ImageDraw.Draw(glow)
    d.ellipse((-300, -350, 700, 500), fill=(120, 10, 28))
    d.ellipse((700, 250, 1500, 1000), fill=(70, 6, 16))
    glow = glow.filter(ImageFilter.GaussianBlur(160))
    return Image.blend(bg, glow, 0.9)


def fade_left(img, width):
    """Маска: картинка плавно появляется слева направо на ширине width."""
    m = Image.new('L', img.size, 255)
    d = ImageDraw.Draw(m)
    for x in range(width):
        d.line((x, 0, x, img.size[1]), fill=int(255 * (x / width) ** 1.4))
    return m


def wrap(draw, text, f, max_w):
    words, lines, cur = text.split(), [], ''
    for w in words:
        t = (cur + ' ' + w).strip()
        if draw.textlength(t, font=f) <= max_w:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def text_block(img, title, accent, sub, x=64, max_w=600, title_size=72):
    d = ImageDraw.Draw(img)
    # логотип-строка сверху
    logo = Image.open('img/logo.png').convert('RGBA').resize((56, 56), Image.LANCZOS)
    img.paste(logo, (x, 56), logo)
    d.text((x + 70, 62), 'Anime Fan Club', font=font(F_BOLD, 30), fill=(255, 255, 255))
    y = 190
    ft = font(F_BOLD, title_size)
    for line in wrap(d, title, ft, max_w):
        d.text((x, y), line, font=ft, fill=(255, 255, 255))
        y += int(title_size * 1.12)
    if accent:
        fa = font(F_BOLD, int(title_size * 0.78))
        for line in wrap(d, accent, fa, max_w):
            d.text((x, y), line, font=fa, fill=RED)
            y += int(title_size * 0.92)
    y += 18
    d.rounded_rectangle((x, y, x + 90, y + 6), 3, fill=RED)
    y += 30
    fs = font(F_SEMI, 28)
    for line in wrap(d, sub, fs, max_w):
        d.text((x, y), line, font=fs, fill=(225, 205, 210))
        y += 40
    d.text((x, H - 64), 'anime-world-3a951.web.app', font=font(F_SEMI, 22), fill=PINK)
    return img


def save(img, name):
    img.convert('RGB').save(os.path.join(OUT, name), 'JPEG', quality=85, optimize=True, progressive=False)  # baseline: Telegram и часть мессенджеров не показывают progressive JPEG
    print(name, os.path.getsize(os.path.join(OUT, name)) // 1024, 'КБ')


# 1. Главная — баннер сайта справа
img = backdrop()
ban = Image.open('img/banner.png').convert('RGB').resize((H, H), Image.LANCZOS)
img.paste(ban, (W - H, 0), fade_left(ban, 260))
save(text_block(img, 'Мир аниме', 'в одном клубе', 'Каталог из 1000+ тайтлов, новости и премьеры, мини-игры и чат фанатов.', max_w=560), 'og-home.jpg')

# 2. Каталог — веер постеров справа
img = backdrop()
names = ['постер Атака титанов.jpg', 'постер Магическая битва.jpeg', 'постер клинок рассекающий демонов.jpeg', 'постер Тетрадь смерти.jpg']
pw, ph = 250, 360
layer = Image.new('RGBA', (W, H), (0, 0, 0, 0))
for i, n in enumerate(names):
    p = Image.open('img/' + n).convert('RGB')
    s = max(pw / p.width, ph / p.height)
    p = p.resize((int(p.width * s) + 1, int(p.height * s) + 1), Image.LANCZOS)
    p = p.crop(((p.width - pw) // 2, (p.height - ph) // 2, (p.width - pw) // 2 + pw, (p.height - ph) // 2 + ph))
    card = Image.new('RGBA', (pw + 8, ph + 8), (*RED, 255))
    card.paste(p, (4, 4))
    rot = card.rotate((i - 1.5) * -7, expand=True, resample=Image.BICUBIC)
    shadow = Image.new('RGBA', rot.size, (0, 0, 0, 0))
    shadow.putalpha(rot.split()[3].point(lambda a: 150 if a else 0))
    shadow = shadow.filter(ImageFilter.GaussianBlur(14))
    cx, cy = 630 + i * 118, 135 + abs(i - 1.5) * 22
    layer.alpha_composite(shadow, (int(cx) + 10, int(cy) + 16))
    layer.alpha_composite(rot, (int(cx), int(cy)))
img = img.convert('RGBA')
img.alpha_composite(layer)
total = len(json.load(open('data/anime.json', encoding='utf-8'))['anime'])
save(text_block(img, 'Каталог аниме', None, f'{total} тайтлов: жанры, постеры, описания и подборки на любой вкус.', max_w=560), 'og-catalog.jpg')

# 3. Угадайка — обложка опенингов
img = backdrop()
cov = Image.open('img/quiz-opening-cover.jpg').convert('RGB')
# крупный план глаза — без надписи с обложки, которая обрезалась бы по краю
cov = cov.resize((int(cov.width * 1.6), int(cov.height * 1.6)), Image.LANCZOS)
cx = int(cov.width * 0.66)
cov = cov.crop((cx - 380, 0, cx + 380, H))
img.paste(cov, (W - 760, 0), fade_left(cov, 340))
save(text_block(img, 'Угадайка', 'опенинги и постеры', 'Раунд дня, комбо до ×3 и таблица лидеров. Узнаете аниме за 20 секунд?', max_w=640), 'og-quiz.jpg')
