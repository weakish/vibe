# Hairstyle adaptation for the HEIC wearer

[Four-view preview](wearer_heic_4view.png) · [Hairstyle reference](sample_4view_codex.png) · [Original cut notes](sample_cut_notes.md)

The built-in ImageGen tool adapted the short scissor crop from `sample.webp`. The preview uses the reference portrait’s soft sepia light, fine grain, plain backdrop, and period clothing.

## How the cut was adapted

The front keeps the wearer’s high hairline and deep temple recession. The sparse center-front strands are shortened to follow their natural forward fall, with visible scalp across the top and crown. The sides and back carry more weight because the hair is denser there. A soft scissor blend, short sideburns, and a natural taper at the nape give the cut the outline of the reference. The wearer’s straight dark hair, scattered gray, and rectangular glasses are visible through the sepia grade.

| Zone | Approximate target | How to cut it |
| --- | --- | --- |
| Front and center top | 12–16 mm | Scissor-trim the existing strands and let them lie close in their natural direction. |
| Mid-scalp to crown | 10–14 mm where hair grows | Follow the visible growth direction and use light scissor work through the sparse areas. |
| Sides and temples | 6–10 mm | Use scissor-over-comb for a gentle transition around the temples and ears. |
| Sideburns | 5–8 mm | Trim to a soft, natural edge. |
| Back and nape | 6–10 mm | Blend to a soft taper and follow the natural neckline. |

These lengths are starting points for the stylist. The visible hair appears long enough for the adaptation. The reference’s fuller top depends on density, so the preview keeps the wearer’s scalp visible.

## Photo coverage

- `IMG_4233.HEIC` shows the front in a mirror. The preview keeps the phone over the lower face.
- `IMG_4234.HEIC` shows the top and crown, including the sparse coverage.
- `IMG_4235.HEIC` shows the side hairline, temple, and part of the ear. The complete right-facing profile extends beyond the photo crop. The opposite profile is inferred. Side labels follow the direction convention of the reference sheet.
- `IMG_4237.HEIC` shows part of the rear and nape. The centered back silhouette and far side of the neckline are inferred.
- The historical portrait shows a three-quarter view. Its full profiles and back draw on the existing reconstruction.

<details>
<summary>Image generation prompt</summary>

```text
Create exactly four new photorealistic portraits of the same glasses-wearing man in image 1, as a 2×2 haircut try-on sheet. Every panel must show that man alone. Image 1 is a contact sheet of the actual wearer: his front mirror photo, right-side close-up, overhead hair-density evidence, and rear/nape close-up. Images 2 and 3 are the historical haircut and photographic references only. The mustached man in images 2 and 3 must never appear anywhere in the output, even as an inset or before photo.
Output panels in this exact order: upper left FRONT, looking directly into the lens with the lower face still obscured by the phone as in the front photo; upper right RIGHT SIDE, true profile with nose pointing toward the right and right ear visible; lower left LEFT SIDE, opposite profile with nose pointing toward the left and left ear visible; lower right BACK, direct rear with both ears visible and nape fully in frame. Place each exact label beneath its panel. No title, examples or extra images.
Try the reference’s low flat scissor crop on the wearer’s actual follicle distribution. Preserve his high forehead, deep empty temple recessions, short sparse central tuft following its existing forward fall, visibly thin top and crown, straight dark hair with scattered gray, ears, head and glasses. Show obvious scalp through the top and crown while leaving the denser sides and rear textured. Trim the central tuft close to about 12–16 mm, thin crown roughly 10–14 mm where hair grows, sides and back about 6–10 mm, soft sideburns 5–8 mm. Keep all growing edges natural and the nape softly tapered. Avoid added coverage, lifted volume, comb-over, fade and sharp lineup. Approximate profile areas hidden by the crop using the visible contours. Match the sample’s gentle warm sepia, fine paper grain, plain backdrop, soft light, period dark jacket and pale collar. Tight head-and-shoulders photos with all hair inside frame.
```

</details>
