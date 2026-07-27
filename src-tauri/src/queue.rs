use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};

use crate::ffmpeg::process_clip_ffmpeg;
use crate::models::{
    validate_clip_times, ClipJob, ClipProgressEvent, ClipStatus, QueueDoneEvent, MAX_QUEUE_SIZE,
};
use crate::paths::ensure_dir;
use crate::ytdlp::download_section_or_full;

pub fn process_queue(
    app: &AppHandle,
    yt_dlp: &Path,
    ffmpeg: &Path,
    mut clips: Vec<ClipJob>,
    output_dir: PathBuf,
    tmp_root: PathBuf,
    cookies_path: Option<String>,
) -> Vec<ClipJob> {
    if clips.len() > MAX_QUEUE_SIZE {
        clips.truncate(MAX_QUEUE_SIZE);
    }

    if let Err(e) = ensure_dir(&output_dir) {
        for clip in &mut clips {
            if clip.status == ClipStatus::Queued {
                clip.status = ClipStatus::Failed;
                clip.error_message = Some(e.clone());
                clip.progress = 100;
                let _ = app.emit("clip-progress", ClipProgressEvent { clip: clip.clone() });
            }
        }
        let _ = app.emit(
            "queue-done",
            QueueDoneEvent {
                clips: clips.clone(),
            },
        );
        return clips;
    }
    let _ = ensure_dir(&tmp_root);

    let cookies = cookies_path.as_deref();

    for clip in &mut clips {
        if clip.status != ClipStatus::Queued {
            continue;
        }

        if let Err(e) = validate_clip_times(
            clip.start_seconds,
            clip.end_seconds,
            clip.video.duration_seconds,
        ) {
            clip.status = ClipStatus::Failed;
            clip.error_message = Some(e);
            clip.progress = 100;
            let _ = app.emit("clip-progress", ClipProgressEvent { clip: clip.clone() });
            continue;
        }

        clip.status = ClipStatus::Processing;
        clip.progress = 5;
        let _ = app.emit("clip-progress", ClipProgressEvent { clip: clip.clone() });

        clip.progress = 20;
        let _ = app.emit("clip-progress", ClipProgressEvent { clip: clip.clone() });

        match download_section_or_full(yt_dlp, ffmpeg, clip, &tmp_root, cookies) {
            Ok(source) => {
                clip.progress = 50;
                let _ = app.emit("clip-progress", ClipProgressEvent { clip: clip.clone() });
                match process_clip_ffmpeg(ffmpeg, clip, &source, &output_dir) {
                    Ok(out) => {
                        clip.progress = 100;
                        clip.status = ClipStatus::Done;
                        clip.output_file = Some(out.to_string_lossy().into_owned());
                        clip.error_message = None;
                    }
                    Err(e) => {
                        clip.status = ClipStatus::Failed;
                        clip.error_message = Some(e);
                        clip.progress = 100;
                    }
                }
            }
            Err(e) => {
                clip.status = ClipStatus::Failed;
                clip.error_message = Some(e);
                clip.progress = 100;
            }
        }
        let _ = app.emit("clip-progress", ClipProgressEvent { clip: clip.clone() });
    }

    let _ = app.emit(
        "queue-done",
        QueueDoneEvent {
            clips: clips.clone(),
        },
    );
    clips
}
