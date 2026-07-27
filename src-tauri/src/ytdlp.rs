use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::Value;

use crate::models::{
    sanitize_filename, seconds_to_ts, ClipJob, Mp3Job, Storyboard, StoryboardFragment,
    TranscriptCue, TranscriptResult, VideoMetadata,
};
use crate::paths::ensure_dir;

pub fn cookie_args(cookies_file: Option<&str>) -> Vec<String> {
    let Some(raw) = cookies_file.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let path = PathBuf::from(raw);
    if path.is_file() {
        vec!["--cookies".into(), path.to_string_lossy().into_owned()]
    } else {
        Vec::new()
    }
}

fn run_sidecar(bin: &Path, args: &[String], cwd: Option<&Path>) -> Result<(i32, String, String), String> {
    let mut cmd = Command::new(bin);
    cmd.args(args);
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    let output = cmd
        .output()
        .map_err(|e| format!("{} failed to start: {e}", bin.display()))?;
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    Ok((code, stdout, stderr))
}

pub fn fetch_video_metadata(
    yt_dlp: &Path,
    url: &str,
    cookies_path: Option<&str>,
) -> Result<VideoMetadata, String> {
    let mut args = vec![
        "--no-warnings".into(),
        "-J".into(),
        "--no-playlist".into(),
        "--ignore-errors".into(),
        "--skip-download".into(),
    ];
    args.extend(cookie_args(cookies_path));
    args.push(url.to_string());

    let (code, stdout, stderr) = run_sidecar(yt_dlp, &args, None)?;
    if code != 0 {
        let err = if !stderr.trim().is_empty() {
            stderr
        } else if !stdout.trim().is_empty() {
            stdout
        } else {
            format!("yt-dlp exited with code {code}")
        };
        return Err(err.trim().to_string());
    }

    let data: Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Invalid response from yt-dlp: {e}"))?;

    let title = data
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("untitled")
        .to_string();
    let duration = data
        .get("duration")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0) as i64;
    let video_id = data
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let mut max_height = 0u32;
    if let Some(formats) = data.get("formats").and_then(|v| v.as_array()) {
        for f in formats {
            if let Some(h) = f.get("height").and_then(|v| v.as_u64()) {
                max_height = max_height.max(h as u32);
            }
        }
    }

    let thumbnail_url = data
        .get("thumbnail")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            if video_id.is_empty() {
                None
            } else {
                Some(format!(
                    "https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
                ))
            }
        });

    let storyboard = parse_best_storyboard(&data);

    Ok(VideoMetadata {
        url: url.to_string(),
        video_id,
        title,
        duration_seconds: duration,
        max_height: if max_height == 0 { 480 } else { max_height },
        thumbnail_url,
        storyboard,
    })
}

fn parse_best_storyboard(data: &Value) -> Option<Storyboard> {
    let formats = data.get("formats")?.as_array()?;
    let mut boards: Vec<&Value> = formats
        .iter()
        .filter(|f| f.get("format_note").and_then(|v| v.as_str()) == Some("storyboard"))
        .collect();
    if boards.is_empty() {
        return None;
    }
    // Prefer higher cell resolution (better preview), then more fragments.
    boards.sort_by(|a, b| {
        let aw = a.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
        let bw = b.get("width").and_then(|v| v.as_u64()).unwrap_or(0);
        bw.cmp(&aw)
    });
    let best = boards[0];
    let columns = best.get("columns").and_then(|v| v.as_u64())? as u32;
    let rows = best.get("rows").and_then(|v| v.as_u64())? as u32;
    let cell_width = best.get("width").and_then(|v| v.as_u64())? as u32;
    let cell_height = best.get("height").and_then(|v| v.as_u64())? as u32;
    if columns == 0 || rows == 0 || cell_width == 0 || cell_height == 0 {
        return None;
    }
    let fragments = best
        .get("fragments")?
        .as_array()?
        .iter()
        .filter_map(|frag| {
            let url = frag.get("url")?.as_str()?.to_string();
            let duration = frag.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if url.is_empty() || duration <= 0.0 {
                None
            } else {
                Some(StoryboardFragment { url, duration })
            }
        })
        .collect::<Vec<_>>();
    if fragments.is_empty() {
        return None;
    }
    Some(Storyboard {
        columns,
        rows,
        cell_width,
        cell_height,
        fragments,
    })
}

