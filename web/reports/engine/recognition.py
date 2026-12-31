"""Read the fixed typefaces used on Battle Details cards."""

from PIL import Image

from pathlib import Path
import cv2
import numpy as np

ROOT = Path(__file__).parent


def sheet(name, count, axis=0):
    return np.split(np.asarray(Image.open(ROOT / name).convert("L")), count, axis)


DIGITS = sheet("digits.png", 10, 1)
TYPES = dict(
    zip(
        (
            "ground",
            "ranged",
            "mounted",
            "siege",
            "rock",
            "abatis",
            "trap",
            "fire_arrow",
        ),
        sheet("types.png", 8),
    )
)
for kind, right in [("rock", 91), ("abatis", 109), ("trap", 83)]:
    TYPES[kind] = TYPES[kind][:, :right]
TIERS = [np.maximum(im, 150) for im in sheet("tiers.png", 16)]


def score(area, template):
    return cv2.minMaxLoc(cv2.matchTemplate(area, template, cv2.TM_CCOEFF_NORMED))[1]


def label(im, y):
    patch = np.asarray(im.crop((70, y + 118, 276, y + 224)).convert("L"))
    # Trap names include the tier after the name, shifting the text left.
    text = patch[37:]
    quality, kind = max((score(text, ref), k) for k, ref in TYPES.items())
    roman = np.maximum(patch[:54, 56:149], 150)
    confidence, tier = max((score(roman, ref), i) for i, ref in enumerate(TIERS, 1))
    return kind, tier, quality, confidence


def number(im, x, y):
    crop = np.asarray(im.crop((x, y, x + 255, y + 51)).convert("L"))
    # The digits occupy fixed cells, with a half cell for each comma.
    # After compression adjacent glyphs can share a connected component.
    ink = crop < 132
    columns = np.flatnonzero(ink.sum(axis=0) >= 4)
    if not len(columns) or columns[0] > 14:
        return None
    width = int(columns[-1]) + 1
    count = min(
        range(1, 11),
        key=lambda n: abs(width - (21 + 22 * (n - 1) + 11 * ((n - 1) // 3))),
    )
    if abs(width - (21 + 22 * (count - 1) + 11 * ((count - 1) // 3))) > 7:
        return None
    padded = cv2.copyMakeBorder(crop, 8, 8, 8, 8, cv2.BORDER_CONSTANT, value=167)
    result = 0
    for i in range(count):
        left = 4 + 22 * i + 11 * ((count - 1) // 3 - (count - i - 1) // 3)
        patch = padded[:, left + 1 : left + 32]
        quality, digit = max((score(patch, ref), i) for i, ref in enumerate(DIGITS))
        if quality < 0.70:
            return None
        result = result * 10 + digit
    return result
