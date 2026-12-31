"""Send a grayscale crop to the worker's synchronous Tesseract instance."""

from js import recognize
from PIL import ImageOps
from pyodide.ffi import to_js


def ocr(im, whitelist, mode):
    crop = ImageOps.expand(im, 10, 255)
    return recognize(
        to_js(crop.tobytes()), crop.width, crop.height, whitelist.decode(), mode
    ).strip()