fn fresh_clip_temp_dir(tmp_root: &Path, clip: &ClipJob) -> Result<PathBuf, String> {
    let safe_id = sanitize_filename(if clip.video.video_id.is_empty() {
        "video"
    } else {
        &clip.video.video_id
    });
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let temp_dir = tmp_root.join(format!("clip_{}_{}_{}", clip.id, safe_id, ms));
    if temp_dir.exists() {
        let _ = fs::remove_dir_all(&temp_dir);
    }
    fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;
    Ok(temp_dir)
}

fn find_downloaded_mp4(temp_dir: &Path, video_id: &str) -> Option<PathBuf> {
    let mut mp4s: Vec<PathBuf> = fs::read_dir(temp_dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("mp4"))
        .collect();
    mp4s.sort_by_key(|p| {
        std::cmp::Reverse(
            p.metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH),
        )
    });
    if mp4s.is_empty() {
        return None;
    }
    if !video_id.is_empty() {
        for p in &mp4s {
            let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            let stem = p.file_stem().and_then(|n| n.to_str()).unwrap_or("");
            if name.starts_with(video_id) || stem.contains(video_id) {
                return Some(p.clone());
            }
        }
    }
    Some(mp4s.remove(0))
}

pub fn download_section_or_full(
    yt_dlp: &Path,
    ffmpeg: &Path,
    clip: &ClipJob,
    tmp_root: &Path,
    cookies_path: Option<&str>,
) -> Result<PathBuf, String> {
    let temp_dir = fresh_clip_temp_dir(tmp_root, clip)?;
    let start_ts = seconds_to_ts(clip.start_seconds);
    let end_ts = seconds_to_ts(clip.end_seconds);
    let cookies = cookie_args(cookies_path);

    let section_template = "%(id)s_%(title)s_%(section_number)s.%(ext)s";
    let mut section_cmd = vec![
        "--no-warnings".into(),
        "--no-playlist".into(),
        "--force-overwrites".into(),
        format!("--download-sections=*{start_ts}-{end_ts}"),
        "-f".into(),
        "bv*+ba/best".into(),
        "--merge-output-format".into(),
        "mp4".into(),
        "-o".into(),
        section_template.into(),
    ];
    section_cmd.extend(cookies.clone());
    section_cmd.push(clip.video.url.clone());

    let (code, _, _) = run_sidecar(yt_dlp, &section_cmd, Some(&temp_dir))?;
    if code == 0 {
        if let Some(found) = find_downloaded_mp4(&temp_dir, &clip.video.video_id) {
            return Ok(found);
        }
    }

    let full_path = temp_dir.join("full.mp4");
    let mut full_cmd = vec![
        "--no-warnings".into(),
        "--no-playlist".into(),
        "--force-overwrites".into(),
        "-f".into(),
        "bv*+ba/best".into(),
        "--merge-output-format".into(),
        "mp4".into(),
        "-o".into(),
        "full.mp4".into(),
    ];
    full_cmd.extend(cookies);
    full_cmd.push(clip.video.url.clone());

    let (full_code, full_stdout, full_stderr) = run_sidecar(yt_dlp, &full_cmd, Some(&temp_dir))?;
    if full_code != 0 || !full_path.exists() {
        let raw = format!("{full_stderr}\n{full_stdout}");
        let err = raw.trim();
        let err_tail = if err.len() > 600 {
            &err[err.len() - 600..]
        } else {
            err
        };
        let reason = if full_code == 0 {
            "file missing after run"
        } else {
            "exit code non-zero"
        };
        return Err(format!(
            "Failed to download video (partial and full). yt-dlp {reason}. Output: {err_tail}"
        ));
    }

    let section_path = temp_dir.join("section.mp4");
    let ff_args = vec![
        "-y".into(),
        "-ss".into(),
        start_ts,
        "-to".into(),
        end_ts,
        "-i".into(),
        full_path.to_string_lossy().into_owned(),
        "-c".into(),
        "copy".into(),
        section_path.to_string_lossy().into_owned(),
    ];
    let (ff_code, ff_stdout, ff_stderr) = run_sidecar(ffmpeg, &ff_args, None)?;
    if ff_code != 0 || !section_path.exists() {
        let raw = format!("{ff_stderr}\n{ff_stdout}");
        let err = raw.trim();
        let err_tail = if err.len() > 600 {
            &err[err.len() - 600..]
        } else {
            err
        };
        return Err(format!(
            "Failed to create section from full download. ffmpeg failed. Output: {err_tail}"
        ));
    }

    Ok(section_path)
}

