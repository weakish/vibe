# hair

Project directory housing the `reconstruct-hairstyle-3d` agent skill and zero-dependency geometry conversion/validation utilities for reconstructing 3D hairstyle models from single photos.

## Structure

- [`.agents/skills/reconstruct-hairstyle-3d/SKILL.md`](.agents/skills/reconstruct-hairstyle-3d/SKILL.md) — end-to-end procedure for reconstructing a 3D hairstyle model (`.glb`, `.obj`, `.ply`, or `.abc`/`.blend`) from a photo.
- [`.agents/skills/reconstruct-hairstyle-3d/references/pipelines.md`](.agents/skills/reconstruct-hairstyle-3d/references/pipelines.md) — backend setup and troubleshooting notes (DiffLocks, Im2Haircut, HairStep, and segmented Image-to-3D).
- [`.agents/skills/reconstruct-hairstyle-3d/scripts/convert_strands.py`](.agents/skills/reconstruct-hairstyle-3d/scripts/convert_strands.py) — converts 3D hair strands (`.ply` vertex+edge, `.obj` polylines, or `.json`) into polyline `.obj`, swept tube meshes, or outward-facing hair-card ribbon meshes.
- [`.agents/skills/reconstruct-hairstyle-3d/scripts/validate_model.py`](.agents/skills/reconstruct-hairstyle-3d/scripts/validate_model.py) — validates `.obj`, `.ply`, and `.glb` outputs for non-empty geometry, finite coordinates, and metric head-scale sanity.
- [`.agents/skills/reconstruct-hairstyle-3d/scripts/reconstruct_cpu.py`](.agents/skills/reconstruct-hairstyle-3d/scripts/reconstruct_cpu.py) — CPU-only photo-guided 3D hairstyle reconstructor (`uv run`) exporting web-ready `.glb` (PBR + vertex colors) and a 4-view preview PNG.
- [`.agents/skills/reconstruct-hairstyle-3d/scripts/blender_postprocess.py`](.agents/skills/reconstruct-hairstyle-3d/scripts/blender_postprocess.py) — headless Blender (`bpy`) post-processor for converting edges to tapered curves, remeshing for 3D print, and exporting `.glb`/`.obj`.

## Verification

Run the Python standard-library test suite for the helper scripts:

```bash
python3 -m unittest discover -s .agents/skills/reconstruct-hairstyle-3d/scripts -p 'test_*.py' -v
```
