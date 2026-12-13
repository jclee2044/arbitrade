"""Labeled candles, volume and requested indicator panes for multimodal tool output."""
import base64
from datetime import datetime
from io import BytesIO
from backend.provider_history import MARKET_ZONE

COLORS = ('#315bba', '#ac5625', '#5946a2', '#26766f', '#97486e', '#4a6a26')


def format_value(value):
    if abs(value) >= 1_000_000:
        return f'{value/1_000_000:.2f}M'
    if abs(value) >= 10_000:
        return f'{value/1_000:.1f}K'
    return f'{value:.2f}'


def render_chart(ticker, timeframe, bars, studies):
    import cairo
    width = max(640, min(1280, len(bars) * 7 + 93))
    left, right = 14, width - 79
    overlays = [i for i, study in enumerate(studies) if study['pane'] == 'price']
    price_top = 72 if len(overlays) > 3 else 57
    price_bottom = 225
    separate = [i for i,s in enumerate(studies) if s['pane'] != 'price']
    separate.sort(key=lambda i: not studies[i]['label'].startswith('Mansfield'))
    height = 325 + 77 * len(separate)
    surface = cairo.ImageSurface(cairo.FORMAT_RGB24, width, height)
    ctx = cairo.Context(surface)

    def color(hex_value):
        ctx.set_source_rgb(*(int(hex_value[i:i+2],16)/255 for i in (1,3,5)))

    def line(x,y,x2,y2,ink,weight=1):
        color(ink)
        ctx.set_line_width(weight)
        ctx.move_to(x,y)
        ctx.line_to(x2,y2)
        ctx.stroke()

    def text(x,y,caption,ink='#263e3a',size=12):
        color(ink)
        ctx.set_font_size(size)
        ctx.move_to(x,y)
        ctx.show_text(caption)

    color('#fafaf6')
    ctx.paint()
    ctx.select_font_face('sans-serif')
    text(left,20,f'{ticker}   {timeframe}   |   Completed regular-session bars', size=15)
    step = (right-left) / len(bars)
    xs = [left+(i+.5)*step for i in range(len(bars))]
    prices = [v for b in bars for v in (b['high'],b['low'])]
    for study in studies:
        if study['pane']=='price':
            prices.extend(v for v in study['values'] if v is not None)

    def axis(values, top, bottom):
        lo, hi = min(values), max(values)
        if hi == lo:
            pad = max(abs(hi)*.001, .01)
            lo, hi = lo-pad, hi+pad
        def project(v):
            return bottom-(v-lo)/(hi-lo)*(bottom-top)
        for v in (lo,(lo+hi)/2,hi):
            y = project(v)
            line(left,y,right,y,'#d6dfd9')
            text(right+5,y+4,format_value(v),size=10)
        return project

    def curve(values, project, ink):
        previous = None
        for x,v in zip(xs,values):
            if v is None:
                previous = None
                continue
            y = project(v)
            if previous:
                line(*previous,x,y,ink,1.6)
            else:
                line(x-1,y,x+1,y,ink,2)
            previous = (x,y)

    y = axis(prices, price_top, price_bottom)
    volume_offset = 77 * len(separate)
    vol_top, vol_bottom = 254 + volume_offset, 296 + volume_offset
    peak = max((b.get('volume') or 0 for b in bars),default=0)
    text(left,vol_top-5,'Volume (shares)' if peak else 'Volume (shares) · unavailable')
    if peak:
        text(right+5,vol_top+4,format_value(peak),size=10)
    line(left,vol_bottom,right,vol_bottom,'#cbd4cf')
    for x,b in zip(xs,bars):
        ink = '#18785e' if b['close']>=b['open'] else '#a34757'
        line(x,y(b['high']),x,y(b['low']),ink)
        color(ink)
        body = min(10,step*.65)
        ctx.rectangle(x-body/2,min(y(b['open']),y(b['close'])),body,max(1,abs(y(b['open'])-y(b['close']))))
        ctx.fill()
        if b.get('volume'):
            h = max(1,(vol_bottom-vol_top)*b['volume']/peak)
            ctx.rectangle(x-body/2,vol_bottom-h,body,h)
            ctx.fill()

    for i,study in enumerate(studies):
        values = study['values']
        known = [v for v in values if v is not None]
        caption = study['label'] + ('' if known else ' · unavailable')
        strength = study['label'].startswith('Mansfield')
        ink = '#185748' if strength else COLORS[i]
        if study['pane']=='price':
            row, column = divmod(overlays.index(i), 3)
            text(left + column * 182, 41 + row * 15, caption, ink, 10)
            curve(values,y,ink)
        else:
            top = 247 + 77 * separate.index(i)
            text(left,top,caption + (' (%)' if strength else ''),ink)
            if known:
                if strength:
                    extent = max(max(abs(v) for v in known), .01)
                    project = axis([-extent, extent], top+8, top+53)
                    ctx.set_dash([4, 3])
                    line(left,project(0),right,project(0),'#647a6e')
                    ctx.set_dash([])
                else:
                    project = axis(known, top+8, top+53)
                curve(values,project,ink)
    def label(t):
        return datetime.fromisoformat(t).astimezone(MARKET_ZONE).strftime('%b %d %H:%M ET') if 'T' in t else t
    text(left,height-6,label(bars[0]['time']),size=11)
    if len(bars) > 60:
        for i in (len(bars) // 4, len(bars) // 2, 3 * len(bars) // 4):
            caption = label(bars[i]['time'])
            text(xs[i] - ctx.text_extents(caption).width / 2, height-6, caption, size=11)
    if len(bars) > 1:
        text(right-106,height-6,label(bars[-1]['time']),size=11)
    image = BytesIO()
    surface.write_to_png(image)
    return 'data:image/png;base64,'+base64.b64encode(image.getvalue()).decode('ascii')
