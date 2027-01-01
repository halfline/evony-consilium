from collections import Counter
import base64
import io
import json
import re
from pathlib import Path

from js import emit
from PIL import Image, ImageChops, ImageStat, ImageOps
from ocr import ocr
from names import Nameplate, unicode_name
from stitch import Scroll
from recognition import label, number, sheet, score
from video import mailbox_rows, battlefield, moved
import numpy as np
import cv2


ROOT = Path(__file__).parent
TITLE = Image.open(ROOT / "details.png")
FIELDS = ["survived", "kills", "deserted", "wounded", "dead", "holy_palace_souls"]


def mean(im):
    return ImageStat.Stat(im).mean[0]


def read(im, box, mode=6, gold=False):
    crop = im.crop(box)
    if gold:
        crop = ImageChops.subtract(crop.getchannel("G"), crop.getchannel("B")).point(
            lambda v: 0 if v > 54 else 255
        )
    else:
        crop = ImageOps.autocontrast(crop.convert("L"))
    return ocr(crop, b"", mode)


def numeric(im, x, y):
    value = number(im, x, y)
    if value is not None:
        return value
    crop = (
        im.crop((x, y, x + 255, y + 51))
        .convert("L")
        .point(lambda v: 0 if v < 126 else 255)
    )
    s = ocr(crop, b"0123456789,", 7).replace(",", "")
    return int(s) if s.isdigit() else None


def templates(filename, size):
    return {
        k: Image.frombytes("L", size, bytes.fromhex(v))
        for k, v in json.loads((ROOT / filename).read_text()).items()
    }


BUFFS = templates("buffs.json", (26, 24))


def distance(a, b):
    return (
        ImageChops.difference(a, b)
        .resize((1, 1), Image.Resampling.BOX)
        .getpixel((0, 0))
    )


def icon(im, y):
    kind, tier, quality, confidence = label(im, y)
    if quality < 0.56 or confidence < 0.60:
        return None, None
    return kind, tier


def buffs(im, report):
    height = (im.height - 540) // 6
    strip = im.crop((462, 360, 618, 360 + height * 6)).convert("L").resize((26, height))
    found = []
    for i in range(height - 23):
        part = strip.crop((0, i, 26, i + 24))
        if part.resize((1, 1)).getpixel((0, 0)) > 135:
            continue
        score, k = min((distance(part, v), k) for k, v in BUFFS.items())
        if score < 19:
            found.append((score, 432 + 6 * i, k))
    seen = []
    for score, y, k in sorted(found):
        if any(abs(y - p) < 140 for p in seen):
            continue
        seen.append(y)
        trap = k in ("trap", "rock", "abatis", "fire_arrow")
        for side, x in [("left", 52), ("right", 716)]:
            values = {}
            for stat, dy in (
                [("attack", 0)]
                if trap
                else [("attack", -63), ("defense", 0), ("hp", 63)]
            ):
                if not 390 <= y + dy <= im.height - 214:
                    continue
                s = read(im, (x, y + dy - 30, x + 318, y + dy + 30), 7)
                m = re.search(r"([+−–-])\s*(\d+)\s*%", s)
                if m:
                    values[stat] = int(m[2]) * (1 if m[1] == "+" else -1)
            if values:
                group = (
                    "traps"
                    if trap
                    else ("enemy_debuff" if min(values.values()) < 0 else "allied_buff")
                )
                entry = (
                    report.setdefault("buffs_percent", {})
                    .setdefault(group, {})
                    .setdefault(side, {})
                    .setdefault(k, {})
                )
                for key, val in values.items():
                    entry.setdefault(key, val)
    return bool(seen)


# The right margin stays clear of icons and numbers while the troop list scrolls.
def bands(im, top, bottom):
    strip = im.crop((940, top, 966, bottom)).convert("L").resize((1, bottom - top))
    start = None
    for y, value in enumerate(strip.tobytes() + b"\xff", top):
        if value < 180:
            if start is None:
                start = y
        elif start is not None:
            if start > top:
                yield start, y - start
            start = None


