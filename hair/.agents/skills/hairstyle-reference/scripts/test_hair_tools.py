#!/usr/bin/env python3
"""Unit tests for convert_strands.py and validate_model.py."""

from __future__ import annotations

import json
import py_compile
import struct
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

import convert_strands  # noqa: E402
import validate_model  # noqa: E402


def write_ascii_strand_ply(path: Path) -> None:
    content = "\n".join(
        [
            "ply",
            "format ascii 1.0",
            "element vertex 6",
            "property float x",
            "property float y",
            "property float z",
            "element edge 4",
            "property int vertex1",
            "property int vertex2",
            "end_header",
            "-0.09 0.10 0.00",
            "-0.09 0.05 0.02",
            "-0.09 0.00 0.03",
            "0.09 0.10 0.00",
            "0.09 0.05 0.02",
            "0.09 0.00 0.03",
            "0 1",
            "1 2",
            "3 4",
            "4 5",
        ]
    )
    path.write_text(content + "\n", encoding="utf-8")


def write_binary_strand_ply(path: Path) -> None:
    header = "\n".join(
        [
            "ply",
            "format binary_little_endian 1.0",
            "element vertex 4",
            "property float x",
            "property float y",
            "property float z",
            "property uchar red",
            "element edge 2",
            "property int vertex1",
            "property int vertex2",
            "end_header\n",
        ]
    ).encode("ascii")
    verts = b"".join(
        [
            struct.pack("<3fB", -1.0, 2.0, 0.0, 255),
            struct.pack("<3fB", -1.0, 0.0, 0.5, 255),
            struct.pack("<3fB", 1.0, 2.0, 0.0, 255),
            struct.pack("<3fB", 1.0, 0.0, 0.5, 255),
        ]
    )
    edges = struct.pack("<2i", 0, 1) + struct.pack("<2i", 2, 3)
    path.write_bytes(header + verts + edges)


def write_minimal_glb(path: Path) -> None:
    positions = struct.pack(
        "<9f",
        -0.09, 0.0, 0.0,
        0.09, 0.0, 0.0,
        0.0, 0.20, 0.0,
    )
    bin_pad = (-len(positions)) % 4
    bin_chunk = positions + b"\x00" * bin_pad

    gltf_doc = {
        "asset": {"version": "2.0"},
        "buffers": [{"byteLength": len(positions)}],
        "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(positions)}],
        "accessors": [
            {
                "bufferView": 0,
                "componentType": 5126,
                "count": 3,
                "type": "VEC3",
            }
        ],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
        "nodes": [{"mesh": 0}],
        "scenes": [{"nodes": [0]}],
        "scene": 0,
    }
    json_bytes = json.dumps(gltf_doc, separators=(",", ":")).encode("utf-8")
    json_pad = (-len(json_bytes)) % 4
    json_chunk = json_bytes + b" " * json_pad

    total_len = 12 + 8 + len(json_chunk) + 8 + len(bin_chunk)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    chunk0 = struct.pack("<II", len(json_chunk), 0x4E4F534A) + json_chunk
    chunk1 = struct.pack("<II", len(bin_chunk), 0x004E4942) + bin_chunk
    path.write_bytes(header + chunk0 + chunk1)


class HairToolsTest(unittest.TestCase):
    def test_ascii_ply_to_lines_tubes_and_cards(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            ply_path = tmp_dir / "strands.ply"
            write_ascii_strand_ply(ply_path)

            for mode in ("lines", "tubes", "cards"):
                out_obj = tmp_dir / f"out_{mode}.obj"
                rc = convert_strands.main(
                    ["--input", str(ply_path), "--output", str(out_obj), "--mode", mode]
                )
                self.assertEqual(rc, 0)
                report = validate_model.validate_model(out_obj, expect_head_scale=True)
                self.assertEqual(report["format"], "obj")
                self.assertGreater(report["vertices"], 0)
                self.assertGreater(report["primitives"], 0)

    def test_binary_ply_with_extra_props_and_head_normalization(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            ply_path = tmp_dir / "bin_strands.ply"
            write_binary_strand_ply(ply_path)

            # Validate binary PLY directly (raw units span 2.0, outside head scale).
            raw_report = validate_model.validate_model(ply_path, expect_head_scale=False)
            self.assertEqual(raw_report["vertices"], 4)
            self.assertEqual(raw_report["edges"], 2)

            out_obj = tmp_dir / "normalized.obj"
            convert_strands.main(
                [
                    "--input",
                    str(ply_path),
                    "--output",
                    str(out_obj),
                    "--mode",
                    "tubes",
                    "--normalize-head",
                    "--target-width",
                    "0.18",
                ]
            )
            norm_report = validate_model.validate_model(out_obj, expect_head_scale=True)
            self.assertAlmostEqual(norm_report["dimensions"][0], 0.1824, delta=0.01)

    def test_json_strands_roundtrip_and_obj_lines_input(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            json_path = tmp_dir / "hair.json"
            json_path.write_text(
                json.dumps(
                    {
                        "strands": [
                            [[-0.08, 0.1, 0.0], [-0.08, 0.0, 0.01], [-0.08, -0.1, 0.02]],
                            [[0.08, 0.1, 0.0], [0.08, 0.0, 0.01], [0.08, -0.1, 0.02]],
                        ]
                    }
                ),
                encoding="utf-8",
            )
            lines_obj = tmp_dir / "lines.obj"
            convert_strands.main(
                ["--input", str(json_path), "--output", str(lines_obj), "--mode", "lines"]
            )
            reloaded = convert_strands.load_strands(lines_obj)
            self.assertEqual(len(reloaded), 2)
            self.assertEqual(len(reloaded[0]), 3)

    def test_validate_glb_and_reject_invalid_inputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            glb_path = tmp_dir / "hair.glb"
            write_minimal_glb(glb_path)

            report = validate_model.validate_model(glb_path, expect_head_scale=True)
            self.assertEqual(report["format"], "glb")
            self.assertEqual(report["vertices"], 3)
            self.assertAlmostEqual(report["max_dimension"], 0.20, places=5)

            bad_obj = tmp_dir / "nan.obj"
            bad_obj.write_text("v 0.0 nan 0.0\nv 0.1 0.0 0.0\nl 1 2\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                validate_model.validate_model(bad_obj)

            out_of_scale = tmp_dir / "giant.obj"
            out_of_scale.write_text(
                "v 0 0 0\nv 180 0 0\nv 0 200 0\nf 1 2 3\n", encoding="utf-8"
            )
            with self.assertRaises(ValueError):
                validate_model.validate_model(out_of_scale, expect_head_scale=True)

    def test_blender_and_cpu_scripts_compile(self) -> None:
        py_compile.compile(str(SCRIPTS_DIR / "blender_postprocess.py"), doraise=True)
        py_compile.compile(str(SCRIPTS_DIR / "reconstruct_cpu.py"), doraise=True)


if __name__ == "__main__":
    unittest.main()
