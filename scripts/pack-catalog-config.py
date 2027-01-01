#!/usr/bin/env python3
"""Keep just the pinned configuration fields consumed by the asset extractors."""

from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from consilium_assets.config_protobuf import rows, value
from consilium_assets.snapshot import SNAPSHOT, SNAPSHOT_CACHE, parse_language

FIELDS = {
    "CastleDressUpgradeConfig": (101, 102, 104),
    "CastleDressUpConfig": (101, 102, 103, 107, 108, 112, 120, 124),
    "GuildCastleSkinConfig": (101, 103, 105, 117),
    "WorldBuildingConfig": (101, 102, 108),
    "BattlefieldConfig": (101, 102, 116, 121),
    "FamousCityConfigure": (101, 102, 106, 109),
    "AvatarConfigure": (101, 103, 105),
    "RoleResourceConfig": (101, 102, 105, 109, 110),
    "ItemsConfigure": (101, 103),
}


def varint(number):
    data = bytearray()
    while number >= 128:
        data.append(128 | (number & 127))
        number >>= 7
    data.append(number)
    return bytes(data)


def field(key, item):
    if isinstance(item, bytes):
        return varint(key * 8 + 2) + varint(len(item)) + item
    return varint(key * 8) + varint(item)


def pack(config, output):
    language = parse_language((config / "en-US.bytes").read_text())
    labels = set()
    items = {
        value(row, 109)
        for row in rows(config / "RoleResourceConfig.bytes")
        if value(row, 110) in (1, 2)
    }
    with ZipFile(output, "w") as archive:
        for table, keys in FIELDS.items():
            data = bytearray()
            for row in rows(config / (table + ".bytes")):
                if table == "ItemsConfigure" and value(row, 101) not in items:
                    continue
                if table == "WorldBuildingConfig" and value(row, 101) not in range(21, 39):
                    continue
                record = bytearray()
                for key in keys:
                    if key not in row:
                        continue
                    item = row[key][0]
                    if isinstance(item, bytes) and item.decode() in language:
                        labels.add(item.decode())
                    record.extend(field(key, item))
                data.extend(field(1, bytes(record)))
            archive.writestr(ZipInfo(table + ".bytes"), data, ZIP_DEFLATED)
        text = "".join(f'"{key}"="{language[key]}";\n' for key in sorted(labels))
        archive.writestr(ZipInfo("en-US.bytes"), text.encode(), ZIP_DEFLATED)


if __name__ == "__main__":
    pack(SNAPSHOT_CACHE / "config", Path(f"src/consilium_assets/catalog-{SNAPSHOT}.zip"))
