---
name: hairstyle-reference
description: >-
  Generate a four-view hairstylist reference sheet and actionable cut notes
  from a hairstyle photo or illustration. Match the source medium for the
  reference sheet. With photos or a turnaround video of a wearer, generate
  a realistic preview of the adapted cut.
---

# Hairstyle 4-View Stylist Reference

Turn a hairstyle photo or illustration into a **four-view reference sheet** (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) with **actionable hairstylist cut notes**. Match the source medium in the reference sheet. Keep wearer previews photorealistic so the stylist can judge how the cut works with the wearer's hair.

When the user also supplies photos or a turnaround video of a real person's head, build the reference sheet first, then preview the haircut on that person using the eligible views in Step 6.

This skill works with any backend that can generate and edit images from visual references.

## Inputs and defaults

| Input | Default if omitted | Notes |
| --- | --- | --- |
| Source image | Required — ask if missing | Primary photo or illustration showing the target hairstyle and visual style. |
| Supplemental references | Optional | User-provided photos or illustrations that clarify specific details of the source hairstyle. |
| Output image | `outputs/<stem>_4view.png` (or `.jpg`) | 2×2 grid labeled `FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`. |
| Cut notes | `outputs/<stem>_cut_notes.md` | Zone-by-zone lengths, technique, hairline, and styling notes. |
| Wearer photos or video | Omit for a reference sheet only | A front view and at least one true profile are required. A second profile, a back view, and a top view improve coverage. |
| Wearer output | `outputs/<wearer-stem>_4view.png` | Second 2×2 sheet. If this default resolves to the reference image path, use `outputs/<wearer-stem>_wearer_4view.png`. |
| Adaptation notes | `outputs/<wearer-stem>_adaptation.md` | What transferred, what changed, and why. |

Do not invent a missing image path or silently swap a different hairstyle image. Choose a stem that identifies the wearer. Before writing, ensure that each output resolves to a distinct path.

## Step 1 — Inspect the source image carefully

View the input image directly before writing any prompt or cut notes. Record:

1. **Visual character.** For a photograph, identify the capture setting, such as an outdoor field photograph or a posed studio portrait. Record the direction and quality of light, shadow depth and edges, exposure and contrast, color or monochrome tone, optical focus, depth of field, grain, and any visible highlight bloom or halation. If a film negative, slide, or print is known, use its appearance as a guide. For an illustration, record the palette, linework, brushwork, shading, and surface texture. In either case, include the backdrop, framing, and attire. If the medium is uncertain, describe the visible traits.
2. **Exact hairstyle geometry and finish:**
   - **Top / center-front:** relative thickness vs sides, length estimate in mm, flat-lying vs lifted, subtle cowlick vs defined wave/part.
   - **Sides & temples:** uniform scissor-cut / grown-out soft edges vs crisp clipper fade; exact transition through the parietal ridge.
   - **Hairline, ears, sideburns:** natural soft hairline vs sharp lineup, widow's peak/temple contour, sideburn length/width, ear clearance.
   - **Back & nape:** note which angles are occluded in the source and will be inferred consistently.
3. **Evidence for the cut notes:** record which details are visible, which are partly obscured, and which must be inferred. Treat lengths estimated from the source as approximate.
4. **Defining features.** Name the details a wearer preview must preserve for the style to remain recognizable. Identify which relationships should survive a change in scale, such as a center split in a short top and a sharp break above nearly bare sides. Crop the original around subtle features such as a hairline. Record the contour and its direction against landmarks, the open skin around it, the edge definition, and whether the hair lies in one layer or overlaps. Use the original crop to check details that a generated reference can smooth away.

Inspect any supplemental references alongside the source. Identify what each helps explain, such as the direction of a part or how two sections meet. The source image governs the haircut, subject, and visual style. When the images disagree, follow what is visible in the source. Treat details the source cannot confirm as inferences informed by the supplemental image.

### Group photos

- Choose one person as the primary subject. Use the person the user specifies or select the clearest example of the intended hairstyle. Identify them by their position or a crop. If several distinct hairstyles are plausible targets and the choice would change the result, ask the user which one to use.
- Use the other people only to corroborate shared hairstyle features, such as a fringe shape or sectioning pattern. Keep the primary subject's visible lengths, hairline, and proportions when they differ. A feature visible only on another person can inform an inference about an obscured area of the primary subject.
- Show the chosen person consistently in all four reconstruction panels. For a wearer preview, use the supplied photos of the wearer for identity and hair coverage.

### Critical fidelity rules

