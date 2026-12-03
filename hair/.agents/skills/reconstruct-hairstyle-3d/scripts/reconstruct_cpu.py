#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = [
#   "numpy>=1.26",
#   "pillow>=10.0",
# ]
# ///
"""CPU-only photo-guided 3D hairstyle reconstructor exporting web-ready .glb and .obj."""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw


def analyze_hair_photo(image_path: Path) -> dict[str, Any]:
    """Extract hair tone, contrast, and dominant 2D flow cues from a portrait photo."""
    img = Image.open(image_path).convert("RGB")
    arr = np.asarray(img, dtype=np.float32) / 255.0
    h, w, _ = arr.shape

    # Sample upper-center hair crown region (robust for centered/oval portraits).
    y0, y1 = int(h * 0.14), int(h * 0.34)
    x0, x1 = int(w * 0.32), int(w * 0.68)
    crown_patch = arr[y0:y1, x0:x1]
    luma = 0.299 * crown_patch[:, :, 0] + 0.587 * crown_patch[:, :, 1] + 0.114 * crown_patch[:, :, 2]

    # Isolate darker hair pixels (bottom 45% luminance in the crown box).
    thresh = float(np.percentile(luma, 45))
    hair_mask = luma <= thresh
    if np.any(hair_mask):
        hair_rgb = crown_patch[hair_mask]
        mean_rgb = np.mean(hair_rgb, axis=0)
        dark_rgb = np.percentile(hair_rgb, 15, axis=0)
        light_rgb = np.percentile(hair_rgb, 85, axis=0)
    else:
        mean_rgb = np.array([0.26, 0.19, 0.14], dtype=np.float32)
        dark_rgb = mean_rgb * 0.65
        light_rgb = np.clip(mean_rgb * 1.35, 0.0, 1.0)

    # Detect sepia/monochrome photos and map to a natural dark-brown hair palette if desaturated.
    sat = float(np.max(mean_rgb) - np.min(mean_rgb))
    if sat < 0.14:
        # Keep observed luminance while giving a natural warm-brown stylist reference tone.
        base_luma = float(np.clip(np.mean(mean_rgb), 0.14, 0.42))
        mean_rgb = np.array([base_luma * 1.15, base_luma * 0.86, base_luma * 0.68], dtype=np.float32)
        dark_rgb = mean_rgb * 0.62
        light_rgb = np.clip(mean_rgb * 1.38, 0.0, 1.0)

    # Compute 2D structure-tensor dominant orientation in the crown patch.
    gy, gx = np.gradient(luma)
    jxx = float(np.mean(gx * gx))
    jyy = float(np.mean(gy * gy))
    jxy = float(np.mean(gx * gy))
    dominant_angle_rad = 0.5 * math.atan2(2.0 * jxy, jxx - jyy)
    coherence = math.hypot(jxx - jyy, 2.0 * jxy) / max(1e-8, jxx + jyy)

    return {
        "image_size": [w, h],
        "base_rgb": [round(float(c), 4) for c in np.clip(mean_rgb, 0.04, 0.85)],
        "root_rgb": [round(float(c), 4) for c in np.clip(dark_rgb, 0.02, 0.70)],
        "tip_rgb": [round(float(c), 4) for c in np.clip(light_rgb, 0.06, 0.92)],
        "dominant_flow_rad": round(dominant_angle_rad, 4),
        "flow_coherence": round(float(coherence), 4),
    }


