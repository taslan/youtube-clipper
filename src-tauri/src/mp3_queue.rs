use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter};

use crate::models::{
    ClipStatus, Mp3Job, Mp3ProgressEvent, Mp3QueueDoneEvent, MAX_QUEUE_SIZE,
};
use crate::paths::ensure_dir;
use crate::ytdlp::download_full_mp3;

pub fn process_mp3_queue(
    app: &AppHandle,
    yt_dlp: &Path,
    ffmpeg: &Path,
    mut jobs: Vec<Mp3Job>,
    output_dir: PathBuf,
    tmp_root: PathBuf,
    cookies_path: Option<String>,
) -> Vec<Mp3Job> {
    if jobs.len() > MAX_QUEUE_SIZE {
        jobs.truncate(MAX_QUEUE_SIZE);
    }

    if let Err(e) = ensure_dir(&output_dir) {
        for job in &mut jobs {
            if job.status == ClipStatus::Queued {
                job.status = ClipStatus::Failed;
                job.error_message = Some(e.clone());
                job.progress = 100;
                let _ = app.emit("mp3-progress", Mp3ProgressEvent { job: job.clone() });
            }
        }
        let _ = app.emit(
            "mp3-queue-done",
            Mp3QueueDoneEvent {
                jobs: jobs.clone(),
            },
        );
        return jobs;
    }
    let _ = ensure_dir(&tmp_root);

    let cookies = cookies_path.as_deref();

    for job in &mut jobs {
        if job.status != ClipStatus::Queued {
            continue;
        }

        job.status = ClipStatus::Processing;
        job.progress = 10;
        let _ = app.emit("mp3-progress", Mp3ProgressEvent { job: job.clone() });

        match download_full_mp3(yt_dlp, ffmpeg, job, &output_dir, &tmp_root, cookies) {
            Ok(out) => {
                job.progress = 100;
                job.status = ClipStatus::Done;
                job.output_file = Some(out.to_string_lossy().into_owned());
                job.error_message = None;
            }
            Err(e) => {
                job.status = ClipStatus::Failed;
                job.error_message = Some(e);
                job.progress = 100;
            }
        }
        let _ = app.emit("mp3-progress", Mp3ProgressEvent { job: job.clone() });
    }

    let _ = app.emit(
        "mp3-queue-done",
        Mp3QueueDoneEvent {
            jobs: jobs.clone(),
        },
    );
    jobs
}
