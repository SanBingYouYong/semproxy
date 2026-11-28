#!/usr/bin/env python3
"""Create normalized UI-save images and, unless left out, a boxes-only Blender scene."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps


CUBE_VERTICES = [
    (-0.5, -0.5, -0.5),
    (-0.5, -0.5, 0.5),
    (-0.5, 0.5, -0.5),
    (-0.5, 0.5, 0.5),
    (0.5, -0.5, -0.5),
    (0.5, -0.5, 0.5),
    (0.5, 0.5, -0.5),
    (0.5, 0.5, 0.5),
]
CUBE_FACES = [
    (0, 4, 6, 2),
    (1, 3, 7, 5),
    (0, 1, 5, 4),
    (2, 6, 7, 3),
    (0, 2, 3, 1),
    (4, 5, 7, 6),
]


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--obb-proxy", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True, help="where image_N.png is written")
    # A box-drafting package has no use for the scene, and may have no boxes at all.
    parser.add_argument("--output-blend", type=Path)
    parser.add_argument("--image-source", type=Path, action="append", default=[])
    return parser.parse_args()


def convert_images(image_sources: list[Path], output_directory: Path) -> None:
    for index, source in enumerate(image_sources, start=1):
        with Image.open(source) as opened:
            image = ImageOps.exif_transpose(opened)
            has_alpha = image.mode in {"RGBA", "LA"} or (
                image.mode == "P" and "transparency" in image.info
            )
            image = image.convert("RGBA" if has_alpha else "RGB")
            image.save(output_directory / f"image_{index}.png", format="PNG")


def finite_numbers(value: Any, length: int, field: str) -> list[float]:
    if not isinstance(value, list) or len(value) != length:
        raise ValueError(f"{field} must contain exactly {length} numbers")
    result = [float(item) for item in value]
    if not all(math.isfinite(item) for item in result):
        raise ValueError(f"{field} must contain only finite numbers")
    return result


def build_bbox_blend(proxy_path: Path, output_path: Path) -> None:
    import bpy
    from mathutils import Matrix, Quaternion

    proxy = json.loads(proxy_path.read_text(encoding="utf8"))
    parts = proxy.get("parts")
    if not isinstance(parts, list) or not parts:
        raise ValueError("obb_proxy.json must contain a non-empty parts array")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.filepaths.save_version = 0
    bbox_collection = bpy.data.collections.new("Part_Bounding_Boxes")
    bpy.context.scene.collection.children.link(bbox_collection)

    expected: list[tuple[Any, dict[str, Any], Matrix]] = []
    for index, record in enumerate(parts):
        if not isinstance(record, dict):
            raise ValueError(f"parts[{index}] must be an object")
        part_id = int(record.get("part_id", index))
        label = str(record.get("label", "")).strip()
        if not label:
            raise ValueError(f"parts[{index}].label must not be empty")
        center = finite_numbers(record.get("center"), 3, f"parts[{index}].center")
        dimensions = finite_numbers(
            record.get("dimensions"), 3, f"parts[{index}].dimensions"
        )
        if any(value <= 0 for value in dimensions):
            raise ValueError(f"parts[{index}].dimensions must all be positive")

        rotation = record.get("rotation")
        if not isinstance(rotation, dict):
            raise ValueError(f"parts[{index}].rotation must be an object")
        quaternion_values = finite_numbers(
            rotation.get("quaternion"), 4, f"parts[{index}].rotation.quaternion"
        )
        matrix_rows = rotation.get("matrix")
        if not isinstance(matrix_rows, list) or len(matrix_rows) != 3:
            raise ValueError(f"parts[{index}].rotation.matrix must be 3x3")
        expected_matrix = Matrix(
            [
                finite_numbers(row, 3, f"parts[{index}].rotation.matrix")
                for row in matrix_rows
            ]
        )

        quaternion = Quaternion(quaternion_values)
        if quaternion.magnitude < 1e-8:
            raise ValueError(f"parts[{index}].rotation.quaternion must not be zero")
        quaternion.normalize()
        if not all(
            abs(quaternion.to_matrix()[row][column] - expected_matrix[row][column])
            <= 2e-5
            for row in range(3)
            for column in range(3)
        ):
            raise ValueError(
                f"parts[{index}] quaternion and rotation matrix do not agree"
            )

        object_name = f"{part_id}-{label}"
        mesh = bpy.data.meshes.new(f"{object_name}_mesh")
        mesh.from_pydata(CUBE_VERTICES, [], CUBE_FACES)
        mesh.update()
        box = bpy.data.objects.new(object_name, mesh)
        bbox_collection.objects.link(box)
        box.location = center
        box.scale = dimensions
        box.rotation_mode = "QUATERNION"
        box.rotation_quaternion = quaternion
        box.display_type = "WIRE"
        box.show_wire = True
        expected.append((box, record, expected_matrix))

    if {collection.name for collection in bpy.data.collections} != {
        "Part_Bounding_Boxes"
    }:
        raise RuntimeError("bbox.blend contains an unexpected collection")
    if list(bbox_collection.keys()):
        raise RuntimeError("Part_Bounding_Boxes must not have custom properties")
    for box, record, expected_matrix in expected:
        expected_name = f"{record['part_id']}-{record['label']}"
        if box.name != expected_name:
            raise RuntimeError(f"Blender altered object name {expected_name!r}")
        if list(box.keys()):
            raise RuntimeError(f"{box.name} must not have custom properties")
        if any(abs(a - b) > 1e-5 for a, b in zip(box.location, record["center"])):
            raise RuntimeError(f"{box.name} location does not match the proxy")
        if any(abs(a - b) > 1e-5 for a, b in zip(box.scale, record["dimensions"])):
            raise RuntimeError(f"{box.name} scale does not match the proxy")
        if not all(
            abs(box.rotation_quaternion.to_matrix()[row][column]
                - expected_matrix[row][column])
            <= 2e-5
            for row in range(3)
            for column in range(3)
        ):
            raise RuntimeError(f"{box.name} rotation does not match the proxy")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(output_path))


def main() -> None:
    args = parse_args()
    convert_images(args.image_source, args.output_dir)
    if args.output_blend:
        build_bbox_blend(args.obb_proxy, args.output_blend)


if __name__ == "__main__":
    main()
