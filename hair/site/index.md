# hairstyle-reference

> Turn a hairstyle photo or illustration into a four-view stylist sheet and cut notes, then preview that cut on someone else.

The human page is [index.html](index.html). This file is the markdown version. The demo does not generate images. It shows sheets already saved in `../outputs/`.

## What the skill makes

- **Reference sheet.** A 2×2 contact sheet labeled front, the subject’s right, the subject’s left, and the back. Photographs keep the source light, focus, and grain. Illustrations keep the source line, brush, and palette.
- **Cut notes.** Zone-by-zone lengths and technique, and a record of what the source shows versus what was inferred.
- **Wearer preview.** A separate photorealistic sheet of that cut on another person. It keeps their face, growth, density, curl, and color, and records what changed.

The reference sheet stays the record of the haircut. A wearer preview needs a front view and at least one true profile.

## How a sheet is made

1. Inspect the source and mark anything the frame hides.
2. Match the source medium. Do not add a modern fade, lineup, or lifted quiff unless that shape is visible.
3. Generate a one-pass candidate and a two-pass candidate that locks geometry before the style edit.
4. Keep the candidate that preserves the cut and the treatment. Write cut notes from the inspection.
5. For a wearer, condition the preview on the reference sheet, the source, and their stills. Save adaptation notes.

Procedure: [SKILL.md](../.agents/skills/hairstyle-reference/SKILL.md). Checked-in matrix: [hairstyle_examples.md](../outputs/hairstyle_examples.md).

Optional 3D strand and mesh helpers are documented in [pipelines.md](../.agents/skills/hairstyle-reference/references/pipelines.md). The sheets below come from the image workflow.

## Demo

Open [index.html](index.html). The hash selects a pair:

`index.html#sample=<sample>&wearer=<wearer>`

Samples: `boatman`, `hemwadee`, `thai_man`, `roman_severan`, `hamar`.

Wearers: `bob`, `red`, `salon`.

| Sample            | Reconstruction                                                                                                                                           | Unstyled bob                                                                                                     | Red pixie                                                                                                        | Short salon cut                                                                                             |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Siamese boatman   | [Sheet](../outputs/boatman_4view.png) · [Notes](../outputs/boatman_cut_notes.md)                                                                         | [Preview](../outputs/boatman_bob_4view.png) · [Notes](../outputs/boatman_bob_adaptation.md)                      | [Preview](../outputs/boatman_red_4view.png) · [Notes](../outputs/boatman_red_adaptation.md)                      | [Preview](../outputs/boatman_salon_4view.png) · [Notes](../outputs/boatman_salon_adaptation.md)             |
| Princess Hemwadee | [Sheet](../outputs/hemwadee_4view.png) · [Notes](../outputs/hemwadee_cut_notes.md)                                                                       | [Preview](../outputs/hemwadee_bob_4view.png) · [Notes](../outputs/hemwadee_bob_adaptation.md)                    | [Preview](../outputs/hemwadee_red_4view.png) · [Notes](../outputs/hemwadee_red_adaptation.md)                    | [Preview](../outputs/hemwadee_salon_4view.png) · [Notes](../outputs/hemwadee_salon_adaptation.md)           |
| Thai Man          | [Gouache sheet](../outputs/thai_man_painted_4view.png) · [Notes](../outputs/thai_man_cut_notes.md) · [Photoreal geometry](../outputs/thai_man_4view.png) | [Preview](../outputs/thai_man_bob_4view.png) · [Notes](../outputs/thai_man_bob_adaptation.md)                    | [Preview](../outputs/thai_man_red_4view.png) · [Notes](../outputs/thai_man_red_adaptation.md)                    | [Preview](../outputs/thai_man_salon_4view.png) · [Notes](../outputs/thai_man_salon_adaptation.md)           |
| Roman Severan     | [Sheet](../outputs/roman_severan_4view.png) · [Notes](../outputs/roman_severan_cut_notes.md)                                                             | [Length-dependent](../outputs/roman_severan_bob_4view.png) · [Notes](../outputs/roman_severan_bob_adaptation.md) | [Length-dependent](../outputs/roman_severan_red_4view.png) · [Notes](../outputs/roman_severan_red_adaptation.md) | [Partial](../outputs/roman_severan_salon_4view.png) · [Notes](../outputs/roman_severan_salon_adaptation.md) |
| Hamar             | [Sheet](../outputs/hamar_4view.png) · [Notes](../outputs/hamar_cut_notes.md)                                                                             | [Length-dependent](../outputs/hamar_bob_4view.png) · [Notes](../outputs/hamar_bob_adaptation.md)                 | [Length-dependent](../outputs/hamar_red_4view.png) · [Notes](../outputs/hamar_red_adaptation.md)                 | [Partial](../outputs/hamar_salon_4view.png) · [Notes](../outputs/hamar_salon_adaptation.md)                 |

Length-dependent studies show the intended styling. Check grip and usable length before cutting. The partial Roman and Hamar salon previews use the available short hair and omit the full low braid arrangement or the lower set of twists.

## Picker photos

Cards in `sources/` are square web crops of the credited originals. Full files and licenses are in [the project readme](../README.md#sample-image-credits) and on [index.html](index.html#credits).

- [sources/boatman.jpg](sources/boatman.jpg)
- [sources/hemwadee.jpg](sources/hemwadee.jpg)
- [sources/thai-man.jpg](sources/thai-man.jpg)
- [sources/roman.jpg](sources/roman.jpg)
- [sources/hamar.jpg](sources/hamar.jpg)
- [sources/bob.jpg](sources/bob.jpg)
- [sources/red.jpg](sources/red.jpg)
- [sources/salon.jpg](sources/salon.jpg)
