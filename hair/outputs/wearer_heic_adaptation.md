# Hairstyle adaptation for the HEIC wearer

[Four-view preview](wearer_heic_4view.png) · [Hairstyle reference](sample_4view_codex.png) · [Original cut notes](sample_cut_notes.md)

The built-in ImageGen tool adapted the short scissor crop from `sample.webp`. The preview follows the photographic treatment of `sample_4view_codex.png` with rectangular prints, narrow ivory borders, muted brown tones, soft studio lighting, and high-collared period clothing.

## How the cut was adapted

The front keeps the wearer’s high hairline and deep temple recession. The sparse center-front strands are shortened to follow their natural forward fall, with visible scalp across the top and crown. The sides are cut close to the head, with slight scalp show-through at the temples and above the ears. The shorter sides reduce bulk next to the sparse center. A soft upper blend, short sideburns, and a natural nape keep the crop close to the shape of the reference. The wearer’s straight dark hair and scattered gray are visible through the sepia grade. The preview uses period-style wire-rim glasses.

| Zone | Approximate target | How to cut it |
| --- | --- | --- |
| Front and center top | 12–16 mm | Scissor-trim the existing strands and let them lie close in their natural direction. |
| Mid-scalp to crown | 10–14 mm where hair grows | Follow the visible growth direction and use light scissor work through the sparse areas. |
| Sides and temples | 3–5 mm | Trim evenly and close above and behind the ears. Blend the upper edge into the longer hair. |
| Sideburns | About 3–5 mm | Blend with the sides and leave a soft, natural edge. |
| Back and nape | About 6–8 mm at the back, 4–6 mm at the nape | Taper softly along the natural neckline. |

These lengths are starting points for the stylist. The visible hair appears long enough for the adaptation. The reference’s fuller top depends on density, so the preview keeps the wearer’s scalp visible.

## Photo coverage

- `IMG_4233.HEIC` shows the front in a mirror. The phone and hand are removed. The mouth and chin in the front panel are inferred from the available angles.
- `IMG_4234.HEIC` shows the top and crown, including the sparse coverage.
- `IMG_4235.HEIC` shows the side hairline, temple, and part of the ear. The complete right-facing profile extends beyond the photo crop. The opposite profile is inferred. Side labels follow the direction convention of the reference sheet.
- `IMG_4237.HEIC` shows part of the rear and nape. The centered back silhouette and far side of the neckline are inferred.
- The historical portrait shows a three-quarter view. Its full profiles and back draw on the existing reconstruction.

<details>
<summary>Image generation prompts</summary>

First pass, portrait style and phone removal

```text
Revise image 1 into a new four-view haircut preview of the same wearer. Image 2 is sample.webp, the original cabinet-card portrait and the primary visual authority for the photographic look. Image 3 is the contact sheet of the wearer's actual photos for identity, head shape, hairline and distribution. Every panel shows the wearer from images 1 and 3. The man in image 2 supplies style and cut only.

Three changes are required. First, remove the entire mobile phone, the raised hand and the selfie pose in the FRONT panel. Pose the wearer as a seated portrait subject facing the camera, with a neutral mouth and naturally lowered arms out of frame. Reconstruct the chin and mouth subtly and consistently with the profiles. Keep his recognizable rectangular eyeglass shape, with subdued frames and reflections. Second, visibly match the source print in image 2: antique oval vignettes mounted on warm ivory paper, a narrow double ochre-gold oval keyline, gray olive-beige backgrounds and restrained brown silver-print shadows, gentle off-axis daylight, slightly soft optical focus, pale highlights, subtle mottling and some small age spots, and a creamy optical fade at the bottom into the white shirtfront. Match the dark brown period jacket, high white collar and light shirtfront. The first preview is a uniformly brown sharp modern photo with a filter. Recreate the actual antique print color separation, softness, paper and vignette of image 2 instead. Keep the scalp and clip length readable.

Third, make the side hair clearly THINNER, shorter and flatter than image 1, around 4–6 mm all along the sides and at the temples. Move in the silhouette above and behind both ears so there is very little outward bulk. Use a soft even scissor or manual-clipper texture, slight scalp show-through at the temples and the same evenly short treatment on both sides. Keep the longer sparse center front at approximately 12–16 mm, following its natural growth and lying low, and retain the actual receding temples, scalp visibility and thin crown. Keep the rear close at roughly 6–8 mm and softly taper to 4–6 mm at the nape. Avoid skin fades, hard lines, dense side cushions, a comb-over, a new hairline, invented center density and the source model's mustache.

Output a single balanced 2×2 sheet of four oval-mounted portraits, with the hair and ears fully in frame. Use exact labels below the ovals: FRONT at top left, RIGHT SIDE at top right with nose directed right, LEFT SIDE at lower left with nose directed left, BACK at lower right looking straight at the nape. No extra portraits or labels.
```

