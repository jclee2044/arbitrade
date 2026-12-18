"""Build private page and caption metadata, including sparse and vector chart pages."""

from contextlib import contextmanager
import hashlib
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

import cairo
import gi

gi.require_version('Poppler', '0.18')
from gi.repository import Poppler

from backend.book_figures import FIGURE, figure_id, render_page


@contextmanager
def staged_original(pdf, folder):
    folder.mkdir(parents=True, mode=0o700, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=folder, suffix='.pdf') as copy:
        with pdf.open('rb') as source:
            shutil.copyfileobj(source, copy)
        copy.flush()
        copy.seek(0)
        digest = hashlib.file_digest(copy, 'sha256').hexdigest()
        yield Path(copy.name), digest


def keep_original(copy, destination):
    try:
        os.link(copy, destination)
    except FileExistsError:
        with destination.open('rb') as existing:
            if hashlib.file_digest(existing, 'sha256').hexdigest() != destination.stem:
                raise ValueError('The existing private PDF failed its content check.')


INK = bytes(int(value < 105) for value in range(256))


def has_graphic(page):
    # Mask the selectable text before counting ink, so vector-only charts also qualify.
    width, height = page.get_size()
    scale = 400 / max(width, height)
    sw, sh = math.ceil(width * scale), math.ceil(height * scale)
    surface = cairo.ImageSurface(cairo.FORMAT_RGB24, sw, sh)
    draw = cairo.Context(surface)
    draw.set_source_rgb(1, 1, 1)
    draw.paint()
    draw.save()
    draw.scale(scale, scale)
    page.render(draw)
    draw.restore()
    area = Poppler.Rectangle()
    area.x2, area.y2 = width, height
    region = page.get_selected_region(scale, Poppler.SelectionStyle.GLYPH, area)
    draw.set_source_rgb(1, 1, 1)
    for index in range(region.num_rectangles()):
        rect = region.get_rectangle(index)
        draw.rectangle(rect.x - 1, rect.y - 1, rect.width + 2, rect.height + 2)
    draw.fill()
    surface.flush()
    green = bytes(surface.get_data())[1::4]
    dark_pixels = green.translate(INK).count(1)
    return dark_pixels > sw * sh * 0.004


def page_captions(text):
    captions = []
    for line in map(str.strip, text.splitlines()):
        match = FIGURE.match(line)
        if not match:
            continue
        tail = line[match.end():].strip()
        # Exclude running prose such as "Chart 3-3 shows..." and lists of figures with dot leaders.
        if re.match(r'^(?:[,;)]|shows?\b|illustrates?\b|is\b|was\b|depicts?\b|provides?\b)', tail, re.I) or '....' in tail:
            continue
        captions.append(line[:240])
    return captions


def inline_images(page):
    width, height = page.get_size()
    return [m.area for m in page.get_image_mapping()
            if (m.area.x2 - m.area.x1) / width > 0.20 and (m.area.y2 - m.area.y1) / height > 0.10
            and (m.area.x2 - m.area.x1) * (m.area.y2 - m.area.y1) < width * height * 0.90]


def grimes_figure_page(document, index, line, images):
    # The supplied layout places the caption above the figure. The typesetter
    # sometimes moved the image alone to the top of the next PDF page.
    page = document.get_page(index)
    match = FIGURE.match(line)
    bounds = page.find_text_with_options(match[0], Poppler.FindFlags.CASE_SENSITIVE)
    if not bounds:
        return index
    height = page.get_size()[1]
    bottoms = [height - rect.y1 for rect in bounds]
    if any(-4 <= box.y1 - bottom <= 80 for box in images[index] for bottom in bottoms):
        return index
    if index + 1 < len(images) and any(box.y1 < 0.22 * document.get_page(index + 1).get_size()[1]
                                       for box in images[index + 1]):
        return index + 1
    return index


def catalogue(pdf, book):
    document = Poppler.Document.new_from_file(pdf.resolve().as_uri(), None)
    layout = subprocess.run(['pdftotext', '-layout', '-enc', 'UTF-8', str(pdf), '-'],
                            capture_output=True, text=True, check=True, timeout=180).stdout.split('\f')
    images = [inline_images(document.get_page(i)) for i in range(document.get_n_pages())]
    pages, captions = [], []
    for index in range(document.get_n_pages()):
        text = layout[index].strip()
        graphic = bool(images[index]) or has_graphic(document.get_page(index))
        if graphic and len(text.split()) < 12:
            result = subprocess.run(['tesseract', 'stdin', 'stdout', '-l', 'eng', '--psm', '11'],
                                    input=render_page(pdf, index + 1), capture_output=True, check=True, timeout=45)
            recognized = result.stdout.decode().strip()
            if recognized and recognized.casefold() != text.casefold():
                text += '\nOCR from original page:\n' + recognized
        for line in page_captions(text):
            target = index
            if book == 'grimes' and line.startswith('FIGURE'):
                target = grimes_figure_page(document, index, line, images)
            captions.append((target, index, line))
        pages.append((text.strip(), graphic, [], set()))
    for target, origin, line in captions:
        _, graphic, lines, labels = pages[target]
        first = FIGURE.match(line)
        printed_heading = first[1].isupper() or not line[first.end():].strip()
        if graphic or printed_heading or line.lower().startswith('table'):
            for match in FIGURE.finditer(line):
                labels.add(figure_id(match))
            if target != origin:
                line += f' (caption PDF p. {origin + 1})'
            if line not in lines:
                lines.append(line)
    pages = [(body, graphic or bool(labels), '\n'.join(lines), labels)
             for body, graphic, lines, labels in pages]
    return pages


def store_catalogue(db, book, digest, pages):
    db.execute('CREATE TABLE IF NOT EXISTS book_originals (book TEXT PRIMARY KEY, digest TEXT NOT NULL)')
    db.execute('''CREATE TABLE IF NOT EXISTS figure_labels
                  (book TEXT, label TEXT, page INTEGER, PRIMARY KEY(book,label,page))''')
    db.execute("""CREATE VIRTUAL TABLE IF NOT EXISTS figure_pages USING fts5(
        book UNINDEXED, page UNINDEXED, visual UNINDEXED, caption, body, nearby, tokenize='porter unicode61')""")
    db.execute('DELETE FROM figure_pages WHERE book=?', (book,))
    db.execute('DELETE FROM figure_labels WHERE book=?', (book,))
    db.execute('INSERT OR REPLACE INTO book_originals VALUES (?,?)', (book, digest))
    for i, (body, visual, caption, labels) in enumerate(pages):
        tail = pages[i - 1][0].split()[-85:] if i else []
        head = pages[i + 1][0].split()[:85] if i + 1 < len(pages) else []
        # Covers and front matter remain addressable by exact PDF page.
        searchable = int(visual and i > 0 and 'intentionally left blank' not in body.lower())
        db.execute('INSERT INTO figure_pages VALUES (?,?,?,?,?,?)',
                   (book, i + 1, searchable, caption, body, ' '.join([*tail, *head])))
        db.executemany('INSERT INTO figure_labels VALUES (?,?,?)',
                       [(book, label, i + 1) for label in labels])
