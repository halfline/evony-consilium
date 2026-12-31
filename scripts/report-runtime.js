import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir, copyFile } from "node:fs/promises";

const cache = ".asset-cache/reports";
const root = "node_modules/pyodide";
async function download(url, name, sha256) {
  const path = cache + "/" + name;
  const valid = (data) =>
    data && createHash("sha256").update(data).digest("hex") === sha256;
  const saved = await readFile(path).catch(() => null);
  if (!valid(saved)) {
    const response = await fetch(url);
    if (!response.ok)
      throw new Error("Cannot download " + name + " (" + response.status + ")");
    const data = Buffer.from(await response.arrayBuffer());
    if (!valid(data)) throw new Error("Checksum mismatch for " + name);
    await writeFile(path, data);
  }
  return path;
}

export async function prepareReportRuntime(directory) {
  await mkdir(cache, { recursive: true });
  await mkdir(directory, { recursive: true });
  const { version } = JSON.parse(await readFile(root + "/package.json"));
  const { packages } = JSON.parse(await readFile(root + "/pyodide-lock.json"));
  const files = {
    "eng.traineddata": await download(
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/4.1.0/eng.traineddata",
      "eng.traineddata",
      "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
    ),
    "mediabunny.mjs": "node_modules/mediabunny/dist/bundles/mediabunny.min.mjs",
    "tesseract.js":
      "node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
    "tesseract-LICENSE.txt": "node_modules/tesseract.js-core/LICENSE",
    "mediabunny-LICENSE.txt": "node_modules/mediabunny/LICENSE",
  };
  for (const name of [
    "pyodide.js",
    "pyodide.asm.js",
    "pyodide.asm.wasm",
    "pyodide-lock.json",
    "python_stdlib.zip",
  ])
    files[name] = root + "/" + name;
  await Promise.all(
    ["numpy", "pillow", "opencv-python"].map(async (key) => {
      const pkg = packages[key];
      files[pkg.file_name] = await download(
        "https://cdn.jsdelivr.net/pyodide/v" +
          version +
          "/full/" +
          pkg.file_name,
        pkg.file_name,
        pkg.sha256,
      );
    }),
  );
  await Promise.all(
    Object.entries(files).map(([name, path]) =>
      copyFile(path, directory + "/" + name),
    ),
  );
}
