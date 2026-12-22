#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::fs::File;
use std::io::{Read, Write};
use std::path::Path;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

#[cfg(unix)]
mod mcp;

// Projects can embed traced reference images.
const PROJECT_LIMIT: u64 = 16 * 1024 * 1024;
const STEP_LIMIT: usize = 20 * 1024 * 1024;

fn write_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().ok_or(std::io::ErrorKind::InvalidInput)?;
    let mut temporary = NamedTempFile::new_in(parent)?;
    temporary.write_all(bytes)?;
    temporary.as_file().sync_all()?;
    temporary.persist(path)?;
    Ok(())
}

fn read_project(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|err| format!("Could not open project: {err}"))?;
    let mut bytes = Vec::new();
    file.take(PROJECT_LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|err| format!("Could not read project: {err}"))?;
    if bytes.len() as u64 > PROJECT_LIMIT {
        return Err("This project exceeds 16 MB.".into());
    }
    String::from_utf8(bytes).map_err(|_| "The project must use UTF-8.".into())
}

#[tauri::command]
async fn open_project(app: AppHandle) -> Result<Option<String>, String> {
    let selected = app
        .dialog()
        .file()
        .add_filter("Assembly Lab Project", &["assemblylab"])
        .blocking_pick_file();
    selected
        .map(|path| {
            path.into_path()
                .map_err(|err| err.to_string())
                .and_then(|path| read_project(&path))
        })
        .transpose()
}

#[tauri::command]
async fn save_project(app: AppHandle, document: String) -> Result<bool, String> {
    if document.len() as u64 > PROJECT_LIMIT {
        return Err("This project exceeds 16 MB.".into());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&document).map_err(|_| "The project document is invalid JSON.")?;
    if parsed.get("format").and_then(serde_json::Value::as_str) != Some("assembly-lab")
        || parsed.get("version").and_then(serde_json::Value::as_u64) != Some(1)
    {
        return Err("Unsupported Assembly Lab project format.".into());
    }
    save_with_dialog(
        &app,
        "Assembly Lab Project",
        "assemblylab",
        "assembly-lab.assemblylab",
        document.as_bytes(),
    )
}

#[tauri::command]
async fn save_step(app: AppHandle, document: String, name: Option<String>) -> Result<bool, String> {
    if document.len() > STEP_LIMIT || !document.starts_with("ISO-10303-21;") {
        return Err("The generated STEP document is invalid.".into());
    }
    save_with_dialog(
        &app,
        "STEP solid",
        "step",
        // The page suggests a name from the part's; only plain names are taken.
        &step_name(name.as_deref()),
        document.as_bytes(),
    )
}

// A production drawing (PDF, written as plain ASCII) or a hole table (CSV) from the page.
#[tauri::command]
async fn save_document(app: AppHandle, document: String, name: String) -> Result<bool, String> {
    let (label, ext, valid) = if name.ends_with(".pdf") {
        ("PDF drawing", "pdf", document.is_ascii() && document.starts_with("%PDF-1."))
    } else {
        ("CSV table", "csv", name.ends_with(".csv") && document.starts_with("\u{FEFF}Hole,"))
    };
    if !valid || document.len() > STEP_LIMIT {
        return Err("The generated document is invalid.".into());
    }
    save_with_dialog(&app, label, ext, &file_name(Some(&name), ext), document.as_bytes())
}

fn step_name(name: Option<&str>) -> String {
    file_name(name, "step")
}

// A file name from the page: letters (Thai included), digits, spaces, - and _, then the extension.
fn file_name(name: Option<&str>, ext: &str) -> String {
    name.and_then(|name| name.strip_suffix(ext)?.strip_suffix('.'))
        .filter(|stem| {
            let count = stem.chars().count();
            (1..=60).contains(&count)
                && !stem.starts_with([' ', '.'])
                && stem.chars().all(|c| c.is_alphanumeric() || matches!(c, '-' | '_' | ' ' | '\u{0E00}'..='\u{0E7F}'))
        })
        .map_or_else(|| format!("part.{ext}"), |stem| format!("{stem}.{ext}"))
}

fn save_with_dialog(
    app: &AppHandle,
    label: &str,
    ext: &str,
    name: &str,
    bytes: &[u8],
) -> Result<bool, String> {
    let selected = app
        .dialog()
        .file()
        .add_filter(label, &[ext])
        .set_file_name(name)
        .blocking_save_file();
    let Some(selected) = selected else {
        return Ok(false);
    };
    let mut path = selected.into_path().map_err(|err| err.to_string())?;
    if path.extension().is_none() {
        path.set_extension(ext);
    }
    write_file(&path, bytes).map_err(|err| format!("Could not write file: {err}"))?;
    Ok(true)
}

// Exports arrive as raw bytes with their kind and name in headers. STEP is text that must start
// like a STEP file; GLB must start with the glTF binary magic.
const GLB_LIMIT: usize = 200 * 1024 * 1024;
const SCRIPT_LIMIT: usize = 1024 * 1024;
const EXPORT_STEMS: [&str; 8] = [
    "flange-adapter",
    "traced-part",
    "feature-part",
    "step-part",
    "universal-robots-ur10e",
    "ur10e-pick-and-place",
    "concept-joint-drive",
    "ur10e-taught-program",
];

