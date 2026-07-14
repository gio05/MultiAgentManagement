#!/usr/bin/env bash
# ============================================================================
# create-video.sh — Video creation helper for the Video Creator agent
# ============================================================================
#
# This script provides common video creation operations that the Video Creator
# agent calls via bash. It wraps ffmpeg commands for typical production tasks.
#
# Usage:
#   ./scripts/create-video.sh <command> [options]
#
# Commands:
#   slideshow    — Create a video slideshow from images
#   text-video   — Create a video with text on a colored background
#   add-audio    — Add audio track to a video
#   add-subs     — Burn subtitles into a video
#   trim         — Trim a video to a specific time range
#   concat       — Concatenate multiple videos
#   resize       — Resize a video to target dimensions
#   thumbnail    — Extract a thumbnail frame from a video
#   gif          — Convert video segment to GIF
#   info         — Show video file information
#
# Requirements:
#   - ffmpeg and ffprobe must be installed
#   - ImageMagick (convert) for some text-video operations
#
# ============================================================================

set -euo pipefail

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

# ---- Helpers ----

log_info() { echo -e "${GREEN}✅ $1${NC}"; }
log_warn() { echo -e "${YELLOW}⚠️  $1${NC}"; }
log_error() { echo -e "${RED}❌ $1${NC}" >&2; }

check_ffmpeg() {
    if ! command -v ffmpeg &> /dev/null; then
        log_error "ffmpeg is not installed. Install it with: sudo apt install ffmpeg"
        exit 1
    fi
}

check_ffprobe() {
    if ! command -v ffprobe &> /dev/null; then
        log_error "ffprobe is not installed. Install it with: sudo apt install ffmpeg"
        exit 1
    fi
}

show_help() {
    cat << 'EOF'
Video Creator Helper Script

Usage: ./scripts/create-video.sh <command> [options]

Commands:

  slideshow --images <dir|glob> --output <file> [--duration <secs>] [--transition <type>] [--size <WxH>]
      Create a video slideshow from images.
      --images     Directory of images or glob pattern (e.g., "img/*.png")
      --output     Output video file path
      --duration   Duration per slide in seconds (default: 3)
      --transition Transition type: fade, none (default: fade)
      --size       Output resolution WxH (default: 1920x1080)

  text-video --text <text> --output <file> [--duration <secs>] [--bg <color>] [--fg <color>] [--size <WxH>] [--fontsize <px>]
      Create a video with centered text on a solid background.
      --text       Text to display (use '\n' for line breaks)
      --output     Output video file path
      --duration   Video duration in seconds (default: 5)
      --bg         Background color (default: black)
      --fg         Text color (default: white)
      --size       Resolution WxH (default: 1920x1080)
      --fontsize   Font size in pixels (default: 72)

  add-audio --video <file> --audio <file> --output <file> [--loop]
      Add an audio track to a video.
      --video      Input video file
      --audio      Audio file (mp3, wav, etc.)
      --output     Output video file
      --loop       Loop audio to match video length

  add-subs --video <file> --subs <file> --output <file> [--fontsize <px>] [--color <hex>]
      Burn subtitles into a video.
      --video      Input video file
      --subs       Subtitle file (.srt or .vtt)
      --output     Output video file
      --fontsize   Subtitle font size (default: 24)
      --color      Subtitle color as hex without # (default: ffffff)

  trim --input <file> --output <file> --start <HH:MM:SS> [--duration <HH:MM:SS>] [--end <HH:MM:SS>]
      Trim a video to a specific time range.

  concat --inputs <file1,file2,...> --output <file>
      Concatenate multiple videos into one.

  resize --input <file> --output <file> --size <WxH> [--fit <fit|fill|stretch>]
      Resize a video to target dimensions.
      --fit        How to handle aspect ratio: fit (letterbox), fill (crop), stretch (default: fit)

  thumbnail --input <file> --output <file> [--time <HH:MM:SS>]
      Extract a single frame as an image.
      --time       Timestamp to extract (default: 00:00:01)

  gif --input <file> --output <file> [--start <HH:MM:SS>] [--duration <secs>] [--width <px>] [--fps <n>]
      Convert a video segment to an animated GIF.

  info --input <file>
      Show detailed information about a video file.

EOF
}