CITY = sheet("city.png", 1)[0]
TOWER = sheet("tower.png", 1)[0]
ORNAMENTS = [sheet(f"ornament{i}.png", 1)[0] for i in range(5)]


def city_score(im, y):
    patch = np.asarray(im.crop((75, y, 995, y + 65)).convert("L").resize((460, 33)))
    return score(patch, CITY)


def player_name(im, y):
    crop = im.crop((133, y, 940, y + 65))
    return read_plate(crop)


def read_plate(crop):
    gray = np.asarray(crop.convert("L"))
    mid = gray.shape[1] // 2
    for a, b, left, right in [(0, 0, "★", "★"), (1, 2, "༺", "༻"), (3, 4, "~.", ".~")]:
        _, q, _, (x, _) = cv2.minMaxLoc(
            cv2.matchTemplate(gray[:, :mid], ORNAMENTS[a], cv2.TM_CCOEFF_NORMED)
        )
        _, r, _, (end, _) = cv2.minMaxLoc(
            cv2.matchTemplate(gray[:, mid:], ORNAMENTS[b], cv2.TM_CCOEFF_NORMED)
        )
        if min(q, r) > 0.80:
            inner = crop.crop((x + ORNAMENTS[a].shape[1], 0, mid + end, 65))
            core = ocr(
                inner.getchannel("R").point(lambda v: 0 if v > 191 else 255), b"", 7
            )
            if core:
                return left + core + right
    return unicode_name(crop) or read(crop, (0, 0, crop.width, 65), 7, True)


def city_name(header, threshold=191):
    mask = header.getchannel("R").point(lambda v: 0 if v > threshold else 255)
    title = ocr(mask, b"", 7)
    if ":" not in title:
        title = read(header, (0, 0, header.width, header.height), 7)
    return title.partition(":")[-1].strip() or None


class March:
    """Keep observations in scroll coordinates until all headings are known."""

    def __init__(self):
        self.cities = {}
        self.cards = {}
        self.headers = {}

    def collect(self, im, y, h, pos, timestamp):
        quality = city_score(im, y) if h > 255 else 0
        if quality > 0.67:
            key = next((p for p in self.cities if abs(p - pos) < 30), pos)
            if key not in self.headers or quality > self.headers[key][0]:
                self.headers[key] = (quality, im.crop((75, y, 995, y + 65)))
                self.cities[key] = dict(seconds=timestamp(y + 30), troops=[])
            return None
        key = next((p for p in self.cards if abs(p - pos) < 30), pos)
        return self.cards.setdefault(key, [])

    def finish(self, player):
        for pos, cards in sorted(self.cards.items()):
            city = max((p for p in self.cities if p < pos), default=None)
            target = self.cities[city] if city is not None else player
            known = [c for c in cards if c["tier"]]
            merge_fields(target, {"troops": known or cards[:1]})
        for pos, city in sorted(self.cities.items()):
            _, header = self.headers[pos]
            city["name"] = city_name(header)
        # When several cities share a numbered prefix, check an ambiguous
        # suffix against a second threshold before accepting a letter.
        prefixes = Counter(
            re.sub(r"\d+$", "", c["name"])
            for c in self.cities.values()
            if c["name"] and c["name"][-1].isdigit()
        )
        for pos, city in sorted(self.cities.items()):
            name = city["name"] or ""
            for prefix, count in prefixes.items():
                if (
                    count < 3
                    or not prefix
                    or not name.startswith(prefix)
                    or name[len(prefix) :].isdigit()
                ):
                    continue
                alt = city_name(self.headers[pos][1], 200)
                if (
                    alt
                    and alt.startswith(prefix)
                    and alt[len(prefix) :].isdigit()
                    and abs(len(alt) - len(name)) <= 1
                ):
                    city["name"] = alt
                    break
            player.setdefault("subordinate_cities", []).append(city)