- **Match the original medium.** For photos, preserve the source's light, shadows, focus, and texture alongside its tone and era. Match softer focus where visible in older photos and keep the cut legible. Apply bloom or halation where the source shows it. For painted references, reproduce the original's linework, brushwork, palette, and surface. For a wearer preview based on a painting, translate its palette, lighting cues, and backdrop into a realistic photographic treatment with believable hair and skin texture.
- **Keep the haircut visible.** Omit decorative headpieces and hair ornaments from the reference views and wearer previews. Keep an accessory only when it physically holds the target style in place, such as an elastic securing a section or pins holding a roll. If an omitted item hid part of the cut, identify that area in the stylist or adaptation notes and mark any reconstruction of it as inferred.
- **Do not inject modern barbershop buzzwords** (`skin fade`, `razor lineup`, `textured quiff`, `#1.5 guard`) unless those features are actually visible in the source. If the source shows a slightly grown-out scissor-cut or manual-clipper crop, describe it explicitly as un-faded, soft-edged, and natural.
- **Anchor on relative contrast**, not exaggerated styling (e.g., "center-front only slightly fuller ~12–16 mm than ~6–10 mm sides, lying flat with a subtle low-profile cowlick — no lifted quiff").

## Step 2 — Choose the image-generation backend

Use the available image-generation tool directly when possible. When choosing among Codex, Grok, and Antigravity, prefer Codex. In the checked-in samples, it retains more of the source's hair texture and grain. If Codex is unavailable or out of quota, use another configured image-capable tool.

- **Grok CLI** (`grok --model grok-4.7 --reasoning-effort high -p "..."`)
- **Antigravity** (`image-generator` subagent / `generate_image`)
- **Any other image-capable agent or API** configured in the current environment.

Never silently fall back to drawing a synthetic/cartoon Python plot when image generation fails — report the error/quota block clearly.

## Step 3 — Generate the 2×2 four-view reference sheet

Prompt the chosen image-generation backend with:
- The source image attached directly.
- For a group photo, identify the primary subject explicitly and attach a crop when it helps isolate their haircut. Use the full photo for its visual treatment and specify any shared feature the other people corroborate.
- When useful, the supplemental images with a brief instruction identifying the specific detail each clarifies and the source image as the primary reference.
- Explicit instruction to **match the source medium and visual character recorded in Step 1**.
- When the source includes hair accessories, specify which ones to omit and which fasteners are needed to hold the shape.
- Explicit **2×2 grid layout** with clean, understated labels: `FRONT` (top-left), `RIGHT SIDE` (top-right, showing the subject's right ear), `LEFT SIDE` (bottom-left, showing the subject's left ear), `BACK` (bottom-right). Keep the same subject, lighting, and hair proportions across all four panels.
- The exact observed hairstyle traits from Step 1, including explicit negative constraints against unwanted modernization (e.g., `no modern fade`, `no razor lineup`, `no lifted quiff`).

### Generate both candidates

Use both approaches for each full reference sheet and each full wearer preview. Use the same source and defining haircut features for both, along with the wearer photos for identity and available hair when adapting. For either approach, a reference sheet uses the source medium and a wearer preview uses the photorealistic treatment in the fidelity rules.

1. **One pass.** Request the haircut geometry together with that applicable treatment.
2. **Two passes.** First, focus on a realistic four-view rendering with plain, readable lighting. Check the silhouette, part, layering, and relative lengths across the relevant angles before proceeding. Use the original source to preserve defining features, including intentional stylization in a painting. Second, edit the checked render for visual style. Attach the first-pass image as the geometry guide and the original source as the visual authority. Preserve the checked cut, identity, crop, and view directions while applying that applicable treatment. For a reference sheet, those prompt points belong to the treatment pass, not the plain geometry pass.

Step 5 checks the reference candidates and saves the selected sheet. Step 6 checks a wearer preview and saves that selection.

This Codex example shows the one-pass candidate for a photo source.

```bash
candidate_dir=$(mktemp -d)
codex exec --sandbox workspace-write --image ./portrait.webp -- \
  "Generate a photorealistic 2x2 hairstylist reference sheet from the attached portrait. Use FRONT at top-left, RIGHT SIDE showing the subject's right ear at top-right, LEFT SIDE showing the subject's left ear at bottom-left, and BACK at bottom-right. Match the source photo's era, photographic style, and observed hairstyle proportions and finish. Save to \"$candidate_dir/portrait_4view_one_pass.png\"."
```

## Step 4 — Write actionable stylist cut notes

Write `outputs/<stem>_cut_notes.md` from the Step 1 record. Save it beside the sheet Step 5 selects. Include:
- **Cut overview:** style name, era/finish context (e.g., natural scissor-cut vs clipper fade), and overall silhouette.
- **Zone-by-zone table:** `Front / Center Top`, `Mid-Crown to Back Crown`, `Sides & Temples`, `Sideburns`, and `Back & Nape` with estimated lengths (`mm` / inches) and matching technique (scissor-over-comb, uniform scissor cut, or specific clipper guards only when actually applicable).
- **Hairline & styling notes:** natural vs lined-up hairline, ear outline, nape finish (natural tapered vs blocked), and minimal/dry vs product styling.
- **Source coverage:** identify the primary subject in a group photo, any corroborating people or supplemental references and what they clarified, and which views or details are still inferred so a stylist can check them before cutting.

## Step 5 — Visually verify the reference sheet

