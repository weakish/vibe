type SampleId = "boatman" | "hemwadee" | "thai_man" | "roman_severan" | "hamar";
type WearerId = "bob" | "red" | "salon";

type Sample = {
  id: SampleId;
  name: string;
  meta: string;
  photo: string;
  alt: string;
  sourceLabel: string;
  sourceUrl: string;
  summary: string;
  geometry?: string;
};

type Wearer = {
  id: WearerId;
  name: string;
  meta: string;
  photo: string;
  alt: string;
  sourceLabel: string;
  sourceUrl: string;
  coverage: string;
};

type Limit = readonly [string, string];

const samples: readonly Sample[] = [
  {
    id: "boatman",
    name: "Siamese boatman",
    meta: "Photograph",
    photo: "sources/boatman.jpg",
    alt: "Crop of John Thomson’s photograph of a Siamese boatman, showing a low split top and closely clipped sides.",
    sourceLabel: "Boatman photograph",
    sourceUrl:
      "https://commons.wikimedia.org/wiki/File:Siamese_boatman,_Siam_(Thailand)._Wellcome_L0055805.jpg",
    summary:
      "Two low waves leave a center trough. The temples and the reconstructed nape are clipped close, with a sharp break under the longer top. The photograph is a near-front three-quarter view, so the left side, nape, and rear of the part are inferred.",
  },
  {
    id: "hemwadee",
    name: "Princess Hemwadee",
    meta: "Photograph",
    photo: "sources/hemwadee.jpg",
    alt: "Head crop of the portrait of Princess Hemwadee, with a pale headpiece and very close temples.",
    sourceLabel: "Hemwadee photograph",
    sourceUrl:
      "https://commons.wikimedia.org/wiki/File:Princess_Hemwadee,_daughter_of_King_Chulalongkorn.jpg",
    summary:
      "The portrait shows very close temples. The sheet removes the headpiece and continues that close trim over the crown. The original hides the top, so the crown in the sheet is an inference, not a measured length.",
  },
  {
    id: "thai_man",
    name: "Thai Man",
    meta: "Gouache",
    photo: "sources/thai-man.jpg",
    alt: "Head crop of a gouache of a Siamese man, with two low swept sections over closely clipped sides.",
    sourceLabel: "Gouache on Wikimedia",
    sourceUrl:
      "https://commons.wikimedia.org/wiki/File:Thai_Man_and_Woman_Traditional_Dress_Drawing_c1887.png",
    summary:
      "Two low sections sweep outward from a center dip, with slightly lifted tips, above closely clipped sides. This sheet follows the gouache. The opposite profile and the rear boundary are inferred.",
    geometry: "../outputs/thai_man_4view.png",
  },
  {
    id: "roman_severan",
    name: "Roman Severan",
    meta: "Marble",
    photo: "sources/roman.jpg",
    alt: "Marble portrait head of a woman with a Severan hairstyle, photographed by The Met.",
    sourceLabel: "Met object X.125",
    sourceUrl: "https://www.metmuseum.org/art/collection/search/256758",
    summary:
      "A center part, shallow waves around the ears, a flat oval of braided rows, and a low roll at the nape. The Met photographs show all four angles. How the strands were fastened is inferred from the carving.",
  },
  {
    id: "hamar",
    name: "Hamar",
    meta: "Group photograph",
    photo: "sources/hamar.jpg",
    alt: "The primary subject in David Stanley’s Hamar group photograph, with short copper-colored twists and a blunt fringe.",
    sourceLabel: "Hamar group photograph",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Hamer_Women_(11703445843).jpg",
    summary:
      "Short copper-ochre twists form a blunt fringe and lie close to the head. The smiling person near the lower center, beneath the black-and-red hat, is the primary subject. Both profiles and the back are inferred.",
  },
];