def add_rows(im, player, timestamp, *, supplement=False, march=None, offset=0):
    rows = player["troops"]
    for y, h in bands(im, 0, im.height):
        if y < 5 and h < 248:
            continue
        if not 220 <= h <= 271 and not (y + h >= im.height - 3 and h >= 185):
            continue
        if march:
            rows = march.collect(im, y, h, offset + y, timestamp)
            # The same card reappears in overlapping views and in the final mosaic.
            if rows is None or any(
                row["tier"] and all(row[key] is not None for key in FIELDS)
                for row in rows
            ):
                continue
        kind, tier = icon(im, y)
        if (
            not tier
            and score(np.asarray(im.crop((105, y, 243, y + 154)).convert("L")), TOWER)
            > 0.76
        ):
            level = read(im, (135, y + 125, 230, y + 170), 7, True)
            if level.isdigit():
                kind, tier = "tower", int(level)
        if supplement and not tier:
            continue
        match = next(
            (r for r in rows if tier and (r["type"], r["tier"]) == (kind, tier)), None
        )
        if match and None not in [match[f] for f in FIELDS]:
            continue
        values = [numeric(im, x, y + d) for x in (354, 707) for d in (2, 66, 130)]
        if values.count(None) > 3:
            continue
        row = dict(
            type=kind,
            tier=tier,
            seconds=timestamp(y + 120),
            **dict(zip(FIELDS, values)),
        )
        if not tier:
            row["label_ocr"] = read(
                im, (80, y + 143, 267, min(y + 252, im.height)), gold=True
            )
            if any(
                all(r[f] == row[f] for f in FIELDS)
                and (r["label_ocr"] == row["label_ocr"] or bool(row["kills"]))
                for r in rows
                if not r["tier"]
            ):
                continue
        if match:
            if values.count(None) < sum(match[f] is None for f in FIELDS):
                match.update(row)
        else:
            rows.append(row)


def portrait_name(im, slot):
    x = 204 + (slot - 1) * 220
    box = (x - 108, 665, x + 108, 721)
    # The gold lettering stays bright in red against the shaded nameplate.
    mask = im.crop(box).getchannel("R").point(lambda v: 0 if v > 211 else 255)
    return (ocr(mask, b"", 7) or read(im, box, 7)).replace("\n", " ").strip()


def selected(im):
    for slot, x in enumerate((204, 425, 645, 865), 1):
        arc = im.crop((x - 46, 515, x + 46, 551))
        if (
            cv2.countNonZero(
                cv2.inRange(np.asarray(arc), (221, 155, 0), (255, 255, 94))
            )
            > 220
        ):
            return slot
    return None


TOTAL = Image.open(ROOT / "total.png")


def overview(im, report):
    if all(
        len(report.get("summary", {}).get(side, {})) == 14 for side in ("left", "right")
    ):
        return
    strip = im.crop((410, 620, 670, min(im.height - 175, 2120))).convert("L")
    strip = strip.resize((TOTAL.width, strip.height))
    score, y = min(
        (
            distance(
                strip.crop((0, i - 23, TOTAL.width, i + 23)).resize(TOTAL.size), TOTAL
            ),
            i + 620,
        )
        for i in range(25, strip.height - 25, 2)
    )
    if score > 10:
        return
    summary = report.setdefault("summary", {})
    for side, x, end, number_x in [("left", 49, 528, 48), ("right", 606, 1034, 744)]:
        entry = summary.setdefault(side, {})
        for key, offset in [("name", -248), ("coordinates", -189), ("power", -132)]:
            if entry.get(key):
                continue
            mid = y + offset
            if key == "power":
                start = 279 if side == "left" else 774
                crop = im.crop((start, mid - 24, start + 140, mid + 31)).convert("L")
                entry[key] = ocr(
                    crop.point(lambda v: 0 if v < 130 else 255), b"0123456789.KMB", 7
                )
            elif key == "coordinates":
                crop = im.crop((x, mid - 26, end, mid + 25)).convert("L")
                entry[key] = ocr(
                    crop.point(lambda v: 0 if v < 145 else 255), b"XY:0123456789 ", 7
                )
            else:
                entry[key] = read(im, (x, mid - 27, end, mid + 27), 7)
        for i, key in enumerate(
            [
                "lost_power",
                "sent",
                "survived",
                "wounded",
                "deserted",
                "dead",
                "captured",
                "holy_palace_souls",
                "death_to_survival",
                "death_to_wounded",
                "traps",
            ]
        ):
            if key in entry:
                continue
            mid = y + (i - 1) * 59
            if mid > im.height - 210:
                break
            start = 787 if side == "right" and key.startswith("death_to") else number_x
            crop = im.crop((start, mid - 27, number_x + 282, mid + 27)).convert("L")
            value = ocr(
                crop.point(lambda v: 0 if v < 147 else 255), b"0123456789,.KMB", 7
            ).replace(",", "")
            if value.isdigit():
                entry[key] = int(value)
            elif value and key == "lost_power":
                entry[key] = value


