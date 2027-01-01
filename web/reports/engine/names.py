"""Read gold Battle Details nameplates at the scanner's normalized width."""

import base64
from functools import lru_cache
import io
import unicodedata

import cv2
import numpy as np
from PIL import Image

from ocr import ocr


def ink(image):
    red = np.asarray(image.getchannel("R"), dtype=np.float32)
    return np.clip((red - 186) * 4, 0, 255).astype(np.uint8)


class Nameplate:
    def __init__(self):
        self.samples = []

    def add(self, crop):
        if len(self.samples) >= 7:
            return
        mask = ink(crop)
        if np.count_nonzero(mask > 100) < 60:
            return
        if self.samples:
            # The top edge of a scrolling card can move by a few pixels.
            ref = ink(self.samples[0])[6:-6, 6:-6]
            _, q, _, (x, y) = cv2.minMaxLoc(
                cv2.matchTemplate(mask, ref, cv2.TM_CCORR_NORMED)
            )
            if q < 0.79:
                return
            crop = crop.crop((x - 6, y - 6, x - 6 + crop.width, y - 6 + crop.height))
        self.samples.append(crop)

    def image(self):
        return Image.fromarray(
            np.median(np.stack(self.samples), axis=0).astype(np.uint8)
        )

    def preview(self):
        image = self.image()
        mask = ink(image)
        box = cv2.boundingRect((mask > 100).astype(np.uint8))
        x, y, w, h = box
        thumb = image.crop(
            (max(0, x - 8), 0, min(image.width, x + w + 8), image.height)
        )
        out = io.BytesIO()
        thumb.save(out, "PNG")
        # Preserve the width of letters so short words cannot stretch to fit longer ones.
        sample = cv2.resize(
            mask[y : y + h, x : x + w], ((w + 1) // 2, 24), interpolation=cv2.INTER_AREA
        )
        return dict(
            image=base64.b64encode(out.getvalue()).decode(),
            fingerprint=base64.b64encode(sample.tobytes()).decode(),
            frames=len(self.samples),
        )


def shape(mask):
    x, y, w, h = cv2.boundingRect((mask > 100).astype(np.uint8))
    if min(w, h) < 4:
        return None
    data = cv2.resize(
        mask[y : y + h, x : x + w], (24, 24), interpolation=cv2.INTER_AREA
    )
    data = cv2.GaussianBlur(data, (3, 3), 0.8).astype(np.float32).ravel()
    return w / h, data / np.linalg.norm(data)


@lru_cache(maxsize=1)
def atlas():
    chars = []
    ratios = []
    vectors = []
    from js import renderGlyphs

    candidates = []

    for low, high in [
        (33, 0x52F),
        (0x2000, 0x2BFF),
        (0x3000, 0x30FF),
        (0x1F000, 0x1FAFF),
    ]:
        for code in range(low, high + 1):
            # Regional indicators stand for flags in pairs, but their isolated
            # glyphs can look identical to ordinary Latin letters.
            if 0x1F1E6 <= code <= 0x1F1FF:
                continue
            c = chr(code)
            if unicodedata.category(c)[0] not in "SLNP":
                continue
            candidates.append(c)
    # Read one sheet at a time across the JS boundary. Keep duplicate glyphs
    # in the ranking so missing-font placeholders remain ambiguous.
    for index in range(0, len(candidates), 256):
        batch = candidates[index : index + 256]
        pixels = np.asarray(renderGlyphs("".join(batch)).to_py())
        tiles = pixels.reshape(-1, 64, 16, 64).transpose(0, 2, 1, 3).reshape(-1, 64, 64)
        for c, tile in zip(batch, tiles):
            glyph = shape(tile)
            if glyph is None:
                continue
            ratio, v = glyph
            chars.append(c)
            ratios.append(ratio)
            vectors.append(v)
    return np.array(chars), np.array(ratios), np.array(vectors)


def match(mask):
    glyph = shape(mask)
    if glyph is None:
        return None
    ratio, v = glyph
    chars, ratios, vectors = atlas()
    if not len(chars):
        return None
    scores = np.einsum("ij,j->i", vectors, v) - 0.22 * np.abs(np.log(ratios / ratio))
    i = scores.argmax()
    c = str(chars[i])
    if c.isascii() or scores[i] < 0.95:
        return None
    if scores[i] - scores[chars != c].max(initial=0) < 0.024:
        return None
    return c


def unicode_name(image):
    mask = ink(image)
    columns = (mask > 100).any(axis=0)
    bounds = np.flatnonzero(np.diff(np.r_[False, columns, False])).reshape(-1, 2)
    parts = []
    start = 0
    for x, end in bounds:
        if end - x < 8:
            continue
        c = match(mask[:, x:end])
        if not c:
            continue
        if np.any(mask[:, start:x] > 100):
            text = ocr(Image.fromarray(255 - mask[:, start:x]), b"", 7)
            if not text:
                return None
            parts.append(text)
        parts.append(c)
        start = end
    if not parts:
        return None
    if np.any(mask[:, start:] > 100):
        text = ocr(Image.fromarray(255 - mask[:, start:]), b"", 7)
        if not text:
            return None
        parts.append(text)
    return "".join(parts)
