"""Pinned public snapshot shared by the extraction commands."""

import re
from pathlib import Path

SNAPSHOT = 404710
SNAPSHOT_CACHE = Path(".asset-cache") / str(SNAPSHOT)
ANDROID_BASE = "https://emggcdn1.ucimg.co/"
ANDROID_BUNDLES = ANDROID_BASE + "android/UploadBundles/"
WEBGL_BUNDLES = "https://ewggcdn.ucimg.co/webgl/WebBuild/StreamingAssets/AssetsBundles/"

RESOURCE_MANIFEST = (
    "android/UploadBundles/404710_FC3793BCF625930DBFE2A9B0F062DB9F_download_config.txt"
)
BUNDLE_MAP = "android/UploadBundles/BundleMap-404710.zip"
CONFIG_ARCHIVE = "config_data/6955135957f3f57425c2b165b4cb44d3.zip"
ENGLISH_ARCHIVE = "config_data/en-US_e8408946a3a3efc284811abf4e40e6d5.zip"

CULTURES = {
    1: "Europe",
    2: "China",
    3: "Japan",
    4: "Korea",
    5: "America",
    6: "Russia",
    7: "Arabia",
}

_LANGUAGE = re.compile(r'"([^"\r\n]+)"="((?:[^"\\]|\\.)*)";')


def parse_language(text):
    """Read an Evony ``en-US.bytes`` localization table."""
    return dict(_LANGUAGE.findall(text))