1. **Open and inspect** both finished candidates side by side against the source image.
2. Check:
   - For a photo, do the setting, light direction, shadows, contrast, focus, grain, and any highlight bloom or halation match? For a painting, do the palette, linework, brushwork, and surface match?
   - Do the top-to-side thickness contrast, front wave height, side texture/edges, and sideburns match the source without modern drift?
   - Is the cut clear in each view, with only the fasteners needed to hold the style?
   - Are all 4 panels (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) consistent in subject, length, and lighting?
   - Do the two profile panels show opposite sides, with each label matching the visible ear?

Compare the finished candidates at the same size against the source and, for the two-pass result, against its geometry pass. Choose the one that best preserves the defining cut and matches the applicable treatment from the candidate section. Reject a style edit that distorts the accepted hair geometry. If neither candidate passes the checks in this step, revise and inspect it again before choosing. Step 6 uses its own checks with this same rule. If each candidate has a meaningful advantage and the choice is unclear, show both with their tradeoff and ask the user to pick. If the required result cannot be produced, report the limitation rather than presenting a failed candidate as a match.

Save the selected reference sheet at its output path from the inputs table.

## Step 6 — Preview the haircut on a real person

Go to Delivery when the user supplied neither wearer photos nor video.

### Wearer stills

For a turnaround video, extract one sharp frame for each available view. A top view can help show the crown whorl and top density.

Check the required views after extracting any frames. If the front view or a true profile is missing, go to Delivery and name the missing requirement.

Inspect the stills before prompting. Record visible head shape, ears, neck, hairline, growth direction, density, curl, current length, and hair color. Mark missing views and distinguish observed traits from estimates or unknowns. When the top view is absent, report any crown details that had to be inferred.

### Adapt the haircut

- **Prioritize fidelity.** Transfer the defining features and scale the relative lengths, silhouette and finish to the wearer. Cut or thin surplus hair as much as the reference calls for, including removing overlapping lengths when the source lies in one flat layer. More available hair gives more room to cut. Keeping extra bulk for a flattering result can erase the style.
- **Read revisions against the original.** Treat feedback on length, volume, or a particular view as a targeted adjustment within the goal of faithful adaptation, unless the user explicitly changes the target style. Identify the hair zone the user is referring to and which source features still need to carry through. For example, retain more hair at the rear of the top when the back view looks too sparse there, while preserving the source's high shave on the lower back. If the requested adjustment would sacrifice a defining feature and the user's intent is unclear, ask which to prioritize.
- **Work with the hair the wearer has.** Preserve their face, ears, head shape, neck, growth pattern, curl, color, and skin texture. Keep trims within the existing growth footprint and leave visible gaps where hair is sparse. The reference color grade applies to their skin and hair. Match the reference curl or color only on request.
- **Test a defining feature when hair is limited.** If length or density prevents a direct transfer, try a small mockup from the angle that shows the feature best. Preserve its shape and direction with the available hair. When useful, try moving the feature to a denser area, such as translating a forehead curve to a temple edge. Judge whether it still reads as the source style and works on the wearer. If the feature is lost or the relocation fails, report that the adaptation failed and explain why. Describe any transferable finish as a separate styling option. Estimate additional length if the photos support it.

### Generate

Attach the wearer stills for identity, the reference four-view sheet for the haircut, and the source image for defining details and visual style. Apply the same accessory rule as for the reference sheet, even if an input still includes a decorative item. Give any supplemental image the same limited role as in Step 3. For the full wearer sheet, use the same 2×2 layout, labels, and two candidate approaches as Step 3.

### Adaptation notes

Write the adaptation notes from the inputs table:

- which defining features transferred, including any attempted relocation and its outcome
- what changed and why (head shape, volume, length, hairline, curl, color)
- adjusted zone lengths for this head
- additional length needed and adaptations due to density, if any
- which wearer views were inferred

### Verify

Open both finished wearer candidates beside the reference sheet, wearer stills, and original source before choosing. Compare close-ups at the relevant angle when a defining feature is subtle. Check:

- every panel is the same wearer, with their face, ears, and head shape
- the defining features are clear in the rendered image, including the correct direction and position of each edge, the intended width or height of trimmed areas, and the correct layering
- the defining length and shape relationships survive the change in scale and remain visible from every relevant angle. A split running across the top should also read from behind when that part of the top is visible.
- only accessories needed to hold the hairstyle are present
- the preview is photorealistic and passes the photographic checks in Step 5 for a photo source. For a painted source, check how the painting's cues translate into the realistic preview. After any style-only edit, recheck the accepted haircut geometry.
- profile labels match the visible ear

When a render misses the agreed geometry, revise it and inspect the result again before presenting it as a match. Use an explicit viewing direction, landmarks, or a simple shape guide if a prompt keeps reversing or blurring the edge. Ask the user to choose when the next attempt depends on a real tradeoff. A render can faithfully show the intended experiment and still reveal that the adaptation fails on the wearer.

Apply the Step 5 choice rule to the checks in this section, then save the selected wearer output from the inputs table.

## Delivery

Report the reference image and cut-note paths, the backend, and the inferred views. If the wearer preview succeeded, include its image and adaptation-note paths, its backend if different, and its inferred views. If the adaptation failed, explain which defining feature could not be preserved and why. If the preview could not be made, report what blocked it.
