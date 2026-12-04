#!/usr/bin/env python3
"""Validate exported 3D hairstyle models (.obj, .ply, .glb) for geometry and scale sanity."""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

_SCRIPTS_DIR = str(Path(__file__).resolve().parent)
if _SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, _SCRIPTS_DIR)

from convert_strands import parse_ply_header, read_binary_ply_row


def update_bounds(
    bounds: list[list[float]] | None,
    x: float,
    y: float,
    z: float,
) -> list[list[float]]:
    if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(z)):
        raise ValueError(f"Non-finite vertex coordinate ({x}, {y}, {z})")
    if bounds is None:
        return [[x, y, z], [x, y, z]]
    return [
        [min(bounds[0][0], x), min(bounds[0][1], y), min(bounds[0][2], z)],
        [max(bounds[1][0], x), max(bounds[1][1], y), max(bounds[1][2], z)],
    ]


def inspect_obj(path: Path) -> dict[str, Any]:
    vertices = 0
    faces = 0
    lines = 0
    bounds = None

    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        tag = parts[0]
        if tag == "v" and len(parts) >= 4:
            x, y, z = float(parts[1]), float(parts[2]), float(parts[3])
            bounds = update_bounds(bounds, x, y, z)
            vertices += 1
        elif tag == "f" and len(parts) >= 4:
            for tok in parts[1:]:
                idx = int(tok.split("/")[0])
                resolved = idx - 1 if idx > 0 else vertices + idx
                if resolved < 0 or resolved >= vertices:
                    raise ValueError(f"Face vertex index {idx} out of range (1..{vertices})")
            faces += 1
        elif tag == "l" and len(parts) >= 3:
            for tok in parts[1:]:
                idx = int(tok.split("/")[0])
                resolved = idx - 1 if idx > 0 else vertices + idx
                if resolved < 0 or resolved >= vertices:
                    raise ValueError(f"Line vertex index {idx} out of range (1..{vertices})")
            lines += 1

    return {
        "format": "obj",
        "vertices": vertices,
        "faces": faces,
        "lines": lines,
        "primitives": faces + lines,
        "bounds": bounds,
    }


