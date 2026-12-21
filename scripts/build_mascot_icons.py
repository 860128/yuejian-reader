#!/usr/bin/env python3
"""Generate Android adaptive/legacy launcher icons and in-app WebP previews
for YueJian's 5 fixed mascot mood slots.

Usage:
    python scripts/build_mascot_icons.py
    python scripts/build_mascot_icons.py --source "C:\\path\\to\\new_pngs"
    python scripts/build_mascot_icons.py --preview-out "preview.png"
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFilter, ImageFont

REPO_ROOT = Path(__file__).resolve().parent.parent
SOURCE_DIR = REPO_ROOT / "assets" / "mascot-source"
MANIFEST_PATH = SOURCE_DIR / "manifest.json"
RES_DIR = REPO_ROOT / "android" / "app" / "src" / "main" / "res"
ANYDPI_DIR = RES_DIR / "mipmap-anydpi-v26"
VALUES_DIR = RES_DIR / "values"
PUBLIC_MASCOT_DIR = REPO_ROOT / "public" / "mascot"

ADAPTIVE_SIZES = {
    "mipmap-mdpi": 108,
    "mipmap-hdpi": 162,
    "mipmap-xhdpi": 216,
    "mipmap-xxhdpi": 324,
    "mipmap-xxxhdpi": 432,
}

LEGACY_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}


def center_crop_square(img: Image.Image) -> Image.Image:
    w, h = img.size
    if w == h:
        return img
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    return img.crop((left, top, left + side, top + side))


def sample_border_color(img: Image.Image, override_hex: str | None) -> tuple[int, int, int]:
    if override_hex:
        hx = override_hex.strip().lstrip("#")
        if len(hx) == 6:
            return (int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16))

    small = img.convert("RGB").resize((100, 100), Image.Resampling.BILINEAR)
    px = small.load()
    band = 4  # outer 4% ring
    rs = gs = bs = count = 0
    for y in range(100):
        for x in range(100):
            if x < band or x >= 100 - band or y < band or y >= 100 - band:
                r, g, b = px[x, y]
                rs += r
                gs += g
                bs += b
                count += 1
    if count == 0:
        return (245, 240, 255)
    return (round(rs / count), round(gs / count), round(bs / count))


def rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    return "#{:02X}{:02X}{:02X}".format(*rgb)


def make_blurred_backdrop(
    src_rgba: Image.Image,
    canvas_size: int,
    edge_rgb: tuple[int, int, int],
    blur_radius: float,
    tint_alpha: float = 0.0,
) -> Image.Image:
    bg = src_rgba.convert("RGBA").resize((canvas_size, canvas_size), Image.Resampling.LANCZOS)
    bg = bg.filter(ImageFilter.GaussianBlur(radius=blur_radius))
    tint = Image.new("RGBA", (canvas_size, canvas_size), (*edge_rgb, round(255 * tint_alpha)))
    return Image.alpha_composite(bg, tint)


def make_feathered_square_mask(size: int, feather_px: int) -> Image.Image:
    if feather_px <= 1:
        return Image.new("L", (size, size), 255)

    # Separable smoothstep edge feather so corners blend cleanly without hard seams.
    def ramp(i: int) -> float:
        d = min(i, size - 1 - i)
        if d >= feather_px:
            return 1.0
        t = max(0.0, min(1.0, (d + 0.5) / feather_px))
        return t * t * (3.0 - 2.0 * t)

    xs = [ramp(x) for x in range(size)]
    ys = [ramp(y) for y in range(size)]
    data = bytearray(size * size)
    for y, ry in enumerate(ys):
        row_off = y * size
        for x, rx in enumerate(xs):
            data[row_off + x] = round(255.0 * rx * ry)
    return Image.frombytes("L", (size, size), bytes(data))


def compose_centered_with_blur(
    src_rgba: Image.Image,
    canvas_size: int,
    edge_rgb: tuple[int, int, int],
    scale: float,
    feather_ratio: float,
    blur_radius: float,
) -> Image.Image:
    # Fill outer safe-zone margin with sampled solid edge color (no face-bleed halo seam).
    canvas = Image.new("RGBA", (canvas_size, canvas_size), (*edge_rgb, 255))
    inner_size = max(1, round(canvas_size * scale))
    inner = src_rgba.resize((inner_size, inner_size), Image.Resampling.LANCZOS)
    feather_px = max(2, round(inner_size * feather_ratio))
    edge_mask = make_feathered_square_mask(inner_size, feather_px)

    # Multiply with existing alpha in case a future replacement PNG has transparency.
    r, g, b, a = inner.split()
    combined_alpha = Image.new("L", (inner_size, inner_size))
    pa = a.load()
    pe = edge_mask.load()
    pc = combined_alpha.load()
    for y in range(inner_size):
        for x in range(inner_size):
            pc[x, y] = (pa[x, y] * pe[x, y]) // 255
    inner_feathered = Image.merge("RGBA", (r, g, b, combined_alpha))

    offset = ((canvas_size - inner_size) // 2, (canvas_size - inner_size) // 2)
    canvas.alpha_composite(inner_feathered, dest=offset)
    return canvas


def make_circle_mask(size: int, margin: int = 0) -> Image.Image:
    ss = 4
    big = Image.new("L", (size * ss, size * ss), 0)
    draw = ImageDraw.Draw(big)
    pad = margin * ss
    draw.ellipse((pad, pad, size * ss - 1 - pad, size * ss - 1 - pad), fill=255)
    return big.resize((size, size), Image.Resampling.LANCZOS)


def make_squircle_mask(size: int, radius_ratio: float = 0.27) -> Image.Image:
    ss = 4
    big = Image.new("L", (size * ss, size * ss), 0)
    draw = ImageDraw.Draw(big)
    draw.rounded_rectangle(
        (0, 0, size * ss - 1, size * ss - 1),
        radius=round(size * ss * radius_ratio),
        fill=255,
    )
    return big.resize((size, size), Image.Resampling.LANCZOS)


def write_adaptive_xml(mood: str) -> None:
    ANYDPI_DIR.mkdir(parents=True, exist_ok=True)
    xml = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
        f'    <background android:drawable="@color/ic_launcher_bg_{mood}"/>\n'
        f'    <foreground android:drawable="@mipmap/ic_launcher_{mood}_foreground"/>\n'
        "</adaptive-icon>\n"
    )
    (ANYDPI_DIR / f"ic_launcher_{mood}.xml").write_text(xml, encoding="utf-8")
    (ANYDPI_DIR / f"ic_launcher_{mood}_round.xml").write_text(xml, encoding="utf-8")


def write_background_colors_xml(colors: list[tuple[str, str]], default_hex: str) -> None:
    VALUES_DIR.mkdir(parents=True, exist_ok=True)
    lines = [
        '<?xml version="1.0" encoding="utf-8"?>',
        "<resources>",
        f'    <color name="ic_launcher_background">{default_hex}</color>',
    ]
    for mood, hx in colors:
        lines.append(f'    <color name="ic_launcher_bg_{mood}">{hx}</color>')
    lines.append("</resources>")
    (VALUES_DIR / "ic_launcher_background.xml").write_text("\n".join(lines) + "\n", encoding="utf-8")


def crop_visible_region(adaptive_432: Image.Image, ratio: float) -> Image.Image:
    size = adaptive_432.size[0]
    side = round(size * ratio)
    left = (size - side) // 2
    return adaptive_432.crop((left, left, left + side, left + side))


def build_preview_sheet(rows: list[tuple[str, Image.Image, float]], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    cell = 200
    pad = 24
    label_w = 150
    header_h = 44
    width = label_w + 3 * cell + 4 * pad
    height = header_h + len(rows) * (cell + pad) + pad

    sheet = Image.new("RGBA", (width, height), (242, 244, 248, 255))
    draw = ImageDraw.Draw(sheet)
    try:
        font = ImageFont.truetype("arial.ttf", 18)
        header_font = ImageFont.truetype("arial.ttf", 16)
    except Exception:
        font = ImageFont.load_default()
        header_font = font

    headers = ["Adaptive 432px", "Circle 66.7% Mask", "Squircle 68% Mask"]
    for idx, title in enumerate(headers):
        x = label_w + pad + idx * (cell + pad)
        draw.text((x + 12, 12), title, fill=(40, 48, 64, 255), font=header_font)

    circle_mask = make_circle_mask(cell)
    squircle_mask = make_squircle_mask(cell, radius_ratio=0.27)

    for row_i, (mood, fg_432, safe_scale) in enumerate(rows):
        y = header_h + pad + row_i * (cell + pad)
        draw.text((20, y + cell // 2 - 22), mood, fill=(30, 36, 48, 255), font=font)
        draw.text((20, y + cell // 2 + 4), f"scale={safe_scale:.2f}", fill=(95, 106, 125, 255), font=header_font)

        # Col 1: Full adaptive foreground + dashed-ish 66.7% safe zone guide
        col1 = fg_432.resize((cell, cell), Image.Resampling.LANCZOS)
        sheet.alpha_composite(col1, (label_w + pad, y))
        c_draw = ImageDraw.Draw(sheet)
        g = round(cell * (1.0 - 0.667) / 2.0)
        c_draw.ellipse(
            (label_w + pad + g, y + g, label_w + pad + cell - g, y + cell - g),
            outline=(255, 255, 255, 190),
            width=2,
        )

        # Col 2: Circle crop (66.7% Android standard visible region)
        c_vis = crop_visible_region(fg_432, 0.667).resize((cell, cell), Image.Resampling.LANCZOS)
        c_out = Image.new("RGBA", (cell, cell), (0, 0, 0, 0))
        c_out.paste(c_vis, (0, 0), circle_mask)
        sheet.alpha_composite(c_out, (label_w + 2 * pad + cell, y))

        # Col 3: Squircle crop (68% HyperOS/MIUI visible region)
        s_vis = crop_visible_region(fg_432, 0.68).resize((cell, cell), Image.Resampling.LANCZOS)
        s_out = Image.new("RGBA", (cell, cell), (0, 0, 0, 0))
        s_out.paste(s_vis, (0, 0), squircle_mask)
        sheet.alpha_composite(s_out, (label_w + 3 * pad + 2 * cell, y))

    sheet.convert("RGB").save(out_path, "PNG")
    print(f"Saved preview contact sheet: {out_path}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Build YueJian mascot launcher icons and WebP previews.")
    parser.add_argument("--source", type=str, default=None, help="Optional folder containing replacement PNGs.")
    parser.add_argument("--preview-out", type=str, default=None, help="Optional path to save mask preview PNG.")
    args = parser.parse_args()

    if not MANIFEST_PATH.exists():
        print(f"ERROR: Manifest not found: {MANIFEST_PATH}", file=sys.stderr)
        return 1

    manifest: dict[str, Any] = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    default_safe_scale = float(manifest.get("defaultSafeScale", 0.72))
    default_feather_ratio = float(manifest.get("defaultFeatherRatio", 0.055))
    preview_size = int(manifest.get("previewSize", 256))
    slots: list[dict[str, Any]] = manifest["slots"]

    if args.source:
        ext_dir = Path(args.source)
        if not ext_dir.is_dir():
            print(f"ERROR: --source directory does not exist: {ext_dir}", file=sys.stderr)
            return 1
        copied = 0
        for slot in slots:
            fname = slot["file"]
            src_candidate = ext_dir / fname
            if src_candidate.exists():
                SOURCE_DIR.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src_candidate, SOURCE_DIR / fname)
                copied += 1
                print(f"Copied replacement source: {src_candidate} -> {SOURCE_DIR / fname}")
        if copied == 0:
            print(f"WARNING: No matching slot PNGs found in {ext_dir}")

    PUBLIC_MASCOT_DIR.mkdir(parents=True, exist_ok=True)

    color_entries: list[tuple[str, str]] = []
    default_bg_hex = "#EDE7FA"
    preview_rows: list[tuple[str, Image.Image, float]] = []

    for slot in slots:
        mood = str(slot["mood"])
        fname = str(slot["file"])
        safe_scale = float(slot["safeScale"] if slot.get("safeScale") is not None else default_safe_scale)
        feather_ratio = float(slot["featherRatio"] if slot.get("featherRatio") is not None else default_feather_ratio)
        is_default = bool(slot.get("isDefault", False))
        src_path = SOURCE_DIR / fname

        if not src_path.exists():
            print(f"ERROR: Missing source image for slot '{mood}': {src_path}", file=sys.stderr)
            return 1

        raw = Image.open(src_path).convert("RGBA")
        square = center_crop_square(raw)
        edge_rgb = sample_border_color(square, slot.get("bgColor"))
        edge_hex = rgb_to_hex(edge_rgb)
        color_entries.append((mood, edge_hex))
        if is_default:
            default_bg_hex = edge_hex

        # 1. Adaptive Foreground (432 master -> mdpi..xxxhdpi)
        fg_master = compose_centered_with_blur(
            square,
            canvas_size=432,
            edge_rgb=edge_rgb,
            scale=safe_scale,
            feather_ratio=feather_ratio,
            blur_radius=28.0,
        )
        preview_rows.append((mood, fg_master, safe_scale))

        for density, px in ADAPTIVE_SIZES.items():
            out_dir = RES_DIR / density
            out_dir.mkdir(parents=True, exist_ok=True)
            resized = fg_master if px == 432 else fg_master.resize((px, px), Image.Resampling.LANCZOS)
            resized.save(out_dir / f"ic_launcher_{mood}_foreground.png", "PNG", optimize=True)
            if is_default:
                resized.save(out_dir / "ic_launcher_foreground.png", "PNG", optimize=True)

        # 2. Legacy Square & Round (192 master -> mdpi..xxxhdpi)
        legacy_sq_master = compose_centered_with_blur(
            square,
            canvas_size=192,
            edge_rgb=edge_rgb,
            scale=0.90,
            feather_ratio=0.04,
            blur_radius=14.0,
        ).convert("RGB")

        legacy_rd_base = compose_centered_with_blur(
            square,
            canvas_size=192,
            edge_rgb=edge_rgb,
            scale=0.82,
            feather_ratio=0.05,
            blur_radius=14.0,
        )
        rd_mask = make_circle_mask(192, margin=2)
        legacy_rd_master = Image.new("RGBA", (192, 192), (0, 0, 0, 0))
        legacy_rd_master.paste(legacy_rd_base, (0, 0), rd_mask)

        for density, px in LEGACY_SIZES.items():
            out_dir = RES_DIR / density
            out_dir.mkdir(parents=True, exist_ok=True)
            sq_out = legacy_sq_master if px == 192 else legacy_sq_master.resize((px, px), Image.Resampling.LANCZOS)
            rd_out = legacy_rd_master if px == 192 else legacy_rd_master.resize((px, px), Image.Resampling.LANCZOS)
            sq_out.save(out_dir / f"ic_launcher_{mood}.png", "PNG", optimize=True)
            rd_out.save(out_dir / f"ic_launcher_{mood}_round.png", "PNG", optimize=True)
            if is_default:
                sq_out.save(out_dir / "ic_launcher.png", "PNG", optimize=True)
                rd_out.save(out_dir / "ic_launcher_round.png", "PNG", optimize=True)

        # 3. Adaptive icon XMLs
        write_adaptive_xml(mood)

        # 4. In-app crisp preview WebP (pure slot name decouples UI from source filename)
        preview_webp = square.convert("RGB").resize((preview_size, preview_size), Image.Resampling.LANCZOS)
        preview_webp.save(PUBLIC_MASCOT_DIR / f"{mood}.webp", "WEBP", quality=86, method=6)

        print(f"Generated slot '{mood}' from {fname} (safeScale={safe_scale:.2f}, bg={edge_hex}, default={is_default})")

    write_background_colors_xml(color_entries, default_bg_hex)

    if args.preview_out:
        build_preview_sheet(preview_rows, Path(args.preview_out))

    print("MASCOT_ICONS_BUILD_DONE")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
