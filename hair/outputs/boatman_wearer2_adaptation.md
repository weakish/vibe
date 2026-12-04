# Siamese boatman feasibility studies for wearer 2

[Direct study](boatman_wearer2_direct_study.png) · [Upper-side wave study](boatman_wearer2_side_study.png) · [Hairstyle reconstruction](boatman_4view.png)

The adaptation failed to preserve the boatman's broad, low cap. The photos show a narrow front lock, deep temple recession, and a visibly thin crown. The frontal hair can make one small hooked end, and the sides can be clipped close, but the available top hair does not support the continuous waved shape. The direct ImageGen study tests those two transferable details.

The second ImageGen study moves one low wave to denser hair above the shaved right side. The wave reads as a separate band next to the sparse forelock. It does not restore the connected cap or its broad front edge.

| Zone | What the studies tested |
| --- | --- |
| Front and center | Keep the existing narrow lock long enough for one shallow bend. The recesses stay visible. |
| Upper side | The second study retains a short band at the existing ridge and sets it into a flat wave. Its length is approximate. |
| Lower sides and temples | Roughly 0–2 mm to test the high, abrupt break against the longer hair. |
| Crown | Keep the visible scalp and available hair as shown in the HEIC overhead photo. |

Both studies show the angle closest to the original photograph. The unobstructed mouth and chin are approximate because the HEIC front photo has a phone over them.

<details>
<summary>ImageGen prompts</summary>

```text
Generate a SINGLE no-label photorealistic right three-quarter head-and-shoulders haircut feasibility study of the adult man in image 1. Image 1 comprises his actual HEICs and is the strict authority for hair coverage, sparse high narrow front tuft, heavy temple recession, hair color and crown thinning. Image 2 is his older generated portrait for facial continuity: preserve his rectangular glasses and face without including the phone. Images 3 and 4 are the original boatman and the four-view cut reconstruction, for the haircut and period photographic look only. Do not show the boatman as subject. Match the source's high-contrast neutral black-and-white outdoor photo with shaded timber and leaves, fine archival grain, and directional natural light. Simple plain top covering shoulders, head and ears all in the frame.
Test what actually transfers with available strands. Remove most of the dense side hair to near-bare uniform 0–2 mm stubble high above the ear, with a clean abrupt boundary where any real upper rim hair remains. Keep the sparse center-front patch in its actual original position and width; it is just a small number of dark strands. Preserve the deep actual bald temple recesses and the visible sparse center and crown. The top must look visibly sparse, with real scalp gaps interrupting coverage. If the existing forelock can make a small shallow bend, style only those few strands into one low loose hook dipping briefly toward upper forehead, echoing one of the boatman's front curves. Retain any real hair already growing above the upper ridge, cut close and flat; never bridge the bare recesses, invent a broad wavy cap, fill the crown, comb side hair across the top, stylize a mohawk, add extensions or make a new hairline. No fade, no stripe. Show an honest approximation even if the result lacks the broad cap. Render a single right three-quarter photo from a slightly elevated eye-level angle, showing the front and his right side.
```

```text
Edit a single archival black-and-white three-quarter haircut study of the adult man in image 1. Image 2 is his REAL photos and the strict maximum hair coverage. Image 3 is the original hairstyle crop for geometry only. Keep the same wearer, face, glasses, short tapered nape outside the crop, clothes, three-quarter view, dark foliage, contrast, and hair-growth footprint. He naturally has a sparse high center-front tuft and a bare receded expanse behind it, followed by somewhat denser upper sides and an open thin crown. Keep the bald temples and visible crown. Preserve the very high abrupt nearly bare shave around the visible ear and temples, with little or no gradient. Keep the small sparse front bend.
Test only one carefully limited adaptation: on the UPPER RIGHT SIDE ridge that is visible on the left in this photo, keep a little of the naturally denser existing side hair from image 2 above the shave line. Instead of tiny spiky tufts, style that retained short dark hair (about 25–40 mm where the actual side hair allows) into one flat broad shallow S bend running along that ridge, similar to one low section of the source's cap. It is below the sparse center top and above the shaved area. It can remain visibly separate from the frontal forelock. Its lower edge remains abruptly defined on top of the near-bare scalp. No hair across or into the largely bare upper top or temple. No extra density, false hairline, added front, side comb-over over the top, full continuous cap, high fashion fade, ornaments, or a spiky mohawk. This is a realistic test of relocating a wave to the denser side, with all gaps left visible. Output one photorealistic head and shoulders portrait only.
```

</details>
