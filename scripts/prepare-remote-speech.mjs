import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

const root = fileURLToPath(new URL("../", import.meta.url));
const cache = join(root, "src-tauri/target/remote-speech");
const android = join(root, "src-tauri/gen/android/app");
const harmony = join(root, "src-harmony/entry");
const release = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
const sherpa = "1.13.8";
const modelFiles = ["encoder.onnx", "decoder.onnx", "joiner.onnx", "tokens.txt"];

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}.`);
}

async function sha256(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function download(url, digest, name = url.slice(url.lastIndexOf("/") + 1)) {
  const file = join(cache, name);
  if (existsSync(file) && await sha256(file) === digest) return file;
  const partial = `${file}.${process.pid}.partial`;
  try {
    run("curl", ["--fail", "--location", "--silent", "--show-error", "--retry", "2", "--connect-timeout", "20", "--max-time", "600", "--output", partial, url]);
    if (await sha256(partial) !== digest) throw new Error(`SHA-256 mismatch for ${url}`);
    renameSync(partial, file);
    return file;
  } finally {
    rmSync(partial, { force: true });
  }
}

function copy(source, target) {
  mkdirSync(dirname(target), { recursive: true });
  const partial = `${target}.${process.pid}.partial`;
  try {
    copyFileSync(source, partial);
    renameSync(partial, target);
  } finally {
    rmSync(partial, { force: true });
  }
}

function unpackTar(archive, directory, members, unpack) {
  const temp = mkdtempSync(join(cache, "unpack-"));
  try {
    run("tar", ["-xf", archive, "-C", temp, ...members.map(name => `${directory}/${name}`)]);
    unpack(join(temp, directory));
  } finally {
    if (relative(cache, dirname(temp)) === "" && temp.startsWith(`${cache}${sep}unpack-`)) {
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

async function prepareNotices(destination) {
  const license = await download("https://raw.githubusercontent.com/Gilgamesh-J/X-ASR/main/LICENSE",
    "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4");
  const sherpaLicense = await download(`https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${sherpa}/LICENSE`,
    "cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30", "sherpa-onnx-LICENSE");
  for (const name of modelFiles) rmSync(join(destination, name), { force: true });
  copy(license, join(destination, "LICENSE-X-ASR.txt"));
  copy(sherpaLicense, join(destination, "LICENSE-sherpa-onnx.txt"));
  copy(join(root, "scripts/licenses/onnxruntime.txt"), join(destination, "LICENSE-onnxruntime.txt"));
  writeFileSync(join(destination, "NOTICE.txt"), [
    "X-ASR Chinese/English Zipformer INT8 model by the X-ASR contributors (Apache-2.0).",
    "https://github.com/Gilgamesh-J/X-ASR",
    "ONNX export and inference library by sherpa-onnx contributors (Apache-2.0).",
    "https://github.com/k2-fsa/sherpa-onnx",
    "ONNX Runtime by Microsoft and contributors (MIT).",
    "https://github.com/microsoft/onnxruntime",
    "",
  ].join("\n"));
}

export async function prepareRemoteSpeech(platform) {
  mkdirSync(cache, { recursive: true });
  switch (platform) {
    case "android": {
      const aar = await download(`${release}/v${sherpa}/sherpa-onnx-${sherpa}.aar`,
        "633c24321e06b1fe79feafa03ea16cbc0f8a286641e2da3559bac91bdb13bd96");
      copy(aar, join(android, "libs/sherpa-onnx.aar"));
      await prepareNotices(join(android, "src/main/assets/remote-speech"));
      break;
    }
    case "ios": {
      const source = join(root, "src-tauri/remote-ios/platform/Sources/RemoteAsr/vendor");
      const ort = "1.28.2";
      const archives = [
        [await download(`${release}/xcframework/sherpa-onnx-v${sherpa}-ios-static.xcframework.zip`,
          "6b8e769cb153343270fdccbe92e3b3db0d1c421d67fa0989ab01fdf5b2fcf2de"), "sherpa-onnx", "SherpaOnnxC", "sherpa-onnx"],
        [await download(`https://github.com/csukuangfj/onnxruntime-libs/releases/download/v${ort}/onnxruntime-ios-static-xcframework-${ort}.xcframework.zip`,
          "2c2299acbb461d26d4bac4bc85985d40e7c7177ed6072703ae0846d88b0b4599"), "onnxruntime", "onnxruntime", "onnxruntime"],
      ];
      for (const [archive, framework, binary, library] of archives) {
        const zip = new AdmZip(archive);
        for (const slice of ["ios-arm64", "ios-arm64_x86_64-simulator"]) {
          const prefix = `${framework}.xcframework/${slice}/${binary}.framework/`;
          const target = join(cache, slice);
          mkdirSync(target, { recursive: true });
          const out = join(target, `lib${library}.a`);
          const entry = zip.getEntry(prefix + binary);
          if (!existsSync(out) || statSync(out).size !== entry.header.size) writeFileSync(out, entry.getData());
          if (framework === "sherpa-onnx" && slice === "ios-arm64") {
            const header = "sherpa-onnx/c-api/c-api.h";
            mkdirSync(dirname(join(source, header)), { recursive: true });
            writeFileSync(join(source, header), zip.readFile(prefix + "Headers/" + header));
          }
        }
      }
      await prepareNotices(join(cache, "ios-model"));
      break;
    }
    case "harmony": {
      const directory = `sherpa-onnx-v${sherpa}-ohos-arm64-v8a`;
      const archive = await download(`${release}/v${sherpa}/${directory}.tar.bz2`,
        "7473e1f6138c2d33a26adda01dd94f4d618089370957ed374f8cc0d50b8cdfa7");
      const libraries = ["libsherpa-onnx-c-api.so", "libonnxruntime.so"];
      const header = "include/sherpa-onnx/c-api/c-api.h";
      unpackTar(archive, directory, [header, ...libraries.map(name => `lib/${name}`)], unpacked => {
        copy(join(unpacked, header), join(harmony, "src/main/cpp/lib", header));
        for (const name of libraries) copy(join(unpacked, "lib", name), join(harmony, "libs/arm64-v8a", name));
      });
      await prepareNotices(join(harmony, "src/main/resources/rawfile/remote-speech"));
      break;
    }
    default:
      throw new Error("Choose a speech build target (android, ios or harmony).");
  }
  console.log(`[${platform}] prepared offline speech runtime and notices`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await prepareRemoteSpeech(process.argv[2]);
}