const wearers: readonly Wearer[] = [
  {
    id: "bob",
    name: "Unstyled bob",
    meta: "Thirteen Of Clubs",
    photo: "sources/bob.jpg",
    alt: "Front portrait of the unstyled inverted bob, photographed by Thirteen Of Clubs.",
    sourceLabel: "Bob wearer photos",
    sourceUrl: "https://www.flickr.com/photos/thirteenofclubs/4806338386/",
    coverage: "Front, both profiles, and the back are in the wearer set.",
  },
  {
    id: "red",
    name: "Red pixie",
    meta: "Jamie",
    photo: "sources/red.jpg",
    alt: "Front portrait of the red pixie outdoors in snow, photographed by Jamie.",
    sourceLabel: "Red pixie photos",
    sourceUrl:
      "https://commons.wikimedia.org/wiki/File:Red_Long_Pixie_Cut_%26_Black_Mock_Turtleneck_with_a_Snowy_Background.jpg",
    coverage:
      "The set has a front portrait, a downward-angled profile, and an over-the-shoulder view from another day.",
  },
  {
    id: "salon",
    name: "Short salon cut",
    meta: "Peter & Joyce Grace",
    photo: "sources/salon.jpg",
    alt: "Front portrait of a short textured salon cut, photographed by Peter and Joyce Grace.",
    sourceLabel: "Salon wearer photos",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Ella%27s_New_Do_(4844635385).jpg",
    coverage: "Front, one side, and the back are in the wearer set.",
  },
];

const limits: Partial<Record<`${SampleId}|${WearerId}`, Limit>> = {
  "roman_severan|bob": [
    "Length-dependent study",
    "The sheet shows the intended styling. Check grip and usable length before cutting.",
  ],
  "roman_severan|red": [
    "Length-dependent study",
    "The sheet shows the intended styling. Check grip and usable length before cutting.",
  ],
  "hamar|bob": [
    "Length-dependent study",
    "The sheet shows the intended styling. Check grip and usable length before cutting.",
  ],
  "hamar|red": [
    "Length-dependent study",
    "The sheet shows the intended styling. Check grip and usable length before cutting.",
  ],
  "roman_severan|salon": [
    "Partial study",
    "The photographed back is too short for the braided oval and nape roll. This sheet keeps the waves and the existing short back.",
  ],
  "hamar|salon": [
    "Partial study",
    "This sheet keeps a short twist fringe and a partial crown set. The full side and nape arrangement needs more length.",
  ],
};

const state: { sample: SampleId; wearer: WearerId } = { sample: "boatman", wearer: "bob" };

function byId<T extends { id: string }>(list: readonly T[], id: string | null): T | undefined {
  if (id === null) return undefined;
  return list.find((item) => item.id === id);
}

function readHash(): void {
  if (
    location.hash &&
    !location.hash.startsWith("#sample=") &&
    !location.hash.startsWith("#wearer=")
  )
    return;
  const query = new URLSearchParams(location.hash.replace(/^#/, ""));
  const sample = byId(samples, query.get("sample"));
  const wearer = byId(wearers, query.get("wearer"));
  state.sample = sample ? sample.id : "boatman";
  state.wearer = wearer ? wearer.id : "bob";
}

function writeHash(replace = false): void {
  const next = `#sample=${state.sample}&wearer=${state.wearer}`;
  if (location.hash === next) return;
  if (replace) history.replaceState(null, "", next);
  else history.pushState(null, "", next);
}

function reconstructionPath(sample: Sample): string {
  if (sample.id === "thai_man") return "../outputs/thai_man_painted_4view.png";
  return `../outputs/${sample.id}_4view.png`;
}

function adaptationPath(sample: Sample, wearer: Wearer): string {
  return `../outputs/${sample.id}_${wearer.id}_4view.png`;
}

function sheetSize(sample: Sample, wearer: Wearer | null): readonly [number, number] {
  if (wearer === null && sample.id === "hemwadee") return [1233, 1275];
  return [1254, 1254];
}

function setImage(
  img: HTMLImageElement,
  src: string,
  alt: string,
  size: readonly [number, number],
): void {
  img.src = src;
  img.alt = alt;
  img.width = size[0];
  img.height = size[1];
}

function requiredElement<T extends HTMLElement>(id: string, kind: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof kind)) throw new Error(`missing #${id}`);
  return element;
}

function choiceButton(item: Sample | Wearer): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "choice";
  button.dataset.id = item.id;
  button.setAttribute("aria-pressed", "false");
  const img = document.createElement("img");
  img.src = item.photo;
  img.alt = "";
  img.width = 640;
  img.height = 640;
  const copy = document.createElement("span");
  copy.className = "choice-copy";
  const name = document.createElement("span");
  name.className = "choice-name";
  name.textContent = item.name;
  const meta = document.createElement("span");
  meta.className = "choice-meta";
  meta.textContent = item.meta;
  copy.append(name, meta);
  button.append(img, copy);
  button.addEventListener("click", () => {
    const sample = byId(samples, item.id);
    if (sample) state.sample = sample.id;
    else {
      const wearer = byId(wearers, item.id);
      if (!wearer) throw new Error(`unknown choice ${item.id}`);
      state.wearer = wearer.id;
    }
    writeHash();
    render();
  });
  return button;
}

