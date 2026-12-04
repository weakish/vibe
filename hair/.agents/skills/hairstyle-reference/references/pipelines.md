# 3D Hairstyle Reconstruction Backends

Detailed reference for single-photo 3D hairstyle reconstruction backends. Read the upstream repository `README.md` before running commands in case flags or checkpoint links changed.

## 1. DiffLocks (CVPR 2025) — Complex, curly, coily, and straight strands

- **Repository**: `https://github.com/Meshcapade/difflocks`
- **Best for**: Curly, afro, wavy, and high-volume hairstyles where orientation maps break down; generates FLAME-aligned scalp-UV strand grooms.
- **Dependencies**: CUDA GPU (16+ GB VRAM recommended), PyTorch, Blender 4.1.x (configured via `--blender_path`).
- **Typical workflow**:
  1. Clone repository and follow upstream environment/checkpoint setup.
  2. Prepare cropped portrait image(s) (aligned/centered face & hair).
  3. Run inference pointing at Blender 4.1.1 and pass `--export_alembic` when `.abc` strand curves are needed alongside `.blend`.
  4. In Blender, export `.abc` curves or convert strands to mesh/cards before running `validate_model.py`.

## 2. Im2Haircut (ICCV 2025) — Strand prior + 3D Gaussian refinement

- **Repository**: `https://github.com/Vanessik/Im2Haircut`
- **Best for**: Photorealistic avatar hair strands refined to match image appearance via 3D Gaussians.
- **Pipeline stages**:
  1. Preprocess photo (`preprocess_any_data.sh` upstream): produces hair mask, orientation/direction maps, monocular depth map, and camera/face alignment (e.g. Deep3DFaceRecon).
  2. Run static reconstruction (`static.sh` upstream): optimizes PCA/transformer hair prior and Gaussian splat refinement.
  3. Export strand polylines (`.ply` / `.pt`), then convert with `scripts/convert_strands.py`.

## 3. HairStep (CVPR 2023) — Strand map + depth map baseline

- **Repository**: `https://github.com/GAP-LAB-CUHK-SZ/HairStep`
- **Best for**: Straight/wavy hairstyles and fast single-view strand extraction via intermediate strand + depth maps.
- **Pipeline stages**:
  1. Clone with `--recursive` and install upstream conda/pip environment plus SAM & HairStep checkpoints under `checkpoints/`.
  2. Place aligned portrait images in `results/real_imgs/img/`.
  3. Run upstream inference to generate strand maps, depth maps, and output strand `.ply` (vertex + edge format).
  4. Convert `.ply` to `.obj` lines, tubes, or cards with `scripts/convert_strands.py`.

## 4. Segmented Image-to-3D — Solid / stylized / 3D-printable mesh

Use when the user wants a solid, textured, or 3D-printable hair shell rather than tens of thousands of individual fibers.

- **Segmentation**:
  - `BiSeNet` / `SegFormer` (CelebAMask-HQ parsing, `hair` class) or `SAM 2` with positive points on hair and negative points on face/neck/background.
- **Image-to-3D generators**:
  - **TRELLIS** (`microsoft/TRELLIS`) or **Hunyuan3D-2** (`Tencent/Hunyuan3D-2`): high geometric detail and PBR texture baking to `.glb`.
  - **TripoSR** (`VAST-AI-Research/TripoSR`): fast (~1s/image on GPU) textured `.obj`/`.glb`, lower geometric detail on thin bangs/flyaways.
- **Tips for hair-only reconstruction**:
  - Single-view Image-to-3D models often hallucinate a flat or hollow back when given a thin floating hair cutout with no head context. Including a neutral featureless head mannequin under the hair during Image-to-3D, then subtracting the head sphere/proxy inside Blender (Boolean difference or vertex mask), yields a much better back-of-head volume and hollow scalp cavity for avatar fitting.
  - For 3D printing, run voxel remeshing (`--remesh-voxel 0.002`) in `scripts/blender_postprocess.py` to close non-manifold edges and thin wisps below printable wall thickness.

## 5. Coordinate Conventions & Head Alignment

- **Standard `.glb` (glTF 2.0)**: right-handed, **Y-up**, metric **meters** (`1 unit = 1 m`). Adult head bounding box width is roughly `0.15–0.18 m`, height `0.21–0.25 m`.
- **Blender native**: right-handed, **Z-up**. Blender's glTF exporter automatically converts Z-up to glTF Y-up unless disabled.
- **OBJ**: convention varies (`Y-up` common for web/Maya, `Z-up` common for Blender/CAD). Always document which axis is up when delivering `.obj`.