SECTION_HEADERS = dict(
    zip(
        ("main_general", "assistant_general", "subordinate_city"),
        sheet("sections.png", 3),
    )
)


def section_values(im, report):
    # A swipe can leave the section title visible while the whole-page OCR
    # misses a label or joins two columns.
    gray = im.convert("L")
    middle = cv2.resize(
        np.asarray(gray.crop((350, 0, 730, gray.height))),
        (95, gray.height),
        interpolation=cv2.INTER_AREA,
    )
    for section, header in SECTION_HEADERS.items():
        header = cv2.resize(header, (95, header.shape[0]), interpolation=cv2.INTER_AREA)
        _, quality, _, (_, top) = cv2.minMaxLoc(
            cv2.matchTemplate(middle, header, cv2.TM_CCOEFF_NORMED)
        )
        if quality < 0.80 or top < 350:
            continue
        offsets = {"level": 240, "power": 294}
        if section == "subordinate_city":
            offsets = dict(
                zip(
                    (
                        "total_troops",
                        "subordinate_cities_power",
                        "survived",
                        "killed",
                        "killing",
                        "turned_death_to_survival",
                    ),
                    range(256, 552, 59),
                )
            )
        for field, dy in offsets.items():
            y = top + 25 + dy
            if y > im.height - 214:
                break
            for side, x in (("left", 45), ("right", 767)):
                cell = gray.crop((x, y - 25, x + 265, y + 25)).point(
                    lambda v: 0 if v < 142 else 255
                )
                if not 70 < cell.histogram()[0] < 5000:
                    continue
                value = ocr(cell, b"0123456789.,KMB", 7)
                if not re.fullmatch(
                    r"(?:\d{1,3}(?:,\d{3})*|\d+(?:\.\d+)?[KMB])", value
                ):
                    continue
                digits = value.replace(",", "")
                report.setdefault(section, {}).setdefault(side, {})[field] = (
                    int(digits) if digits.isdigit() else value
                )


def comparisons(raw, screen, report):
    section = None
    headings = {
        "reinforcements",
        "main general",
        "assistant general",
        "subordinate city",
    }
    for line in raw.splitlines():
        text = line.lower().strip()
        if text in headings:
            section = text.replace(" ", "_")
            continue
        m = re.fullmatch(
            r"([\d,.]+[KMB]?|Survived|Captured|None)\s+([A-Za-z ]{2,36})(?:\s+([\d,.]+[KMB]?|Survived|Captured|None))?",
            line,
        )
        if not m:
            continue
        a, label, b = m.groups()
        key = label.strip().lower().replace(" ", "_")
        if section == "subordinate_city" and key not in (
            "total_troops",
            "subordinate_cities_power",
            "survived",
            "killed",
            "killing",
            "turned_death_to_survival",
            "wounded",
            "deserter",
        ):
            continue
        if b is None and section != "subordinate_city":
            continue
        if section in ("main_general", "assistant_general") and key not in (
            "level",
            "power",
            "status",
            "captured_officer",
        ):
            continue
        if section == "reinforcements" and key not in (
            "lost_power",
            "troop_amount",
            "survived",
            "wounded",
            "deserter",
            "killed",
            "holy_palace_troop_soul",
        ):
            continue
        if b is not None:
            screen.setdefault("comparison", {})[label.strip()] = [a, b]
        if not section:
            continue
        for side, value in [("left", a), ("right", b)]:
            if not value:
                continue
            number = value.replace(",", "")
            entry = report.setdefault(section, {}).setdefault(side, {})
            entry.setdefault(key, int(number) if number.isdigit() else value)


