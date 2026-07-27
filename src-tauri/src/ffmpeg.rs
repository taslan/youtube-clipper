use std::path::{Path, PathBuf};
use std::process::Command;

use crate::models::{
    choose_target_height, sanitize_filename, seconds_to_ts, AspectRatioOption, ClipJob, CropAnchor,
};

pub fn build_ffmpeg_filters(clip: &ClipJob, target_height: u32) -> Vec<String> {
    if clip.aspect_ratio == AspectRatioOption::Original && !clip.blur_background {
        return vec![
            "-vf".into(),
            format!("scale=-2:{target_height}"),
            "-c:a".into(),
            "copy".into(),
        ];
    }

    if clip.blur_background {
        let (bg_w, bg_h) = match clip.aspect_ratio {
            AspectRatioOption::Ar916 => (1080, 1920),
            AspectRatioOption::Ar11 => (1080, 1080),
            _ => (1920, 1080),
        };
        let fg_h = (bg_h as f64 * 0.8) as i32;
        let filter_complex = format!(
            "[0:v]scale={bg_w}:{bg_h},boxblur=luma_radius=20:luma_power=1[bg];\
[0:v]scale=-2:{fg_h}:force_original_aspect_ratio=decrease[fg];\
[bg][fg]overlay=(W-w)/2:(H-h)/2"
        );
        return vec![
            "-filter_complex".into(),
            filter_complex,
            "-c:a".into(),
            "copy".into(),
        ];
    }

    if clip.aspect_ratio == AspectRatioOption::Ar11 {
        let size = target_height;
        let vf = format!(
            "scale='min({size},iw)':'min({size},ih)':force_original_aspect_ratio=decrease,\
crop={size}:{size}:(in_w-out_w)/2:(in_h-out_h)/2"
        );
        return vec!["-vf".into(), vf, "-c:a".into(), "copy".into()];
    }

    if clip.aspect_ratio == AspectRatioOption::Ar916 {
        let crop_expr = match clip.crop_anchor {
            CropAnchor::Left => "crop=iw*9/16:ih:0:(in_h-out_h)/2",
            CropAnchor::Right => "crop=iw*9/16:ih:(in_w-out_w):(in_h-out_h)/2",
            CropAnchor::Center => "crop=iw*9/16:ih:(in_w-out_w)/2:(in_h-out_h)/2",
        };
        let vf = format!("scale=-2:{target_height},{crop_expr}");
        return vec!["-vf".into(), vf, "-c:a".into(), "copy".into()];
    }

    if clip.aspect_ratio == AspectRatioOption::Ar169 {
        let (w, h) = (1920, 1080);
        let vf = format!(
            "scale='min({w},iw)':'min({h},ih)':force_original_aspect_ratio=decrease,\
pad={w}:{h}:({w}-iw)/2:({h}-ih)/2:black"
        );
        return vec!["-vf".into(), vf, "-c:a".into(), "copy".into()];
    }

    vec![
        "-vf".into(),
        format!("scale=-2:{target_height}"),
        "-c:a".into(),
        "copy".into(),
    ]
}

pub fn process_clip_ffmpeg(
    ffmpeg: &Path,
    clip: &ClipJob,
    source_file: &Path,
    output_dir: &Path,
) -> Result<PathBuf, String> {
    let safe_title = sanitize_filename(&clip.video.title);
    let start_label = seconds_to_ts(clip.start_seconds).replace(':', "-");
    let end_label = seconds_to_ts(clip.end_seconds).replace(':', "-");
    let out_name = format!("{safe_title}_{start_label}_to_{end_label}.mp4");
    let out_path = output_dir.join(out_name);

    let target_h = choose_target_height(&clip.resolution, clip.video.max_height);
    let filter_args = build_ffmpeg_filters(clip, target_h);

    let mut args = vec![
        "-y".into(),
        "-i".into(),
        source_file.to_string_lossy().into_owned(),
    ];
    args.extend(filter_args);
    args.push(out_path.to_string_lossy().into_owned());

    let output = Command::new(ffmpeg)
        .args(&args)
        .output()
        .map_err(|e| format!("ffmpeg failed to start: {e}"))?;
    let code = output.status.code().unwrap_or(-1);
    if code != 0 || !out_path.exists() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let stdout = String::from_utf8_lossy(&output.stdout);
        let raw = format!("{stderr}\n{stdout}");
        let err = raw.trim();
        let err_tail = if err.len() > 600 {
            &err[err.len() - 600..]
        } else {
            err
        };
        return Err(format!("ffmpeg processing failed. Output: {err_tail}"));
    }

    Ok(out_path)
}
