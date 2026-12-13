"""PNG charts for read-only market research."""
import base64
import struct
import zlib


def chart_png(candles, resistance=None, *, volume=False):
    """Render aligned price candles, optional SMA overlays and bar volume."""
    width, price_height = 384, 216
    height = price_height + (64 if volume else 0)
    pixels = [bytearray(b'\xf6\xf4\xed' * width) for _ in range(height)]

    def rectangle(left, top, right, bottom, color):
        span = color * (right - left + 1)
        for y in range(top, bottom + 1):
            pixels[y][left * 3:(right + 1) * 3] = span

    # Match the app's SMA strokes and draw the wider line beneath the narrow one.
    studies = (('sma200', b'\x28\x46\xa8', 2, True), ('sma50', b'\x3a\x60\xd0', 1, False))
    averages = [bar[key] for bar in candles for key, _, _, _ in studies if bar.get(key) is not None]
    low = min([bar['low'] for bar in candles] + averages)
    high = max([bar['high'] for bar in candles] + averages)
    spread = high - low or high * .01

    def y_for(value):
        return price_height - 17 - round((value - low) / spread * (price_height - 33))

    for y in range(16, price_height, (price_height - 32) // 4):
        rectangle(0, y, width - 1, y, b'\xe3\xe1\xd7')
    if resistance is not None and low <= resistance <= high:
        y = y_for(resistance)
        for x in range(0, width - 3, 8):
            rectangle(x, y, x + 3, y, b'\x8a\x76\x60')
    step = (width - 24) / len(candles)
    body = min(9, max(2, round(step / 3)))
    positions = [round(12 + (index + .5) * step) for index in range(len(candles))]
    for x, bar in zip(positions, candles):
        start, end = y_for(bar['open']), y_for(bar['close'])
        color = b'\x19\x7d\x66' if bar['close'] >= bar['open'] else b'\xa5\x49\x55'
        rectangle(x, y_for(bar['high']), x + 1, y_for(bar['low']), color)
        rectangle(x - body, min(start, end), x + body, max(start, end), color)

    if volume:
        rectangle(0, price_height, width - 1, price_height, b'\xb0\xb3\xaa')
        maximum = max((bar.get('volume') or 0 for bar in candles), default=0)
        bottom = height - 6
        for x, bar in zip(positions, candles):
            shares = bar.get('volume')
            if shares is not None and shares > 0:
                size = max(1, round(52 * shares / maximum))
                color = b'\x60\x8b\x78' if bar['close'] >= bar['open'] else b'\xa3\x6f\x7e'
                rectangle(x - body, bottom - size + 1, x + body, bottom, color)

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

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    scanlines = b''.join(b'\x00' + row for row in pixels)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(scanlines)) + chunk(b'IEND', b''))


def chart_url(candles, resistance=None, *, volume=False):
    image = chart_png(candles, resistance, volume=volume)
    return 'data:image/png;base64,' + base64.b64encode(image).decode('ascii')