Second pass, closer trim at both sides

```text
Make a precise hairstyle edit to image 1. Image 2 is the original photographic reference. Keep all four antique oval cabinet-card frames, the labeled layout, the subdued antique print finish, period clothes, unobstructed face, eyeglasses, pose, and identity from image 1. Preserve the existing sparse center-front tuft, its high receded hairline, and the visibly thin crown. Never add the source sitter or his mustache.
The only requested adjustment is to take substantial bulk off BOTH SIDES of the wearer's head in all four views. The existing side hair in image 1 is much too thick, dark, and long-looking above and behind the ears. Replace the long laid-over strands there with an even, very short 3–5 mm soft manual-clipper texture, lying flush to the skull, with clearly visible scalp between the very short hairs at the temple and all the way around and above each ear. Narrow the silhouette at the sides from the front and back, and remove the padded side shape in each profile. On each profile, the band from the temple down to the top of the ear should appear distinctly thinner and lighter than the hair higher up because of the shorter strands and diffuse scalp showing through. Use a naturally soft scissor blend at the upper boundary and just behind each ear so the short side reads as an older short crop. Carry the close trim gently towards the nape, retaining a natural edge and some short texture. The desired finish is short visible hair everywhere in the side band, with no shaved skin, barbershop skin fade, shaved line, or abrupt length step. Keep the sparse center and crown at their current length and density. Match image 2's close, lighter temple texture without copying its hairline.
```

Third pass, photographic treatment from the Codex reference sheet

```text
Edit image 1, the four-view preview of the actual wearer. Reprint those same four portraits in the photographic style and direct rectangular layout of image 2, sample_4view_codex.png. Imagine the wearer sat in the same historical portrait studio as the reference sitter on the same day, with the same camera, soft directional daylight, painted taupe backdrop, portrait crop, brown monochrome print stock, and mounting card. The four people shown are all the wearer from image 1. Image 2 provides only the studio, print and presentation. Preserve image 1's actual face, age, skin, skull, ears, expression and every aspect of the current haircut: very thin short 3–5 mm sides with soft scalp show-through at the temples, deep recession, sparse center-front strands, visible crown scalp, and soft short natural nape. The reference sitter's hair density, hairline, facial traits and mustache must not transfer. No phone or hands.

Follow image 2 closely and literally for the photographic characteristics. Four nearly full-bleed rectangular head-and-shoulder photographs in a square 2x2 contact sheet with narrow straight ivory rules, a subtle single rectangular card border and exact captions FRONT, RIGHT SIDE, LEFT SIDE, BACK in the same positions and type as image 2. Face front upper left, nose right in upper right, nose left in lower left, straight rear lower right. Hair and ears wholly inside frame. Remove the gold ovals and strong lower fades. Subjects fill the rectangles at the same size as in image 2. Use the reference's gentle one-sided window light with deep muted brown jacket shadows, clear pale collar highlights and soft edge falloff. Render warm but low-saturation brown monochrome, very fine irregular photographic grain, slightly soft period lens detail, and a quietly mottled continuous-tone backdrop. No yellow cast, printed-looking texture stamped across faces, ornate decoration, beauty-retouched digital skin, or heavy artificial weathering. Use plain dark matte wool with a high white collar and subdued period tie. For the wearer's spectacles, use slender, understated period wire rims with small oval lenses and little reflection, retaining his recognizable eyes and features. Keep the cut and the four poses from image 1.
```

</details>
