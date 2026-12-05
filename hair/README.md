# hair

The `hairstyle-reference` skill generates four-view hairstylist reference sheets (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) and actionable cut notes from a hairstyle photo or illustration. The reference sheet matches the source medium. To generate a realistic preview of the haircut on someone, supply photos or a turnaround video showing their head from the front and at least one true profile.

## Structure

- [`.agents/skills/hairstyle-reference/SKILL.md`](.agents/skills/hairstyle-reference/SKILL.md) — workflow for four-view hairstylist reference sheets that match the source medium, cut notes, and an optional realistic preview of that haircut on another person.
- [`site/`](site/index.html) — static page for the skill, with a demo that pairs each sample with a wearer using the sheets already in `outputs/`. The demo source is [`site/demo.ts`](site/demo.ts). From `site/`, run `npm ci` to install dependencies, `npm run build` to regenerate `demo.js` after editing the source, and `npm run check` to typecheck, lint with oxlint, check formatting with oxfmt, and fail when `demo.js` is not that emit. [`llms.txt`](site/llms.txt) is the overview for agents.
- Stylist examples with [cut notes for the short scissor crop](outputs/sample_cut_notes.md) and [cut notes for the Rarámuri hairstyle](outputs/raramuri_cut_notes.md).
- [Hairstyle reconstructions and wearer previews](outputs/hairstyle_examples.md) for all five sample hairstyles and three wearer photo sets.
- [`.agents/skills/hairstyle-reference/scripts/`](.agents/skills/hairstyle-reference/scripts/) — optional 3D strand/mesh conversion and validation utilities.

## Wearer photo examples

Use photos of the same person to establish their head shape, hairline, and hair coverage. The red pixie set shows how casual photos can supplement one another when some angles are missing.

- **Unstyled inverted bob.** Thirteen Of Clubs, [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/). [Front](https://www.flickr.com/photos/thirteenofclubs/4806338386/) · [Left](https://www.flickr.com/photos/thirteenofclubs/4805712035/) · [Right](https://www.flickr.com/photos/thirteenofclubs/4805713877/) · [Back](https://www.flickr.com/photos/thirteenofclubs/4805717659/)
- **Red pixie outdoors in the snow.** Jamie, [CC BY-SA 2.0](https://creativecommons.org/licenses/by-sa/2.0/). The March front and profile photos are two days apart. The February over-the-shoulder photo gives supplementary evidence of the rear outline. [Front portrait](https://commons.wikimedia.org/wiki/File:Red_Long_Pixie_Cut_%26_Black_Mock_Turtleneck_with_a_Snowy_Background.jpg) · [Downward-angled profile](https://commons.wikimedia.org/wiki/File:Red_Pixie_and_a_Silver_Hair_Comb.jpg) · [Over-the-shoulder view](https://commons.wikimedia.org/wiki/File:Red_Long_Pixie_Cut_in_the_Snow.jpg)
- **Short textured cut in a salon.** Peter & Joyce Grace, [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/). [Front](https://commons.wikimedia.org/wiki/File:Ella%27s_New_Do_(4844635385).jpg) · [Side](https://commons.wikimedia.org/wiki/File:Ella%27s_New_Do_(4845255422).jpg) · [Back](https://commons.wikimedia.org/wiki/File:Ella%27s_New_Do_(4844639635).jpg)

## Sample image credits

- `Siamese_boatman,_Siam_(Thailand)._Wellcome_L0055805.jpg` — *Siamese boatman, Siam (Thailand)*, photographed by John Thomson. Credit Wellcome Library, London. Hairstyle reconstructions and wearer previews based on this photograph are adaptations. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Siamese_boatman,_Siam_(Thailand)._Wellcome_L0055805.jpg) · [Wellcome Collection record](https://wellcomecollection.org/works/n9x55amd) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- `Princess_Hemwadee,_daughter_of_King_Chulalongkorn.jpg` — *Princess Hemwadee, daughter of King Chulalongkorn*, photographer unknown. Credit Thailand National Costume Archive. Wikimedia Commons identifies the photograph as public domain in Thailand and the United States. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Princess_Hemwadee,_daughter_of_King_Chulalongkorn.jpg)
- `Thai_Man.png` — crop of the man in a gouache depicting a Siamese man and woman, made by an unknown Burmese artist around 1887. Credit Victoria and Albert Museum, D.557-1901. The Wikimedia Commons source carries a Public Domain Mark. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Thai_Man_and_Woman_Traditional_Dress_Drawing_c1887.png) · [V&A collection record](https://collections.vam.ac.uk/item/O14123/one-of-fifty-burmese-drawings-painting-unknown/) · [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/)
- **Roman marble portrait head with a Severan hairstyle.** The Met's photographs show the carved hair from the front, both profiles, and the back. [The Met collection record](https://www.metmuseum.org/art/collection/search/256758) · [CC0 Open Access](https://www.metmuseum.org/hubs/open-access)
- **Hamar copper-colored hairstyle.** David Stanley's group photograph shows a shared hairstyle on several people. Pick one person as the primary reference and use the others to understand features they share. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Hamer_Women_(11703445843).jpg) · [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/)

## Verification

Run the Python standard-library test suite for the helper scripts:

```bash
python3 -m unittest discover -s .agents/skills/hairstyle-reference/scripts -p 'test_*.py' -v
```