fn fresh_mp3_temp_dir(tmp_root: &Path, job: &Mp3Job) -> Result<PathBuf, String> {
    let safe_id = sanitize_filename(if job.video.video_id.is_empty() {
        "video"
    } else {
        &job.video.video_id
    });
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let temp_dir = tmp_root.join(format!("mp3_{}_{}_{}", job.id, safe_id, ms));
    if temp_dir.exists() {
        let _ = fs::remove_dir_all(&temp_dir);
    }
    fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;
    Ok(temp_dir)
}

fn find_downloaded_mp3(temp_dir: &Path) -> Option<PathBuf> {
    let mut mp3s: Vec<PathBuf> = fs::read_dir(temp_dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("mp3"))
        .collect();
    mp3s.sort_by_key(|p| {
        std::cmp::Reverse(
            p.metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH),
        )
    });
    mp3s.into_iter().next()
}

fn unique_mp3_output_path(output_dir: &Path, title: &str) -> PathBuf {
    let base = sanitize_filename(title);
    let candidate = output_dir.join(format!("{base}.mp3"));
    if !candidate.exists() {
        return candidate;
    }
    let mut n = 2u32;
    loop {
        let candidate = output_dir.join(format!("{base}_{n}.mp3"));
        if !candidate.exists() {
            return candidate;
        }
        n += 1;
    }
}

pub fn download_full_mp3(
    yt_dlp: &Path,
    ffmpeg: &Path,
    job: &Mp3Job,
    output_dir: &Path,
    tmp_root: &Path,
    cookies_path: Option<&str>,
) -> Result<PathBuf, String> {
    ensure_dir(output_dir)?;
    let temp_dir = fresh_mp3_temp_dir(tmp_root, job)?;
    let cookies = cookie_args(cookies_path);

    let mut args = vec![
        "--no-warnings".into(),
        "--no-playlist".into(),
        "--force-overwrites".into(),
        "-x".into(),
        "--audio-format".into(),
        "mp3".into(),
        "--audio-quality".into(),
        job.bitrate.yt_dlp_quality().into(),
        "--ffmpeg-location".into(),
        ffmpeg.to_string_lossy().into_owned(),
        "-o".into(),
        "%(id)s.%(ext)s".into(),
    ];
    args.extend(cookies);
    args.push(job.video.url.clone());

    let (code, stdout, stderr) = run_sidecar(yt_dlp, &args, Some(&temp_dir))?;
    let result = if code != 0 {
        let raw = format!("{stderr}\n{stdout}");
        let err = raw.trim();
        let err_tail = if err.len() > 600 {
            &err[err.len() - 600..]
        } else {
            err
        };
        Err(format!(
            "Failed to download MP3. yt-dlp exit code non-zero. Output: {err_tail}"
        ))
    } else {
        match find_downloaded_mp3(&temp_dir) {
            Some(found) => {
                let dest = unique_mp3_output_path(output_dir, &job.video.title);
                if fs::rename(&found, &dest).is_err() {
                    fs::copy(&found, &dest)
                        .map_err(|e| format!("Failed to copy MP3 to output: {e}"))?;
                }
                Ok(dest)
            }
            None => Err("MP3 file missing after yt-dlp completed.".into()),
        }
    };

    let _ = fs::remove_dir_all(&temp_dir);
    result
}

