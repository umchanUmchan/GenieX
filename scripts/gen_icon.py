"""Generate a crisp 512x512 PNG icon (Qualcomm Dark + Crimson accent) using Python stdlib only."""
import os
import struct
import zlib

WIDTH = 512
HEIGHT = 512

def make_png(path: str) -> None:
    rows = []
    bg = (12, 13, 16, 255)        # #0C0D10
    card = (24, 27, 35, 255)      # #181B23
    border = (52, 58, 77, 255)    # #343A4D
    qcom = (227, 24, 55, 255)     # #E31837
    cyan = (56, 189, 248, 255)    # #38BDF8

    for y in range(HEIGHT):
        row = bytearray([0])  # filter type 0
        for x in range(WIDTH):
            px = bg
            # Outer card frame with margin 32
            if 32 <= x < 480 and 32 <= y < 480:
                px = card
                if x < 36 or x >= 476 or y < 36 or y >= 476:
                    px = border
            # Geometric "GX" inspired mark in center
            # Left crimson vertical accent bar
            if 104 <= x < 136 and 128 <= y < 384:
                px = qcom
            # Stylized G arc/block
            if 156 <= x < 280 and (128 <= y < 164 or 348 <= y < 384):
                px = (244, 244, 245, 255)
            if 156 <= x < 192 and 128 <= y < 384:
                px = (244, 244, 245, 255)
            if 220 <= x < 280 and 244 <= y < 280:
                px = cyan
            if 244 <= x < 280 and 244 <= y < 384:
                px = (244, 244, 245, 255)
            # Stylized X diagonals on right
            if 304 <= x < 416 and 128 <= y < 384:
                dx = x - 360
                dy = (y - 256) * 0.48
                if abs(dx - dy) < 16 or abs(dx + dy) < 16:
                    px = qcom
            row.extend(px)
        rows.append(bytes(row))

    raw = b"".join(rows)
    compressed = zlib.compress(raw, level=9)

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", WIDTH, HEIGHT, 8, 6, 0, 0, 0)
    png_bytes = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", compressed) + chunk(b"IEND", b"")

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(png_bytes)
    print(f"Generated {path} ({len(png_bytes)} bytes)")

if __name__ == "__main__":
    make_png(os.path.join("src-tauri", "app-icon.png"))
