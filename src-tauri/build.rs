use std::io::Read;

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=icons/icon.ico");
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("ios") {
        tauri_plugin::Builder::new(&[])
            .ios_path("remote-ios/platform")
            .build();
        let slice = if std::env::var("TARGET").unwrap().ends_with("-sim")
            || std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
        {
            "ios-arm64_x86_64-simulator"
        } else {
            "ios-arm64"
        };
        let libraries = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target/remote-speech")
            .join(slice);
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        println!("cargo:rustc-link-search=native={}", out.display());
        println!("cargo:rustc-link-search=native={}", libraries.display());
        for name in ["sherpa-onnx", "onnxruntime"] {
            let filename = format!("lib{name}.a");
            let archive = libraries.join(&filename);
            println!("cargo:rerun-if-changed={}", archive.display());
            let mut source = std::fs::File::open(&archive)
                .expect("Run node scripts/prepare-remote-speech.mjs ios before building.");
            let mut magic = [0; 4];
            source.read_exact(&mut magic).unwrap();
            if magic == [0xca, 0xfe, 0xba, 0xbe] {
                let arch = if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("aarch64") {
                    "arm64"
                } else {
                    "x86_64"
                };
                let result = std::process::Command::new("xcrun")
                    .arg("lipo")
                    .arg(&archive)
                    .args(["-thin", arch, "-output"])
                    .arg(out.join(&filename))
                    .status()
                    .expect("Unable to run lipo to prepare the iOS static library.");
                assert!(
                    result.success(),
                    "Unable to extract {arch} from {filename}."
                );
            }
            println!("cargo:rustc-link-lib=static={name}");
        }
        println!("cargo:rustc-link-lib=c++");
        println!("cargo:rustc-link-lib=framework=CoreML");
        println!("cargo:rustc-link-lib=framework=Accelerate");
    }
    tauri_build::build();
    // tauri-build links its Common Controls v6 manifest only into binary targets.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
    {
        let out = std::env::var("OUT_DIR").unwrap();
        println!("cargo:rustc-link-arg-examples={out}/resource.lib");
    }
}
