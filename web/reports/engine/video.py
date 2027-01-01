"""Find the Evony viewport before measuring report elements in game coordinates."""

from pathlib import Path
import cv2
import numpy as np
from PIL import Image

cv2.setNumThreads(1)
ROOT = Path(__file__).parent
BACK = np.asarray(Image.open(ROOT / "back.png").convert("L"))
BATTLEFIELD = np.asarray(Image.open(ROOT / "battlefield.png").convert("L"))


def similarity(image, template):
    return cv2.minMaxLoc(cv2.matchTemplate(image, template, cv2.TM_CCOEFF_NORMED))[1]


class Viewport:
    def __init__(self):
        self.previous = None

    def normalize(self, rgb):
        h, w = rgb.shape[:2]
        small = cv2.resize(rgb, (180, 320))
        if self.previous is not None:
            diff = cv2.absdiff(small, self.previous)
            # A portrait highlight can change while the troop list stays put.
            if (
                max(cv2.mean(diff)[:3]) < 1.1
                and cv2.resize(diff, (30, 54), interpolation=cv2.INTER_AREA).max() < 26
            ):
                return
        self.previous = small
        # Exclude pillarboxes before looking for the back button in the title bar.
        cols = np.flatnonzero((small.max(axis=2) > 36).mean(axis=0) > 0.1)
        if len(cols) < 16:
            return
        x = round(cols[0] * w / 180)
        right = round((cols[-1] + 1) * w / 180)
        if x < w * 0.025 and right > w * 0.975:
            x, right = 0, w
        else:
            edges = np.flatnonzero(rgb[::6, :, 0].max(axis=0) > 50)
            if len(edges):
                x, right = int(edges[0]), int(edges[-1] + 1)
        width = right - x
        if width > h:
            return
        view = rgb[:, x:right]
        factor = 360 / width
        top = cv2.resize(view[: int(width * 1.25)], (360, min(450, round(h * factor))))
        gray = cv2.cvtColor(top, cv2.COLOR_RGB2GRAY)
        # Match the title ornament at the current width. Its vertical position
        # varies with phone insets and the recording's letterbox.
        match = cv2.matchTemplate(gray[:, :56], BACK, cv2.TM_CCOEFF_NORMED)
        _, confidence, _, (_, y) = cv2.minMaxLoc(match)
        # A recording can also be stretched by a video exporter. Prefer the
        # physical button proportions unless the stretched template fits better.
        sy = 1080 / width
        if confidence < 0.98 and abs(h * sy - 2400) > 15:
            fixed = cv2.resize(
                view[: max(1, round(h * 0.3)), : max(1, round(width * 0.16))], (58, 240)
            )
            alternate = cv2.matchTemplate(
                cv2.cvtColor(fixed, cv2.COLOR_RGB2GRAY), BACK, cv2.TM_CCOEFF_NORMED
            )
            _, quality, _, (_, row) = cv2.minMaxLoc(alternate)
            if quality > confidence + 0.025:
                confidence, y, sy = quality, row, 2400 / h
        if confidence < 0.65:
            return
        offset = y * 3 - 126
        height = min(4000, round(h * sy) - offset)
        if height < 1160:
            return
        if width == 1080 and sy == 1 and offset >= 0:
            return Image.fromarray(view[offset : offset + height])
        normalized = cv2.warpAffine(
            view,
            np.array([[1080 / width, 0, 0], [0, sy, -offset]], float),
            (1080, height),
        )
        return Image.fromarray(normalized)


def mailbox_rows(im):
    # The separator runs across the parchment, including rows with no star.
    gray = np.asarray(im.convert("L"))
    strip = gray[624:, 310:760].mean(axis=1)
    light = strip > 155
    top = np.flatnonzero(light & ~np.roll(light, 1))
    positions = []
    for i in top:
        y = 624 + int(i)
        if y < 650 or y + 170 >= im.height or light[i : i + 180].mean() < 0.84:
            continue
        if i > 10 and strip[i - 10 : i].mean() > 156:
            continue
        if not positions or y - positions[-1] >= 190:
            positions.append(y)
    # The toolbar can hide the first separator or expose its inner edge.
    if positions:
        if 882 <= positions[0] <= 904:
            positions.insert(0, positions[0] - 254)
        elif len(positions) > 1 and positions[1] - positions[0] < 246:
            positions[0] = positions[1] - 254
    return positions


def battlefield(im):
    crop = np.asarray(im.crop((319, 498, 763, 639)).convert("L"))
    return (
        similarity(
            cv2.resize(crop, (148, 47), interpolation=cv2.INTER_AREA), BATTLEFIELD
        )
        > 0.83
    )


def moved(previous, thumb):
    # Align scrolling text in the middle of the screen. Small increments
    # accumulate against the last OCR frame even if the scrolling never stops.
    if previous is None or previous.shape != thumb.shape:
        return True
    if cv2.mean(cv2.absdiff(previous, thumb))[0] < 2:
        return False
    h = len(thumb)
    section = previous[h // 3 : 2 * h // 3]
    _, score, _, (_, y) = cv2.minMaxLoc(
        cv2.matchTemplate(thumb, section, cv2.TM_CCOEFF_NORMED)
    )
    shift = y - h // 3
    if score < 0.85 or abs(shift) > h * 0.22:
        return True
    # Allied buffs and debuffs reuse the same four icons. Check the text
    # across the overlap before assuming that the icons identify the rows.
    a = previous[max(0, -shift) : h - max(0, shift)]
    b = thumb[max(0, shift) : h - max(0, -shift)]
    return cv2.mean(cv2.absdiff(a, b))[0] > 5
