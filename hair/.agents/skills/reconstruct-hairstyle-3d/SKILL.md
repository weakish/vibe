---
name: reconstruct-hairstyle-3d
description: >-
  Reconstruct a 3D hairstyle model (.obj, .glb, .ply, or .abc/.blend) from a
  single photo of a hairstyle. Use when the user provides a portrait or
  hairstyle photo and asks to extract, convert, model, or reconstruct 3D hair
  strands, a solid hair mesh, or game-ready hair cards.
---

# Reconstruct 3D Hairstyle from Photo

Reconstruct an exportable 3D hairstyle model from a single portrait or hairstyle reference photo, convert it to the requested geometry representation, and validate the output.

## Inputs and defaults

Confirm or infer from the user request before running heavy compute:

| Input | Default if omitted | Notes |
| --- | --- | --- |
| Source photo | Required — ask if missing | Front/three-quarter portrait showing full hair silhouette. |
| Representation | `strands` (if CUDA GPU + hair backend available) or `mesh` | `strands` (groom polylines/curves), `mesh` (solid/3D-printable shell), or `cards` (ribbon strips with root-to-tip UVs). |
| Output format | `.glb` and `.obj` | Also `.ply` (raw strands) or `.abc`/`.blend` (Blender curves/Alembic). |
| Target head scale | Metric adult head (~`0.18 m` width, Y-up for `.glb`/`.obj`) | Override if fitting onto a user-supplied head/avatar mesh. |

Do not invent a missing photo path or silently swap a different hairstyle photo.

## Step 1 — Inspect photo and local capabilities

1. **Inspect the input image** (view it directly or check dimensions/aspect ratio):
   - Verify the full crown, sides, and hair tips are visible. If cropped tightly or cluttered with multiple people, crop around the target head with ~20–30% margin above the crown and note which side/back regions are occluded and will be hallucinated by the prior.
   - Note the hairstyle geometry class:
     - **Straight / wavy / layered**: orientation-map methods (`HairStep`, `Im2Haircut`) and diffusion (`DiffLocks`) both work well.
     - **Curly / coily / afro / braids / updos**: prefer **DiffLocks** (`Meshcapade/difflocks`) or segmented Image-to-3D (`TRELLIS` / `Hunyuan3D-2`); traditional 2D orientation-map methods lose curl depth and coil topology.
2. **Probe available compute and tools**:

```bash
nvidia-smi --query-gpu=name,memory.total --format=csv,noheader 2>/dev/null || echo "NO_CUDA"
which python3 uv blender conda 2>/dev/null || true
```

## Step 2 — Choose reconstruction backend

Pick the highest-fidelity path supported by the environment and the requested representation (see [pipelines.md](./references/pipelines.md) for installation, checkpoints, and exact flags):

| Condition | Recommended path | Native output |
| --- | --- | --- |
| CUDA GPU (>=16 GB VRAM) + `strands` or curly/afro hair | **DiffLocks** (`Meshcapade/difflocks`) | `.blend` / `.abc` (with `--export_alembic`) |
| CUDA GPU (>=16 GB VRAM) + `strands` + avatar alignment | **Im2Haircut** (`Vanessik/Im2Haircut`) or **HairStep** (`GAP-LAB-CUHK-SZ/HairStep`) | Strand `.ply` + orientation/depth maps |
| CUDA GPU (>=8 GB VRAM) or remote API + solid `mesh` | **Segmented Image-to-3D**: isolate hair mask first, then run **TRELLIS**, **Hunyuan3D-2**, or **TripoSR** | Textured `.glb` / `.obj` |
| CPU-only / web-ready `.glb` stylist reference | **Photo-guided CPU pipeline** ([reconstruct_cpu.py](./scripts/reconstruct_cpu.py) via `uv`) | Web-ready `.glb` (PBR + vertex colors) + 4-view preview PNG |
| CPU-only / no ML checkpoints + `cards` or stylized `mesh` | **Headless Blender** / geometric proxy workflow | `.obj` / `.glb` |

If the machine has no GPU and no remote inference endpoint, tell the user upfront rather than downloading multi-gigabyte PyTorch weights that will fail or take hours on CPU, and ask whether they want a remote GPU run or a Blender/stylized proxy build.

## Step 3 — Preprocess and segment the hairstyle

Before feeding a photo to any reconstruction backend:

