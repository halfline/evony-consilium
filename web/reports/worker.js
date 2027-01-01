// Each scan has its own worker so cancellation releases both WebAssembly heaps.
const root = new URL("./runtime/", self.location.href).href;
self.emit = (text) => postMessage(JSON.parse(text));

async function bytes(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error("Could not load " + path);
  return new Uint8Array(await response.arrayBuffer());
}

async function prepareOCR() {
  const [core, english] = await Promise.all([
    TesseractCore({ TesseractProgress: () => {}, printErr: () => {} }),
    bytes(root + "eng.traineddata"),
  ]);
  core.FS.writeFile("/eng.traineddata", english);
  const api = new core.TessBaseAPI();
  if (api.Init("/", "eng", 1))
    throw Error("Could not initialize English text recognition");
  self.recognize = (pixels, width, height, allowed, mode) => {
    const ptr = core._malloc(width * height);
    try {
      core.HEAPU8.set(pixels, ptr);
      api.SetVariable("tessedit_char_whitelist", allowed);
      api.SetPageSegMode(mode);
      api.SetImage(ptr, width, height, 1, width);
      return api.GetUTF8Text();
    } finally {
      core._free(ptr);
    }
  };
}

const glyphs = new OffscreenCanvas(1024, 1024).getContext("2d", {
  willReadFrequently: true,
});
glyphs.font = "40px sans-serif";
glyphs.textAlign = "center";
self.renderGlyphs = (characters) => {
  const chars = Array.from(characters);
  const height = Math.ceil(chars.length / 16) * 64;
  glyphs.clearRect(0, 0, 1024, height);
  chars.forEach((character, index) => {
    const x = (index % 16) * 64;
    const y = Math.floor(index / 16) * 64;
    glyphs.save();
    glyphs.beginPath();
    glyphs.rect(x, y, 64, 64);
    glyphs.clip();
    glyphs.fillText(character, x + 32, y + 46);
    glyphs.restore();
  });
  const { data } = glyphs.getImageData(0, 0, 1024, height);
  const alpha = new Uint8Array(1024 * height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];
  return alpha;
};

async function prepareScanner() {
  const py = await loadPyodide({ indexURL: root });
  const files = [
    "extract.py",
    "scanner.py",
    "ocr.py",
    "stitch.py",
    "recognition.py",
    "names.py",
    "video.py",
    "buffs.json",
    ...[
      "back",
      "battlefield",
      "city",
      "details",
      "digits",
      "sections",
      "tiers",
      "total",
      "tower",
      "types",
      "ornament0",
      "ornament1",
      "ornament2",
      "ornament3",
      "ornament4",
    ].map((name) => name + ".png"),
  ];
  await Promise.all([
    py.loadPackage(["numpy", "pillow", "opencv-python"]),
    ...files.map(async (name) =>
      py.FS.writeFile(name, await bytes("engine/" + name)),
    ),
  ]);
  py.runPython("from scanner import frame, finish");
  return { frame: py.globals.get("frame"), finish: py.globals.get("finish") };
}

function* timestamps(duration) {
  for (let i = 0; i < duration * 8; i++) yield (i + 0.5) / 8;
}

const unsupported =
  "This browser cannot decode this recording. Try Chrome or Edge for H.264 MP4, or use VP8 WebM.";
self.onmessage = async ({ data: file }) => {
  try {
    postMessage({ status: "Checking video…" });
    const { Input, ALL_FORMATS, BlobSource, VideoSampleSink } = await import(
      root + "mediabunny.mjs"
    );
    const input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(file),
    });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) throw Error(unsupported);
    const duration = await input.computeDuration([track]);
    if (!Number.isFinite(duration) || duration <= 0)
      throw Error("Could not determine the video duration.");
    postMessage({ status: "Loading recognition tools…" });
    importScripts(root + "pyodide.js", root + "tesseract.js");
    const [scanner] = await Promise.all([prepareScanner(), prepareOCR()]);
    const sink = new VideoSampleSink(track);
    const width = Math.min(track.displayWidth, 1920);
    const height = Math.round(
      (track.displayHeight * width) / track.displayWidth,
    );
    const context = new OffscreenCanvas(width, height).getContext("2d", {
      willReadFrequently: true,
    });
    let i = 0,
      previous,
      decoded = 0;
    for await (const sample of sink.samplesAtTimestamps(timestamps(duration))) {
      const seconds = i++ / 8;
      if (!sample) continue;
      try {
        if (sample.timestamp === previous) continue;
        previous = sample.timestamp;
        sample.draw(context, 0, 0, width, height);
      } finally {
        sample.close();
      }
      const pixels = context.getImageData(0, 0, width, height).data;
      const reports = scanner.frame(
        new Uint8Array(pixels.buffer),
        width,
        height,
        seconds,
      );
      decoded++;
      postMessage({ seconds, reports, duration });
    }
    input.dispose();
    if (!decoded) throw Error("No readable frames in this recording.");
    scanner.finish();
  } catch (error) {
    console.error(error);
    const codecError =
      ["NotSupportedError", "EncodingError"].includes(error.name) ||
      /encoding is not supported/i.test(error.message);
    postMessage({
      error: codecError ? unsupported : error.message || String(error),
    });
  }
};