# ---- Commands ----

cmd_slideshow() {
    local images_path="" output="" duration=3 transition="fade" size="1920x1080"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --images) images_path="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --duration) duration="$2"; shift 2 ;;
            --transition) transition="$2"; shift 2 ;;
            --size) size="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$images_path" ]] && { log_error "--images is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    local width="${size%x*}"
    local height="${size#*x}"

    # Create output directory
    mkdir -p "$(dirname "$output")"

    # Collect image files
    local tmplist
    tmplist=$(mktemp /tmp/ffmpeg_slideshow_XXXXX.txt)

    if [[ -d "$images_path" ]]; then
        # Directory — grab all image files sorted
        for f in "$images_path"/*.{png,jpg,jpeg,webp,bmp} 2>/dev/null; do
            [[ -f "$f" ]] && echo "file '$(realpath "$f")'" >> "$tmplist" && echo "duration $duration" >> "$tmplist"
        done
    else
        # Glob pattern
        for f in $images_path; do
            [[ -f "$f" ]] && echo "file '$(realpath "$f")'" >> "$tmplist" && echo "duration $duration" >> "$tmplist"
        done
    fi

    local count
    count=$(grep -c "^file " "$tmplist" 2>/dev/null || echo 0)
    if [[ "$count" -eq 0 ]]; then
        log_error "No images found at: $images_path"
        rm -f "$tmplist"
        exit 1
    fi

    echo "📹 Creating slideshow from $count images..."

    if [[ "$transition" == "fade" ]]; then
        # Simple crossfade approach
        ffmpeg -y -f concat -safe 0 -i "$tmplist" \
            -vf "scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:-1:-1:color=black,format=yuv420p" \
            -c:v libx264 -preset medium -crf 23 \
            -pix_fmt yuv420p \
            "$output" 2>/dev/null
    else
        ffmpeg -y -f concat -safe 0 -i "$tmplist" \
            -vf "scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:-1:-1:color=black,format=yuv420p" \
            -c:v libx264 -preset medium -crf 23 \
            -pix_fmt yuv420p \
            "$output" 2>/dev/null
    fi

    rm -f "$tmplist"
    log_info "Slideshow created: $output ($count images × ${duration}s each)"
}

cmd_text_video() {
    local text="" output="" duration=5 bg="black" fg="white" size="1920x1080" fontsize=72

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --text) text="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --duration) duration="$2"; shift 2 ;;
            --bg) bg="$2"; shift 2 ;;
            --fg) fg="$2"; shift 2 ;;
            --size) size="$2"; shift 2 ;;
            --fontsize) fontsize="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$text" ]] && { log_error "--text is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    local width="${size%x*}"
    local height="${size#*x}"

    mkdir -p "$(dirname "$output")"

    echo "📹 Creating text video: \"${text:0:50}\"..."

    # Escape special characters for ffmpeg drawtext
    local escaped_text
    escaped_text=$(echo "$text" | sed "s/'/'\\\\\\''/g" | sed 's/:/\\:/g')

    ffmpeg -y \
        -f lavfi -i "color=c=${bg}:s=${size}:d=${duration}:r=30" \
        -vf "drawtext=text='${escaped_text}':fontsize=${fontsize}:fontcolor=${fg}:x=(w-text_w)/2:y=(h-text_h)/2:line_spacing=20" \
        -c:v libx264 -preset medium -crf 23 \
        -pix_fmt yuv420p \
        "$output" 2>/dev/null

    log_info "Text video created: $output (${duration}s, ${size})"
}

cmd_add_audio() {
    local video="" audio="" output="" loop=false

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --video) video="$2"; shift 2 ;;
            --audio) audio="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --loop) loop=true; shift ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$video" ]] && { log_error "--video is required"; exit 1; }
    [[ -z "$audio" ]] && { log_error "--audio is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    mkdir -p "$(dirname "$output")"

    echo "🔊 Adding audio to video..."

    if $loop; then
        ffmpeg -y -i "$video" -stream_loop -1 -i "$audio" \
            -c:v copy -c:a aac -shortest \
            "$output" 2>/dev/null
    else
        ffmpeg -y -i "$video" -i "$audio" \
            -c:v copy -c:a aac -shortest \
            "$output" 2>/dev/null
    fi

    log_info "Audio added: $output"
}

cmd_add_subs() {
    local video="" subs="" output="" fontsize=24 color="ffffff"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --video) video="$2"; shift 2 ;;
            --subs) subs="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --fontsize) fontsize="$2"; shift 2 ;;
            --color) color="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$video" ]] && { log_error "--video is required"; exit 1; }
    [[ -z "$subs" ]] && { log_error "--subs is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    mkdir -p "$(dirname "$output")"

    echo "💬 Burning subtitles into video..."

    ffmpeg -y -i "$video" \
        -vf "subtitles=${subs}:force_style='FontSize=${fontsize},PrimaryColour=&H${color}&,BorderStyle=3,Outline=2,Shadow=1'" \
        -c:v libx264 -preset medium -crf 23 \
        -c:a copy \
        "$output" 2>/dev/null

    log_info "Subtitles burned in: $output"
}

cmd_trim() {
    local input="" output="" start="" duration="" end=""

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --input) input="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --start) start="$2"; shift 2 ;;
            --duration) duration="$2"; shift 2 ;;
            --end) end="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$input" ]] && { log_error "--input is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }
    [[ -z "$start" ]] && { log_error "--start is required"; exit 1; }

    mkdir -p "$(dirname "$output")"

    echo "✂️  Trimming video..."

    if [[ -n "$duration" ]]; then
        ffmpeg -y -i "$input" -ss "$start" -t "$duration" -c copy "$output" 2>/dev/null
    elif [[ -n "$end" ]]; then
        ffmpeg -y -i "$input" -ss "$start" -to "$end" -c copy "$output" 2>/dev/null
    else
        ffmpeg -y -i "$input" -ss "$start" -c copy "$output" 2>/dev/null
    fi

    log_info "Trimmed: $output"
}

cmd_concat() {
    local inputs="" output=""

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --inputs) inputs="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$inputs" ]] && { log_error "--inputs is required (comma-separated file list)"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    mkdir -p "$(dirname "$output")"

    local tmplist
    tmplist=$(mktemp /tmp/ffmpeg_concat_XXXXX.txt)

    IFS=',' read -ra files <<< "$inputs"
    for f in "${files[@]}"; do
        f=$(echo "$f" | xargs) # trim whitespace
        [[ -f "$f" ]] || { log_error "File not found: $f"; rm -f "$tmplist"; exit 1; }
        echo "file '$(realpath "$f")'" >> "$tmplist"
    done

    echo "🔗 Concatenating ${#files[@]} videos..."

    ffmpeg -y -f concat -safe 0 -i "$tmplist" -c copy "$output" 2>/dev/null

    rm -f "$tmplist"
    log_info "Concatenated: $output"
}

cmd_resize() {
    local input="" output="" size="" fit="fit"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --input) input="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --size) size="$2"; shift 2 ;;
            --fit) fit="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$input" ]] && { log_error "--input is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }
    [[ -z "$size" ]] && { log_error "--size is required (e.g., 1920x1080)"; exit 1; }

    local width="${size%x*}"
    local height="${size#*x}"

    mkdir -p "$(dirname "$output")"

    echo "📐 Resizing video to ${size}..."

    case "$fit" in
        fit)
            ffmpeg -y -i "$input" \
                -vf "scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:-1:-1:color=black" \
                -c:v libx264 -preset medium -crf 23 -c:a copy \
                "$output" 2>/dev/null
            ;;
        fill)
            ffmpeg -y -i "$input" \
                -vf "scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}" \
                -c:v libx264 -preset medium -crf 23 -c:a copy \
                "$output" 2>/dev/null
            ;;
        stretch)
            ffmpeg -y -i "$input" \
                -vf "scale=${width}:${height}" \
                -c:v libx264 -preset medium -crf 23 -c:a copy \
                "$output" 2>/dev/null
            ;;
        *)
            log_error "Unknown fit mode: $fit (use: fit, fill, stretch)"
            exit 1
            ;;
    esac

    log_info "Resized: $output (${size}, mode: ${fit})"
}

cmd_thumbnail() {
    local input="" output="" time="00:00:01"

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --input) input="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --time) time="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$input" ]] && { log_error "--input is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    mkdir -p "$(dirname "$output")"

    echo "🖼️  Extracting thumbnail at ${time}..."

    ffmpeg -y -i "$input" -ss "$time" -vframes 1 "$output" 2>/dev/null

    log_info "Thumbnail: $output"
}

cmd_gif() {
    local input="" output="" start="00:00:00" duration=5 width=480 fps=10

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --input) input="$2"; shift 2 ;;
            --output) output="$2"; shift 2 ;;
            --start) start="$2"; shift 2 ;;
            --duration) duration="$2"; shift 2 ;;
            --width) width="$2"; shift 2 ;;
            --fps) fps="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$input" ]] && { log_error "--input is required"; exit 1; }
    [[ -z "$output" ]] && { log_error "--output is required"; exit 1; }

    mkdir -p "$(dirname "$output")"

    echo "🎞️  Creating GIF..."

    ffmpeg -y -i "$input" -ss "$start" -t "$duration" \
        -vf "fps=${fps},scale=${width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse" \
        "$output" 2>/dev/null

    local size
    size=$(du -h "$output" | cut -f1)
    log_info "GIF created: $output (${size})"
}

cmd_info() {
    local input=""

    while [[ $# -gt 0 ]]; do
        case "$1" in
            --input) input="$2"; shift 2 ;;
            *) log_error "Unknown option: $1"; exit 1 ;;
        esac
    done

    [[ -z "$input" ]] && { log_error "--input is required"; exit 1; }

    check_ffprobe

    echo "📋 Video Info: $input"
    echo "─────────────────────────────────────"

    ffprobe -v quiet -print_format json -show_format -show_streams "$input" 2>/dev/null | \
        python3 -c "
import json, sys
data = json.load(sys.stdin)
fmt = data.get('format', {})
print(f\"  File:      {fmt.get('filename', 'N/A')}\")
print(f\"  Duration:  {float(fmt.get('duration', 0)):.1f}s\")
print(f\"  Size:      {int(fmt.get('size', 0)) / 1024 / 1024:.1f} MB\")
print(f\"  Bitrate:   {int(fmt.get('bit_rate', 0)) / 1000:.0f} kbps\")
for s in data.get('streams', []):
    if s['codec_type'] == 'video':
        print(f\"  Video:     {s.get('codec_name', '?')} {s.get('width', '?')}x{s.get('height', '?')} @ {eval(s.get('r_frame_rate', '0/1')):.0f}fps\")
    elif s['codec_type'] == 'audio':
        print(f\"  Audio:     {s.get('codec_name', '?')} {s.get('sample_rate', '?')}Hz {s.get('channels', '?')}ch\")
" 2>/dev/null || echo "  (Could not parse video info)"
}

# ---- Main dispatcher ----

main() {
    check_ffmpeg

    if [[ $# -eq 0 ]]; then
        show_help
        exit 0
    fi

    local command="$1"
    shift

    case "$command" in
        slideshow)   cmd_slideshow "$@" ;;
        text-video)  cmd_text_video "$@" ;;
        add-audio)   cmd_add_audio "$@" ;;
        add-subs)    cmd_add_subs "$@" ;;
        trim)        cmd_trim "$@" ;;
        concat)      cmd_concat "$@" ;;
        resize)      cmd_resize "$@" ;;
        thumbnail)   cmd_thumbnail "$@" ;;
        gif)         cmd_gif "$@" ;;
        info)        cmd_info "$@" ;;
        help|--help|-h) show_help ;;
        *)
            log_error "Unknown command: $command"
            echo "Run './scripts/create-video.sh help' for usage."
            exit 1
            ;;
    esac
}

main "$@"
