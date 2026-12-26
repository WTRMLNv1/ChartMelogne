fn main() {
    let ui_dir = std::path::PathBuf::from(
        std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR not set"),
    )
    .join("ui");
    println!("cargo:ui_dir={}", ui_dir.display());
    println!("cargo:rerun-if-changed=ui");
    slint_build::compile("ui/appwindow.slint").expect("Failed to compile Slint UI definition");
}
