#!/usr/bin/env python3
"""Convert 3D hair strand files (.ply, .obj, .json) into polyline, tube, or card .obj meshes."""

from __future__ import annotations

import argparse
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any, Iterable

Vec3 = tuple[float, float, float]
Strand = list[Vec3]

PLY_TYPE_SPECS: dict[str, tuple[str, int]] = {
    "char": ("b", 1),
    "int8": ("b", 1),
    "uchar": ("B", 1),
    "uint8": ("B", 1),
    "short": ("h", 2),
    "int16": ("h", 2),
    "ushort": ("H", 2),
    "uint16": ("H", 2),
    "int": ("i", 4),
    "int32": ("i", 4),
    "uint": ("I", 4),
    "uint32": ("I", 4),
    "float": ("f", 4),
    "float32": ("f", 4),
    "double": ("d", 8),
    "float64": ("d", 8),
}


def vec_add(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def vec_sub(a: Vec3, b: Vec3) -> Vec3:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def vec_scale(a: Vec3, s: float) -> Vec3:
    return (a[0] * s, a[1] * s, a[2] * s)


def vec_dot(a: Vec3, b: Vec3) -> float:
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def vec_cross(a: Vec3, b: Vec3) -> Vec3:
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def vec_len(a: Vec3) -> float:
    return math.sqrt(vec_dot(a, a))


def vec_norm(a: Vec3) -> Vec3:
    length = vec_len(a)
    if length <= 1e-12:
        return (0.0, 0.0, 0.0)
    return (a[0] / length, a[1] / length, a[2] / length)


def assert_finite_point(pt: Vec3, source: str) -> Vec3:
    if not all(math.isfinite(c) for c in pt):
        raise ValueError(f"Non-finite vertex coordinate {pt} in {source}")
    return pt


def edges_to_strands(vertices: list[Vec3], edges: list[tuple[int, int]]) -> list[Strand]:
    """Reconstruct ordered polylines from vertex coordinates and undirected edges."""
    if not edges:
        raise ValueError("PLY contains no edge elements to connect hair strands")

    num_verts = len(vertices)
    adj: list[list[int]] = [[] for _ in range(num_verts)]
    for u, v in edges:
        if u < 0 or u >= num_verts or v < 0 or v >= num_verts:
            raise ValueError(f"Edge ({u}, {v}) references out-of-range vertex (0..{num_verts - 1})")
        if u == v:
            continue
        adj[u].append(v)
        adj[v].append(u)

    visited_edges: set[tuple[int, int]] = set()
    strands: list[Strand] = []

    def edge_key(a: int, b: int) -> tuple[int, int]:
        return (a, b) if a < b else (b, a)

    def trace_from(start: int) -> list[int]:
        chain = [start]
        curr = start
        while True:
            next_node = None
            for nb in adj[curr]:
                key = edge_key(curr, nb)
                if key not in visited_edges:
                    visited_edges.add(key)
                    next_node = nb
                    break
            if next_node is None:
                break
            chain.append(next_node)
            curr = next_node
            if len(adj[curr]) != 2:
                # Stop at junctions or endpoints to keep strands simple polylines.
                if len(adj[curr]) == 1:
                    break
        return chain

    # Trace open endpoints first so root-to-tip chains stay intact.
    for idx in range(num_verts):
        if len(adj[idx]) == 1:
            for nb in adj[idx]:
                if edge_key(idx, nb) not in visited_edges:
                    chain = trace_from(idx)
                    if len(chain) >= 2:
                        strands.append([vertices[i] for i in chain])

    # Trace any remaining closed loops or branched edges.
    for u, v in edges:
        if u != v and edge_key(u, v) not in visited_edges:
            chain = trace_from(u)
            if len(chain) >= 2:
                strands.append([vertices[i] for i in chain])

    return strands


def parse_ply_header(
    raw: bytes,
) -> tuple[str, list[tuple[str, int, list[tuple[str, ...]]]], int]:
    """Parse PLY header and return (format_name, elements, data_offset)."""
    end_marker = b"end_header\n"
    idx = raw.find(end_marker)
    marker_len = len(end_marker)
    if idx == -1:
        end_marker = b"end_header\r\n"
        idx = raw.find(end_marker)
        marker_len = len(end_marker)
    if idx == -1:
        raise ValueError("Invalid PLY file: missing end_header")

    header_text = raw[:idx].decode("ascii", errors="strict")
    lines = [line.strip() for line in header_text.splitlines() if line.strip()]
    if not lines or lines[0] != "ply":
        raise ValueError("Invalid PLY file: missing 'ply' magic header")

    fmt = ""
    elements: list[tuple[str, int, list[tuple[str, ...]]]] = []
    for line in lines[1:]:
        parts = line.split()
        if parts[0] == "format" and len(parts) >= 2:
            fmt = parts[1]
        elif parts[0] == "element" and len(parts) == 3:
            elements.append((parts[1], int(parts[2]), []))
        elif parts[0] == "property":
            if not elements:
                raise ValueError(f"PLY property outside element: {line}")
            if parts[1] == "list" and len(parts) == 5:
                elements[-1][2].append(("list", parts[2], parts[3], parts[4]))
            elif len(parts) == 3:
                elements[-1][2].append(("scalar", parts[1], parts[2]))
            else:
                raise ValueError(f"Unsupported PLY property declaration: {line}")
    if not fmt:
        raise ValueError("Invalid PLY file: missing format declaration")
    return fmt, elements, idx + marker_len


def read_binary_ply_row(
    raw: bytes,
    pos: int,
    endian: str,
    props: list[tuple[str, ...]],
) -> tuple[dict[str, Any], int]:
    """Unpack one binary PLY element row, supporting both scalar and list properties."""
    row: dict[str, Any] = {}
    for prop in props:
        if prop[0] == "scalar":
            _, ptype, pname = prop
            if ptype not in PLY_TYPE_SPECS:
                raise ValueError(f"Unsupported PLY property type: {ptype}")
            fmt_char, size = PLY_TYPE_SPECS[ptype]
            if pos + size > len(raw):
                raise ValueError("Unexpected EOF reading binary PLY scalar property")
            (row[pname],) = struct.unpack_from(endian + fmt_char, raw, pos)
            pos += size
        else:
            _, count_type, item_type, pname = prop
            if count_type not in PLY_TYPE_SPECS or item_type not in PLY_TYPE_SPECS:
                raise ValueError(f"Unsupported PLY list property types: {count_type}, {item_type}")
            c_char, c_size = PLY_TYPE_SPECS[count_type]
            i_char, i_size = PLY_TYPE_SPECS[item_type]
            if pos + c_size > len(raw):
                raise ValueError("Unexpected EOF reading binary PLY list count")
            (list_len,) = struct.unpack_from(endian + c_char, raw, pos)
            pos += c_size
            total_bytes = list_len * i_size
            if pos + total_bytes > len(raw):
                raise ValueError("Unexpected EOF reading binary PLY list items")
            row[pname] = struct.unpack_from(endian + f"{list_len}{i_char}", raw, pos)
            pos += total_bytes
    return row, pos


def load_ply_strands(path: Path, points_per_strand: int | None = None) -> list[Strand]:
    """Load hair strands from an ASCII or binary PLY file."""
    raw = path.read_bytes()
    fmt, elements, offset = parse_ply_header(raw)
    vertices: list[Vec3] = []
    edges: list[tuple[int, int]] = []

    if fmt == "ascii":
        text_lines = [
            ln.strip()
            for ln in raw[offset:].decode("ascii", errors="strict").splitlines()
            if ln.strip()
        ]
        cursor = 0
        for elem_name, count, props in elements:
            if elem_name not in ("vertex", "edge"):
                cursor += count
                continue
            prop_names = [prop[-1] for prop in props]
            for _ in range(count):
                if cursor >= len(text_lines):
                    raise ValueError(f"Unexpected EOF reading PLY element '{elem_name}'")
                tokens = text_lines[cursor].split()
                cursor += 1
                if elem_name == "vertex":
                    xi, yi, zi = prop_names.index("x"), prop_names.index("y"), prop_names.index("z")
                    pt = assert_finite_point(
                        (float(tokens[xi]), float(tokens[yi]), float(tokens[zi])), str(path)
                    )
                    vertices.append(pt)
                elif elem_name == "edge":
                    v1i = prop_names.index("vertex1")
                    v2i = prop_names.index("vertex2")
                    edges.append((int(tokens[v1i]), int(tokens[v2i])))
    elif fmt in ("binary_little_endian", "binary_big_endian"):
        endian = "<" if fmt == "binary_little_endian" else ">"
        pos = offset
        for elem_name, count, props in elements:
            for _ in range(count):
                row, pos = read_binary_ply_row(raw, pos, endian, props)
                if elem_name == "vertex":
                    pt = assert_finite_point(
                        (float(row["x"]), float(row["y"]), float(row["z"])), str(path)
                    )
                    vertices.append(pt)
                elif elem_name == "edge":
                    edges.append((int(row["vertex1"]), int(row["vertex2"])))
    else:
        raise ValueError(f"Unsupported PLY format: {fmt}")

    if edges:
        return edges_to_strands(vertices, edges)
    if points_per_strand is not None:
        if points_per_strand < 2 or len(vertices) % points_per_strand != 0:
            raise ValueError(
                f"Vertex count {len(vertices)} is not evenly divisible by --points-per-strand={points_per_strand}"
            )
        return [
            vertices[i : i + points_per_strand]
            for i in range(0, len(vertices), points_per_strand)
        ]
    raise ValueError("PLY contains no 'edge' element; pass --points-per-strand N for fixed-length vertex arrays")


def load_obj_strands(path: Path) -> list[Strand]:
    """Load polyline strands ('v' + 'l') from a Wavefront OBJ file."""
    vertices: list[Vec3] = []
    strands: list[Strand] = []
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if parts[0] == "v" and len(parts) >= 4:
            pt = assert_finite_point(
                (float(parts[1]), float(parts[2]), float(parts[3])), str(path)
            )
            vertices.append(pt)
        elif parts[0] == "l" and len(parts) >= 3:
            pts: Strand = []
            for tok in parts[1:]:
                idx_str = tok.split("/")[0]
                idx = int(idx_str)
                resolved = idx - 1 if idx > 0 else len(vertices) + idx
                if resolved < 0 or resolved >= len(vertices):
                    raise ValueError(f"OBJ line index {idx} out of range in {path}")
                pts.append(vertices[resolved])
            if len(pts) >= 2:
                strands.append(pts)
    return strands


def load_json_strands(path: Path) -> list[Strand]:
    """Load strands from JSON (either [[x,y,z], ...] per strand or {'strands': ...})."""
    data = json.loads(path.read_text(encoding="utf-8"))
    raw_strands = data["strands"] if isinstance(data, dict) else data
    strands: list[Strand] = []
    for s in raw_strands:
        pts = [assert_finite_point((float(p[0]), float(p[1]), float(p[2])), str(path)) for p in s]
        if len(pts) >= 2:
            strands.append(pts)
    return strands


def load_strands(path: Path, points_per_strand: int | None = None) -> list[Strand]:
    """Load hair strands from .ply, .obj, or .json and clean zero-length duplicates."""
    suffix = path.suffix.lower()
    if suffix == ".ply":
        raw_strands = load_ply_strands(path, points_per_strand=points_per_strand)
    elif suffix == ".obj":
        raw_strands = load_obj_strands(path)
    elif suffix == ".json":
        raw_strands = load_json_strands(path)
    else:
        raise ValueError(f"Unsupported input format '{suffix}' (expected .ply, .obj, or .json)")

    cleaned: list[Strand] = []
    for strand in raw_strands:
        deduped = [strand[0]]
        for pt in strand[1:]:
            if vec_len(vec_sub(pt, deduped[-1])) > 1e-9:
                deduped.append(pt)
        if len(deduped) >= 2:
            cleaned.append(deduped)

    if not cleaned:
        raise ValueError(f"No valid strands (>= 2 distinct points) found in {path}")
    return cleaned


def compute_bounds(strands: Iterable[Strand]) -> tuple[Vec3, Vec3]:
    xs: list[float] = []
    ys: list[float] = []
    zs: list[float] = []
    for strand in strands:
        for x, y, z in strand:
            xs.append(x)
            ys.append(y)
            zs.append(z)
    return (min(xs), min(ys), min(zs)), (max(xs), max(ys), max(zs))


def normalize_to_head_scale(strands: list[Strand], target_width: float = 0.18) -> list[Strand]:
    """Center hair bounding box and uniformly scale lateral width to target_width meters."""
    if target_width <= 0:
        raise ValueError("--target-width must be positive")
    bmin, bmax = compute_bounds(strands)
    span_x = bmax[0] - bmin[0]
    span_y = bmax[1] - bmin[1]
    span_z = bmax[2] - bmin[2]
    ref_span = span_x if span_x > 1e-6 else max(span_x, span_y, span_z)
    if ref_span <= 1e-9:
        raise ValueError("Cannot normalize degenerate zero-extent strand bounding box")

    scale = target_width / ref_span
    center = (
        0.5 * (bmin[0] + bmax[0]),
        0.5 * (bmin[1] + bmax[1]),
        0.5 * (bmin[2] + bmax[2]),
    )
    return [[vec_scale(vec_sub(pt, center), scale) for pt in strand] for strand in strands]


def build_bishop_frames(strand: Strand) -> list[tuple[Vec3, Vec3, Vec3]]:
    """Compute twist-free (tangent, normal, binormal) frames along a polyline."""
    n = len(strand)
    tangents: list[Vec3] = []
    for i in range(n):
        if i == 0:
            t = vec_sub(strand[1], strand[0])
        elif i == n - 1:
            t = vec_sub(strand[-1], strand[-2])
        else:
            t = vec_sub(strand[i + 1], strand[i - 1])
        t_norm = vec_norm(t)
        if vec_len(t_norm) <= 1e-9:
            t_norm = tangents[-1] if tangents else (0.0, -1.0, 0.0)
        tangents.append(t_norm)

    t0 = tangents[0]
    ref = (1.0, 0.0, 0.0) if abs(t0[0]) < 0.85 else (0.0, 0.0, 1.0)
    n0 = vec_norm(vec_cross(t0, ref))
    b0 = vec_norm(vec_cross(t0, n0))
    frames: list[tuple[Vec3, Vec3, Vec3]] = [(t0, n0, b0)]

    for i in range(1, n):
        prev_t, prev_n, _ = frames[-1]
        curr_t = tangents[i]
        axis = vec_cross(prev_t, curr_t)
        axis_len = vec_len(axis)
        if axis_len > 1e-8:
            # Project previous normal onto plane perpendicular to curr_t.
            proj = vec_sub(prev_n, vec_scale(curr_t, vec_dot(prev_n, curr_t)))
            curr_n = vec_norm(proj) if vec_len(proj) > 1e-8 else prev_n
        else:
            curr_n = prev_n
        curr_b = vec_norm(vec_cross(curr_t, curr_n))
        frames.append((curr_t, curr_n, curr_b))
    return frames


def write_lines_obj(strands: list[Strand], out_path: Path) -> tuple[int, int]:
    """Write strands as Wavefront OBJ vertices + polylines ('l')."""
    lines = ["# Hair strand polylines exported by convert_strands.py"]
    v_offset = 1
    prim_count = 0
    for strand in strands:
        n = len(strand)
        for idx, (x, y, z) in enumerate(strand):
            v_coord = idx / max(1, n - 1)
            lines.append(f"v {x:.6f} {y:.6f} {z:.6f}")
            lines.append(f"vt 0.500000 {v_coord:.6f}")
        indices = " ".join(f"{v_offset + i}/{v_offset + i}" for i in range(n))
        lines.append(f"l {indices}")
        v_offset += n
        prim_count += 1
    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return v_offset - 1, prim_count


def write_tubes_obj(
    strands: list[Strand],
    out_path: Path,
    radius: float,
    sides: int,
    taper: float,
) -> tuple[int, int]:
    """Sweep N-sided capped prism tubes along every strand."""
    if sides < 3:
        raise ValueError("--sides must be >= 3 for tube mode")
    if radius <= 0:
        raise ValueError("--radius must be > 0")

    lines = ["# Hair strand tube mesh exported by convert_strands.py"]
    v_idx = 1
    vt_idx = 1
    face_count = 0

    for strand in strands:
        frames = build_bishop_frames(strand)
        n_pts = len(strand)
        ring_starts: list[int] = []
        vt_starts: list[int] = []

        for i, (pt, (_, nrm, brm)) in enumerate(zip(strand, frames)):
            t_param = i / max(1, n_pts - 1)
            r = radius * (1.0 - (1.0 - taper) * t_param)
            ring_starts.append(v_idx)
            vt_starts.append(vt_idx)
            for s in range(sides):
                ang = (2.0 * math.pi * s) / sides
                offset = vec_add(vec_scale(nrm, math.cos(ang) * r), vec_scale(brm, math.sin(ang) * r))
                vx, vy, vz = vec_add(pt, offset)
                lines.append(f"v {vx:.6f} {vy:.6f} {vz:.6f}")
                lines.append(f"vt {s / sides:.6f} {t_param:.6f}")
                v_idx += 1
                vt_idx += 1

        # Side quads split into triangles.
        for i in range(n_pts - 1):
            r0, r1 = ring_starts[i], ring_starts[i + 1]
            t0, t1 = vt_starts[i], vt_starts[i + 1]
            for s in range(sides):
                sn = (s + 1) % sides
                a, b, c, d = r0 + s, r0 + sn, r1 + sn, r1 + s
                ta, tb, tc, td = t0 + s, t0 + sn, t1 + sn, t1 + s
                lines.append(f"f {a}/{ta} {b}/{tb} {c}/{tc}")
                lines.append(f"f {a}/{ta} {c}/{tc} {d}/{td}")
                face_count += 2

        # Root and tip end caps.
        root_ring = ring_starts[0]
        tip_ring = ring_starts[-1]
        for s in range(1, sides - 1):
            lines.append(f"f {root_ring} {root_ring + s + 1} {root_ring + s}")
            lines.append(f"f {tip_ring} {tip_ring + s} {tip_ring + s + 1}")
            face_count += 2

    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return v_idx - 1, face_count


def write_cards_obj(
    strands: list[Strand],
    out_path: Path,
    half_width: float,
    taper: float,
) -> tuple[int, int]:
    """Generate outward-facing ribbon hair cards with root-to-tip UV coordinates."""
    if half_width <= 0:
        raise ValueError("--radius must be > 0")

    bmin, bmax = compute_bounds(strands)
    head_center = (
        0.5 * (bmin[0] + bmax[0]),
        0.5 * (bmin[1] + bmax[1]),
        0.5 * (bmin[2] + bmax[2]),
    )
    lines = ["# Hair card ribbon mesh exported by convert_strands.py"]
    v_idx = 1
    vt_idx = 1
    face_count = 0

    for strand in strands:
        frames = build_bishop_frames(strand)
        n_pts = len(strand)
        row_starts: list[int] = []
        vt_starts: list[int] = []

        for i, (pt, (tangent, fallback_n, _)) in enumerate(zip(strand, frames)):
            t_param = i / max(1, n_pts - 1)
            w = half_width * (1.0 - (1.0 - taper) * t_param)
            outward = vec_sub(pt, head_center)
            side = vec_norm(vec_cross(tangent, outward))
            if vec_len(side) <= 1e-8:
                side = fallback_n
            left = vec_sub(pt, vec_scale(side, w))
            right = vec_add(pt, vec_scale(side, w))
            row_starts.append(v_idx)
            vt_starts.append(vt_idx)
            lines.append(f"v {left[0]:.6f} {left[1]:.6f} {left[2]:.6f}")
            lines.append(f"vt 0.000000 {t_param:.6f}")
            lines.append(f"v {right[0]:.6f} {right[1]:.6f} {right[2]:.6f}")
            lines.append(f"vt 1.000000 {t_param:.6f}")
            v_idx += 2
            vt_idx += 2

        for i in range(n_pts - 1):
            l0, r0 = row_starts[i], row_starts[i] + 1
            l1, r1 = row_starts[i + 1], row_starts[i + 1] + 1
            tl0, tr0 = vt_starts[i], vt_starts[i] + 1
            tl1, tr1 = vt_starts[i + 1], vt_starts[i + 1] + 1
            lines.append(f"f {l0}/{tl0} {r0}/{tr0} {r1}/{tr1}")
            lines.append(f"f {l0}/{tl0} {r1}/{tr1} {l1}/{tl1}")
            face_count += 2

    out_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return v_idx - 1, face_count


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path, help="Input .ply, .obj, or .json strand file")
    parser.add_argument("--output", required=True, type=Path, help="Output .obj file path")
    parser.add_argument(
        "--mode",
        choices=("lines", "tubes", "cards"),
        default="tubes",
        help="Geometry export mode (default: tubes)",
    )
    parser.add_argument("--radius", type=float, default=0.0012, help="Tube radius or card half-width in meters")
    parser.add_argument("--sides", type=int, default=6, help="Polygon sides per strand in tube mode")
    parser.add_argument("--taper", type=float, default=0.35, help="Tip scale relative to root (0..1)")
    parser.add_argument(
        "--points-per-strand",
        type=int,
        default=None,
        help="Fixed vertex stride when reading an edge-less vertex PLY",
    )
    parser.add_argument(
        "--normalize-head",
        action="store_true",
        help="Center hair bounds and scale width to --target-width meters",
    )
    parser.add_argument("--target-width", type=float, default=0.18, help="Target metric head width when normalizing")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not 0.0 < args.taper <= 1.0:
        raise ValueError("--taper must be in (0, 1]")

    strands = load_strands(args.input, points_per_strand=args.points_per_strand)
    if args.normalize_head:
        strands = normalize_to_head_scale(strands, target_width=args.target_width)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.mode == "lines":
        verts, prims = write_lines_obj(strands, args.output)
    elif args.mode == "tubes":
        verts, prims = write_tubes_obj(strands, args.output, args.radius, args.sides, args.taper)
    else:
        verts, prims = write_cards_obj(strands, args.output, args.radius, args.taper)

    bmin, bmax = compute_bounds(strands)
    summary = {
        "input": str(args.input),
        "output": str(args.output),
        "mode": args.mode,
        "strand_count": len(strands),
        "output_vertices": verts,
        "output_primitives": prims,
        "bbox_min": [round(v, 6) for v in bmin],
        "bbox_max": [round(v, 6) for v in bmax],
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
