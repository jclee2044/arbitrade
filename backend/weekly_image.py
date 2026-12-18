"""Read bounded price and volume intervals from Arbitrade's labeled weekly PNG format."""
from functools import lru_cache
from io import BytesIO
from statistics import fmean
import re

import cairo
import numpy as np

from backend.command_chart_image import COLORS

BG = (250, 250, 246)
TEXT = (38, 62, 58)
UP = (24, 120, 94)
DOWN = (163, 71, 87)


def pixels(surface):
    # Cairo RGB24 is a native-endian word with blue in its least significant byte.
    words = np.frombuffer(surface.get_data(), np.uint32).reshape(surface.get_height(), surface.get_stride() // 4)
    return words[:, :surface.get_width()] & 0xffffff


def label(s, size, width, height, baseline, color=TEXT):
    surface = cairo.ImageSurface(cairo.FORMAT_RGB24, width, height)
    ctx = cairo.Context(surface)
    ctx.set_source_rgb(*(v / 255 for v in BG))
    ctx.paint()
    ctx.set_source_rgb(*(v / 255 for v in color))
    ctx.select_font_face('sans-serif')
    ctx.set_font_size(size)
    ctx.move_to(0, baseline)
    ctx.show_text(s)
    return pixels(surface), round(ctx.text_extents(s).x_advance)


@lru_cache(maxsize=16)
def glyph(char):
    ink, advance = label(char, 10, 14, 18, 12)
    return ink[:, :advance]


def tick(image, x, y):
    row = image[y-8:y+10, x:]
    chars = ''
    for _ in range(12):
        for char in '0123456789.KM':
            sample = glyph(char)
            width = sample.shape[1]
            if np.array_equal(row[:, :width], sample):
                chars += char
                row = row[:, width:]
                break
        else:
            break
    if not re.fullmatch(r'\d+\.\d{1,2}[KM]?', chars) or not np.all(row == 0xfafaf6):
        return None
    return float(chars.rstrip('KM')) * (1000 if chars.endswith('K') else 1e6 if chars.endswith('M') else 1)


def coverage(rgb, ink):
    # Ignore studies and grid lines. Only ink matching the candle palette contributes.
    delta = np.array(ink) - BG
    fraction = ((rgb - BG) @ delta) / (delta @ delta)
    error = np.abs(rgb - (BG + fraction[..., None] * delta)).max(axis=-1)
    return np.where((error < 4) & (fraction > .13), fraction, 0)


def average_trend(image, n, step, top, price, close, error):
    color = tuple(bytes.fromhex(COLORS[0][1:]))
    for caption in ('30-week SMA', 'SMA 30 (1w)', 'SMA 30 (chart)'):
        rendered, _ = label(caption, 10, 178, 17, 12, color)
        if np.array_equal(rendered, image[29:46, 14:192]):
            break
    else:
        return ''
    averages = []
    for index in (n-5, n-1):
        x = int(14+(index+.5)*step)
        strip = image[top-1:227, x-1:x+1]
        rgb = np.stack([(strip >> shift) & 255 for shift in (16,8,0)], axis=-1).astype(float)
        line = np.flatnonzero(coverage(rgb, color).max(axis=1) > .35)
        if not len(line) or line[-1]-line[0] > 4:
            return ''
        averages.append(price(top-1+float(np.median(line))+.5))
    older, latest = averages
    if close-error > latest+error and latest-error > older+error:
        return f'The close is above a rising 30-week SMA near {latest:.2f}, supporting a stock-level long. '
    if close+error < latest-error and latest+error < older-error:
        return f'The close is below a falling 30-week SMA near {latest:.2f}, supporting a stock-level short. '
    return ''


def weekly_image_reading(raw, capture):
    n = capture.visible_candles
    if capture.interval != '1w' or not 14 <= n <= 140:
        return None
    # The caller already validated the PNG. Inspect its dimensions before decoding another full image.
    width, height = int.from_bytes(raw[16:20]), int.from_bytes(raw[20:24])
    right = width - 79
    step = (right - 14) / n
    if width != max(640, min(1280, n*7 + 93)) or height < 325 or (height-325) % 77 or step < 7:
        return None
    try:
        surface = cairo.ImageSurface.create_from_png(BytesIO(raw))
    except cairo.Error:
        return None
    image = pixels(surface)
    title, _ = label(f'{capture.ticker}   1w   |   Completed regular-session bars', 15, right-14, 26, 20)
    if not np.array_equal(image[:26, 14:right], title):
        return None
    low = tick(image, right+5, 225)
    top = 57 if tick(image, right+5, 57) is not None else 72
    high = tick(image, right+5, top)
    mid = tick(image, right+5, round((225+top)/2))
    if not high or not low or not mid or high <= low or abs(mid-(high+low)/2) > max(.012, high*.001):
        return None
    unit = (high-low)/(225-top)
    # Include half a tick-label rounding unit where the renderer abbreviates the axis.
    price_error = 1.6*unit + (.005 if high < 10000 else 50 if high < 1e6 else 5000)
    def price(y):
        return high - (y-top)*unit

    vol_bottom = height - 29
    bars = []
    for i in range(n-14, n):
        x = int(14 + (i+.5)*step)
        area = image[:, x-2:x+3]
        rgb = np.stack([(area >> shift) & 255 for shift in (16,8,0)], axis=-1).astype(float)
        masks = [coverage(rgb, ink) for ink in (UP, DOWN)]
        scores = [mask[top-1:227].sum() for mask in masks]
        up = scores[0] > scores[1]
        mask = masks[0 if up else 1]
        candle = mask[:227]
        wick = np.flatnonzero(candle[top-1:].max(axis=1) > .18) + top-1
        body = np.flatnonzero((candle[top-1:] > .25).sum(axis=1) >= 3) + top-1
        if not len(wick) or not len(body):
            return None
        volume = mask[vol_bottom-42:vol_bottom].mean(axis=1).sum()
        bars.append(dict(high=price(wick[0]+.5), low=price(wick[-1]+.5),
                         close=price((body[0] if up else body[-1])+.5), volume=volume if volume > 1.5 else None))
    latest, previous = bars[-1], bars[-2]

    def participation(index, *, long=True):
        rows = bars[:index+1]
        if any(b['volume'] is None for b in rows[-12:]):
            return None
        v = [b['volume'] for b in rows[-13:]]
        # Allow half a raster row on each side of the volume comparisons.
        if v[-1]-.5 >= 2*(fmean(v[-5:-1])+.5):
            return f'a volume surge of about {v[-1]/fmean(v[-5:-1]):.2f}× the preceding four-bar mean'
        if v[-1]-.5 > v[-2]+.5:
            for n, label in [(3, 'three'), (4, 'four')]:
                if n == 4 and (not long or len(v) < 13 or v[0] is None):
                    continue
                recent = fmean(v[-n-1:-1])
                prior = fmean(v[-n-9:-n-1])
                if recent-.5 >= 2*(prior+.5):
                    return (f'a prior {label}-week mean of about {recent/prior:.2f}× the preceding '
                            f'eight-bar mean and a further weekly increase of about {(v[-1]/v[-2]-1)*100:.1f}%')
        return None

    def bounds(index):
        rows = bars[index-12:index]
        return max(b['high'] for b in rows), min(b['low'] for b in rows)

    ceiling, floor = bounds(13)
    old_ceiling, _ = bounds(12)
    close, err = latest['close'], price_error
    detail = (f'Calibrated weekly chart pixels (approximate): last close {close:.2f}, preceding ceiling '
              f'{ceiling:.2f}, floor {floor:.2f}; individual prices have about ±{err:.2f} resolution. ')
    detail += average_trend(image, n, step, top, price, close, err)
    volumes = [b['volume'] for b in bars[-5:]]
    if all(volumes):
        detail += f'Latest volume is approximately {volumes[-1]/fmean(volumes[:-1]):.2f}× the preceding four-bar mean. '
    else:
        detail += 'The latest-to-prior-four volume comparison cannot be measured. '
    if (previous['close']-err > old_ceiling+err and participation(12)
            and latest['low']-err <= old_ceiling+err and latest['low']+err >= old_ceiling-err
            and close-err >= old_ceiling+err and close+err < (old_ceiling-err)*1.05
            and latest['volume'] and all(b['volume'] for b in bars[-5:-1])
            and latest['volume']+.5 < min(previous['volume']-.5, fmean(b['volume'] for b in bars[-5:-1])-.5)):
        return detail + (f'The prior volume-backed break cleared an earlier ceiling near {old_ceiling:.2f}. '
                         'The latest low tested that level within pixel resolution, closed above it and volume contracted. '
                         'A quiet long retest qualifies in a rising trend. The exact intrabar undercut is unresolved.')
    if close-err > ceiling+err or close+err < floor-err:
        up = close > ceiling
        pivot = ceiling if up else floor
        if close-err > (pivot+err)*1.05 or close+err < (pivot-err)*.95:
            return detail + 'The close is extended beyond the 5% entry band. Wait.'
        volume_basis = participation(13, long=up)
        if close+err <= (pivot-err)*1.05 and close-err >= (pivot+err)*.95 and volume_basis:
            side = 'long' if up else 'short'
            return detail + (f'The close is about {abs(close/pivot-1)*100:.1f}% from the pivot and inside the 5% band '
                             f'even after pixel uncertainty. The {side} break is confirmed by {volume_basis}. '
                             'This is a qualifying setup in an aligned visible trend.')
        return detail + ('Recent volume is unavailable. ' if latest['volume'] is None else '') + 'The entry band or participation test is unconfirmed. Wait.'
    if latest['high']-err > ceiling+err and close+err < ceiling-err:
        return detail + f'The high near {latest["high"]:.2f} probed above resistance, but the close returned inside. Wait.'
    if latest['low']+err < floor-err and close-err > floor+err:
        return detail + f'The low near {latest["low"]:.2f} probed below support, but the close recovered. Wait.'
    return detail + 'The close does not establish a fresh break at this resolution. Wait for a confirmed setup.'
