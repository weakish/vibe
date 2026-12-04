# Siamese boatman adaptation for wearer 1

[Four-view preview](boatman_wearer1_4view.png) · [Hairstyle reconstruction](boatman_4view.png) · [Stylist notes](boatman_cut_notes.md)

ImageGen transfers the boatman's high clipped sides, abrupt boundary, and low, uneven wave to the wearer in `wearer.jpg`. Her longer pixie section provides enough hair for the cap. Removing the longer overhangs leaves the sides nearly bare. The shallow bends represent a temporary set on her naturally straight hair. The preview preserves her blonde lengths with darker roots, ear jewelry, and head shape through the black-and-white treatment. A plain light top covers her shoulders.

| Zone | Approximate target on this wearer |
| --- | --- |
| Front and top | 30–45 mm. Shorten the longest pixie strands and retain enough at the front for a shallow bend and a few loose tips. |
| Crown | About 25–40 mm. Keep it low and broad with a clear boundary against the clipped area. |
| Sides, temples, and sideburns | 0–2 mm. Clip to the high break and expose the temple and ear area. |
| Back and nape | 0–2 mm below the reconstructed high boundary. |

The input supports the front, both sides, and back. Crown growth and exact lengths remain approximate because there is no overhead view or scale. The source's rear boundary was also inferred.

<details>
<summary>ImageGen prompts</summary>

```text
Create one labeled 2×2 hairstyle try-on of the same adult woman in image 1 (all six identity photos depict her). Images 2 and 3 are the hairstyle reference and the direct head crop of the original source. Image 4 is the original full-source photo for photographic style only. Preserve the adult woman's face, age, head shape, gold piercing placement, natural straight blonde top with dark roots, and natural hairline. Never depict either reference sitter in the output. Use the original's high-contrast archival neutral black-and-white, soft natural outdoor light, dark timber and tropical leaf backdrop, pronounced skin highlights, fine period grain. Frame at head and upper shoulders with a simple plain shoulder-covering top, ears and nape visible. No studio, sepia, glossy fashion retouch, or modern barber aesthetic.
Give her an actual strong haircut, not a re-style of her longer pixie. Remove ALL side and rear bulk to uniform 0–2 mm fine stubble from the nape and ears up to a high ridge, nearly bare like the original. Use a sharp structural break at that high line with zero fade/gradient, leaving a compact low broad cap of top hair around 30–45 mm. She has enough length and density for this bold change. Her entire temple zone around each ear is exposed. Match the original photo's low contour and broken front: split the center-front very subtly and finger-set two short loose broad shallow S bends in her own naturally straight strands. The hair looks softly bent and damp-set, not permed curly. One or two separated curved tips may dip a little onto the upper forehead like the source. Forehead remains high and open. No long blonde ribbons, stacked pixie layers, blunt horizontal fringe, quiff, fade, bowl weight hanging below the ridge, or accessories in the hair. Her scalp is naturally pale, her top blonde with dark roots even through the black and white. Keep the same cut and jewelry across the four photographs.
Panel order and exact labels FRONT top left straight on, RIGHT SIDE top right nose right, LEFT SIDE bottom left nose left, BACK bottom right straight rear, a compact cap at upper back and same near-bare lower scalp. Small archival serif labels in white in the corners, narrow dividers.
```

</details>
