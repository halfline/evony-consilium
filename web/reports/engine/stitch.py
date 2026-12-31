"""Assemble overlapping views of a single vertically scrolling list."""

from collections import deque

import cv2
import numpy as np
from PIL import Image


def displacement(previous, current):
    """Return the new viewport's top relative to the last one, in pixels."""
    if previous.shape != current.shape:
        return None
    height = len(current)
    window = max(96, height // 5)
    if height < 2 * window:
        return None
    candidates = {0}
    # One end of the new view may fall entirely outside the old view.
    for y in (0, height - window):
        scores = cv2.matchTemplate(
            previous, current[y : y + window], cv2.TM_CCOEFF_NORMED
        )
        candidates.add(cv2.minMaxLoc(scores)[3][1] - y)
    matches = []
    for dy in candidates:
        a = previous[max(0, dy) : height + min(0, dy)]
        b = current[max(0, -dy) : height - max(0, dy)]
        if cv2.mean(cv2.absdiff(a, b))[0] > 9:
            continue
        score = cv2.matchTemplate(a, b, cv2.TM_CCOEFF_NORMED)[0, 0]
        if score > 0.90:
            matches.append((float(score), dy))
    if not matches:
        return None
    # Identical rows can line up a whole tier apart. Favor more overlap
    # when the matching pixels don't distinguish between two positions.
    best = max(score for score, _ in matches)
    return min((dy for score, dy in matches if score >= best - 0.005), key=abs)


class Scroll:
    def __init__(self):
        self.parts = deque()
        self.previous = None
        self.top = self.bottom = self.position = 0

    def push(self, view, seconds):
        # Keep full vertical resolution so a one-pixel rounding error at
        # each seam cannot accumulate across a long march.
        strip = np.asarray(
            view.crop((90, 0, 910, view.height)).convert("L").resize((128, view.height))
        )
        if self.previous is None:
            self.parts.append((view, seconds))
            self.bottom = view.height
        else:
            shift = displacement(self.previous, strip)
            if shift is None or self.bottom - self.top > 30000:
                return False
            self.position += shift
            if self.position < self.top:
                self.parts.appendleft(
                    (view.crop((0, 0, view.width, self.top - self.position)), seconds)
                )
                self.top = self.position
            if self.position + view.height > self.bottom:
                self.parts.append(
                    (
                        view.crop(
                            (0, self.bottom - self.position, view.width, view.height)
                        ),
                        seconds,
                    )
                )
                self.bottom = self.position + view.height
        self.previous = strip
        return True

    def image(self):
        first = self.parts[0][0]
        image = Image.new(first.mode, (first.width, self.bottom - self.top))
        y = 0
        for part, _ in self.parts:
            image.paste(part, (0, y))
            y += part.height
        return image

    def timestamp(self, y):
        for part, seconds in self.parts:
            if y < part.height:
                return seconds
            y -= part.height
        return self.parts[-1][1]