fn export_parts<'a>(request: &'a tauri::ipc::Request<'_>) -> Result<(&'static str, &'a [u8], String), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("The export must be sent as raw bytes.".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|value| value.to_str().ok()).unwrap_or("");
    let ext = match header("x-export-kind") {
        "step" if bytes.len() <= STEP_LIMIT && bytes.starts_with(b"ISO-10303-21;") => "step",
        "glb" if bytes.len() <= GLB_LIMIT && bytes.starts_with(b"glTF") => "glb",
        "script" if bytes.len() <= SCRIPT_LIMIT && bytes.starts_with(b"def ") && std::str::from_utf8(bytes).is_ok() => "script",
        _ => return Err("The generated export is invalid.".into()),
    };
    // Only known names are accepted from the page.
    let stem = header("x-export-stem");
    if !EXPORT_STEMS.contains(&stem) {
        return Err("Unknown export name.".into());
    }
    Ok((ext, bytes.as_slice(), stem.to_string()))
}

// UTC time as 20261129T101500Z, from the system clock.
fn utc_stamp() -> String {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs()) as i64;
    stamp_of(seconds)
}

fn stamp_of(seconds: i64) -> String {
    let (days, rest) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Days since 1970-01-01 to a civil date (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}{month:02}{day:02}T{:02}{:02}{:02}Z", rest / 3600, rest % 3600 / 60, rest % 60)
}

// Writes an export for MCP into ~/Documents/Assembly Lab Exports under a generated name and
// returns where it went. Clients never choose the path.
#[tauri::command]
fn write_export(window: tauri::WebviewWindow, request: tauri::ipc::Request<'_>) -> Result<serde_json::Value, String> {
    if window.label() != "main" {
        return Err("Exports belong to the main workbench window.".into());
    }
    let (ext, bytes, stem) = export_parts(&request)?;
    let revision: u64 = request
        .headers()
        .get("x-export-revision")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or("The export revision is missing.")?;
    let home = std::env::home_dir().ok_or("Home directory unavailable.")?;
    let dir = home.join("Documents").join("Assembly Lab Exports");
    std::fs::create_dir_all(&dir).map_err(|err| format!("Could not create the export folder: {err}"))?;
    let base = format!("{stem}-{}-r{revision}", utc_stamp());
    let mut path = dir.join(format!("{base}.{ext}"));
    let mut copy = 2;
    while path.exists() {
        path = dir.join(format!("{base}-{copy}.{ext}"));
        copy += 1;
    }
    write_file(&path, bytes).map_err(|err| format!("Could not write the export: {err}"))?;
    Ok(serde_json::json!({ "path": path.to_string_lossy(), "bytes": bytes.len() }))
}

// The workbench's Export GLB button on the desktop: WebKit ignores download links, so save through the dialog.
#[tauri::command]
async fn save_glb(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<bool, String> {
    let (ext, bytes, stem) = export_parts(&request)?;
    if ext != "glb" {
        return Err("The generated export is invalid.".into());
    }
    save_with_dialog(&app, "glTF binary", "glb", &format!("{stem}.glb"), bytes)
}

#[tauri::command]
async fn save_script(app: AppHandle, request: tauri::ipc::Request<'_>) -> Result<bool, String> {
    let (ext, bytes, stem) = export_parts(&request)?;
    if ext != "script" {
        return Err("The generated program is invalid.".into());
    }
    save_with_dialog(&app, "URScript program", "script", &format!("{stem}.script"), bytes)
}

fn main() {
    #[cfg(unix)]
    {
        let result = match std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(std::ffi::OsStr::to_str)
        {
            Some("--mcp") => Some(tauri::async_runtime::block_on(mcp::serve_stdio())),
            Some("--mcp-http") => Some(tauri::async_runtime::block_on(mcp::serve_http())),
            _ => None,
        };
        if let Some(result) = result {
            if let Err(error) = result {
                eprintln!("Assembly Lab MCP: {error}");
                std::process::exit(1);
            }
            return;
        }
    }

    #[cfg(unix)]
    let builder = tauri::Builder::default()
        .manage(mcp::Bridge::default())
        .setup(|app| {
            mcp::start_bridge(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            open_project,
            save_project,
            save_step,
            save_document,
            save_glb,
            save_script,
            write_export,
            mcp::mcp_connect,
            mcp::mcp_reply
        ]);

    #[cfg(not(unix))]
    let builder = tauri::Builder::default().invoke_handler(tauri::generate_handler![
        open_project,
        save_project,
        save_step,
        save_document,
        save_glb,
        save_script,
        write_export
    ]);

    builder
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("could not launch Assembly Lab");
}

#[cfg(test)]
mod tests {
    #[test]
    fn stamps_are_utc_civil_times() {
        assert_eq!(super::stamp_of(0), "19700101T000000Z");
        assert_eq!(super::stamp_of(951_782_400), "20000229T000000Z");
        assert_eq!(super::stamp_of(1_796_045_701), "20261130T133501Z");
    }

    #[test]
    fn step_names_keep_plain_part_names() {
        assert_eq!(super::step_name(Some("Thick plate 25.step")), "Thick plate 25.step");
        assert_eq!(super::step_name(Some("แผ่นยึด_2.step")), "แผ่นยึด_2.step");
        assert_eq!(super::step_name(Some("../etc/passwd.step")), "part.step");
        assert_eq!(super::step_name(Some("plate.stl")), "part.step");
        assert_eq!(super::step_name(None), "part.step");
        assert_eq!(super::file_name(Some("แผ่นยึด holes.csv"), "csv"), "แผ่นยึด holes.csv");
        assert_eq!(super::file_name(Some("../plate.pdf"), "pdf"), "part.pdf");
    }
}
