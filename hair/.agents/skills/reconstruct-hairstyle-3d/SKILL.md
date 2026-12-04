---
name: reconstruct-hairstyle-3d
description: >-
  Generate a photorealistic 4-view hairstylist reference sheet (FRONT, RIGHT
  SIDE, LEFT SIDE, BACK) and actionable cut notes from a single photo of a
  hairstyle. Generic across any image-capable agent/model (prefers Codex over
  Grok and Antigravity when all three are available). Use when the user
  provides a hairstyle photo and wants a multi-view reference for a hairstylist
  or barber.
---

# Hairstyle 4-View Stylist Reference from Photo

Turn a single portrait or hairstyle photo into a **4-view photorealistic reference sheet** (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) paired with **actionable hairstylist cut notes** that work natively in any browser or phone.

This skill is agent-agnostic: any agent and model combination that can generate/edit images from a reference photo can run it.

## Inputs and defaults

| Input | Default if omitted | Notes |
| --- | --- | --- |
| Source photo | Required — ask if missing | Portrait showing the target hairstyle. |
| Output image | `outputs/<stem>_4view.png` (or `.jpg`) | 2×2 grid labeled `FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`. |
| Cut notes | `outputs/<stem>_cut_notes.md` | Zone-by-zone lengths, technique, hairline, and styling notes. |

Do not invent a missing photo path or silently swap a different hairstyle photo.

## Step 1 — Inspect the source photo carefully

View the input image directly before writing any prompt or cut notes. Record:

1. **Photographic era and style:** modern color vs vintage sepia/B&W, lighting softness, film grain, backdrop, and attire era.
2. **Exact hairstyle geometry and finish:**
   - **Top / center-front:** relative thickness vs sides, length estimate in mm, flat-lying vs lifted, subtle cowlick vs defined wave/part.
   - **Sides & temples:** uniform scissor-cut / grown-out soft edges vs crisp clipper fade; exact transition through the parietal ridge.
   - **Hairline, ears, sideburns:** natural soft hairline vs sharp lineup, widow's peak/temple contour, sideburn length/width, ear clearance.
   - **Back & nape:** note which angles are occluded in the source photo and will be inferred consistently.
3. **Evidence for the cut notes:** record which details are visible, which are partly obscured, and which must be inferred. Treat lengths estimated from the photo as approximate.

### Critical fidelity rules

- **Preserve the original photo's era and photographic style.** Do not turn a vintage portrait into a modern editorial studio photo — modernizing the photo causes both image generators and hairstylists to subconsciously default to contemporary fades and styled quiffs.
- **Do not inject modern barbershop buzzwords** (`skin fade`, `razor lineup`, `textured quiff`, `#1.5 guard`) unless those features are actually visible in the source photo. If the photo shows a slightly grown-out scissor-cut or manual-clipper crop, describe it explicitly as un-faded, soft-edged, and natural.
- **Anchor on relative contrast**, not exaggerated styling (e.g., "center-front only slightly fuller ~12–16 mm than ~6–10 mm sides, lying flat with a subtle low-profile cowlick — no lifted quiff").

## Step 2 — Choose the image-generation backend

Use the available image-generation tool directly when possible. When choosing among Codex, Grok, and Antigravity, prefer Codex. In the checked-in samples, it retains more of the source's hair texture and grain. If Codex is unavailable or out of quota, use another configured image-capable tool.

- **Grok CLI** (`grok --model grok-4.7 --reasoning-effort high -p "..."`)
- **Antigravity** (`image-generator` subagent / `generate_image`)
- **Any other image-capable agent or API** configured in the current environment.

Never silently fall back to drawing a synthetic/cartoon Python plot when image generation fails — report the error/quota block clearly.

## Step 3 — Generate the 2×2 four-view reference sheet

Prompt the chosen image-generation backend with:
- The source photo attached/referenced directly.
- Explicit instruction to **match the source photo's era, color/sepia tone, lighting, film grain, and attire**.
- Explicit **2×2 grid layout** with clean, understated labels: `FRONT` (top-left), `RIGHT SIDE` (top-right, showing the subject's right ear), `LEFT SIDE` (bottom-left, showing the subject's left ear), `BACK` (bottom-right). Keep the same subject, lighting, and hair proportions across all four panels.
- The exact observed hairstyle traits from Step 1, including explicit negative constraints against unwanted modernization (e.g., `no modern fade`, `no razor lineup`, `no lifted quiff`).

This Codex example attaches a local photo and saves the result under `outputs/`.

```bash
mkdir -p outputs
codex exec --sandbox workspace-write --image ./portrait.webp -- \
  "Generate a photorealistic 2x2 hairstylist reference sheet from the attached portrait. Use FRONT at top-left, RIGHT SIDE showing the subject's right ear at top-right, LEFT SIDE showing the subject's left ear at bottom-left, and BACK at bottom-right. Match the source photo's era, photographic style, and observed hairstyle proportions and finish. Save to ./outputs/portrait_4view.png."
```

## Step 4 — Write actionable stylist cut notes

Create `outputs/<stem>_cut_notes.md` alongside the 4-view image with:
- **Cut overview:** style name, era/finish context (e.g., natural scissor-cut vs clipper fade), and overall silhouette.
- **Zone-by-zone table:** `Front / Center Top`, `Mid-Crown to Back Crown`, `Sides & Temples`, `Sideburns`, and `Back & Nape` with estimated lengths (`mm` / inches) and matching technique (scissor-over-comb, uniform scissor cut, or specific clipper guards only when actually applicable).
- **Hairline & styling notes:** natural vs lined-up hairline, ear outline, nape finish (natural tapered vs blocked), and minimal/dry vs product styling.
- **Source coverage:** identify which views or details are inferred in the notes themselves so a stylist can check them before cutting.

## Step 5 — Visually verify before delivery

1. **Open and inspect** the generated 4-view image side-by-side against the source photo.
2. Check:
   - Does the photographic style/era match the source photo?
   - Do the top-to-side thickness contrast, front wave height, side texture/edges, and sideburns match the source photo without modern drift?
   - Are all 4 panels (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) consistent in subject, length, and lighting?
   - Do the two profile panels show opposite sides, with each label matching the visible ear?
3. Report the saved image path, the cut-notes path, which backend generated the image, and which views (typically back/far side) were inferred.
