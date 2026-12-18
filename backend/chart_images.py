"""PNG charts for read-only market research."""
import base64
import struct
import sys
import zlib


def _draw_study_paths(pixels, width, height, candles, centers, paths):
    """Draw each study at its measured coordinates on its own vertical scale."""
    import cairo
    import numpy as np

    # Cairo's RGB24 uses a native-endian 32-bit word per pixel (0x00RRGGBB).
    buffer = np.zeros((height, width, 4), dtype=np.uint8)
    rgb = buffer[:, :, 2::-1] if sys.byteorder == 'little' else buffer[:, :, 1:]
    rgb[:] = np.asarray(pixels[:height]).reshape(height, width, 3)
    surface = cairo.ImageSurface.create_for_data(buffer, cairo.FORMAT_RGB24, width, height)
    ctx = cairo.Context(surface)
    ctx.set_antialias(cairo.ANTIALIAS_BEST)
    ctx.set_line_join(cairo.LINE_JOIN_ROUND)
    ctx.set_line_cap(cairo.LINE_CAP_ROUND)
    for key, color, line_width, project in paths:
        ctx.set_source_rgb(*(channel / 255 for channel in color))
        ctx.set_line_width(line_width)
        for x, bar in zip(centers, candles):
            value = bar.get(key)
            if value is None:
                ctx.new_sub_path()
                continue
            y = project(value)
            if not ctx.has_current_point():
                ctx.move_to(x, y)
            # A round cap also makes an isolated valid observation visible.
            ctx.line_to(x, y)
        ctx.stroke()
    surface.flush()
    pixels[:height] = [row.tobytes() for row in rgb]


def chart_png(candles, resistance=None, *, volume=False):
    """Render aligned price candles, optional SMA overlays and bar volume."""
    width, price_height = 384, 216
    indicator_chart = 'mansfield_rs' in candles[-1]
    strength_pane = volume and indicator_chart
    volume_top = price_height + (64 if strength_pane else 0)
    height = volume_top + (64 if volume else 0)
    pixels = [bytearray(b'\xf6\xf4\xed' * width) for _ in range(height)]

    def rectangle(left, top, right, bottom, color):
        span = color * (right - left + 1)
        for y in range(top, bottom + 1):
            pixels[y][left * 3:(right + 1) * 3] = span

    # Match the app's SMA strokes and draw the wider line beneath the narrow one.
    studies = (('sma200', b'\x28\x46\xa8', 2, not indicator_chart), ('sma50', b'\x3a\x60\xd0', 1, False))
    averages = [bar[key] for bar in candles for key, _, _, _ in studies if bar.get(key) is not None]
    low = min([bar['low'] for bar in candles] + averages)
    high = max([bar['high'] for bar in candles] + averages)
    spread = high - low or high * .01

    def y_for(value, *, snap=True):
        offset = (value - low) / spread * (price_height - 33)
        return price_height - 17 - (round(offset) if snap else offset)

    for y in range(16, price_height, (price_height - 32) // 4):
        rectangle(0, y, width - 1, y, b'\xe3\xe1\xd7')
    if resistance is not None and low <= resistance <= high:
        y = y_for(resistance)
        for x in range(0, width - 3, 8):
            rectangle(x, y, x + 3, y, b'\x8a\x76\x60')
    step = (width - 24) / len(candles)
    body = min(9, max(2, round(step / 3)))
    centers = [12 + (index + .5) * step for index in range(len(candles))]
    positions = [round(x) for x in centers]
    for x, bar in zip(positions, candles):
        start, end = y_for(bar['open']), y_for(bar['close'])
        color = b'\x19\x7d\x66' if bar['close'] >= bar['open'] else b'\xa5\x49\x55'
        rectangle(x, y_for(bar['high']), x + 1, y_for(bar['low']), color)
        rectangle(x - body, min(start, end), x + body, max(start, end), color)

    if volume:
        rectangle(0, volume_top, width - 1, volume_top, b'\xb0\xb3\xaa')
        maximum = max((bar.get('volume') or 0 for bar in candles), default=0)
        bottom = height - 6
        for x, bar in zip(positions, candles):
            shares = bar.get('volume')
            if shares is not None and shares > 0:
                size = max(1, round(52 * shares / maximum))
                color = b'\x60\x8b\x78' if bar['close'] >= bar['open'] else b'\xa3\x6f\x7e'
                rectangle(x - body, bottom - size + 1, x + body, bottom, color)

    paths = []
    if indicator_chart and averages:
        def sma_y(value):
            return y_for(value, snap=False)

        paths.extend((key, color, line_width, sma_y) for key, color, line_width, _ in studies)
    if not indicator_chart:
        # Earlier decision images can be reconstructed from these original pixel strokes.
        for key, color, stroke_width, dashed in studies:
            before, after = stroke_width // 2, (stroke_width - 1) // 2
            previous = None
            for x, bar in zip(positions, candles):
                value = bar.get(key)
                if value is None:
                    previous = None
                    continue
                y = y_for(value)
                if previous is None:
                    rectangle(x - before, y - before, x + after, y + after, color)
                else:
                    left, start = previous
                    steps = max(x - left, abs(y - start))
                    for index in range(1, steps + 1):
                        column = round(left + (x - left) * index / steps)
                        if not dashed or column % 12 < 8:
                            row = round(start + (y - start) * index / steps)
                            rectangle(column - before, row - before, column + after, row + after, color)
                previous = (x, y)

    if strength_pane:
        middle = price_height + 32
        rectangle(0, price_height, width - 1, price_height, b'\xb0\xb3\xaa')
        for x in range(0, width - 3, 8):
            rectangle(x, middle, x + 3, middle, b'\xb0\xb3\xaa')
        extent = max((abs(bar['mansfield_rs']) for bar in candles if bar.get('mansfield_rs') is not None), default=None)
        if extent is not None:
            def strength_y(value):
                # The zero guide occupies one raster row, centered half a pixel below its top.
                return middle + .5 - (value / extent * 26 if extent else 0)

            paths.append(('mansfield_rs', b'\x18\x57\x48', 2, strength_y))

    if paths:
        _draw_study_paths(pixels, width, volume_top, candles, centers, paths)

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    scanlines = b''.join(b'\x00' + row for row in pixels)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(scanlines)) + chunk(b'IEND', b''))


def chart_url(candles, resistance=None, *, volume=False):
    image = chart_png(candles, resistance, volume=volume)
    return 'data:image/png;base64,' + base64.b64encode(image).decode('ascii')