function buildChoices(): void {
  const sampleRow = requiredElement("samples", HTMLElement);
  const wearerRow = requiredElement("wearers", HTMLElement);
  for (const sample of samples) sampleRow.append(choiceButton(sample));
  for (const wearer of wearers) wearerRow.append(choiceButton(wearer));
}

function updatePressed(): void {
  for (const button of document.querySelectorAll("#samples .choice")) {
    if (!(button instanceof HTMLButtonElement)) continue;
    button.setAttribute("aria-pressed", String(button.dataset.id === state.sample));
  }
  for (const button of document.querySelectorAll("#wearers .choice")) {
    if (!(button instanceof HTMLButtonElement)) continue;
    button.setAttribute("aria-pressed", String(button.dataset.id === state.wearer));
  }
}

function render(): void {
  const sample = byId(samples, state.sample);
  const wearer = byId(wearers, state.wearer);
  if (!sample || !wearer) throw new Error("missing sample or wearer");
  const limit = limits[`${sample.id}|${wearer.id}`];
  const recon = reconstructionPath(sample);
  const adapt = adaptationPath(sample, wearer);

  requiredElement("pair-title", HTMLElement).textContent =
    `${sample.name} on ${wearer.name.toLowerCase()}`;

  const sampleSource = requiredElement("sample-source", HTMLAnchorElement);
  sampleSource.textContent = sample.sourceLabel;
  sampleSource.href = sample.sourceUrl;
  const wearerSource = requiredElement("wearer-source", HTMLAnchorElement);
  wearerSource.textContent = wearer.sourceLabel;
  wearerSource.href = wearer.sourceUrl;

  requiredElement("pair-kind", HTMLElement).textContent = limit ? limit[0] : "";
  requiredElement("pair-status", HTMLElement).textContent =
    `The preview keeps this wearer’s face, hair color, and growth, and fits the reference cut to the hair they have. ${wearer.coverage}`;

  setImage(
    requiredElement("recon", HTMLImageElement),
    recon,
    `Four-view reconstruction of the ${sample.name} hairstyle: front, the subject’s right, the subject’s left, and the back.`,
    sheetSize(sample, null),
  );
  requiredElement("recon-link", HTMLAnchorElement).href = recon;
  requiredElement("sample-summary", HTMLElement).textContent = sample.summary;
  requiredElement("notes-link", HTMLAnchorElement).href = `../outputs/${sample.id}_cut_notes.md`;

  const geometry = requiredElement("geometry-link", HTMLAnchorElement);
  if (sample.geometry) {
    geometry.hidden = false;
    geometry.href = sample.geometry;
  } else {
    geometry.hidden = true;
    geometry.removeAttribute("href");
  }

  setImage(
    requiredElement("adapt", HTMLImageElement),
    adapt,
    `${sample.name} hairstyle adapted to the ${wearer.name.toLowerCase()} wearer, in four labeled views.`,
    sheetSize(sample, wearer),
  );
  requiredElement("adapt-link", HTMLAnchorElement).href = adapt;
  requiredElement("adapt-summary", HTMLElement).textContent = limit
    ? limit[1]
    : "Same wearer in every panel. Only the fasteners needed to hold the cut stay in the frame.";
  requiredElement("adapt-notes-link", HTMLAnchorElement).href =
    `../outputs/${sample.id}_${wearer.id}_adaptation.md`;

  updatePressed();
}

buildChoices();
readHash();
if (!location.hash) writeHash(true);
render();
window.addEventListener("popstate", () => {
  readHash();
  render();
});

// The selected pair is stored in the URL hash. Following this link's
// #demo target would replace that pair.
const skip = document.querySelector(".skip");
if (!(skip instanceof HTMLAnchorElement)) throw new Error("missing .skip");
skip.addEventListener("click", (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
    return;
  event.preventDefault();
  const demo = requiredElement("demo", HTMLElement);
  demo.scrollIntoView();
  demo.focus({ preventScroll: true });
});