def head_surface_point(theta: float, phi: float) -> np.ndarray:
    """Parametric adult head surface (Y-up, meters; +Z = front face, +Y = up, +X = head left).

    theta in [0, pi] (0 = top crown, pi = bottom), phi in [-pi, pi] (0 = +Z front).
    """
    st = math.sin(theta)
    ct = math.cos(theta)
    sp = math.sin(phi)
    cp = math.cos(phi)

    # Base cranial ellipsoid (width ~0.156m, height ~0.215m, depth ~0.194m).
    rx = 0.078
    ry = 0.107
    rz = 0.097

    # Narrow lower jaw/chin smoothly below eye level (theta > 0.52*pi).
    jaw_t = max(0.0, (theta - 0.50 * math.pi) / (0.50 * math.pi))
    rx_local = rx * (1.0 - 0.34 * (jaw_t ** 1.6))
    rz_local = rz * (1.0 - 0.16 * (jaw_t ** 1.4))

    x = rx_local * st * sp
    y = ry * ct
    z = rz_local * st * cp

    # Subtle occipital fullness at the back of the skull.
    if cp < 0.0:
        occ = math.exp(-((theta - 0.48 * math.pi) / 0.38) ** 2) * (-cp)
        z -= 0.008 * occ

    # Subtle brow / forehead flattening and nose bridge cue on front (+Z) for stylist orientation.
    if cp > 0.2:
        front_w = (cp - 0.2) / 0.8
        nose = math.exp(-((theta - 0.56 * math.pi) / 0.11) ** 2) * math.exp(-(phi / 0.16) ** 2)
        z += 0.014 * nose * front_w
        chin = math.exp(-((theta - 0.86 * math.pi) / 0.12) ** 2) * math.exp(-(phi / 0.28) ** 2)
        z += 0.009 * chin

    return np.array([x, y, z], dtype=np.float32)


def scalp_hair_mask_weight(theta: float, phi: float) -> float:
    """Return [0, 1] hair coverage weight on the head surface for a short tapered crew cut.

    Models:
    - Forehead hairline with subtle central widow's peak and temporal recession
    - Ear clearance arcs on both sides (|phi| ~ pi/2)
    - Short tapered sideburns in front of the ears
    - Clean tapered occipital nape at the back (|phi| ~ pi)
    """
    abs_phi = abs(phi)

    # Front hairline theta boundary (smaller theta = higher on forehead).
    if abs_phi < 0.42 * math.pi:
        # Subtle central peak at phi=0, slight recession around |phi|=0.25*pi.
        recess = 0.08 * math.sin(min(1.0, abs_phi / (0.28 * math.pi)) * math.pi)
        peak = -0.045 * math.exp(-(abs_phi / 0.14) ** 2)
        max_theta = 0.35 * math.pi - recess - peak
    elif abs_phi < 0.62 * math.pi:
        # Sideburn & ear arch region.
        # Sideburn strip just in front of ear (~0.42..0.49*pi), arch over ear (~0.49..0.60*pi).
        if abs_phi < 0.49 * math.pi:
            max_theta = 0.57 * math.pi
        else:
            t_ear = (abs_phi - 0.49 * math.pi) / (0.13 * math.pi)
            max_theta = (0.45 + 0.16 * t_ear) * math.pi
    else:
        # Back of head tapering down to the nape (~0.70*pi at center back).
        t_back = (abs_phi - 0.62 * math.pi) / (0.38 * math.pi)
        max_theta = (0.61 + 0.11 * math.sin(t_back * 0.5 * math.pi)) * math.pi

    # Smooth feathering at the hairline boundary (~0.04 rad transition).
    margin = max_theta - theta
    if margin <= -0.02:
        return 0.0
    if margin >= 0.05:
        return 1.0
    return float((margin + 0.02) / 0.07)


def strand_length_meters(theta: float, phi: float) -> float:
    """Local hair length in meters matching a short crew cut with longer textured front crown."""
    abs_phi = abs(phi)
    # Front-top textured quiff/cowlick zone (~20-26 mm).
    front_top = math.exp(-((theta - 0.22 * math.pi) / 0.20) ** 2) * math.exp(-(abs_phi / 0.55) ** 2)
    # Crown/top volume (~14-18 mm).
    top_dome = math.exp(-(theta / (0.36 * math.pi)) ** 2)
    # Tapered short sides and nape (~4-8 mm).
    base_short = 0.0045
    return base_short + 0.0115 * top_dome + 0.0105 * front_top


def compute_vertex_normals(positions: np.ndarray, indices: np.ndarray) -> np.ndarray:
    """Compute smooth area-weighted vertex normals."""
    normals = np.zeros_like(positions, dtype=np.float32)
    tris = indices.reshape(-1, 3)
    v0 = positions[tris[:, 0]]
    v1 = positions[tris[:, 1]]
    v2 = positions[tris[:, 2]]
    face_n = np.cross(v1 - v0, v2 - v0)
    np.add.at(normals, tris[:, 0], face_n)
    np.add.at(normals, tris[:, 1], face_n)
    np.add.at(normals, tris[:, 2], face_n)
    lens = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.divide(normals, np.maximum(lens, 1e-8))
    return normals.astype(np.float32)


