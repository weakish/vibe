# hair

The `hairstyle-reference` skill generates four-view hairstylist reference sheets (`FRONT`, `RIGHT SIDE`, `LEFT SIDE`, `BACK`) and actionable cut notes from a hairstyle photo or illustration. The reference sheet matches the source medium. To generate a realistic preview of the haircut on someone, supply photos or a turnaround video showing their head from the front and at least one true profile.

## Structure

- [`.agents/skills/hairstyle-reference/SKILL.md`](.agents/skills/hairstyle-reference/SKILL.md) — workflow for four-view hairstylist reference sheets that match the source medium, cut notes, and an optional realistic preview of that haircut on another person.
- Stylist example with a [Codex reference sheet](outputs/sample_4view_codex.png) and [cut notes](outputs/sample_cut_notes.md). The source portrait was removed because its provenance could not be verified.
- The Grok comparison smooths the hair texture. The earlier JPG modernizes the portrait and changes the haircut. [Grok sheet](outputs/sample_4view_grok.png) · [Earlier JPG](outputs/sample_4view_reference.jpg)
- [`.agents/skills/hairstyle-reference/scripts/`](.agents/skills/hairstyle-reference/scripts/) — optional 3D strand/mesh conversion and validation utilities.

## Sample image credits

- `Siamese_boatman,_Siam_(Thailand)._Wellcome_L0055805.jpg` — *Siamese boatman, Siam (Thailand)*, photographed by John Thomson. Credit Wellcome Library, London. Hairstyle reconstructions and wearer previews based on this photograph are adaptations. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Siamese_boatman,_Siam_(Thailand)._Wellcome_L0055805.jpg) · [Wellcome Collection record](https://wellcomecollection.org/works/n9x55amd) · [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- `Princess_Hemwadee,_daughter_of_King_Chulalongkorn.jpg` — *Princess Hemwadee, daughter of King Chulalongkorn*, photographer unknown. Credit Thailand National Costume Archive. Wikimedia Commons identifies the photograph as public domain in Thailand and the United States. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Princess_Hemwadee,_daughter_of_King_Chulalongkorn.jpg)
- `Thai_Man.png` — crop of the man in a gouache depicting a Siamese man and woman, made by an unknown Burmese artist around 1887. Credit Victoria and Albert Museum, D.557-1901. The Wikimedia Commons source carries a Public Domain Mark. [Wikimedia Commons file](https://commons.wikimedia.org/wiki/File:Thai_Man_and_Woman_Traditional_Dress_Drawing_c1887.png) · [V&A collection record](https://collections.vam.ac.uk/item/O14123/one-of-fifty-burmese-drawings-painting-unknown/) · [Public Domain Mark 1.0](https://creativecommons.org/publicdomain/mark/1.0/)

## Verification

Run the Python standard-library test suite for the helper scripts:

```bash
python3 -m unittest discover -s .agents/skills/hairstyle-reference/scripts -p 'test_*.py' -v
```