def new_report(t, date=None):
    return dict(seconds=t, battle_time=date, participants=[], screens=[])


def same_player(a, b):
    if a["side"] != b["side"]:
        return False
    if a["slot"] or b["slot"]:
        return a["slot"] == b["slot"]
    return bool(a["name"]) and a["name"] == b["name"]


def merge_fields(target, source):
    for key, value in source.items():
        if key not in target or target[key] is None:
            target[key] = value
        elif isinstance(value, dict):
            merge_fields(target[key], value)
        elif key in ("screens", "subordinate_cities"):
            target[key].extend(value)
        elif key == "participants":
            for player in value:
                match = next((p for p in target[key] if same_player(p, player)), None)
                if match:
                    merge_fields(match, player)
                else:
                    target[key].append(player)
        elif key == "troops":
            for row in value:
                match = next(
                    (
                        r
                        for r in target[key]
                        if row["tier"]
                        and (row["type"], row["tier"]) == (r["type"], r["tier"])
                    ),
                    None,
                )
                if match:
                    merge_fields(match, row)
                else:
                    target[key].append(row)


class Scan:
    def __init__(self, on_stitch=None):
        self.on_stitch = on_stitch
        self.reports = []
        self.mailbox = []
        self.plates = {}
        self.report = None
        self.active = None
        self.last = None
        self.page = None
        self.mail_rows = []
        self.scroll = None
        self.header = None
        self.title = None

    def select(self, t, date=None, title=None):
        if self.report and (
            (date and self.report["battle_time"] not in (None, date))
            or (title and self.report.get("title", title) != title)
        ):
            self.report = None
        if self.report is None:
            self.active = self.last = None
            self.report = next(
                (
                    r
                    for r in self.reports
                    if date and r["battle_time"] == date and r.get("title") == title
                ),
                None,
            )
            if self.report is None:
                self.report = new_report(t, date)
                self.reports.append(self.report)
        if date:
            self.report["battle_time"] = date
            # A revisit may start on an undated tab and reveal the date later.
            for other in self.reports:
                if (
                    other is not self.report
                    and other["battle_time"] == date
                    and other.get("title") == title
                ):
                    self.reports.remove(self.report)
                    merge_fields(other, self.report)
                    self.report = other
                    self.active = self.last = None
                    break
        if title:
            self.report["title"] = title
            if title.startswith(("Attack", "Defen")):
                defending = title.startswith("Defen")
                self.report["sides"] = {
                    "left": "defender" if defending else "attacker",
                    "right": "attacker" if defending else "defender",
                }
        return self.report

    def mail(self, im, t):
        self.report = self.active = self.last = None
        rows = []
        for y in mailbox_rows(im):
            thumb = im.crop((250, y + 4, 992, y + 151)).convert("L").resize((185, 37))
            rows.append((y, thumb))
        if not rows:
            return
        # Keep repeated battles in separate rows even if their text is identical.
        scores = {}
        for i, (y, thumb) in enumerate(rows):
            for j, (old, ref, _) in enumerate(self.mail_rows):
                delta = i - j
                error = distance(thumb, ref)
                if error < 5:
                    scores[delta] = scores.get(delta, 0) + (5 - error) / (
                        1 + abs(y - old) / 180
                    )
        shift = max(scores, key=scores.get, default=None)
        current = []
        for i, (y, thumb) in enumerate(rows):
            entry = None
            if shift is not None and 0 <= i - shift < len(self.mail_rows):
                _, ref, old = self.mail_rows[i - shift]
                if distance(thumb, ref) < 5 or (
                    y < 680 and len(rows) >= 3 and scores[shift] > 7
                ):
                    entry = old
            if entry is None:
                label = read(im, (250, y + 4, 774, y + 74), 7)
                opponent = read(im, (250, y + 86, 855, y + 159), 7)
                date = read(im, (815, y + 7, 1000, y + 70), 7)
                day = re.search(r"20\d{2}-\d{2}-\d{2}", date)
                if re.search("attack|defen|battle", label + " " + opponent, re.I):
                    entry = dict(
                        seconds=t,
                        title=label,
                        opponent=re.sub(r"^Battle with\s*", "", opponent, flags=re.I),
                        date=day.group() if day else None,
                    )
                    self.mailbox.append(entry)
            current.append((y, thumb, entry))
        self.mail_rows = current

    def frame(self, im, t):
        if im is None:
            return
        title = im.crop((345, 159, 735, 235)).convert("L").resize(TITLE.size)
        if mean(ImageChops.difference(title, TITLE)) < 17:
            self.details(im, t)
            return
        self.flush()
        if battlefield(im):
            self.mail(im, t)
            return
        if self.report and self.active and mean(im.crop((80, 900, 990, 1760))) < 65:
            self.active = self.last = None
            self.report["screens"].append(
                dict(seconds=t, kind="roster", text=read(im, (55, 844, 1020, 1900), 11))
            )
            return
        header = im.crop((180, 144, 900, 250)).convert("L")
        if self.header is None or distance(header, self.header) > 4:
            self.header = header
            self.title = ocr(header.point(lambda v: 0 if v > 145 else 255), b"", 7)
        name = self.title
        if not re.fullmatch(
            r"(?:Attacks?|Defenses?) (?:Won|Lost)|Victory|Defeat|Battle Report",
            name,
            re.I,
        ):
            self.report = self.active = self.last = None
            return
        name = name.title()
        self.active = None
        # Dates can disappear immediately as a swipe starts. Try them before
        # suppressing overlapping frames or committing an undated report.
        date = None
        if im.getpixel((700, 402))[0] > 130:
            stamp = re.search(
                r"20\d\d-\d\d-\d\d\s+\d\d:\d\d:\d\d", read(im, (623, 359, 1050, 438), 7)
            )
            if stamp:
                date = stamp.group()
        report = self.select(t, date, name)
        overview(im, report)
        section_values(im, report)
        if not self.changed(im, 364, im.height - 190, "overview"):
            return
        raw = read(im, (39, 364, 1040, im.height - 190))
        screen = dict(seconds=t, kind="summary", text=raw)
        if buffs(im, report):
            screen["kind"] = "buffs"
        else:
            comparisons(raw, screen, report)
        report["screens"].append(screen)

    def changed(self, im, y, bottom, page):
        thumb = np.asarray(
            im.crop((75, y, 1005, bottom)).convert("L").resize((155, (bottom - y) // 6))
        )
        if self.page == page and not moved(self.last, thumb):
            return False
        self.page = page
        self.last = thumb
        return True

    def details(self, im, t):
        report = self.select(t)
        left = mean(im.crop((90, 405, 160, 454))) > mean(im.crop((562, 405, 636, 454)))
        tab = (110, 394, 471, 466) if left else (619, 394, 991, 466)
        side = report.get("sides", {}).get("left" if left else "right")
        if not side:
            side = "defender" if "def" in read(im, tab, 7).lower() else "attacker"
        slot = selected(im)
        cards = list(bands(im, 785, im.height - 45))
        header, header_height = next(
            (
                (y, h)
                for y, h in cards
                if h > 255
                and im.getpixel((948, y + 22))[0] < 178
                and city_score(im, y) <= 0.67
            ),
            (None, 0),
        )
        if self.active is None or (side, slot) != self.active:
            self.flush()
            self.active = (side, slot)
            player = next(
                (
                    p
                    for p in report["participants"]
                    if slot and (p["side"], p["slot"]) == self.active
                ),
                None,
            )
            if not player:
                player = dict(side=side, slot=slot, name=None, seconds=t, troops=[])
                report["participants"].append(player)
            self.player = player
        player = self.player
        if slot and not player["name"]:
            player["name"] = portrait_name(im, slot) or None
        if header and header < im.height - 512 and "generals" not in player:
            name = player_name(im, header)
            if name and (not player["name"] or len(name) > 2):
                player["name"] = name
                if slot is None:
                    previous = next(
                        (
                            p
                            for p in report["participants"]
                            if p is not player and same_player(p, player)
                        ),
                        None,
                    )
                    if previous:
                        report["participants"].remove(player)
                        merge_fields(previous, player)
                        player = self.player = previous
            player["generals"] = []
            # With one general the first troop card occupies the second slot.
            for y in range(header + 93, header + min(header_height, 470) - 141, 202):
                label = read(im, (277, y, 974, y + 73), 7)
                power = read(im, (350, y + 78, 690, y + 142), 7)
                match = re.search(r"Lv\.?\s*(\d+)\s*(.*?)\((.*?)\)", label)
                if match:
                    player["generals"].append(
                        dict(
                            level=int(match[1]),
                            name=re.sub(r"(?<!\S)\|(?!\S)", "I", match[2]),
                            status=match[3],
                            power=power,
                        )
                    )
                elif label:
                    player["generals"].append(dict(label=label, power=power))
        if header and header < im.height - 512:
            plate = self.plates.setdefault(player["seconds"], Nameplate())
            plate.add(im.crop((133, header, 940, header + 65)))
        # Keep the fixed borders out of the mosaic. A line copied at every
        # seam looks like a separator in the right margin of a troop card.
        view = im.crop((0, 795, im.width, im.height - 60))
        if self.scroll and not self.scroll.push(view, t):
            self.flush()
        if not self.scroll:
            self.scroll = Scroll()
            self.scroll.push(view, t)
            self.march = March()
        # A stationary heading can sharpen as video compression settles.
        for y, h in cards:
            if h > 255:
                self.march.collect(
                    im, y, h, self.scroll.position + y - 795, lambda _: t
                )
        if self.changed(im, 785, im.height - 45, id(player)):
            add_rows(
                im.crop((0, 785, im.width, im.height - 45)),
                player,
                lambda _: t,
                march=self.march,
                offset=self.scroll.position - 10,
            )

    def finish_names(self):
        for report in self.reports:
            for player in report["participants"]:
                plate = self.plates.get(player["seconds"])
                if not plate or not plate.samples:
                    continue
                if len(plate.samples) > 1:
                    name = read_plate(plate.image())
                    if name:
                        player["name"] = name
                yield dict(nameplate=plate.preview(), player_seconds=player["seconds"])

    def flush(self):
        if self.scroll:
            if len(self.scroll.parts) > 1:
                image = self.scroll.image()
                add_rows(
                    image,
                    self.player,
                    self.scroll.timestamp,
                    supplement=True,
                    march=self.march,
                    offset=self.scroll.top,
                )
                if (
                    self.on_stitch
                    and image.height >= self.scroll.previous.shape[0] + 260
                ):
                    self.on_stitch(self.player["seconds"], image)
            self.march.finish(self.player)
            self.player["troops"].sort(key=lambda row: row["seconds"])
            self.scroll = None


def send_stitch(seconds, image):
    output = io.BytesIO()
    image.save(output, "JPEG", quality=91)
    emit(
        json.dumps(
            dict(
                player_seconds=seconds,
                stitch=base64.b64encode(output.getbuffer()).decode("ascii"),
            )
        ),
    )


def summary_names(report):
    """Use a matched nameplate to restore ornaments lost in summary OCR."""
    for column, entry in report.get("summary", {}).items():
        side = report.get("sides", {}).get(column)
        if not side or not entry.get("name"):
            continue
        tag, _, name = entry["name"].rpartition("]")
        key = "".join(c for c in name if c.isalnum())
        if not key:
            continue
        matches = [
            p["name"]
            for p in report["participants"]
            if p["side"] == side
            and p.get("name")
            and "".join(c for c in p["name"] if c.isalnum()) == key
        ]
        if len(matches) == 1 and matches[0].startswith(("★", "༺", "~.")):
            entry["name"] = (tag + "]" if tag else "") + matches[0]