/// Prefer manual English, then auto English, then any manual, then any auto.
fn pick_subtitle_track(data: &Value) -> Result<(String, bool), String> {
    let manuals = lang_keys(data.get("subtitles"));
    let autos = lang_keys(data.get("automatic_captions"));

    if let Some(lang) = prefer_english(&manuals) {
        return Ok((lang, false));
    }
    if let Some(lang) = prefer_english(&autos) {
        return Ok((lang, true));
    }
    if let Some(lang) = manuals.first() {
        return Ok((lang.clone(), false));
    }
    if let Some(lang) = autos.first() {
        return Ok((lang.clone(), true));
    }
    Err("No transcript available for this video.".into())
}

fn lang_keys(obj: Option<&Value>) -> Vec<String> {
    let Some(map) = obj.and_then(|v| v.as_object()) else {
        return Vec::new();
    };
    map.keys()
        .filter(|k| *k != "live_chat")
        .cloned()
        .collect()
}

fn prefer_english(langs: &[String]) -> Option<String> {
    let lower: Vec<(String, String)> = langs
        .iter()
        .map(|l| (l.clone(), l.to_ascii_lowercase()))
        .collect();
    if let Some((orig, _)) = lower.iter().find(|(_, l)| l == "en") {
        return Some(orig.clone());
    }
    if let Some((orig, _)) = lower.iter().find(|(_, l)| l.starts_with("en-") || l.starts_with("en_"))
    {
        return Some(orig.clone());
    }
    lower
        .iter()
        .find(|(_, l)| l.starts_with("en"))
        .map(|(orig, _)| orig.clone())
}

fn find_vtt_file(dir: &Path) -> Option<PathBuf> {
    let mut vtts: Vec<PathBuf> = fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("vtt"))
                .unwrap_or(false)
        })
        .collect();
    vtts.sort_by_key(|p| {
        std::cmp::Reverse(
            p.metadata()
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH),
        )
    });
    vtts.into_iter().next()
}

fn parse_vtt_timestamp(ts: &str) -> Option<f64> {
    let ts = ts.trim();
    let parts: Vec<&str> = ts.split(':').collect();
    let (h, m, rest) = match parts.as_slice() {
        [m, rest] => (0.0_f64, m.parse::<f64>().ok()?, *rest),
        [h, m, rest] => (h.parse::<f64>().ok()?, m.parse::<f64>().ok()?, *rest),
        _ => return None,
    };
    let sec = rest.replace(',', ".").parse::<f64>().ok()?;
    Some(h * 3600.0 + m * 60.0 + sec)
}

fn strip_vtt_tags(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut in_tag = false;
    for c in text.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    // Unescape a few common entities
    out.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
}

/// Parse WEBVTT into cues; drop empty / consecutive duplicate text.
pub fn parse_vtt(content: &str) -> Vec<TranscriptCue> {
    let mut cues: Vec<TranscriptCue> = Vec::new();
    let mut lines = content.lines().peekable();

    // Skip header until blank line after WEBVTT
    while let Some(line) = lines.next() {
        if line.trim().is_empty() {
            break;
        }
    }

    while lines.peek().is_some() {
        // Skip blank lines / NOTE / STYLE blocks
        while let Some(peek) = lines.peek() {
            let t = peek.trim();
            if t.is_empty() || t.starts_with("NOTE") || t.starts_with("STYLE") || t.starts_with("REGION")
            {
                let skipped = lines.next().unwrap_or("");
                if skipped.trim().starts_with("NOTE")
                    || skipped.trim().starts_with("STYLE")
                    || skipped.trim().starts_with("REGION")
                {
                    while let Some(l) = lines.next() {
                        if l.trim().is_empty() {
                            break;
                        }
                    }
                }
                continue;
            }
            break;
        }

        let Some(first) = lines.next() else { break };
        let first = first.trim();
        if first.is_empty() {
            continue;
        }

        // Optional cue identifier line before timing
        let timing_line = if first.contains("-->") {
            first.to_string()
        } else {
            match lines.next() {
                Some(l) if l.contains("-->") => l.trim().to_string(),
                _ => continue,
            }
        };

        let start_str = timing_line.split("-->").next().unwrap_or("").trim();
        // Timing may include settings after end timestamp
        let start = match parse_vtt_timestamp(start_str) {
            Some(s) => s,
            None => continue,
        };

        let mut text_parts = Vec::new();
        while let Some(peek) = lines.peek() {
            if peek.trim().is_empty() {
                lines.next();
                break;
            }
            if peek.contains("-->") {
                break;
            }
            text_parts.push(lines.next().unwrap().to_string());
        }

        let raw = text_parts.join(" ");
        let text = strip_vtt_tags(&raw)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if text.is_empty() {
            continue;
        }
        if let Some(last) = cues.last_mut() {
            // YouTube auto VTT often grows the same line word-by-word.
            if text == last.text {
                continue;
            }
            if text.starts_with(&last.text) {
                last.text = text;
                continue;
            }
            if last.text.starts_with(&text) {
                continue;
            }
        }
        cues.push(TranscriptCue {
            start_seconds: start,
            text,
        });
    }

    cues
}

