# hair

Project directory housing the `reconstruct-hairstyle-3d` agent skill for generating photorealistic 4-view hairstylist reference sheets (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) and actionable cut notes from a hairstyle photo. To preview the haircut on someone, supply photos or a turnaround video showing their head from the front and at least one true profile.

## Structure

- [`.agents/skills/reconstruct-hairstyle-3d/SKILL.md`](.agents/skills/reconstruct-hairstyle-3d/SKILL.md) — workflow for era-faithful 4-view hairstylist reference sheets, cut notes, and an optional preview of that haircut on another person.
- Stylist example from `sample.webp`, with the [Codex reference sheet](outputs/sample_4view_codex.png) and [cut notes](outputs/sample_cut_notes.md).
- The Grok comparison smooths the hair texture. The earlier JPG modernizes the portrait and changes the haircut. [Grok sheet](outputs/sample_4view_grok.png) · [Earlier JPG](outputs/sample_4view_reference.jpg)
- [`.agents/skills/reconstruct-hairstyle-3d/scripts/`](.agents/skills/reconstruct-hairstyle-3d/scripts/) — optional 3D strand/mesh conversion and validation utilities.

## Verification

Run the Python standard-library test suite for the helper scripts:

```bash
python3 -m unittest discover -s .agents/skills/reconstruct-hairstyle-3d/scripts -p 'test_*.py' -v
```
