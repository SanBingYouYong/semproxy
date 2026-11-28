#!/usr/bin/env python3
"""Check a bounding-box draft: validate it, list it, and render it.

A box-drafting session copies this script into its workspace as
`tools/render_bboxes.py`. It reads the boxes that are already fixed —
`inputs/obb_proxy.json`, which holds the user's own boxes and any draft boxes
they accepted — and the agent's draft, `outputs/bbox.json`. A workspace without
that file (the proxy-arms bootstrap arm's) has no fixed boxes, and the output
then says nothing about them. It validates the
draft, prints every box's extents with a few sanity warnings, and renders all of
them into one image with four panels: perspective, front, right and top. Fixed
boxes are grey with solid edges; draft boxes are coloured with dashed edges, the
same distinction the web UI draws. Every box carries a name tag.

The drawing is plain numpy + Pillow rather than Blender: it takes well under a
second, and the orthographic panels carry a metric grid the agent can read
positions and sizes off.

Usage, from the workspace root:
    uv run python tools/render_bboxes.py
    uv run python tools/render_bboxes.py --draft outputs/bbox.json --out outputs/renders/bbox_views.png

The workspace is the folder this script's `tools/` sits in, wherever it is run
from, and relative paths are taken from there — `--workspace DIR` (or DIR on its
own) names another. Agents told only "run tools/render_bboxes.py" have been seen
to run it from elsewhere and to invent `--workspace`; both simply work, so a
failed first try never sends one searching outside its workspace for the tool.

Exit status is 1 when the draft cannot be read or a box in it is malformed.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path

try:
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont
except ImportError as error:  # a Python without the project's packages, e.g. a bare `python3`
    sys.exit(f"render_bboxes.py needs numpy and Pillow ({error}). Run it with "
             "`uv run python tools/render_bboxes.py` from your working directory, the folder "
             "with inputs/ and outputs/.")

# The web UI's box palette (src/data.ts). A draft box without a colour takes
# PALETTE[(fixed box count + its index) % len(PALETTE)] — the rule the UI uses
# too, so a box is the same colour here and in the viewport.
PALETTE = ["#f2c14e", "#70d6c7", "#ef8354", "#82a7ff", "#d69cf4", "#b7d55a"]
FIXED_COLOR = "#a3acb0"

PANEL = 800
LEGEND = 64
BACKGROUND = (27, 31, 33)
GRID = (52, 59, 62)
GRID_MAJOR = (78, 88, 92)
GROUND = (120, 132, 136)
TEXT = (226, 232, 233)
MUTED = (150, 160, 163)

# Canonical perspective direction (object centre -> camera), the "hero" view of
# the reference renders (spec/coordinates.md); Blender convention, so the front is -Y.
HERO_DIRECTION = np.array([0.75, -0.65, 0.55])

SIGNS = np.array([[sx, sy, sz] for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)], dtype=float)
# Corner indices into SIGNS for each face, in winding order, and the 12 edges.
FACES = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
EDGES = [(a, b) for a in range(8) for b in range(a + 1, 8) if int(np.abs(SIGNS[a] - SIGNS[b]).sum()) == 2]


@dataclass
class Box:
    label: str
    center: np.ndarray
    dimensions: np.ndarray
    rotation: np.ndarray  # 3x3, columns are the box's own axes in world space
    color: str
    fixed: bool

    def corners(self) -> np.ndarray:
        return self.center + (SIGNS * (self.dimensions / 2)) @ self.rotation.T

    def world_min(self) -> np.ndarray:
        return self.corners().min(axis=0)

    def world_max(self) -> np.ndarray:
        return self.corners().max(axis=0)


def rotation_from_euler(degrees: list[float]) -> np.ndarray:
    """XYZ Euler angles in degrees as the web UI composes them: R = Rx · Ry · Rz."""
    x, y, z = (math.radians(value) for value in degrees)
    rx = np.array([[1, 0, 0], [0, math.cos(x), -math.sin(x)], [0, math.sin(x), math.cos(x)]])
    ry = np.array([[math.cos(y), 0, math.sin(y)], [0, 1, 0], [-math.sin(y), 0, math.cos(y)]])
    rz = np.array([[math.cos(z), -math.sin(z), 0], [math.sin(z), math.cos(z), 0], [0, 0, 1]])
    return rx @ ry @ rz


def numbers(value: object, length: int) -> list[float] | None:
    if not isinstance(value, list) or len(value) != length:
        return None
    if not all(isinstance(item, (int, float)) and not isinstance(item, bool) for item in value):
        return None
    result = [float(item) for item in value]
    return result if all(math.isfinite(item) for item in result) else None


def read_fixed(path: Path) -> list[Box]:
    """The boxes in an obb_proxy.json, as the web UI writes it."""
    if not path.exists():
        return []
    parts = json.loads(path.read_text(encoding="utf8")).get("parts") or []
    boxes = []
    for index, part in enumerate(parts):
        matrix = (part.get("rotation") or {}).get("matrix")
        boxes.append(Box(
            label=str(part.get("label") or f"part {index + 1}"),
            center=np.array(part["center"], dtype=float),
            dimensions=np.array(part["dimensions"], dtype=float),
            rotation=np.array(matrix, dtype=float) if matrix else np.eye(3),
            color=FIXED_COLOR,
            fixed=True,
        ))
    return boxes


def read_draft(path: Path, fixed_count: int) -> tuple[list[Box], list[str]]:
    """The draft's boxes and every problem found in it."""
    if not path.exists():
        return [], []
    try:
        data = json.loads(path.read_text(encoding="utf8"))
    except json.JSONDecodeError as error:
        return [], [f"{path} is not valid JSON: {error}"]
    records = data.get("boxes") if isinstance(data, dict) else data
    if not isinstance(records, list):
        return [], [f'{path} must be an object with a "boxes" array']

    boxes: list[Box] = []
    problems: list[str] = []
    for index, record in enumerate(records):
        where = f"boxes[{index}]"
        if not isinstance(record, dict):
            problems.append(f"{where} must be an object")
            continue
        label = record.get("label")
        if not isinstance(label, str) or not label.strip():
            problems.append(f"{where}.label must be a non-empty string")
            continue
        where = f'{where} "{label.strip()}"'
        center = numbers(record.get("center"), 3)
        dimensions = numbers(record.get("dimensions"), 3)
        rotation = numbers(record.get("rotation_deg", [0, 0, 0]), 3)
        if center is None:
            problems.append(f"{where}: center must be [x, y, z] in metres")
        if dimensions is None or any(value <= 0 for value in dimensions):
            problems.append(f"{where}: dimensions must be three positive numbers [dx, dy, dz] in metres")
        if rotation is None:
            problems.append(f"{where}: rotation_deg must be [rx, ry, rz] in degrees, or left out")
        color = record.get("color")
        if color is not None and not (isinstance(color, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", color)):
            problems.append(f'{where}: color must be a hex colour like "#70d6c7", or left out')
            color = None
        if center is None or dimensions is None or rotation is None or any(value <= 0 for value in dimensions):
            continue
        boxes.append(Box(
            label=label.strip(),
            center=np.array(center),
            dimensions=np.array(dimensions),
            rotation=rotation_from_euler(rotation),
            color=color or PALETTE[(fixed_count + index) % len(PALETTE)],
            fixed=False,
        ))
    return boxes, problems


def overlap_ratio(a: Box, b: Box) -> float:
    """Shared volume of two boxes' world-aligned bounds over the smaller one's."""
    low = np.maximum(a.world_min(), b.world_min())
    high = np.minimum(a.world_max(), b.world_max())
    shared = float(np.prod(np.clip(high - low, 0, None)))
    smaller = min(float(np.prod(a.world_max() - a.world_min())), float(np.prod(b.world_max() - b.world_min())))
    return shared / smaller if smaller > 0 else 0.0


def warnings_for(fixed: list[Box], draft: list[Box]) -> list[str]:
    notes = []
    seen: dict[str, int] = {}
    for box in draft:
        key = box.label.lower()
        seen[key] = seen.get(key, 0) + 1
        low = box.world_min()[2]
        if low < -1e-3:
            notes.append(f'draft "{box.label}" reaches below the ground plane (z min {low:.3f})')
        for other in fixed:
            if other.label.lower() == key or overlap_ratio(box, other) > 0.9:
                notes.append(
                    f'draft "{box.label}" repeats fixed box "{other.label}" — fixed boxes stay as they are, '
                    "bbox.json holds only additional boxes"
                )
    notes += [f'the label "{label}" is used by {count} draft boxes' for label, count in seen.items() if count > 1]
    if draft:
        ground = min(box.world_min()[2] for box in fixed + draft)
        if ground > 0.02:
            notes.append(f"nothing touches the ground plane — the lowest box starts at z = {ground:.3f}")
    return notes


def describe(box: Box) -> str:
    low, high = box.world_min(), box.world_max()
    size = " × ".join(f"{value:.3f}" for value in box.dimensions)
    center = ", ".join(f"{value:.3f}" for value in box.center)
    return (
        f"  {box.label[:28]:<28} center ({center})  size {size}  "
        f"x {low[0]:.3f}…{high[0]:.3f}  y {low[1]:.3f}…{high[1]:.3f}  z {low[2]:.3f}…{high[2]:.3f}"
    )


# Drawing ----------------------------------------------------------------------


def load_font(size: int) -> ImageFont.ImageFont:
    try:
        return ImageFont.load_default(size=size)
    except TypeError:  # Pillow without FreeType
        return ImageFont.load_default()


def hex_rgb(color: str) -> tuple[int, int, int]:
    return tuple(int(color[index:index + 2], 16) for index in (1, 3, 5))  # type: ignore[return-value]


def nice_step(span: float, target_lines: int = 8) -> float:
    raw = span / max(target_lines, 1)
    magnitude = 10 ** math.floor(math.log10(raw)) if raw > 0 else 1
    for factor in (1, 2, 2.5, 5, 10):
        if raw <= factor * magnitude:
            return factor * magnitude
    return 10 * magnitude


def format_metres(value: float) -> str:
    text = f"{value:.2f}".rstrip("0").rstrip(".")
    return "0" if text in ("-0", "") else text


class View:
    """A camera: world points to panel pixels, plus a depth for sorting."""

    def __init__(self, title: str, forward, up_hint, perspective: bool):
        self.title = title
        self.forward = np.asarray(forward, dtype=float) / np.linalg.norm(forward)
        right = np.cross(self.forward, np.asarray(up_hint, dtype=float))
        self.right = right / np.linalg.norm(right)
        self.up = np.cross(self.right, self.forward)
        self.perspective = perspective
        self.eye = np.zeros(3)
        self.scale = 1.0
        self.offset = np.zeros(2)
        self.focal = 1.0

    def camera(self, points: np.ndarray) -> np.ndarray:
        relative = np.atleast_2d(points) - self.eye
        return np.stack([relative @ self.right, relative @ self.up, relative @ self.forward], axis=1)

    def project(self, points: np.ndarray) -> np.ndarray:
        cam = self.camera(points)
        if self.perspective:
            depth = np.maximum(cam[:, 2], 1e-6)
            flat = cam[:, :2] * (self.focal / depth)[:, None]
        else:
            flat = cam[:, :2] * self.scale
        return np.stack([PANEL / 2 + flat[:, 0] - self.offset[0], PANEL / 2 - flat[:, 1] + self.offset[1]], axis=1)

    def depth(self, points: np.ndarray) -> np.ndarray:
        return self.camera(points)[:, 2]


def frame_views(boxes: list[Box]) -> tuple[list[View], np.ndarray, np.ndarray]:
    corners = np.vstack([box.corners() for box in boxes]) if boxes else np.array([[-0.5, -0.5, 0], [0.5, 0.5, 1]])
    low = np.minimum(corners.min(axis=0), [np.inf, np.inf, 0.0])
    high = corners.max(axis=0)
    center = (low + high) / 2

    hero = View("Perspective", -HERO_DIRECTION, [0, 0, 1], perspective=True)
    front = View("Front: facing the object's front, x to the right, z up", [0, 1, 0], [0, 0, 1], perspective=False)
    right = View("Right: facing its right side (+X), y to the right, z up", [-1, 0, 0], [0, 0, 1], perspective=False)
    top = View("Top: looking down, x to the right, y up", [0, 0, -1], [0, 1, 0], perspective=False)

    # One pixels-per-metre for all three orthographic panels, so they compare.
    usable = PANEL * 0.78
    spans = []
    for view in (front, right, top):
        view.eye = center - view.forward * 100
        flat = view.camera(corners)[:, :2]
        spans.append(np.ptp(flat, axis=0).max())
    scale = usable / max(max(spans), 1e-3)
    for view in (front, right, top):
        view.scale = scale
        flat = view.camera(np.vstack([corners, center]))[:, :2] * scale
        view.offset = np.array([(flat[:-1, 0].min() + flat[:-1, 0].max()) / 2, (flat[:-1, 1].min() + flat[:-1, 1].max()) / 2])

    fov = math.radians(34)
    radius = max(np.linalg.norm(high - low) / 2, 0.05)
    hero.eye = center - hero.forward * (radius / math.sin(fov / 2)) * 1.05
    hero.focal = (PANEL / 2) / math.tan(fov / 2)
    return [hero, front, right, top], low, high


def dashed_line(draw: ImageDraw.ImageDraw, start, end, fill, width: int, dash: float = 11, gap: float = 7) -> None:
    start, end = np.asarray(start, dtype=float), np.asarray(end, dtype=float)
    length = float(np.linalg.norm(end - start))
    if length < 1e-6:
        return
    direction = (end - start) / length
    position = 0.0
    while position < length:
        stop = min(position + dash, length)
        a, b = start + direction * position, start + direction * stop
        draw.line([tuple(a), tuple(b)], fill=fill, width=width)
        position = stop + gap


def draw_grid(draw: ImageDraw.ImageDraw, view: View, low: np.ndarray, high: np.ndarray, font) -> None:
    span = float(max(np.ptp(np.vstack([low, high]), axis=0).max(), 0.1))
    if view.perspective:
        step = nice_step(span * 1.6, 10)
        pad = span * 0.35
        xs = np.arange(math.floor((low[0] - pad) / step) * step, high[0] + pad + step, step)
        ys = np.arange(math.floor((low[1] - pad) / step) * step, high[1] + pad + step, step)
        for x in xs:
            a, b = view.project(np.array([[x, ys[0], 0], [x, ys[-1], 0]]))
            draw.line([tuple(a), tuple(b)], fill=GRID_MAJOR if abs(x) < 1e-9 else GRID, width=1)
        for y in ys:
            a, b = view.project(np.array([[xs[0], y, 0], [xs[-1], y, 0]]))
            draw.line([tuple(a), tuple(b)], fill=GRID_MAJOR if abs(y) < 1e-9 else GRID, width=1)
        return

    step = nice_step(PANEL / view.scale, 10)
    # Orthographic panels look straight down a world axis, so each pixel column
    # and row is one world coordinate along the view's right and up axes.
    horizontal = int(np.argmax(np.abs(view.right)))
    vertical = int(np.argmax(np.abs(view.up)))
    sign_h, sign_v = float(np.sign(view.right[horizontal])), float(np.sign(view.up[vertical]))

    def world_h(px: float) -> float:
        return view.eye[horizontal] + sign_h * (px - PANEL / 2 + view.offset[0]) / view.scale

    def world_v(py: float) -> float:
        return view.eye[vertical] + sign_v * (PANEL / 2 + view.offset[1] - py) / view.scale

    def pixel_h(h: float) -> float:
        return PANEL / 2 - view.offset[0] + sign_h * (h - view.eye[horizontal]) * view.scale

    def pixel_v(v: float) -> float:
        return PANEL / 2 + view.offset[1] - sign_v * (v - view.eye[vertical]) * view.scale

    h_range = sorted((world_h(0), world_h(PANEL)))
    v_range = sorted((world_v(0), world_v(PANEL)))
    for h in np.arange(math.ceil(h_range[0] / step) * step, h_range[1], step):
        x = pixel_h(h)
        draw.line([(x, 30), (x, PANEL)], fill=GRID_MAJOR if abs(h) < step / 1000 else GRID, width=1)
        draw.text((x + 3, PANEL - 20), format_metres(h), fill=MUTED, font=font)
    for v in np.arange(math.ceil(v_range[0] / step) * step, v_range[1], step):
        y = pixel_v(v)
        is_ground = vertical == 2 and abs(v) < step / 1000
        draw.line([(0, y), (PANEL, y)], fill=GROUND if is_ground else GRID_MAJOR if abs(v) < step / 1000 else GRID,
                  width=2 if is_ground else 1)
        draw.text((6, y - 17), format_metres(v) + (" ground" if is_ground else ""), fill=MUTED, font=font)
    axis_names = "xyz"
    draw.text((PANEL - 250, 40), f"grid {format_metres(step)} m · {axis_names[horizontal]} right, {axis_names[vertical]} up",
              fill=MUTED, font=font)


def draw_axes(draw: ImageDraw.ImageDraw, view: View, font) -> None:
    """A small xyz triad in the corner of the perspective panel."""
    origin = np.array([70.0, PANEL - 70.0])
    for axis, color, name in ((0, (255, 107, 87), "x"), (1, (118, 199, 111), "y"), (2, (102, 165, 255), "z")):
        direction = np.zeros(3)
        direction[axis] = 1
        flat = np.array([direction @ view.right, -(direction @ view.up)])
        tip = origin + flat * 42
        draw.line([tuple(origin), tuple(tip)], fill=color, width=3)
        draw.text((tip[0] + 3, tip[1] - 8), name, fill=color, font=font)


def place_labels(draw: ImageDraw.ImageDraw, tags: list[tuple[np.ndarray, str, Box]], font) -> None:
    """Name tags above each box, nudged upward until they stop overlapping."""
    placed: list[tuple[float, float, float, float]] = []
    for anchor, text, box in sorted(tags, key=lambda tag: -tag[0][1]):
        left, top, right, bottom = draw.textbbox((0, 0), text, font=font)
        width, height = right - left + 22, bottom - top + 8
        x = float(np.clip(anchor[0] - width / 2, 2, PANEL - width - 2))
        y = float(np.clip(anchor[1] - height - 6, 2, PANEL - height - 2))
        for _ in range(24):
            rect = (x, y, x + width, y + height)
            if not any(rect[0] < o[2] and o[0] < rect[2] and rect[1] < o[3] and o[1] < rect[3] for o in placed):
                break
            y = max(2.0, y - height - 3)
            if y <= 2:
                x = min(PANEL - width - 2, x + width / 2)
        rect = (x, y, x + width, y + height)
        placed.append(rect)
        if abs((y + height) - (anchor[1] - 6)) > 2:
            draw.line([(anchor[0], anchor[1]), (x + width / 2, y + height)], fill=MUTED, width=1)
        swatch = hex_rgb(box.color)
        if box.fixed:
            draw.rounded_rectangle(rect, radius=5, fill=(44, 50, 52), outline=swatch, width=1)
        else:
            draw.rounded_rectangle(rect, radius=5, fill=(24, 27, 28), outline=swatch, width=2)
        draw.rectangle((x + 6, y + height / 2 - 4, x + 14, y + height / 2 + 4), fill=swatch)
        draw.text((x + 18 - left, y + 4 - top), text, fill=TEXT, font=font)


def render_panel(view: View, fixed: list[Box], draft: list[Box], low, high,
                 fixed_tag: str | None = "fixed") -> Image.Image:
    """One view. `fixed_tag` suffixes the fixed boxes' name tags; None leaves them
    untagged (the drafting evaluation draws ground truth with hundreds of boxes)."""
    image = Image.new("RGB", (PANEL, PANEL), BACKGROUND)
    draw = ImageDraw.Draw(image, "RGBA")
    small = load_font(14)
    draw_grid(draw, view, low, high, small)

    boxes = fixed + draft
    faces = []
    for box in boxes:
        corners = box.corners()
        for face in FACES:
            points = corners[list(face)]
            faces.append((float(view.depth(points).mean()), view.project(points), box))
    for _, points, box in sorted(faces, key=lambda face: -face[0]):
        alpha = 22 if box.fixed else 40
        draw.polygon([tuple(point) for point in points], fill=(*hex_rgb(box.color), alpha))

    # Edges far to near, so a nearer box's outline is the one left on top.
    for box in sorted(boxes, key=lambda box: -float(view.depth(box.center)[0])):
        pixels = view.project(box.corners())
        color = (*hex_rgb(box.color), 255)
        for a, b in EDGES:
            if box.fixed:
                draw.line([tuple(pixels[a]), tuple(pixels[b])], fill=color, width=2)
            else:
                dashed_line(draw, pixels[a], pixels[b], color, width=3)

    tags = []
    for box in boxes:
        if box.fixed and fixed_tag is None:
            continue
        if view.forward[2] < -0.99:  # top view: tag the middle of the footprint
            anchor = view.project(box.center)[0] + np.array([0, 10])
        else:
            peak = box.center.copy()
            peak[2] = box.world_max()[2]
            anchor = view.project(peak)[0]
        tags.append((anchor, f"{box.label} ({fixed_tag})" if box.fixed else box.label, box))
    place_labels(draw, tags, load_font(15))

    if view.perspective:
        draw_axes(draw, view, small)
    draw.rectangle((0, 0, PANEL, 30), fill=(20, 23, 24))
    draw.text((10, 7), view.title, fill=TEXT, font=load_font(16))
    draw.rectangle((0, 0, PANEL - 1, PANEL - 1), outline=(60, 68, 71), width=1)
    return image


def legend(width: int, fixed_count: int | None, draft_count: int) -> Image.Image:
    """`fixed_count` None (no inputs/obb_proxy.json) leaves the fixed boxes out of the legend."""
    image = Image.new("RGB", (width, LEGEND), (20, 23, 24))
    draw = ImageDraw.Draw(image)
    font = load_font(16)
    dashed_line(draw, (20, 32), (80, 32), hex_rgb(PALETTE[1]), width=3)
    draw.text((92, 22), f"draft boxes (outputs/bbox.json): {draft_count}", fill=TEXT, font=font)
    if fixed_count is not None:
        draw.line([(520, 32), (580, 32)], fill=hex_rgb(FIXED_COLOR), width=2)
        draw.text((592, 22), f"fixed boxes (inputs/obb_proxy.json): {fixed_count}", fill=TEXT, font=font)
    draw.text((1060, 22), "metres · +z up · front faces -y · ground z = 0", fill=MUTED, font=font)
    return image


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("workspace_dir", nargs="?", type=Path, metavar="DIR",
                        help="the workspace (default: the folder holding this script's tools/)")
    parser.add_argument("--workspace", type=Path, help="the same, as a flag")
    parser.add_argument("--fixed", type=Path, default=Path("inputs/obb_proxy.json"))
    parser.add_argument("--draft", type=Path, default=Path("outputs/bbox.json"))
    parser.add_argument("--out", type=Path, default=Path("outputs/renders/bbox_views.png"))
    args = parser.parse_args()

    here = Path(__file__).resolve().parent
    root = (args.workspace or args.workspace_dir
            or (here.parent if here.name == "tools" else Path.cwd())).resolve()
    if not (root / "inputs").is_dir():
        print(f"{root} has no inputs/ folder. Run `uv run python tools/render_bboxes.py` from your "
              "working directory, the folder with inputs/ and outputs/.", file=sys.stderr)
        return 1
    if Path.cwd().resolve() != root:
        print(f"Note: used {root}, not the current directory — that is your working directory; "
              "run commands from there.")
    # Relative paths are shown as given and read from the workspace.
    fixed_path, draft_path, out_path = (path if path.is_absolute() else root / path
                                        for path in (args.fixed, args.draft, args.out))

    fixed = read_fixed(fixed_path)
    draft, problems = read_draft(draft_path, len(fixed))
    if problems:
        print(f"{args.draft} has problems — fix them and run this again:", file=sys.stderr)
        for problem in problems:
            print(f"  - {problem}", file=sys.stderr)
        return 1

    has_fixed = fixed_path.exists()
    if has_fixed:
        print(f"Fixed boxes ({args.fixed}): {len(fixed)}" + ("" if fixed else " — none"))
    for box in fixed:
        print(describe(box))
    if not draft_path.exists():
        print(f"Draft boxes ({args.draft}): no file yet")
    else:
        print(f"Draft boxes ({args.draft}): {len(draft)}")
    for box in draft:
        print(describe(box))

    views, low, high = frame_views(fixed + draft)
    if fixed or draft:
        size = " × ".join(f"{value:.3f}" for value in high - low)
        print(f"Overall: x {low[0]:.3f}…{high[0]:.3f}  y {low[1]:.3f}…{high[1]:.3f}  z {low[2]:.3f}…{high[2]:.3f}  ({size} m)")
    notes = warnings_for(fixed, draft)
    if notes:
        print("Warnings:")
        for note in notes:
            print(f"  - {note}")

    panels = [render_panel(view, fixed, draft, low, high) for view in views]
    sheet = Image.new("RGB", (PANEL * 2, PANEL * 2 + LEGEND), BACKGROUND)
    for index, panel in enumerate(panels):
        sheet.paste(panel, ((index % 2) * PANEL, (index // 2) * PANEL))
    sheet.paste(legend(PANEL * 2, len(fixed) if has_fixed else None, len(draft)), (0, PANEL * 2))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)
    print(f"Wrote {args.out} — perspective, front, right and top views")
    return 0


if __name__ == "__main__":
    sys.exit(main())