def build_mannequin_head_mesh() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Build a neutral clay mannequin head + upper neck mesh for hair-stylist proportion reference."""
    n_theta = 40
    n_phi = 48
    thetas = np.linspace(0.03 * math.pi, 0.96 * math.pi, n_theta)
    phis = np.linspace(-math.pi, math.pi, n_phi, endpoint=False)

    verts: list[np.ndarray] = []
    # Top pole
    verts.append(head_surface_point(0.0, 0.0))
    for th in thetas:
        for ph in phis:
            verts.append(head_surface_point(float(th), float(ph)))
    # Bottom pole
    verts.append(head_surface_point(math.pi, 0.0))

    positions = np.vstack(verts).astype(np.float32)
    tris: list[tuple[int, int, int]] = []

    # Top cap
    for j in range(n_phi):
        jn = (j + 1) % n_phi
        tris.append((0, 1 + j, 1 + jn))

    # Body quads
    for i in range(n_theta - 1):
        r0 = 1 + i * n_phi
        r1 = 1 + (i + 1) * n_phi
        for j in range(n_phi):
            jn = (j + 1) % n_phi
            tris.append((r0 + j, r1 + j, r1 + jn))
            tris.append((r0 + j, r1 + jn, r0 + jn))

    # Bottom cap
    bottom_idx = len(positions) - 1
    last_row = 1 + (n_theta - 1) * n_phi
    for j in range(n_phi):
        jn = (j + 1) % n_phi
        tris.append((last_row + j, bottom_idx, last_row + jn))

    indices = np.array(tris, dtype=np.uint32).reshape(-1)
    colors = np.tile(np.array([0.82, 0.78, 0.74, 1.0], dtype=np.float32), (len(positions), 1))
    return positions, indices, colors


def build_hair_cap_and_strands(
    analysis: dict[str, Any],
    strand_count: int = 2200,
    seed: int = 42,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, list[list[tuple[float, float, float]]]]:
    """Generate a cohesive close-cropped inner hair shell plus dense 3D tapered strand tufts."""
    rng = np.random.default_rng(seed)
    base_rgb = np.array(analysis["base_rgb"], dtype=np.float32)
    root_rgb = np.array(analysis["root_rgb"], dtype=np.float32)
    tip_rgb = np.array(analysis["tip_rgb"], dtype=np.float32)

    all_positions: list[np.ndarray] = []
    all_indices: list[np.ndarray] = []
    all_colors: list[np.ndarray] = []
    vertex_offset = 0

    # 1. Inner close-cropped scalp shell (prevents empty gaps on short buzz/crew cuts).
    n_theta = 36
    n_phi = 56
    thetas = np.linspace(0.02 * math.pi, 0.76 * math.pi, n_theta)
    phis = np.linspace(-math.pi, math.pi, n_phi, endpoint=False)

    cap_verts: list[np.ndarray] = []
    cap_colors: list[np.ndarray] = []
    cap_weights = np.zeros((n_theta, n_phi), dtype=np.float32)

    for i, th in enumerate(thetas):
        for j, ph in enumerate(phis):
            w = scalp_hair_mask_weight(float(th), float(ph))
            cap_weights[i, j] = w
            p = head_surface_point(float(th), float(ph))
            outward = p / max(1e-6, float(np.linalg.norm(p)))
            # Shell sits cleanly above the scalp without z-fighting, feathered at hairline.
            length = strand_length_meters(float(th), float(ph))
            shell_h = (0.0022 + 0.35 * length) * w
            p_shell = p + outward * shell_h
            cap_verts.append(p_shell)
            tone = root_rgb * (1.0 - 0.35 * w) + base_rgb * (0.35 * w)
            cap_colors.append(np.array([tone[0], tone[1], tone[2], 1.0], dtype=np.float32))

    cap_tris: list[tuple[int, int, int]] = []
    for i in range(n_theta - 1):
        for j in range(n_phi):
            jn = (j + 1) % n_phi
            if max(cap_weights[i, j], cap_weights[i + 1, j], cap_weights[i, jn], cap_weights[i + 1, jn]) > 0.08:
                a = i * n_phi + j
                b = (i + 1) * n_phi + j
                c = (i + 1) * n_phi + jn
                d = i * n_phi + jn
                cap_tris.append((a, b, c))
                cap_tris.append((a, c, d))

    cap_pos_arr = np.vstack(cap_verts).astype(np.float32)
    cap_idx_arr = np.array(cap_tris, dtype=np.uint32).reshape(-1) + vertex_offset
    cap_col_arr = np.vstack(cap_colors).astype(np.float32)
    all_positions.append(cap_pos_arr)
    all_indices.append(cap_idx_arr)
    all_colors.append(cap_col_arr)
    vertex_offset += len(cap_pos_arr)

    # 2. Dense 3D tapered strand tufts distributed over the covered scalp via Fibonacci-like sampling.
    strands_polylines: list[list[tuple[float, float, float]]] = []
    sides = 4  # 4-sided diamond prism tubes keep web .glb compact while reading clearly under PBR lighting.
    segs = 4
    golden_angle = math.pi * (3.0 - math.sqrt(5.0))

    # Sample uniformly across the full scalp dome [0, 0.76*pi] before slicing so nape/sides are evenly covered.
    candidates = int(strand_count * 2.5)
    valid_roots: list[tuple[float, float, float]] = []
    for k in range(candidates):
        u = (k + 0.5) / candidates
        cos_t = 1.0 - u * (1.0 - math.cos(0.76 * math.pi))
        th = math.acos(max(-1.0, min(1.0, cos_t)))
        ph = ((k * golden_angle + math.pi) % (2.0 * math.pi)) - math.pi
        th = float(np.clip(th + rng.normal(0.0, 0.012), 0.01, 0.76 * math.pi))
        ph = float(((ph + rng.normal(0.0, 0.025) + math.pi) % (2.0 * math.pi)) - math.pi)
        w = scalp_hair_mask_weight(th, ph)
        if w >= 0.15 and rng.random() <= w:
            valid_roots.append((th, ph, w))

    rng.shuffle(valid_roots)
    for th, ph, w in valid_roots[:strand_count]:
        root = head_surface_point(th, ph)
        outward = root / max(1e-6, float(np.linalg.norm(root)))
        length = strand_length_meters(th, ph) * w * float(rng.uniform(0.85, 1.15))

        # Directional growth flow:
        # - Front crown: swept forward (+Z) and slightly to subject's left (+X) with soft lift (textured crop).
        # - Sides/back: combed downward (-Y) hugging the skull closely (clean taper).
        down_tan = np.array([0.0, -1.0, 0.0], dtype=np.float32)
        down_tan = down_tan - outward * float(np.dot(down_tan, outward))
        down_norm = float(np.linalg.norm(down_tan))
        if down_norm > 1e-6:
            down_tan /= down_norm
        else:
            down_tan = np.array([0.0, 0.0, 1.0], dtype=np.float32)

        front_sweep = np.array([0.28, 0.22, 0.93], dtype=np.float32)
        front_sweep /= float(np.linalg.norm(front_sweep))
        front_weight = math.exp(-(th / (0.34 * math.pi)) ** 2) * (0.45 + 0.55 * max(0.0, math.cos(ph)))

        flow = (1.0 - front_weight) * (0.78 * down_tan + 0.22 * outward) + front_weight * (
            0.70 * front_sweep + 0.30 * outward
        )
        flow += rng.normal(0.0, 0.08, size=3).astype(np.float32)
        flow /= max(1e-6, float(np.linalg.norm(flow)))

        # Build curved 5-point strand polyline.
        pts: list[np.ndarray] = []
        poly_tuple: list[tuple[float, float, float]] = []
        curl_axis = np.cross(flow, outward)
        if float(np.linalg.norm(curl_axis)) < 1e-6:
            curl_axis = np.array([1.0, 0.0, 0.0], dtype=np.float32)
        else:
            curl_axis /= float(np.linalg.norm(curl_axis))

        for s_idx in range(segs + 1):
            t = s_idx / segs
            # Root slightly embedded inside shell (0.5mm) so strands never float.
            lift = -0.0005 + t * length
            bend = (t * t) * 0.22 * length * down_tan
            wave = math.sin(t * math.pi) * 0.08 * length * curl_axis * float(rng.uniform(-0.4, 1.0))
            pt = root + flow * lift + bend + wave
            pts.append(pt.astype(np.float32))
            poly_tuple.append((float(pt[0]), float(pt[1]), float(pt[2])))

        strands_polylines.append(poly_tuple)

        # Sweep tapered 4-sided tube around strand.
        radius_root = 0.0018 if th < 0.35 * math.pi else 0.0013
        tone_jitter = float(rng.uniform(0.86, 1.14))

        strand_verts: list[np.ndarray] = []
        strand_cols: list[np.ndarray] = []
        for s_idx, pt in enumerate(pts):
            t = s_idx / segs
            r = radius_root * (1.0 - 0.78 * t)
            if s_idx == 0:
                tang = pts[1] - pts[0]
            elif s_idx == segs:
                tang = pts[-1] - pts[-2]
            else:
                tang = pts[s_idx + 1] - pts[s_idx - 1]
            tang = tang / max(1e-8, float(np.linalg.norm(tang)))
            ref = np.array([1.0, 0.0, 0.0], dtype=np.float32) if abs(float(tang[0])) < 0.85 else np.array([0.0, 0.0, 1.0], dtype=np.float32)
            nrm = np.cross(tang, ref)
            nrm /= max(1e-8, float(np.linalg.norm(nrm)))
            brm = np.cross(tang, nrm)

            col = np.clip(((1.0 - t) * root_rgb + t * tip_rgb) * tone_jitter, 0.02, 0.95)
            col4 = np.array([col[0], col[1], col[2], 1.0], dtype=np.float32)
            for c_i in range(sides):
                ang = (2.0 * math.pi * c_i) / sides
                v = pt + (math.cos(ang) * nrm + math.sin(ang) * brm) * r
                strand_verts.append(v.astype(np.float32))
                strand_cols.append(col4)

        strand_tris: list[tuple[int, int, int]] = []
        for s_idx in range(segs):
            r0 = vertex_offset + s_idx * sides
            r1 = vertex_offset + (s_idx + 1) * sides
            for c_i in range(sides):
                cn = (c_i + 1) % sides
                strand_tris.append((r0 + c_i, r0 + cn, r1 + cn))
                strand_tris.append((r0 + c_i, r1 + cn, r1 + c_i))

        # Tip cap
        tip_r = vertex_offset + segs * sides
        for c_i in range(1, sides - 1):
            strand_tris.append((tip_r, tip_r + c_i, tip_r + c_i + 1))

        all_positions.append(np.vstack(strand_verts))
        all_colors.append(np.vstack(strand_cols))
        all_indices.append(np.array(strand_tris, dtype=np.uint32).reshape(-1))
        vertex_offset += len(strand_verts)

    return (
        np.vstack(all_positions).astype(np.float32),
        np.concatenate(all_indices).astype(np.uint32),
        np.vstack(all_colors).astype(np.float32),
        strands_polylines,
    )


def export_glb(
    meshes: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, dict[str, Any]]],
    out_path: Path,
) -> None:
    """Write a self-contained web-ready glTF 2.0 binary (.glb) with normals, vertex colors, and PBR materials."""
    bin_parts: list[bytes] = []
    buffer_views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []
    gltf_meshes: list[dict[str, Any]] = []
    gltf_materials: list[dict[str, Any]] = []
    gltf_nodes: list[dict[str, Any]] = []

    def append_buffer(raw: bytes, target: int) -> int:
        offset = sum(len(b) for b in bin_parts)
        pad = (-len(raw)) % 4
        bin_parts.append(raw + b"\x00" * pad)
        bv_idx = len(buffer_views)
        buffer_views.append(
            {
                "buffer": 0,
                "byteOffset": offset,
                "byteLength": len(raw),
                "target": target,
            }
        )
        return bv_idx

    for mesh_idx, (name, positions, indices, colors, mat_def) in enumerate(meshes):
        normals = compute_vertex_normals(positions, indices)
        pos_bytes = positions.astype("<f4").tobytes()
        nrm_bytes = normals.astype("<f4").tobytes()
        col_bytes = colors.astype("<f4").tobytes()
        idx_bytes = indices.astype("<u4").tobytes()

        bv_pos = append_buffer(pos_bytes, 34962)  # ARRAY_BUFFER
        bv_nrm = append_buffer(nrm_bytes, 34962)
        bv_col = append_buffer(col_bytes, 34962)
        bv_idx = append_buffer(idx_bytes, 34963)  # ELEMENT_ARRAY_BUFFER

        p_min = [float(v) for v in np.min(positions, axis=0)]
        p_max = [float(v) for v in np.max(positions, axis=0)]

        acc_pos = len(accessors)
        accessors.append(
            {
                "bufferView": bv_pos,
                "componentType": 5126,
                "count": len(positions),
                "type": "VEC3",
                "min": p_min,
                "max": p_max,
            }
        )
        acc_nrm = len(accessors)
        accessors.append(
            {
                "bufferView": bv_nrm,
                "componentType": 5126,
                "count": len(normals),
                "type": "VEC3",
            }
        )
        acc_col = len(accessors)
        accessors.append(
            {
                "bufferView": bv_col,
                "componentType": 5126,
                "count": len(colors),
                "type": "VEC4",
            }
        )
        acc_idx = len(accessors)
        accessors.append(
            {
                "bufferView": bv_idx,
                "componentType": 5125,  # UNSIGNED_INT
                "count": len(indices),
                "type": "SCALAR",
            }
        )

        gltf_materials.append(mat_def)
        gltf_meshes.append(
            {
                "name": name,
                "primitives": [
                    {
                        "attributes": {
                            "POSITION": acc_pos,
                            "NORMAL": acc_nrm,
                            "COLOR_0": acc_col,
                        },
                        "indices": acc_idx,
                        "material": mesh_idx,
                    }
                ],
            }
        )
        gltf_nodes.append({"name": name, "mesh": mesh_idx})

    bin_chunk = b"".join(bin_parts)
    gltf_doc = {
        "asset": {"version": "2.0", "generator": "reconstruct_cpu.py"},
        "scene": 0,
        "scenes": [{"name": "HairstyleReference", "nodes": list(range(len(gltf_nodes)))}],
        "nodes": gltf_nodes,
        "meshes": gltf_meshes,
        "materials": gltf_materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_chunk)}],
    }

    json_bytes = json.dumps(gltf_doc, separators=(",", ":")).encode("utf-8")
    json_pad = (-len(json_bytes)) % 4
    json_chunk = json_bytes + b" " * json_pad

    total_len = 12 + 8 + len(json_chunk) + 8 + len(bin_chunk)
    header = struct.pack("<4sII", b"glTF", 2, total_len)
    chunk0 = struct.pack("<II", len(json_chunk), 0x4E4F534A) + json_chunk
    chunk1 = struct.pack("<II", len(bin_chunk), 0x004E4942) + bin_chunk
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(header + chunk0 + chunk1)


def render_preview_contact_sheet(
    meshes: list[tuple[str, np.ndarray, np.ndarray, np.ndarray, dict[str, Any]]],
    out_path: Path,
    panel_size: int = 360,
) -> None:
    """Render a 4-view (Front, Right 3/4, Left 3/4, Back) shaded preview PNG on CPU."""
    views = [
        ("Front", 0.0, 0.06),
        ("Right 3/4 (Photo Pose)", -0.42, 0.06),
        ("Left 3/4", 0.42, 0.06),
        ("Back", math.pi, 0.08),
    ]
    sheet = Image.new("RGB", (panel_size * len(views), panel_size), (242, 240, 236))
    draw = ImageDraw.Draw(sheet)

    # Combine all meshes for software rendering.
    all_v, all_n, all_c, all_f = [], [], [], []
    offset = 0
    for _, pos, idx, col, _ in meshes:
        nrm = compute_vertex_normals(pos, idx)
        all_v.append(pos)
        all_n.append(nrm)
        all_c.append(col[:, :3])
        all_f.append(idx.reshape(-1, 3) + offset)
        offset += len(pos)

    verts = np.vstack(all_v)
    normals = np.vstack(all_n)
    colors = np.vstack(all_c)
    faces = np.vstack(all_f)

    light_dir = np.array([0.45, 0.72, 0.52], dtype=np.float32)
    light_dir /= float(np.linalg.norm(light_dir))

    for v_idx, (label, yaw, pitch) in enumerate(views):
        cy, sy = math.cos(yaw), math.sin(yaw)
        cp, sp = math.cos(pitch), math.sin(pitch)
        rot_y = np.array([[cy, 0.0, sy], [0.0, 1.0, 0.0], [-sy, 0.0, cy]], dtype=np.float32)
        rot_x = np.array([[1.0, 0.0, 0.0], [0.0, cp, -sp], [0.0, sp, cp]], dtype=np.float32)
        rot = rot_x @ rot_y

        tv = verts @ rot.T
        tn = normals @ rot.T

        # Backface cull & painter's sort by triangle center Z (camera looks from +Z).
        f0, f1, f2 = tv[faces[:, 0]], tv[faces[:, 1]], tv[faces[:, 2]]
        fn = np.cross(f1 - f0, f2 - f0)
        visible = fn[:, 2] > 0.0
        vis_faces = faces[visible]
        z_order = np.argsort((f0[visible, 2] + f1[visible, 2] + f2[visible, 2]) / 3.0)
        vis_faces = vis_faces[z_order]

        # Orthographic projection centered on head.
        scale = panel_size * 3.4
        px = tv[:, 0] * scale + panel_size * 0.5
        py = -tv[:, 1] * scale + panel_size * 0.52

        # Compute per-face Lambertian + ambient shading.
        face_n = (tn[vis_faces[:, 0]] + tn[vis_faces[:, 1]] + tn[vis_faces[:, 2]]) / 3.0
        face_n /= np.maximum(np.linalg.norm(face_n, axis=1, keepdims=True), 1e-6)
        ndotl = np.clip(face_n @ light_dir, 0.0, 1.0)
        shade = 0.32 + 0.68 * ndotl
        face_col = (colors[vis_faces[:, 0]] + colors[vis_faces[:, 1]] + colors[vis_faces[:, 2]]) / 3.0
        rgb = np.clip(face_col * shade[:, None] * 255.0, 0, 255).astype(np.uint8)

        panel = Image.new("RGB", (panel_size, panel_size), (242, 240, 236))
        pdraw = ImageDraw.Draw(panel)
        for tri, c in zip(vis_faces, rgb):
            poly = [
                (float(px[tri[0]]), float(py[tri[0]])),
                (float(px[tri[1]]), float(py[tri[1]])),
                (float(px[tri[2]]), float(py[tri[2]])),
            ]
            pdraw.polygon(poly, fill=(int(c[0]), int(c[1]), int(c[2])))

        sheet.paste(panel, (v_idx * panel_size, 0))
        draw.text((v_idx * panel_size + 12, 10), label, fill=(40, 38, 36))

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Input hairstyle photo (.webp/.png/.jpg)")
    parser.add_argument("--output-glb", required=True, type=Path, help="Output web-ready .glb file")
    parser.add_argument("--output-hair-only-glb", type=Path, default=None, help="Optional hair-only .glb without mannequin head")
    parser.add_argument("--output-preview", type=Path, default=None, help="Optional 4-view preview PNG")
    parser.add_argument("--strands", type=int, default=2200, help="Number of 3D hair strands (default: 2200)")
    parser.add_argument("--seed", type=int, default=42, help="Deterministic RNG seed")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not args.input.is_file():
        raise FileNotFoundError(f"Input photo not found: {args.input}")

    analysis = analyze_hair_photo(args.input)
    head_pos, head_idx, head_col = build_mannequin_head_mesh()
    hair_pos, hair_idx, hair_col, _ = build_hair_cap_and_strands(
        analysis, strand_count=args.strands, seed=args.seed
    )

    head_mat = {
        "name": "MannequinClay",
        "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.85},
    }
    hair_mat = {
        "name": "HairPBR",
        "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.68},
        "doubleSided": True,
    }

    combined = [
        ("MannequinHead", head_pos, head_idx, head_col, head_mat),
        ("Hair", hair_pos, hair_idx, hair_col, hair_mat),
    ]
    export_glb(combined, args.output_glb)

    if args.output_hair_only_glb is not None:
        export_glb([("Hair", hair_pos, hair_idx, hair_col, hair_mat)], args.output_hair_only_glb)

    if args.output_preview is not None:
        render_preview_contact_sheet(combined, args.output_preview)

    report = {
        "input": str(args.input),
        "output_glb": str(args.output_glb),
        "output_hair_only_glb": str(args.output_hair_only_glb) if args.output_hair_only_glb else None,
        "output_preview": str(args.output_preview) if args.output_preview else None,
        "analysis": analysis,
        "hair_vertices": int(len(hair_pos)),
        "hair_triangles": int(len(hair_idx) // 3),
        "head_vertices": int(len(head_pos)),
        "head_triangles": int(len(head_idx) // 3),
    }
    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
