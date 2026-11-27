"""离线生成三张亮色房间并验收；--check 只读验收。仅依赖 Pillow。"""
from argparse import ArgumentParser
from hashlib import sha256
from math import ceil, exp, sin
from pathlib import Path
from random import Random

from PIL import Image, ImageChops as C, ImageDraw, ImageFilter, ImageStat

W, H = SIZE = (2520, 900)
HERE = Path(__file__).resolve().parent
BI = Image.Resampling.BICUBIC
# 墙的暗部与受光色、桌面的暗部与受光色。照明变化不移动任何材料纹样。
LIGHT_LOOKS = {
    'carriage': ((138, 138, 135), (179, 179, 174), (103, 89, 77), (157, 139, 118)),
    'desk-lamp': ((155, 150, 145), (218, 201, 178), (120, 99, 84), (187, 155, 122)),
    'moonlight': ((143, 154, 165), (186, 203, 213), (104, 103, 102), (159, 151, 141)),
}


def noise(seed, w, h, strength, size):
    r = Random(seed)
    values = bytes(r.randrange(128-strength, 129+strength) for _ in range(w*h))
    return Image.frombytes('L', (w, h), values).resize(size, BI)


def add(base, detail):
    return C.add(base, detail, offset=-128)


def plaster():
    # 石灰浆色差、压平的刀面和细砂分三个尺度生成，不拼贴、不重复。
    pigment = add(noise(52, 44, 22, 3, SIZE), noise(311, 123, 51, 2, SIZE))
    tool = Image.new('L', SIZE, 128)
    d, r = ImageDraw.Draw(tool), Random(321)
    for _ in range(2000):
        x, y = r.randrange(-130, W+50), r.randrange(-55, H+30)
        length, drop = r.randrange(20, 120), r.randrange(-22, 16)
        belly = r.randrange(2, 11)
        d.polygon([(x, y), (x+length//3, y+drop//3-belly),
                   (x+length, y+drop), (x+length//2, y+drop//2)],
                  fill=128+r.choice((-2, -1, 1, 2)))
    pigment = add(pigment, tool.filter(ImageFilter.GaussianBlur(2)))
    return add(pigment, noise(743, 1260, 450, 2, SIZE))


# 原始 room-wide.png（1440×900）的横杆 y≈618、滚筒上沿 y≈630、纸底 y≈668。
# 桌面从两侧露出，中央由真实前景遮挡；前缘和机脚均不在镜内。
SEAM = 590
DESK = (W, H-SEAM)


def ash_wood():
    grain = add(noise(27, 35, 120, 4, DESK), noise(662, 192, 225, 2, DESK))
    # 浅木的细导管沿纹理延伸，断续且略微弯曲；不画重复板缝。
    pores = Image.new('L', DESK, 128)
    draw, r = ImageDraw.Draw(pores), Random(608)
    for _ in range(2500):
        x, y = r.randrange(-160, W), r.randrange(-4, DESK[1]+4)
        length, phase = r.randrange(16, 150), r.uniform(0, 6.28)
        draw.line([(x+t, y+2*sin(phase+t/90)) for t in range(0, length, 6)],
                  fill=r.choice((121, 124, 126, 130)))
    return add(grain, pores.filter(ImageFilter.GaussianBlur(.65)))


def blend(dark, light, mask):
    return Image.composite(Image.new('RGB', mask.size, light),
                           Image.new('RGB', mask.size, dark), mask)


def render(name, palette, wall_grain, wood_grain):
    wall_dark, wall_lit, wood_dark, wood_lit = palette
    # 入射光来自镜头这一侧；只刻画宽缓的漫反射，不把光源形状投到墙上。
    cx, cy = {'desk-lamp': (.43, .65), 'moonlight': (.52, .16),
              'carriage': (.5, .48)}[name]
    light = Image.new('L', (252, 90))
    light.putdata([round(255*(.10+.78*exp(-((x/251-cx)/.53)**2-((y/89-cy)/1.13)**2)))
                   for y in range(90) for x in range(252)])
    light = light.resize(SIZE, BI)
    im = add(blend(wall_dark, wall_lit, light), wall_grain.convert('RGB'))
    desk = add(blend(wood_dark, wood_lit, light.crop((0, SEAM, W, H))), wood_grain.convert('RGB'))
    # 墙桌相接的环境遮蔽只随接缝衰减，不包含纸或打字机的投影。
    contact = Image.new('L', (1, H))
    contact.putdata([round((6 if y < SEAM else 4)*exp(-abs(y-SEAM)/(8 if y < SEAM else 5)))
                     for y in range(H)])
    im.paste(desk, (0, SEAM))
    im = C.subtract(im, contact.resize(SIZE, Image.Resampling.NEAREST).convert('RGB'))
    out = HERE / f'room-light-{name}.webp'
    im.save(out, 'WEBP', quality=96, method=6)
    print(f'{out.name}: {W}x{H}, {out.stat().st_size} bytes')


DARK_HASH = {
    'carriage': 'cce8067e36bccb2537555e2dbd0c6444a52b110e55d1d1ecec5ecfc5b2cb856b',
    'desk-lamp': '7b80426635980d969aeeea8202abcae9960f82593ef5758ea46b3c9e2091417c',
    'moonlight': '7cc50dec4524cceec97445ed6c48e9a9051c8fa9ea5bd03eea0d71180c39cdaf',
}


def percentiles(region):
    hist = region.histogram()
    total = sum(hist)
    values = []
    for fraction in (.05, .50, .95):
        n = ceil(total * fraction)
        for value, count in enumerate(hist):
            n -= count
            if n <= 0:
                values.append(value)
                break
    return values


def check():
    errors, medians = [], {}
    paper = Image.new('RGB', (1, 1), '#eee6d5').convert('L').getpixel((0, 0))
    for name, digest in DARK_HASH.items():
        dark = HERE / f'room-{name}.webp'
        if sha256(dark.read_bytes()).hexdigest() != digest:
            errors.append(f'{dark.name}: SHA-256 changed')
        with Image.open(dark) as old:
            old_wall = percentiles(old.crop((0, 0, W, 590)).convert('L'))
            if old_wall[0] >= 140:
                errors.append(f'{name}: dark control unexpectedly meets light threshold')
        path = HERE / f'room-light-{name}.webp'
        print(f'{name}: dark wall P05={old_wall[0]} (light requires >=140)')
        if not path.is_file():
            errors.append(f'{path.name}: missing')
            continue
        with Image.open(path) as im:
            if im.format != 'WEBP' or im.size != (2520, 900):
                errors.append(f'{name}: format/size {im.format} {im.size}')
                continue
            y = im.convert('L')  # 8 位 sRGB 加权明度，与棉浆纸使用相同计算方式。
            wall, desk = [percentiles(y.crop(box)) for box in ((0, 0, W, 590), (0, 590, W, H))]
            medians[name] = wall[1]
            rgb = ImageStat.Stat(im.convert('RGB').crop((0, 0, W, 590))).mean
            tint = rgb[0] - rgb[2]
            gaps = []
            for x in (W//6, W//2, 5*W//6):
                rows = y.crop((x-64, 0, x+64, H)).resize((1, H), Image.Resampling.BOX)
                gaps.append(max(range(1, H), key=lambda j: rows.getpixel((0, j-1)) - rows.getpixel((0, j))))
            print(f'  wall P05/50/95={wall}, wood={desk}, paper-P95={paper-wall[2]}, R-B={tint:.1f}, seam={gaps}')
            if not (wall[0] >= 140 and desk[0] >= 95 and wall[1]-desk[1] >= 20 and paper-wall[2] >= 22):
                errors.append(f'{name}: light material or paper contrast')
            if not {'carriage': abs(tint) <= 8, 'desk-lamp': tint >= 14, 'moonlight': tint <= -12}[name]:
                errors.append(f'{name}: wall hue')
            if gaps != [590, 590, 590]:
                errors.append(f'{name}: displaced wall/desk boundary')
    if len(medians) == 3 and medians['carriage'] + 8 > min(medians['desk-lamp'], medians['moonlight']):
        errors.append('carriage wall should be the dimmest')
    if errors:
        raise SystemExit('\n'.join(errors))
    print('PASS: light rooms and original dark SHA-256')


if __name__ == '__main__':
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='只验收现有资源，不写文件')
    args = parser.parse_args()
    if not args.check:
        wall, wood = plaster(), ash_wood()
        for name, palette in LIGHT_LOOKS.items():
            render(name, palette, wall, wood)
    check()