def inspect_ply(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    fmt, elements, offset = parse_ply_header(raw)
    vertices = 0
    faces = 0
    edges = 0
    bounds = None

    if fmt == "ascii":
        text_lines = [
            ln.strip()
            for ln in raw[offset:].decode("ascii", errors="strict").splitlines()
            if ln.strip()
        ]
        cursor = 0
        for elem_name, count, props in elements:
            if elem_name == "face":
                faces += count
                cursor += count
                continue
            if elem_name == "edge":
                edges += count
                cursor += count
                continue
            prop_names = [prop[-1] for prop in props]
            for _ in range(count):
                if cursor >= len(text_lines):
                    raise ValueError(f"Unexpected EOF in ASCII PLY element '{elem_name}'")
                tokens = text_lines[cursor].split()
                cursor += 1
                if elem_name == "vertex":
                    xi, yi, zi = prop_names.index("x"), prop_names.index("y"), prop_names.index("z")
                    bounds = update_bounds(
                        bounds, float(tokens[xi]), float(tokens[yi]), float(tokens[zi])
                    )
                    vertices += 1
    elif fmt in ("binary_little_endian", "binary_big_endian"):
        endian = "<" if fmt == "binary_little_endian" else ">"
        pos = offset
        for elem_name, count, props in elements:
            for _ in range(count):
                row, pos = read_binary_ply_row(raw, pos, endian, props)
                if elem_name == "vertex":
                    bounds = update_bounds(
                        bounds, float(row["x"]), float(row["y"]), float(row["z"])
                    )
                    vertices += 1
                elif elem_name == "edge":
                    edges += 1
                elif elem_name == "face":
                    faces += 1
    else:
        raise ValueError(f"Unsupported PLY format '{fmt}'")

    return {
        "format": "ply",
        "vertices": vertices,
        "faces": faces,
        "edges": edges,
        "primitives": faces + edges,
        "bounds": bounds,
    }


def inspect_glb(path: Path) -> dict[str, Any]:
    raw = path.read_bytes()
    if len(raw) < 20:
        raise ValueError("GLB file too small")
    magic, version, total_len = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF" or version != 2:
        raise ValueError(f"Invalid GLB header magic={magic!r} version={version}")
    if total_len != len(raw):
        raise ValueError(f"GLB header length {total_len} != actual file size {len(raw)}")

    json_len, json_type = struct.unpack_from("<II", raw, 12)
    if json_type != 0x4E4F534A:
        raise ValueError("GLB first chunk is not JSON")
    if 20 + json_len > len(raw):
        raise ValueError("GLB JSON chunk exceeds file length")

    gltf = json.loads(raw[20 : 20 + json_len].decode("utf-8"))
    bin_offset = 20 + json_len
    bin_chunk = b""
    if bin_offset + 8 <= len(raw):
        bin_len, bin_type = struct.unpack_from("<II", raw, bin_offset)
        if bin_type == 0x004E4942:
            if bin_offset + 8 + bin_len > len(raw):
                raise ValueError("GLB BIN chunk exceeds file length")
            bin_chunk = raw[bin_offset + 8 : bin_offset + 8 + bin_len]

    accessors = gltf.get("accessors", [])
    buffer_views = gltf.get("bufferViews", [])
    vertices = 0
    primitives = 0
    bounds = None

    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            primitives += 1
            pos_acc_idx = prim.get("attributes", {}).get("POSITION")
            if pos_acc_idx is None:
                continue
            acc = accessors[pos_acc_idx]
            count = int(acc["count"])
            vertices += count

            if "min" in acc and "max" in acc and len(acc["min"]) == 3 and len(acc["max"]) == 3:
                bounds = update_bounds(bounds, acc["min"][0], acc["min"][1], acc["min"][2])
                bounds = update_bounds(bounds, acc["max"][0], acc["max"][1], acc["max"][2])
            elif bin_chunk and "bufferView" in acc and acc.get("componentType") == 5126:
                bv = buffer_views[acc["bufferView"]]
                stride = int(bv.get("byteStride", 12))
                base = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
                for i in range(count):
                    x, y, z = struct.unpack_from("<3f", bin_chunk, base + i * stride)
                    bounds = update_bounds(bounds, x, y, z)

    return {
        "format": "glb",
        "vertices": vertices,
        "primitives": primitives,
        "bounds": bounds,
    }


def validate_model(
    path: Path,
    allow_point_cloud: bool = False,
    expect_head_scale: bool = False,
) -> dict[str, Any]:
    if not path.is_file():
        raise FileNotFoundError(f"Model file not found: {path}")
    if path.stat().st_size == 0:
        raise ValueError(f"Model file is empty: {path}")

    suffix = path.suffix.lower()
    if suffix == ".obj":
        report = inspect_obj(path)
    elif suffix == ".ply":
        report = inspect_ply(path)
    elif suffix == ".glb":
        report = inspect_glb(path)
    else:
        raise ValueError(f"Unsupported model extension '{suffix}' (expected .obj, .ply, or .glb)")

    if report["vertices"] <= 0:
        raise ValueError("Model contains 0 vertices")
    if not allow_point_cloud and report["primitives"] <= 0:
        raise ValueError("Model contains 0 primitives (faces/lines/edges); pass --allow-point-cloud if intentional")
    bounds = report["bounds"]
    if bounds is None:
        raise ValueError("Could not determine model bounding box")

    dims = [round(bounds[1][i] - bounds[0][i], 6) for i in range(3)]
    max_dim = max(dims)
    if max_dim <= 1e-7:
        raise ValueError(f"Degenerate zero-volume bounding box: {dims}")

    if expect_head_scale and not (0.08 <= max_dim <= 0.85):
        raise ValueError(
            f"Bounding box max dimension {max_dim:.4f}m is outside expected metric head range [0.08m, 0.85m]"
        )

    report["path"] = str(path)
    report["dimensions"] = dims
    report["max_dimension"] = max_dim
    return report


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, help="Path to .obj, .ply, or .glb model")
    parser.add_argument("--allow-point-cloud", action="store_true", help="Allow 0 faces/edges/lines")
    parser.add_argument(
        "--expect-head-scale",
        action="store_true",
        help="Verify max dimension lies in metric adult head range (0.08m..0.85m)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    report = validate_model(
        args.model,
        allow_point_cloud=args.allow_point_cloud,
        expect_head_scale=args.expect_head_scale,
    )
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
