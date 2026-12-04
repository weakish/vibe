#!/usr/bin/env python3
"""Headless Blender post-processor: convert imported strands to tapered curves, remesh, and export."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path


def parse_blender_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Input .obj or .ply file")
    parser.add_argument("--output-glb", type=Path, default=None, help="Output .glb path")
    parser.add_argument("--output-obj", type=Path, default=None, help="Output .obj path")
    parser.add_argument("--bevel-depth", type=float, default=0.0012, help="Curve bevel radius (meters)")
    parser.add_argument("--bevel-res", type=int, default=2, help="Curve bevel resolution")
    parser.add_argument(
        "--remesh-voxel",
        type=float,
        default=None,
        help="Optional voxel size (meters) for watertight 3D-print remesh",
    )
    return parser.parse_args(argv)


def clear_scene(bpy) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def import_geometry(bpy, path: Path) -> None:
    suffix = path.suffix.lower()
    if suffix == ".obj":
        if hasattr(bpy.ops.wm, "obj_import"):
            bpy.ops.wm.obj_import(filepath=str(path))
        else:
            bpy.ops.import_scene.obj(filepath=str(path))
    elif suffix == ".ply":
        if hasattr(bpy.ops.wm, "ply_import"):
            bpy.ops.wm.ply_import(filepath=str(path))
        else:
            bpy.ops.import_mesh.ply(filepath=str(path))
    else:
        raise ValueError(f"Unsupported input format for Blender import: {suffix}")


def convert_edge_objects_to_curves(bpy, bevel_depth: float, bevel_res: int) -> None:
    mesh_objs = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    for obj in mesh_objs:
        if len(obj.data.polygons) > 0 or len(obj.data.edges) == 0:
            continue
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.convert(target="CURVE")
        curve_obj = bpy.context.active_object
        curve_obj.data.bevel_depth = bevel_depth
        curve_obj.data.bevel_resolution = bevel_res
        curve_obj.data.use_fill_caps = True
        bpy.ops.object.convert(target="MESH")


def apply_voxel_remesh(bpy, voxel_size: float) -> None:
    for obj in list(bpy.context.scene.objects):
        if obj.type != "MESH":
            continue
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        mod = obj.modifiers.new(name="HairVoxelRemesh", type="REMESH")
        mod.mode = "VOXEL"
        mod.voxel_size = voxel_size
        mod.use_smooth_shade = True
        bpy.ops.object.modifier_apply(modifier=mod.name)


def main() -> int:
    import bpy  # Imported lazily so script syntax can be checked outside Blender.

    args = parse_blender_args()
    if args.output_glb is None and args.output_obj is None:
        raise ValueError("Provide at least one of --output-glb or --output-obj")

    clear_scene(bpy)
    import_geometry(bpy, args.input)
    convert_edge_objects_to_curves(bpy, args.bevel_depth, args.bevel_res)

    if args.remesh_voxel is not None:
        if args.remesh_voxel <= 0:
            raise ValueError("--remesh-voxel must be positive")
        apply_voxel_remesh(bpy, args.remesh_voxel)

    if args.output_glb is not None:
        args.output_glb.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.gltf(
            filepath=str(args.output_glb),
            export_format="GLB",
            export_yup=True,
        )

    if args.output_obj is not None:
        args.output_obj.parent.mkdir(parents=True, exist_ok=True)
        if hasattr(bpy.ops.wm, "obj_export"):
            bpy.ops.wm.obj_export(filepath=str(args.output_obj))
        else:
            bpy.ops.export_scene.obj(filepath=str(args.output_obj))

    return 0


if __name__ == "__main__":
    sys.exit(main())
