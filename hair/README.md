# hair

The `hairstyle-reference` skill generates four-view hairstylist reference sheets (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) and actionable cut notes from a hairstyle photo or illustration. The reference sheet matches the source medium. To generate a realistic preview of the haircut on someone, supply photos or a turnaround video showing their head from the front and at least one true profile.

## Structure

- [`.agents/skills/hairstyle-reference/SKILL.md`](.agents/skills/hairstyle-reference/SKILL.md) — workflow for four-view hairstylist reference sheets that match the source medium, cut notes, and an optional realistic preview of that haircut on another person.
- Stylist example from `sample.webp`, with the [Codex reference sheet](outputs/sample_4view_codex.png) and [cut notes](outputs/sample_cut_notes.md).
- The Grok comparison smooths the hair texture. The earlier JPG modernizes the portrait and changes the haircut. [Grok sheet](outputs/sample_4view_grok.png) · [Earlier JPG](outputs/sample_4view_reference.jpg)
- [`.agents/skills/hairstyle-reference/scripts/`](.agents/skills/hairstyle-reference/scripts/) — optional 3D strand/mesh conversion and validation utilities.

## Verification

Run the Python standard-library test suite for the helper scripts:

```bash
python3 -m unittest discover -s .agents/skills/hairstyle-reference/scripts -p 'test_*.py' -v
```