pub fn fetch_transcript(
    yt_dlp: &Path,
    url: &str,
    cookies_path: Option<&str>,
    tmp_root: &Path,
) -> Result<TranscriptResult, String> {
    // Metadata JSON to pick language + title
    let mut meta_args = vec![
        "--no-warnings".into(),
        "-J".into(),
        "--no-playlist".into(),
        "--skip-download".into(),
    ];
    meta_args.extend(cookie_args(cookies_path));
    meta_args.push(url.to_string());

    let (code, stdout, stderr) = run_sidecar(yt_dlp, &meta_args, None)?;
    if code != 0 {
        let err = if !stderr.trim().is_empty() {
            stderr
        } else if !stdout.trim().is_empty() {
            stdout
        } else {
            format!("yt-dlp exited with code {code}")
        };
        return Err(err.trim().to_string());
    }

    let data: Value = serde_json::from_str(&stdout)
        .map_err(|e| format!("Invalid response from yt-dlp: {e}"))?;

    let title = data
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("untitled")
        .to_string();
    let video_id = data
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let (language, is_auto) = pick_subtitle_track(&data)?;

    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe_id = sanitize_filename(if video_id.is_empty() { "video" } else { &video_id });
    let temp_dir = tmp_root.join(format!("transcript_{safe_id}_{ms}"));
    ensure_dir(&temp_dir)?;

    let out_template = temp_dir
        .join("%(id)s")
        .to_string_lossy()
        .into_owned();

    let mut args = vec![
        "--no-warnings".into(),
        "--skip-download".into(),
        "--no-playlist".into(),
        "--sub-langs".into(),
        language.clone(),
        "--sub-format".into(),
        "vtt".into(),
        "-o".into(),
        out_template,
    ];
    if is_auto {
        args.push("--write-auto-subs".into());
    } else {
        args.push("--write-subs".into());
    }
    args.extend(cookie_args(cookies_path));
    args.push(url.to_string());

    let (code, _stdout, stderr) = run_sidecar(yt_dlp, &args, Some(&temp_dir))?;
    let vtt_path = find_vtt_file(&temp_dir);

    let result = if code != 0 && vtt_path.is_none() {
        let err = stderr.trim();
        let err_tail = if err.len() > 400 {
            &err[err.len() - 400..]
        } else {
            err
        };
        Err(format!(
            "Failed to download transcript. {err_tail}"
        ))
    } else {
        match vtt_path {
            Some(path) => {
                let content = fs::read_to_string(&path)
                    .map_err(|e| format!("Failed to read transcript file: {e}"))?;
                let cues = parse_vtt(&content);
                if cues.is_empty() {
                    Err("Transcript file was empty.".into())
                } else {
                    Ok(TranscriptResult {
                        url: url.to_string(),
                        video_id,
                        title,
                        language,
                        is_auto,
                        cues,
                    })
                }
            }
            None => Err("No transcript file written by yt-dlp.".into()),
        }
    };

    let _ = fs::remove_dir_all(&temp_dir);
    result
}
