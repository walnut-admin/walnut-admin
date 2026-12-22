#!/usr/bin/env python3
"""Round17 跨端分屏合成器（1600×900 / 15fps / 左 Web 横屏 + 右竖屏手机）。

设计目标：不依赖 ffmpeg drawtext 中文字体能力，直接用 Pillow（微软雅黑）绘制标题条、端名、
场景说明、步骤条、时间码与安全边距；视频帧由 ffmpeg 解码成 rawvideo 后逐帧合成，再交给
libx264 编码。左右两侧分别按各自的时间窗取源，移动端可独立做时间拉伸（`stretch`），
真实联动样例还可通过 `offset`/`anchor` 做事件对齐。

依赖：Python 3.10+、Pillow、numpy；ffmpeg（默认用 round5 视频工具里的 ffmpeg.exe）。
用法（仓库根）：
  python apps/e2e/scripts/round17-composite/compose_cross_end.py \
    --config apps/e2e/scripts/round17-composite/layout-sample.json

配置（JSON）字段见 `layout-sample.json` / `device-lock.json`；所有相对路径相对仓库根。
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[4]
W, H = 1600, 900
FPS = 15

# ── 版式常量（安全边距 48；Web 画面 1000×625 = 1440×900 的 16:10；手机屏 281×625 ≈ 1080×2400）──
M = 48
LEFT_X, LEFT_Y, LEFT_W, LEFT_H = 48, 182, 1000, 625
PHONE_X, PHONE_Y, PHONE_W, PHONE_H = 1170, 182, 281, 625
PHONE_OUTER = (1158, 170, 305, 649)  # 12px 边框
PHONE_RADIUS = 30
FRAME_RADIUS = 14
CHIPS_Y, CHIPS_H = 828, 54
PROGRESS_Y = 888
CONTENT_RIGHT = W - M  # 1552
CONTENT_W = CONTENT_RIGHT - M  # 1504

FONT_REG = Path("C:/Windows/Fonts/msyh.ttc")
FONT_BOLD = Path("C:/Windows/Fonts/msyhbd.ttc")
FONT_MONO = Path("C:/Windows/Fonts/consola.ttf")

TONE = {
    "amber": {"fg": (252, 211, 77), "bg": (58, 42, 12, 245), "border": (180, 83, 9)},
    "green": {"fg": (110, 231, 183), "bg": (11, 47, 37, 245), "border": (5, 150, 105)},
    "blue": {"fg": (125, 211, 252), "bg": (11, 42, 58, 245), "border": (3, 105, 161)},
    "slate": {"fg": (203, 213, 225), "bg": (17, 28, 46, 245), "border": (51, 65, 85)},
}

_font_cache: dict[tuple[int, str], ImageFont.FreeTypeFont] = {}


def font(size: int, kind: str = "regular") -> ImageFont.FreeTypeFont:
    key = (size, kind)
    if key not in _font_cache:
        path = {"regular": FONT_REG, "bold": FONT_BOLD, "mono": FONT_MONO}[kind]
        _font_cache[key] = ImageFont.truetype(str(path), size)
    return _font_cache[key]


def fit_font(text: str, kind: str, start: int, max_width: float, min_size: int = 11) -> ImageFont.FreeTypeFont:
    size = start
    while size > min_size and font(size, kind).getlength(text) > max_width:
        size -= 1
    return font(size, kind)


def size_text(draw: ImageDraw.ImageDraw, text: str, f: ImageFont.FreeTypeFont, xy: tuple[float, float], **kwargs) -> None:
    draw.text(xy, text, font=f, **kwargs)


def draw_pill(
    draw: ImageDraw.ImageDraw,
    x: float,
    y: float,
    text: str,
    tone: str = "blue",
    font_size: int = 15,
    height: int = 30,
    pad_x: int = 13,
) -> float:
    colors = TONE[tone]
    f = font(font_size, "bold")
    width = f.getlength(text) + pad_x * 2
    draw.rounded_rectangle(
        [x, y, x + width, y + height],
        radius=8,
        fill=colors["bg"],
        outline=colors["border"],
        width=2,
    )
    draw.text((x + pad_x, y + height / 2 - 1), text, font=f, fill=colors["fg"], anchor="lm")
    return width


def rounded_mask(width: int, height: int, radius: int) -> Image.Image:
    mask = Image.new("L", (width, height), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, width - 1, height - 1], radius=radius, fill=255)
    return mask


def add_shadow(layer: Image.Image, box: tuple[int, int, int, int], radius: int, blur: int = 24, alpha: int = 155) -> None:
    x, y, width, height = box
    shadow = Image.new("RGBA", layer.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(shadow)
    d.rounded_rectangle([x - 4, y + 4, x + width + 4, y + height + 14], radius=radius + 6, fill=(0, 0, 0, alpha))
    shadow = shadow.filter(ImageFilter.GaussianBlur(blur))
    layer.alpha_composite(shadow)


def make_base() -> Image.Image:
    """静态底板：深色渐变 + 柔光 + 网格 + 标题条 + 端名 + 手机边框 + 分隔线。"""
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    t = (yy / (H - 1)) * 0.62 + (xx / (W - 1)) * 0.38
    base = np.zeros((H, W, 3), dtype=np.float32)
    for c, (a, b) in enumerate([(6, 11), (12, 20), (22, 36)]):
        base[..., c] = a + (b - a) * t
    # 左上青色柔光 + 右上琥珀柔光
    glow1 = np.exp(-(((xx - 120) ** 2 + (yy - 20) ** 2) / (2 * 430**2)))[..., None]
    base += glow1 * np.array([10, 42, 58], dtype=np.float32)
    glow2 = np.exp(-(((xx - 1560) ** 2 + (yy - 30) ** 2) / (2 * 360**2)))[..., None]
    base += glow2 * np.array([54, 32, 10], dtype=np.float32)
    # 细网格
    base[::40, :, :] += 3.0
    base[:, ::40, :] += 3.0
    # 轻微暗角
    vignette = 1.0 - 0.22 * (((xx - W / 2) / (W / 2)) ** 2 + ((yy - H / 2) / (H / 2)) ** 2) * 0.5
    base *= vignette[..., None]
    rgb = Image.fromarray(np.clip(base, 0, 255).astype(np.uint8), "RGB").convert("RGBA")

    # 静态覆盖层
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    # 标题左侧强调条
    d.rounded_rectangle([M, 44, M + 5, 90], radius=3, fill=(56, 189, 248, 255))
    # 分隔线
    d.line([(M, 132), (CONTENT_RIGHT, 132)], fill=(30, 44, 64, 255), width=1)
    # 手机壳
    outer_x, outer_y, outer_w, outer_h = PHONE_OUTER
    # 手机背后的柔和青色光
    halo = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    ImageDraw.Draw(halo).rounded_rectangle(
        [outer_x - 10, outer_y - 6, outer_x + outer_w + 10, outer_y + outer_h + 10],
        radius=44,
        fill=(14, 116, 144, 46),
    )
    overlay = Image.alpha_composite(overlay, halo.filter(ImageFilter.GaussianBlur(26)))
    d = ImageDraw.Draw(overlay)
    d.rounded_rectangle(
        [outer_x, outer_y, outer_x + outer_w, outer_y + outer_h],
        radius=PHONE_RADIUS,
        fill=(4, 8, 15, 255),
        outline=(51, 65, 85, 255),
        width=2,
    )
    d.rounded_rectangle(
        [outer_x + 5, outer_y + 5, outer_x + outer_w - 5, outer_y + outer_h - 5],
        radius=PHONE_RADIUS - 5,
        outline=(20, 31, 48, 255),
        width=1,
    )
    # 同屏分隔（竖向虚线 + 中央 pill 在 frame 循环里画，因为需要恒定相对画面）
    for y in range(200, 800, 16):
        d.line([(1103, y), (1103, y + 7)], fill=(30, 58, 82, 255), width=2)
    d.rounded_rectangle([1081, 474, 1125, 506], radius=16, fill=(11, 34, 51, 255), outline=(30, 75, 102, 255), width=2)
    d.text((1103, 490), "同屏", font=font(13, "bold"), fill=(125, 211, 252, 255), anchor="mm")

    layer = rgb.copy()
    add_shadow(layer, (LEFT_X, LEFT_Y, LEFT_W, LEFT_H), FRAME_RADIUS)
    add_shadow(layer, PHONE_OUTER, PHONE_RADIUS, blur=28, alpha=170)
    layer = Image.alpha_composite(layer, overlay)
    return layer


def draw_header(base: Image.Image, cfg: dict) -> None:
    """标题条 / 徽标 / 说明（写在静态底板上）。"""
    overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(overlay)
    eyebrow = cfg.get("eyebrow", "WALNUT · CROSS-END VERIFICATION")
    d.text((M + 20, 32), eyebrow, font=font(13, "bold"), fill=(125, 211, 252, 255))
    d.text((M + 20, 44), cfg["title"], font=font(40, "bold"), fill=(248, 250, 252, 255))
    subtitle = cfg.get("subtitle", "")
    if subtitle:
        d.text((M + 20, 101), subtitle, font=font(16), fill=(148, 163, 184, 255))

    badge = cfg.get("badge", "")
    tone = cfg.get("badge_tone", "amber")
    if badge:
        bf = font(15, "bold")
        bw = bf.getlength(badge) + 28
        draw_pill(d, CONTENT_RIGHT - bw, 36, badge, tone=tone, font_size=15, height=32, pad_x=14)
    note = cfg.get("note", "")
    if note:
        nf = fit_font(note, "regular", 14, 520)
        d.text((CONTENT_RIGHT, 82), note, font=nf, fill=(148, 163, 184, 255), anchor="ra")

    # 端名标签
    left = cfg["left"]
    lw = draw_pill(d, LEFT_X, 142, left["badge"], tone="blue", font_size=15, height=30)
    d.text((LEFT_X + lw + 10, 157), left["detail"], font=font(14), fill=(148, 163, 184, 255), anchor="lm")
    if left.get("scene"):
        d.text((LEFT_X + LEFT_W, 157), left["scene"], font=fit_font(left["scene"], "regular", 14, 420), fill=(203, 213, 225, 255), anchor="rm")

    right = cfg["right"]
    rw = draw_pill(d, PHONE_OUTER[0], 142, right["badge"], tone="blue", font_size=15, height=30)
    detail_x = PHONE_OUTER[0] + rw + 9
    detail_max = PHONE_OUTER[0] + PHONE_OUTER[2] - detail_x
    d.text((detail_x, 157), right["detail"], font=fit_font(right["detail"], "regular", 13, detail_max), fill=(148, 163, 184, 255), anchor="lm")

    base.alpha_composite(overlay)


def render_chips(steps: list[dict], active: int) -> Image.Image:
    img = Image.new("RGBA", (CONTENT_W, CHIPS_H), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    n = len(steps)
    gap = 12
    cw = (CONTENT_W - gap * (n - 1)) // n
    for i, step in enumerate(steps):
        x = i * (cw + gap)
        is_active = i == active
        fill = (10, 37, 53, 248) if is_active else (13, 23, 38, 235)
        outline = (56, 189, 248, 255) if is_active else (30, 44, 64, 255)
        d.rounded_rectangle([x, 0, x + cw - 1, CHIPS_H - 1], radius=10, fill=fill, outline=outline, width=2 if is_active else 1)
        if is_active:
            d.rounded_rectangle([x + 2, 12, x + 5, CHIPS_H - 13], radius=2, fill=(56, 189, 248, 255))
        num_color = (125, 211, 252, 255) if is_active else (100, 116, 139, 255)
        title_color = (240, 249, 255, 255) if is_active else (203, 213, 225, 255)
        detail_color = (186, 230, 253, 255) if is_active else (124, 140, 160, 255)
        d.text((x + 17, 17), f"{i + 1:02d}", font=font(13, "bold"), fill=num_color, anchor="lm")
        tx = x + 48
        avail = cw - 48 - 12
        d.text((tx, 17), step["title"], font=fit_font(step["title"], "bold", 16, avail), fill=title_color, anchor="lm")
        d.text((tx, 38), step["detail"], font=fit_font(step["detail"], "regular", 13, avail), fill=detail_color, anchor="lm")
    return img


def fmt_time(seconds: float) -> str:
    total = int(round(seconds))
    return f"{total // 60:02d}:{total % 60:02d}"


def build_decode_cmd(
    ffmpeg: str,
    src: Path,
    start: float,
    duration: float,
    out_w: int,
    out_h: int,
    stretch: float = 1.0,
    accurate: bool = False,
) -> list[str]:
    setpts = f"(PTS-STARTPTS)*{stretch}" if abs(stretch - 1.0) > 1e-6 else "PTS-STARTPTS"
    if accurate:
        # 变帧率 / 关键帧稀疏的源（如 adb screenrecord 只有几帧）不能用输入 -ss：
        # ffmpeg 会从下一个关键帧起算，PTS-STARTPTS 把 15s 的静默段丢掉。先全片 fps 重采样，
        # 再按精确时间 trim，保证起始段拿到「覆盖 start 的那一帧」。
        vf = (
            f"fps={FPS},scale={out_w}:{out_h}:flags=lanczos,"
            f"trim=start={start:.4f}:end={start + duration:.4f},setpts={setpts},format=rgb24"
        )
        return [
            ffmpeg,
            "-hide_banner",
            "-loglevel",
            "error",
            "-i",
            str(src),
            "-an",
            "-vf",
            vf,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "pipe:1",
        ]
    vf = f"setpts={setpts},fps={FPS},scale={out_w}:{out_h}:flags=lanczos,format=rgb24"
    return [
        ffmpeg,
        "-hide_banner",
        "-loglevel",
        "error",
        "-ss",
        f"{start:.3f}",
        "-t",
        f"{duration:.3f}",
        "-i",
        str(src),
        "-an",
        "-vf",
        vf,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
    ]


def read_exact(stream, size: int) -> bytes | None:
    chunks: list[bytes] = []
    remaining = size
    while remaining > 0:
        chunk = stream.read(remaining)
        if not chunk:
            return None if not chunks else b"".join(chunks)
        chunks.append(chunk)
        remaining -= len(chunk)
    return b"".join(chunks)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    parser.add_argument("--ffmpeg", default=str(ROOT / "verification-artifacts/2026-12-19-round5/video/tools/package/ffmpeg.exe"))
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
    mobile_src = ROOT / right_cfg["src"]
    for src in (web_src, mobile_src):
        if not src.exists():
            print(f"missing source: {src}", file=sys.stderr)
            return 2

    web_stretch = float(left_cfg.get("stretch", 1.0))
    mobile_stretch = float(right_cfg.get("stretch", 1.0))
    web_cmd = build_decode_cmd(
        ffmpeg, web_src, float(left_cfg["start"]), float(left_cfg["duration"]), LEFT_W, LEFT_H, web_stretch, bool(left_cfg.get("accurate", False))
    )
    mobile_cmd = build_decode_cmd(
        ffmpeg, mobile_src, float(right_cfg["start"]), float(right_cfg["duration"]), PHONE_W, PHONE_H, mobile_stretch, bool(right_cfg.get("accurate", False))
    )

    enc_cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{W}x{H}",
        "-r",
        str(FPS),
        "-i",
        "-",
        "-an",
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        str(cfg.get("crf", 20)),
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-r",
        str(FPS),
        str(out_path),
    ]

    print(f"[compose] {out_path} · {W}x{H}@{FPS} · {duration:.2f}s ({total_frames} frames)")
    web_proc = subprocess.Popen(web_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    mobile_proc = subprocess.Popen(mobile_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    enc_proc = subprocess.Popen(enc_cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    steps = cfg["steps"]
    active_steps = sorted(range(len(steps)), key=lambda i: float(steps[i]["at"]))
    chips = [render_chips(steps, i) for i in range(len(steps))]

    bg = make_base()
    draw_header(bg, cfg)
    web_mask = rounded_mask(LEFT_W, LEFT_H, FRAME_RADIUS)
    phone_mask = rounded_mask(PHONE_W, PHONE_H, 22)

    poster_at = cfg.get("poster_at")
    poster_saved = False
    last_web: bytes | None = None
    last_mobile: bytes | None = None
    frame_bytes = W * H * 3

    try:
        for i in range(total_frames):
            t = i / FPS
            web_frame = read_exact(web_proc.stdout, LEFT_W * LEFT_H * 3)
            mobile_frame = read_exact(mobile_proc.stdout, PHONE_W * PHONE_H * 3)
            if web_frame is not None and len(web_frame) == LEFT_W * LEFT_H * 3:
                last_web = web_frame
            if mobile_frame is not None and len(mobile_frame) == PHONE_W * PHONE_H * 3:
                last_mobile = mobile_frame
            if last_web is None or last_mobile is None:
                print(f"[compose] source EOF before frame {i}", file=sys.stderr)
                break

            frame = bg.copy()
            frame.paste(Image.frombytes("RGB", (LEFT_W, LEFT_H), last_web), (LEFT_X, LEFT_Y), web_mask)
            frame.paste(Image.frombytes("RGB", (PHONE_W, PHONE_H), last_mobile), (PHONE_X, PHONE_Y), phone_mask)
            # 画面细边
            border = ImageDraw.Draw(frame, "RGBA")
            border.rounded_rectangle([LEFT_X, LEFT_Y, LEFT_X + LEFT_W - 1, LEFT_Y + LEFT_H - 1], radius=FRAME_RADIUS, outline=(51, 65, 85, 210), width=1)
            border.rounded_rectangle([PHONE_X, PHONE_Y, PHONE_X + PHONE_W - 1, PHONE_Y + PHONE_H - 1], radius=22, outline=(30, 41, 59, 255), width=1)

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
                print(f"[compose] poster @ {t:.2f}s → {poster_path}")

            enc_proc.stdin.write(rgb.tobytes())
        enc_proc.stdin.close()
    finally:
        for proc in (web_proc, mobile_proc):
            try:
                proc.stdout.close()
            except Exception:
                pass
            proc.wait(timeout=30)
        stderr = enc_proc.stderr.read().decode("utf-8", "replace") if enc_proc.stderr else ""
        enc_proc.wait(timeout=300)
        if enc_proc.returncode != 0:
            print(f"[compose] encoder failed ({enc_proc.returncode}): {stderr[:800]}", file=sys.stderr)
            return 1
        if web_proc.returncode not in (0, None):
            print(f"[compose] web decode exit={web_proc.returncode}: {web_proc.stderr.read().decode('utf-8', 'replace')[:400]}", file=sys.stderr)
        if mobile_proc.returncode not in (0, None):
            print(f"[compose] mobile decode exit={mobile_proc.returncode}: {mobile_proc.stderr.read().decode('utf-8', 'replace')[:400]}", file=sys.stderr)

    if not poster_saved:
        print("[compose] warning: poster_at not reached", file=sys.stderr)
    print(f"[compose] done: {out_path} ({out_path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
