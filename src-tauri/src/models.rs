use serde::{Deserialize, Serialize};

pub const MAX_QUEUE_SIZE: usize = 5;
pub const MAX_CLIP_SECONDS: i64 = 600;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ClipStatus {
    Queued,
    Processing,
    Done,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum ResolutionOption {
    #[serde(rename = "Original")]
    Original,
    #[serde(rename = "1080p")]
    P1080,
    #[serde(rename = "720p")]
    P720,
    #[serde(rename = "480p")]
    P480,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum AspectRatioOption {
    #[serde(rename = "Original")]
    Original,
    #[serde(rename = "16:9")]
    Ar169,
    #[serde(rename = "1:1")]
    Ar11,
    #[serde(rename = "9:16")]
    Ar916,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum CropAnchor {
    Center,
    Left,
    Right,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum AudioBitrateOption {
    #[serde(rename = "320")]
    Kbps320,
    #[serde(rename = "192")]
    Kbps192,
    #[serde(rename = "128")]
    Kbps128,
}

impl AudioBitrateOption {
    pub fn yt_dlp_quality(&self) -> &'static str {
        match self {
            AudioBitrateOption::Kbps320 => "320K",
            AudioBitrateOption::Kbps192 => "192K",
            AudioBitrateOption::Kbps128 => "128K",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoryboardFragment {
    pub url: String,
    pub duration: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Storyboard {
    pub columns: u32,
    pub rows: u32,
    pub cell_width: u32,
    pub cell_height: u32,
    pub fragments: Vec<StoryboardFragment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoMetadata {
    pub url: String,
    pub video_id: String,
    pub title: String,
    pub duration_seconds: i64,
    pub max_height: u32,
    pub thumbnail_url: Option<String>,
    pub storyboard: Option<Storyboard>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClipJob {
    pub id: u32,
    pub video: VideoMetadata,
    pub start_seconds: i64,
    pub end_seconds: i64,
    pub duration_seconds: i64,
    pub resolution: ResolutionOption,
    pub aspect_ratio: AspectRatioOption,
    pub crop_anchor: CropAnchor,
    pub blur_background: bool,
    pub status: ClipStatus,
    pub progress: u32,
    pub error_message: Option<String>,
    pub output_file: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Mp3Job {
    pub id: u32,
    pub video: VideoMetadata,
    pub bitrate: AudioBitrateOption,
    pub status: ClipStatus,
    pub progress: u32,
    pub error_message: Option<String>,
    pub output_file: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct FetchMetadataRequest {
    pub url: String,
    pub cookies_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptCue {
    pub start_seconds: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TranscriptResult {
    pub url: String,
    pub video_id: String,
    pub title: String,
    pub language: String,
    pub is_auto: bool,
    pub cues: Vec<TranscriptCue>,
}

#[derive(Debug, Deserialize)]
pub struct FetchTranscriptRequest {
    pub url: String,
    pub cookies_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProcessQueueRequest {
    pub clips: Vec<ClipJob>,
    pub output_dir: String,
    pub cookies_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ProcessMp3QueueRequest {
    pub jobs: Vec<Mp3Job>,
    pub output_dir: String,
    pub cookies_path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct CreateZipRequest {
    pub paths: Vec<String>,
    pub dest: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct OpenPathRequest {
    pub path: String,
}

#[derive(Debug, Serialize, Clone)]
pub struct ClipProgressEvent {
    pub clip: ClipJob,
}

#[derive(Debug, Serialize, Clone)]
pub struct QueueDoneEvent {
    pub clips: Vec<ClipJob>,
}

#[derive(Debug, Serialize, Clone)]
pub struct Mp3ProgressEvent {
    pub job: Mp3Job,
}

#[derive(Debug, Serialize, Clone)]
pub struct Mp3QueueDoneEvent {
    pub jobs: Vec<Mp3Job>,
}

#[allow(dead_code)]
pub fn parse_ts_to_seconds(ts: &str) -> Result<i64, String> {
    let parts: Vec<&str> = ts.trim().split(':').collect();
    let (h, m, s) = match parts.as_slice() {
        [m, s] => (0_i64, parse_part(m)?, parse_part(s)?),
        [h, m, s] => (parse_part(h)?, parse_part(m)?, parse_part(s)?),
        _ => return Err("Invalid timestamp format. Use MM:SS or HH:MM:SS.".into()),
    };
    if h < 0 || m < 0 {
        return Err("Hours and minutes must be non-negative.".into());
    }
    if !(0..60).contains(&s) {
        return Err("Seconds must be between 0 and 59.".into());
    }
    Ok(h * 3600 + m * 60 + s)
}

fn parse_part(s: &str) -> Result<i64, String> {
    s.parse::<i64>()
        .map_err(|_| format!("Invalid timestamp number: {s}"))
}

pub fn seconds_to_ts(total_seconds: i64) -> String {
    let h = total_seconds / 3600;
    let m = (total_seconds % 3600) / 60;
    let s = total_seconds % 60;
    if h > 0 {
        format!("{h:02}:{m:02}:{s:02}")
    } else {
        format!("{m:02}:{s:02}")
    }
}

pub fn validate_clip_times(start: i64, end: i64, video_duration: i64) -> Result<i64, String> {
    if start >= end {
        return Err("Start time must be before end time.".into());
    }
    if start > video_duration {
        return Err("Start time exceeds video duration.".into());
    }
    if end > video_duration {
        return Err("End time exceeds video duration.".into());
    }
    let duration = end - start;
    if duration > MAX_CLIP_SECONDS {
        return Err("Clip length must be 10 minutes or less.".into());
    }
    Ok(duration)
}

pub fn sanitize_filename(name: &str) -> String {
    let invalid = r#"\/:*?"<>|"#;
    let cleaned: String = name
        .chars()
        .map(|c| if invalid.contains(c) { '_' } else { c })
        .collect();
    let cleaned = cleaned
        .split_whitespace()
        .filter(|p| !p.is_empty())
        .collect::<Vec<_>>()
        .join("_");
    let mut out = cleaned;
    while out.contains("__") {
        out = out.replace("__", "_");
    }
    if out.is_empty() {
        "clip".into()
    } else {
        out
    }
}

pub fn choose_target_height(option: &ResolutionOption, max_height: u32) -> u32 {
    let desired = match option {
        ResolutionOption::Original => max_height,
        ResolutionOption::P1080 => 1080,
        ResolutionOption::P720 => 720,
        ResolutionOption::P480 => 480,
    };
    desired.min(max_height.max(1))
}
