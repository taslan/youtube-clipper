mod ffmpeg;
mod models;
mod mp3_queue;
mod paths;
mod queue;
mod ytdlp;

use std::fs::File;
use std::io::copy;
use std::path::{Path, PathBuf};

use models::{
    CreateZipRequest, FetchMetadataRequest, FetchTranscriptRequest, OpenPathRequest,
    ProcessMp3QueueRequest, ProcessQueueRequest, TranscriptResult, VideoMetadata,
};
use paths::{default_output_dir, default_tmp_dir};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

struct SidecarPaths {
    yt_dlp: PathBuf,
    ffmpeg: PathBuf,
}

fn resolve_sidecar(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let triple = tauri::utils::platform::target_triple().map_err(|e| e.to_string())?;
    let filename = if cfg!(windows) {
        format!("{name}-{triple}.exe")
    } else {
        format!("{name}-{triple}")
    };

    // Dev: src-tauri/binaries/
    let resource_dir = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?;

    let candidates = [
        resource_dir.join("binaries").join(&filename),
        resource_dir.join(&filename),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(&filename),
    ];

    for path in &candidates {
        if path.is_file() {
            return Ok(path.clone());
        }
    }

    // Also try without triple (symlink helpers)
    let bare = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("binaries")
        .join(name);
    if bare.is_file() {
        return Ok(bare);
    }

    Err(format!(
        "Sidecar '{name}' not found for {triple}. Run `npm run setup` to download binaries into src-tauri/binaries/."
    ))
}

fn load_sidecars(app: &AppHandle) -> Result<SidecarPaths, String> {
    Ok(SidecarPaths {
        yt_dlp: resolve_sidecar(app, "yt-dlp")?,
        ffmpeg: resolve_sidecar(app, "ffmpeg")?,
    })
}

#[tauri::command]
fn get_default_dirs(app: AppHandle) -> Result<(String, String), String> {
    let out = default_output_dir(&app)?;
    let tmp = default_tmp_dir(&app)?;
    Ok((
        out.to_string_lossy().into_owned(),
        tmp.to_string_lossy().into_owned(),
    ))
}

#[tauri::command]
fn fetch_metadata(app: AppHandle, req: FetchMetadataRequest) -> Result<VideoMetadata, String> {
    let sidecars = load_sidecars(&app)?;
    ytdlp::fetch_video_metadata(
        &sidecars.yt_dlp,
        &req.url,
        req.cookies_path.as_deref(),
    )
}

#[tauri::command]
fn fetch_transcript(
    app: AppHandle,
    req: FetchTranscriptRequest,
) -> Result<TranscriptResult, String> {
    let sidecars = load_sidecars(&app)?;
    let tmp_root = default_tmp_dir(&app)?;
    ytdlp::fetch_transcript(
        &sidecars.yt_dlp,
        &req.url,
        req.cookies_path.as_deref(),
        &tmp_root,
    )
}

#[tauri::command]
fn process_queue(app: AppHandle, req: ProcessQueueRequest) -> Result<(), String> {
    let sidecars = load_sidecars(&app)?;
    let output_dir = PathBuf::from(&req.output_dir);
    let tmp_root = default_tmp_dir(&app)?;
    let yt_dlp = sidecars.yt_dlp;
    let ffmpeg = sidecars.ffmpeg;
    std::thread::spawn(move || {
        queue::process_queue(
            &app,
            &yt_dlp,
            &ffmpeg,
            req.clips,
            output_dir,
            tmp_root,
            req.cookies_path,
        );
    });
    Ok(())
}

#[tauri::command]
fn process_mp3_queue(app: AppHandle, req: ProcessMp3QueueRequest) -> Result<(), String> {
    let sidecars = load_sidecars(&app)?;
    let output_dir = PathBuf::from(&req.output_dir);
    let tmp_root = default_tmp_dir(&app)?;
    let yt_dlp = sidecars.yt_dlp;
    let ffmpeg = sidecars.ffmpeg;
    std::thread::spawn(move || {
        mp3_queue::process_mp3_queue(
            &app,
            &yt_dlp,
            &ffmpeg,
            req.jobs,
            output_dir,
            tmp_root,
            req.cookies_path,
        );
    });
    Ok(())
}

#[tauri::command]
fn create_zip(req: CreateZipRequest) -> Result<String, String> {
    if req.paths.is_empty() {
        return Err("No files to zip.".into());
    }

    let dest = if let Some(d) = req.dest.filter(|s| !s.trim().is_empty()) {
        PathBuf::from(d)
    } else {
        let first = Path::new(&req.paths[0]);
        let parent = first.parent().unwrap_or_else(|| Path::new("."));
        parent.join("clips.zip")
    };

    let file = File::create(&dest).map_err(|e| format!("Failed to create zip: {e}"))?;
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);

    for path_str in &req.paths {
        let path = Path::new(path_str);
        if !path.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("clip.mp4");
        zip.start_file(name, options)
            .map_err(|e| format!("zip start_file failed: {e}"))?;
        let mut f = File::open(path).map_err(|e| e.to_string())?;
        copy(&mut f, &mut zip).map_err(|e| e.to_string())?;
    }
    zip.finish().map_err(|e| format!("zip finish failed: {e}"))?;
    Ok(dest.to_string_lossy().into_owned())
}

#[tauri::command]
fn open_path(app: AppHandle, req: OpenPathRequest) -> Result<(), String> {
    app.opener()
        .open_path(req.path, None::<&str>)
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn check_sidecars(app: AppHandle) -> Result<(String, String), String> {
    let s = load_sidecars(&app)?;
    Ok((
        s.yt_dlp.to_string_lossy().into_owned(),
        s.ffmpeg.to_string_lossy().into_owned(),
    ))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            get_default_dirs,
            fetch_metadata,
            fetch_transcript,
            process_queue,
            process_mp3_queue,
            create_zip,
            open_path,
            check_sidecars,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