1. **Standardize orientation & resolution**: apply EXIF rotation, convert to RGB PNG, and keep a square or portrait crop centered on the head/hair bounding box.
2. **Segment the hair mask** (especially critical for Image-to-3D solid mesh generators and for checking silhouette coverage):
   - Use a face-parsing model (e.g., `BiSeNet` / `SegFormer` trained on CelebAMask-HQ, selecting the `hair` class) or **SAM 2** prompted on hair regions.
   - For **Image-to-3D** (`TripoSR` / `TRELLIS` / `Hunyuan3D-2`), either:
     - composite the segmented hair + a smooth neutral head silhouette onto a uniform white/gray background (gives the 3D generator head-scale depth context), then trim the proxy head vertices afterward; or
     - segment hair-only if the hairstyle is thick/voluminous and doesn't collapse without inner skull support.
   - Visually inspect the overlay of the hair mask on the source photo before running 3D reconstruction. Fix missed bangs, stray curls, or background leaks at the mask stage.

## Step 4 — Reconstruct and convert geometry

Run the chosen backend from [pipelines.md](./references/pipelines.md), then convert raw strand outputs into usable meshes or cards with [convert_strands.py](./scripts/convert_strands.py):

- **Polyline `.obj` (lightweight curves / Blender import)**:
  ```bash
  python3 .agents/skills/reconstruct-hairstyle-3d/scripts/convert_strands.py \
    --input hair_strands.ply \
    --output hair_lines.obj \
    --mode lines \
    --normalize-head
  ```
- **Swept tube mesh `.obj` (solid strands for 3D viewers / slicing / booleans)**:
  ```bash
  python3 .agents/skills/reconstruct-hairstyle-3d/scripts/convert_strands.py \
    --input hair_strands.ply \
    --output hair_tubes.obj \
    --mode tubes \
    --radius 0.0012 \
    --sides 6 \
    --normalize-head
  ```
- **Outward-facing hair-card ribbons `.obj` (real-time engines, root-to-tip UVs)**:
  ```bash
  python3 .agents/skills/reconstruct-hairstyle-3d/scripts/convert_strands.py \
    --input hair_strands.ply \
    --output hair_cards.obj \
    --mode cards \
    --radius 0.004 \
    --normalize-head
  ```

### CPU-only web-ready `.glb` reconstruction (no GPU or Blender required)

When running CPU-only and targeting web viewers (`<model-viewer>`, Three.js, Babylon.js), run [reconstruct_cpu.py](./scripts/reconstruct_cpu.py) via `uv`:

```bash
uv run .agents/skills/reconstruct-hairstyle-3d/scripts/reconstruct_cpu.py \
  --input sample.webp \
  --output-glb outputs/sample_hairstyle.glb \
  --output-hair-only-glb outputs/sample_hair_only.glb \
  --output-preview outputs/sample_preview.png
```

This extracts hair tone and 2D flow cues from the photo, builds a metric adult mannequin head + close-cropped hair cap + dense tapered 3D strands, exports self-contained binary glTF 2.0 (`.glb`, Y-up meters, PBR materials, vertex normals and colors), and renders a 4-view contact sheet for visual verification.

### Optional Blender post-processing (`.glb`, tapered curves, or 3D-print solid)

When `blender` is installed, use [blender_postprocess.py](./scripts/blender_postprocess.py) to convert line `.obj` strands into tapered NURBS/Bezier curves, optionally voxel-remesh into a watertight solid shell, and export `.glb` + `.obj`:

```bash
blender --background --python .agents/skills/reconstruct-hairstyle-3d/scripts/blender_postprocess.py -- \
  --input hair_lines.obj \
  --output-glb hair_model.glb \
  --output-obj hair_model.obj \
  --bevel-depth 0.0012 \
  --remesh-voxel 0.002   # omit for curve/strand mesh; include for watertight 3D print
```

If fitting onto a user-supplied head mesh, align the reconstructed hair's scalp root centroid and ear-to-ear bounding width (`~0.15–0.18 m`) to the target head before exporting.

## Step 5 — Validate output before delivery

Run [validate_model.py](./scripts/validate_model.py) on every generated asset:

```bash
python3 .agents/skills/reconstruct-hairstyle-3d/scripts/validate_model.py hair_model.glb --expect-head-scale
```

Verify:
- Exit code is `0` (non-empty vertices/primitives, zero `NaN`/`Inf` coordinates, plausible bounding box).
- If `blender` or a headless renderer is available, render front, left/right 3/4, and back orthographic/turntable views and visually compare the front render silhouette and parting/bangs flow against the source photo.
- Report the exact output file paths, representation (`strands`, `mesh`, or `cards`), vertex/strand/face counts, bounding box dimensions, and any regions inferred behind the head (back/crown occlusion).
