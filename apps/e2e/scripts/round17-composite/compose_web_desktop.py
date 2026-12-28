#!/usr/bin/env python3
"""S16 合成器：1600×900 / 15fps / 左 Web 横屏 + 右 Desktop 渲染帧 + 原生确认框窗口捕获面板。

复用 `compose_cross_end.py` 的字体、药丸、步骤条与 ffmpeg 解码工具；只替换右侧版式：
Desktop（1280×800）缩放到 512×320 放在右上，原生确认框（572×262，PrintWindow 逐帧）
放在右下，按墙钟与成片时间轴对齐（窗口出现前/关闭后显示占位文案）。
用法（仓库根）：
  python apps/e2e/scripts/round17-composite/compose_web_desktop.py --config <composite.json> --ffmpeg <ffmpeg.exe>
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from compose_cross_end import (
    FPS,
    H,
    M,
    PROGRESS_Y,
    W,
    add_shadow,
    build_decode_cmd,
    draw_pill,
    fit_font,
    font,
    fmt_time,
    read_exact,
    render_chips,
    rounded_mask,
)

ROOT = Path(__file__).resolve().parents[4]
CHIPS_Y, CHIPS_H = 828, 54
CONTENT_RIGHT = W - M
CONTENT_W = CONTENT_RIGHT - M

LEFT_X, LEFT_Y, LEFT_W, LEFT_H = 48, 190, 940, 588
RIGHT_X, RIGHT_Y, RIGHT_W = 1040, 190, 512
DESKTOP_Y, DESKTOP_H = 190, 320
DIALOG_Y, DIALOG_H = 524, 234
FRAME_RADIUS = 12
DIVIDER_X = 1014


def make_base() -> Image.Image:
    yy, xx = np.mgrid[0:H, 0:W].astype("float32")
    t = (yy / (H - 1)) * 0.62 + (xx / (W - 1)) * 0.38
    base = np.zeros((H, W, 3), dtype="float32")
    for c, (a, b) in enumerate([(6, 11), (12, 20), (22, 36)]):
        base[..., c] = a + (b - a) * t
    glow1 = np.exp(-(((xx - 120) ** 2 + (yy - 20) ** 2) / (2 * 430**2)))[..., None]
    base += glow1 * np.array([10, 42, 58], dtype="float32")
    glow2 = np.exp(-(((xx - 1560) ** 2 + (yy - 30) ** 2) / (2 * 360**2)))[..., None]
    base += glow2 * np.array([54, 32, 10], dtype="float32")
    base[::40, :, :] += 3.0
    base[:, ::40, :] += 3.0
    vignette = 1.0 - 0.22 * (((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2) * 0.5
    base *= vignette[..., None]
    rgb = Image.fromarray(np.clip(base, 0, 255).astype("uint8"), "RGB").convert("RGBA")

    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    d.rounded_rectangle([M, 44, M + 5, 90], radius=3, fill=(56, 189, 248, 255))
    d.line([(M, 132), (CONTENT_RIGHT, 132)], fill=(30, 44, 64, 255), width=1)
    # 同屏分隔
    for y in range(200, 800, 16):
        d.line([(DIVIDER_X, y), (DIVIDER_X, y + 7)], fill=(30, 58, 82, 255), width=2)
    d.rounded_rectangle(
        [DIVIDER_X - 18, 474, DIVIDER_X + 18, 506],
        radius=16,
        fill=(11, 34, 51, 255),
        outline=(30, 75, 102, 255),
        width=2,
    )
    d.text((DIVIDER_X, 490), "同屏", font=font(12, "bold"), fill=(125, 211, 252, 255), anchor="mm")
    layer = rgb.copy()
    add_shadow(layer, (LEFT_X, LEFT_Y, LEFT_W, LEFT_H), FRAME_RADIUS)
    add_shadow(layer, (RIGHT_X, DESKTOP_Y, RIGHT_W, DESKTOP_H), FRAME_RADIUS)
    add_shadow(layer, (RIGHT_X, DIALOG_Y, RIGHT_W, DIALOG_H), FRAME_RADIUS)
    layer = Image.alpha_composite(layer, overlay)
    return layer


def draw_header(base: Image.Image, cfg: dict) -> None:
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    d.text((M + 20, 32), cfg.get("eyebrow", "WALNUT · CROSS-END VERIFICATION"), font=font(13, "bold"), fill=(125, 211, 252, 255))
    d.text((M + 20, 44), cfg["title"], font=font(40, "bold"), fill=(248, 250, 252, 255))
    if cfg.get("subtitle"):
        d.text((M + 20, 101), cfg["subtitle"], font=font(16), fill=(148, 163, 184, 255))
    badge = cfg.get("badge", "")
    if badge:
        bf = font(15, "bold")
        bw = bf.getlength(badge) + 28
        draw_pill(d, CONTENT_RIGHT - bw, 36, badge, tone=cfg.get("badge_tone", "green"), font_size=15, height=32, pad_x=14)
    if cfg.get("note"):
        nf = fit_font(cfg["note"], "regular", 14, 460)
        d.text((CONTENT_RIGHT, 82), cfg["note"], font=nf, fill=(148, 163, 184, 255), anchor="ra")
    left = cfg["left"]
    lw = draw_pill(d, LEFT_X, 145, left["badge"], tone="blue", font_size=14, height=28)
    d.text((LEFT_X + lw + 10, 159), left["detail"], font=font(13), fill=(148, 163, 184, 255), anchor="lm")
    if left.get("scene"):
        d.text((LEFT_X + LEFT_W, 159), left["scene"], font=fit_font(left["scene"], "regular", 13, 360), fill=(203, 213, 225, 255), anchor="rm")
    right = cfg["right"]
    rw = draw_pill(d, RIGHT_X, 145, right["badge"], tone="blue", font_size=14, height=28)
    dx = RIGHT_X + rw + 9
    d.text((dx, 159), right["detail"], font=fit_font(right["detail"], "regular", 12, RIGHT_X + RIGHT_W - dx), fill=(148, 163, 184, 255), anchor="lm")
    base.alpha_composite(overlay)


def load_dialog(cfg: dict) -> tuple[list[tuple[int, Path]], int, dict]:
    dialog_cfg = cfg.get("dialog") or {}
    meta_rel = dialog_cfg.get("meta")
    if not meta_rel:
        return [], 0, {}
    meta_path = ROOT / meta_rel
    if not meta_path.exists():
        return [], 0, {}
    meta = json.loads(meta_path.read_text(encoding="utf-8-sig"))
    frames = [(int(item["at"]), meta_path.parent / item["file"]) for item in meta.get("frames", [])]
    frames.sort(key=lambda item: item[0])
    return frames, int(float(dialog_cfg.get("flow_start_wall", 0))), meta


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--ffmpeg", required=True)
    args = parser.parse_args()
    cfg = json.loads(Path(args.config).read_text(encoding="utf-8"))
    ffmpeg = args.ffmpeg
    duration = float(cfg["duration"])
    total_frames = int(round(duration * FPS))
    out_path = ROOT / cfg["out"]
    poster_path = ROOT / cfg["poster"]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    poster_path.parent.mkdir(parents=True, exist_ok=True)

    left_cfg, right_cfg = cfg["left"], cfg["right"]
    web_src = ROOT / left_cfg["src"]
    desktop_src = ROOT / right_cfg["src"]
    for src in (web_src, desktop_src):
        if not src.exists():
            print(f"missing source: {src}", file=sys.stderr)
            return 2
    web_cmd = build_decode_cmd(ffmpeg, web_src, float(left_cfg["start"]), float(left_cfg["duration"]), LEFT_W, LEFT_H, float(left_cfg.get("stretch", 1.0)), bool(left_cfg.get("accurate", False)))
    desktop_cmd = build_decode_cmd(ffmpeg, desktop_src, float(right_cfg["start"]), float(right_cfg["duration"]), RIGHT_W, DESKTOP_H, float(right_cfg.get("stretch", 1.0)), bool(right_cfg.get("accurate", False)))
    enc_cmd = [ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", str(cfg.get("crf", 20)), "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-r", str(FPS), str(out_path)]

    bg = make_base()
    draw_header(bg, cfg)
    web_mask = rounded_mask(LEFT_W, LEFT_H, FRAME_RADIUS)
    desktop_mask = rounded_mask(RIGHT_W, DESKTOP_H, FRAME_RADIUS)
    dialog_mask = rounded_mask(RIGHT_W, DIALOG_H, FRAME_RADIUS)
    dialog_frames, flow_start_wall, _dialog_meta = load_dialog(cfg)
    dialog_cfg = cfg.get("dialog") or {}
    wait_label = dialog_cfg.get("wait_label", "原生确认框（等待桌面端唤起）")
    closed_label = dialog_cfg.get("closed_label", "原生确认框已关闭（已允许）")
    caption = dialog_cfg.get("caption", "原生确认框 · Windows TaskDialog（窗口捕获）")
    last_dialog_at = dialog_frames[-1][0] if dialog_frames else 0
    dialog_cache: dict[int, Image.Image] = {}

    steps = cfg["steps"]
    active_steps = sorted(range(len(steps)), key=lambda i: float(steps[i]["at"]))
    chips = [render_chips(steps, i) for i in range(len(steps))]

    poster_at = cfg.get("poster_at")
    poster_saved = False
    last_web = None
    last_desktop = None

    print(f"[compose-s16] {out_path} · {W}x{H}@{FPS} · {duration:.2f}s ({total_frames} frames) · dialogFrames={len(dialog_frames)}")
    web_proc = subprocess.Popen(web_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    desktop_proc = subprocess.Popen(desktop_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    enc_proc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        for i in range(total_frames):
            t = i / FPS
            web_frame = read_exact(web_proc.stdout, LEFT_W * LEFT_H * 3)
            desktop_frame = read_exact(desktop_proc.stdout, RIGHT_W * DESKTOP_H * 3)
            if web_frame is not None and len(web_frame) == LEFT_W * LEFT_H * 3:
                last_web = web_frame
            if desktop_frame is not None and len(desktop_frame) == RIGHT_W * DESKTOP_H * 3:
                last_desktop = desktop_frame
            if last_web is None or last_desktop is None:
                print(f"[compose-s16] source EOF before frame {i}", file=sys.stderr)
                break
            frame = bg.copy()
            frame.paste(Image.frombytes("RGB", (LEFT_W, LEFT_H), last_web), (LEFT_X, LEFT_Y), web_mask)
            frame.paste(Image.frombytes("RGB", (RIGHT_W, DESKTOP_H), last_desktop), (RIGHT_X, DESKTOP_Y), desktop_mask)
            # 原生确认框面板
            panel = ImageDraw.Draw(frame, "RGBA")
            panel.rounded_rectangle([RIGHT_X, DIALOG_Y, RIGHT_X + RIGHT_W - 1, DIALOG_Y + DIALOG_H - 1], radius=FRAME_RADIUS, fill=(8, 17, 30, 255), outline=(30, 44, 64, 255), width=1)
            chosen = -1
            wall = flow_start_wall + t * 1000.0
            if dialog_frames and flow_start_wall > 0:
                for idx, (at, _path) in enumerate(dialog_frames):
                    if at <= wall:
                        chosen = idx
                    else:
                        break
            if chosen >= 0 and wall <= last_dialog_at + 650:
                img = dialog_cache.get(chosen)
                if img is None:
                    img = Image.open(dialog_frames[chosen][1]).convert("RGB").resize((RIGHT_W, DIALOG_H), Image.LANCZOS)
                    dialog_cache[chosen] = img
                    if len(dialog_cache) > 4:
                        oldest = min(dialog_cache.keys())
                        if oldest != chosen:
                            dialog_cache.pop(oldest, None)
                frame.paste(img, (RIGHT_X, DIALOG_Y), dialog_mask)
                d2 = ImageDraw.Draw(frame, "RGBA")
                d2.rounded_rectangle([RIGHT_X, DIALOG_Y, RIGHT_X + RIGHT_W - 1, DIALOG_Y + DIALOG_H - 1], radius=FRAME_RADIUS, outline=(56, 189, 248, 160), width=1)
            else:
                label = closed_label if (dialog_frames and wall > last_dialog_at + 650) else wait_label
                d2 = ImageDraw.Draw(frame, "RGBA")
                d2.text((RIGHT_X + RIGHT_W / 2, DIALOG_Y + DIALOG_H / 2 - 12), caption, font=fit_font(caption, "bold", 14, RIGHT_W - 40), fill=(125, 211, 252, 255), anchor="mm")
                d2.text((RIGHT_X + RIGHT_W / 2, DIALOG_Y + DIALOG_H / 2 + 14), label, font=fit_font(label, "regular", 13, RIGHT_W - 40), fill=(148, 163, 184, 255), anchor="mm")
            border = ImageDraw.Draw(frame, "RGBA")
            border.rounded_rectangle([LEFT_X, LEFT_Y, LEFT_X + LEFT_W - 1, LEFT_Y + LEFT_H - 1], radius=FRAME_RADIUS, outline=(51, 65, 85, 210), width=1)
            border.rounded_rectangle([RIGHT_X, DESKTOP_Y, RIGHT_X + RIGHT_W - 1, DESKTOP_Y + DESKTOP_H - 1], radius=FRAME_RADIUS, outline=(51, 65, 85, 210), width=1)

            active = 0
            for idx in active_steps:
                if t >= float(steps[idx]["at"]):
                    active = idx
            frame.alpha_composite(chips[active], (M, CHIPS_Y))
            rgb = frame.convert("RGB")
            d = ImageDraw.Draw(rgb)
            bar_w = 1392
            d.rounded_rectangle([M, PROGRESS_Y, M + bar_w, PROGRESS_Y + 3], radius=2, fill=(30, 41, 59))
            fill_w = max(0, min(bar_w, int(bar_w * (t / duration if duration else 0))))
            if fill_w > 0:
                d.rounded_rectangle([M, PROGRESS_Y, M + fill_w, PROGRESS_Y + 3], radius=2, fill=(56, 189, 248))
            d.text((CONTENT_RIGHT, PROGRESS_Y + 1), f"{fmt_time(t)} / {fmt_time(duration)}", font=font(13, "mono"), fill=(100, 116, 139), anchor="rm")
            if poster_at is not None and not poster_saved and t >= float(poster_at):
                rgb.save(poster_path, "PNG")
                poster_saved = True
                print(f"[compose-s16] poster @ {t:.2f}s → {poster_path}")
            enc_proc.stdin.write(rgb.tobytes())
        enc_proc.stdin.close()
    finally:
        for proc in (web_proc, desktop_proc):
            try:
                proc.stdout.close()
            except Exception:
                pass
            proc.wait(timeout=30)
        stderr = enc_proc.stderr.read().decode("utf-8", "replace") if enc_proc.stderr else ""
        enc_proc.wait(timeout=300)
        if enc_proc.returncode != 0:
            print(f"[compose-s16] encoder failed ({enc_proc.returncode}): {stderr[:800]}", file=sys.stderr)
            return 1
    if not poster_saved:
        print("[compose-s16] warning: poster_at not reached", file=sys.stderr)
    print(f"[compose-s16] done: {out_path} ({out_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
