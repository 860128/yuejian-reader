from pathlib import Path
from PIL import Image, ImageDraw

REPO_ROOT = Path(__file__).resolve().parent.parent
ICON_DIR = REPO_ROOT / "assets" / "pc-icon"
SRC_PATH = ICON_DIR / "yuejian-pc-source.png"
PREVIEW_PATH = ICON_DIR / "yuejian-pc-preview.png"
ICO_PATH = ICON_DIR / "yuejian-pc.ico"


def center_crop_square(img: Image.Image) -> Image.Image:
    w, h = img.size
    if w == h:
        return img
    side = min(w, h)
    left = (w - side) // 2
    top = (h - side) // 2
    return img.crop((left, top, left + side, top + side))


def make_squircle_mask(size: int, padding_ratio: float = 0.025, radius_ratio: float = 0.225) -> Image.Image:
    scale = 4
    big = size * scale
    pad = int(round(big * padding_ratio))
    radius = int(round((big - 2 * pad) * radius_ratio))
    mask_big = Image.new("L", (big, big), 0)
    draw = ImageDraw.Draw(mask_big)
    draw.rounded_rectangle(
        (pad, pad, big - pad - 1, big - pad - 1),
        radius=radius,
        fill=255,
    )
    return mask_big.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    if not SRC_PATH.exists():
        raise FileNotFoundError(f"Missing source image: {SRC_PATH}")

    raw = Image.open(SRC_PATH).convert("RGBA")
    sq = center_crop_square(raw).resize((1024, 1024), Image.Resampling.LANCZOS)

    mask = make_squircle_mask(1024, padding_ratio=0.025, radius_ratio=0.225)
    canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    canvas.paste(sq, (0, 0), mask=mask)

    preview = canvas.resize((512, 512), Image.Resampling.LANCZOS)
    preview.save(PREVIEW_PATH, format="PNG")

    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    canvas.save(ICO_PATH, format="ICO", sizes=ico_sizes)

    print(f"PREVIEW={PREVIEW_PATH} ({PREVIEW_PATH.stat().st_size} bytes)")
    print(f"ICO={ICO_PATH} ({ICO_PATH.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
