# Pen Pals: Ownerless Snailmail Forwarding Network

## Concept

Pen Pals is a federated, ownerless network for exchanging physical handwritten letters through independent forwarders. The goal is to let people correspond by snail mail while keeping their real names and addresses hidden from each other, and while keeping any single forwarder from knowing both sides of the correspondence.

The idea is strongest where physical mail is scarce or sensitive: people in different prisons, people who need address privacy, and people who simply prefer slow, handwritten correspondence.

## Core idea: two forwarders at a minimum

A participant **A** uses forwarder **a**. Participant **B** uses forwarder **b**.

- A knows only a.
- B knows only b.
- a knows A and b, but not B.
- b knows B and a, but not A.
- Neither forwarder knows both participants.
- The original envelope is discarded; a new envelope is created for the next hop.
- Both forwarders review the letter for safety and for identifying details.
- The letter may be recreated or transcribed when needed, but the program must be honest about mediation and must not let a forwarder impersonate a participant.

Two forwarders is the practical minimum for mutual anonymity. A third forwarder can be added as a neutral blind relay for higher-risk cases, but it adds cost, latency, and another reader.

## Trust and privacy

This is **pseudonymity**, not true anonymity:

- The participant's own forwarder knows their identity.
- The other forwarder does not.
- Prisons, postal staff, and the program may still see the mail.
- Handwriting, paper, postmarks, and personal stories can re-identify people.
- A participant cannot cryptographically prove the other participant wrote a letter.

The program should promise only what it can enforce: identity separation between forwarders, review of mail, and local accountability. It should not promise that a letter was definitely written by the other participant.

## Matching

Matching should be blind and consent-based:

- A gives coarse criteria to a, such as interests or language.
- a asks forwarders it trusts.
- b checks its local candidates and replies only if it has a suitable match.
- b does not expose B's profile to a.
- B must consent before A's letter is sent.
- A can choose whether to continue; B can exit and rematch.

Profiles should be coarse and voluntary. Avoid sensitive background categories that could become proxies for protected traits.

## Forwarder roles

Each forwarder is an independent local service. It may:

- verify its own participants as local law, prison rules, or its own policy requires;
- handle local facility approval and legal compliance;
- review and redact letters;
- print, stamp, and mail letters;
- manage incidents, blocks, and reports;
- set its own prices and service terms with its own participants.

No forwarder should forward mail within its own system by default. The point is to keep two independent reviews and two independent trust domains.

## Federation: no one owns the network

The network is an open protocol, not a company:

- Anyone can run a forwarder instance.
- Anyone can apply to join the network.
- No one is automatically trusted.
- Forwarders choose their peers through allowlists, vouches, and blocklists.
- There is no global profile directory and no global ban list.
- Shared blocklists are advisory, not network law.
- Instance keys provide continuity and authentication, but they are self-sovereign, not a central passport.

The protocol can carry routing, match requests, attestations, and cost metadata. It should not handle payments or centrally moderate content.

## Stamps as credits

Stamps are the simple medium of exchange:

- A sender puts stamps inside the envelope as payment.
- A forwarder can use them for local postage, keep them as collectibles, or pass them to another forwarder who can use them.
- One standard letter equals one standard domestic letter stamp.
- Forwarders exchange stamps bilaterally; there is no central bank or network currency.
- Foreign stamps are reciprocal and collectible tokens. They may not be valid postage in the recipient's country, so the system works best when mail flows are roughly balanced and forwarders trust each other.
- Stamps are cash-equivalent. Secure them, record them, and do not treat them as a reliable global settlement currency.

The stamp system is a mutual-credit layer for a hobby and correspondence network, not a payment processor.

## Who it serves

- People in different prisons who need safe, approved correspondence.
- People who want address privacy or pseudonymity.
- Analog pen-pal hobbyists, language learners, and letter-writing enthusiasts.
- Stamp and postcard collectors who value foreign stamps and postmarks.
- People who want slow, intentional communication instead of feeds and chat.

This is a niche service, not a mass market. The strongest need is prison correspondence; the strongest hobby market is analog pen-pal and collector culture.

## Safety and legal basics

- 18+ only unless a specific youth program has additional safeguards.
- No legal mail, money, photos, contraband, or direct contact information.
- Facility approval and local law govern the incarcerated side.
- Both forwarders review letters; participants must know mediation exists.
- Participants can block, report, exit, and rematch.
- Forwarders can suspend peers and propagate abuse reports.

## Why this is different

Existing services are centralized single-forwarder operations, direct-mail pen-pal sites, or one-hop anonymous remailers. Pen Pals is an ownerless federated network with two-forwarder separation, blind matching, local trust, and stamp-based mutual credit.

## Open questions

- How to handle legal compliance across jurisdictions without central control.
- How to fund prison-side forwarding without charging prisoners.
- How to keep the stamp system balanced across countries.
- How to prevent abuse without turning the network into a centralized moderator.
- How to preserve authenticity when letters are recreated and mediated.

## Transcript

## Transcript

**User**

I'm considering a pen friends app to connect people staying in different prisons. What's your thought?

And is there existing app with the same or similar idea?

**Assistant**

**My honest take: strong human need, weak consumer-app shape.**

I’m reading this as **incarcerated person ↔ incarcerated person**. If you mean outside volunteers writing in, that’s a different market.

The need is real: isolation is severe, and letters are one of the few low-cost, high-dignity ways to connect. But the exact product—prisoners browsing and matching with each other—runs into three walls:

1. **Access.** Most incarcerated people don’t have open internet or app-store access. Tablets are locked down, and contact lists are approved. You can’t assume a smartphone.
2. **Rules.** In the US federal system, inmate-to-inmate correspondence is only permitted in narrow cases: immediate family, or parties/witnesses in a legal action, with possible exceptional approvals under [28 CFR § 540.17](https://www.law.cornell.edu/cfr/text/28/540.17). State systems vary; unauthorized contact can be disciplined. Having a family member manage the profile doesn’t solve this—the correspondence itself is what’s regulated.
3. **Safety and privacy.** Prison is not a neutral social graph. Matching can expose people to enemies, co-defendants, abusers, gang conflicts, or scams. Ordinary mail is screened; a digital platform creates a searchable record. You’d need facility verification, exclusion lists, human moderation, 18+ only, no money requests, and a block/report path—but collecting that data on a vulnerable population is itself a risk.

The lack of a direct competitor is a signal, not just an opportunity. Distribution is controlled by corrections and existing vendors, and both sides are hard to acquire and pay.

**What I’d build instead:** a mail-first, facility-approved correspondence program in one jurisdiction. Prisoners request an intro form by mail; program staff digitize it; a human matches on interests, language, and preferences; first letters go through a PO box; both sides opt in before exchanging direct addresses. No photos or charges by default. The software is a coordinator dashboard and safety workflow, not a prisoner-facing social app. Start with one state/nonprofit/DOC partner and 20–50 people; measure letter exchange, retention, and safety incidents—not recidivism.

**Existing landscape (as of Nov 2026):**

| Segment | Examples | What they do |
|---|---|---|
| Outside-to-inside directories | WriteAPrisoner.com, PrisonPenPals.com, Inmate.com, Friends4Prisoners, PrisonFriendship, Wire of Hope, LttR | Incarcerated people post profiles; outside people browse and write by mail. Closest existing category. |
| Closest app UX | [Beyond Walls Connect](https://apps.apple.com/us/app/beyond-walls-connect/id6799259201) | Browse/filter US inmate profiles, save and report; no direct messaging; correspondence via mail or approved providers. Still outside-to-inside. |
| Send mail/photos | Penmate, Sendline, Pelipost, Flikshop, Pigeonly, TextBehind, Inmate Photos | You already know who you’re writing to; they handle printing, postage, and facility rules. |
| Approved-contact comms | Ameelio, JPay/CorrLinks, GettingOut/myViaPath, Securus, ConnectNetwork | Family/friend communication, not discovery or matching. |

I couldn’t find a mainstream app that matches incarcerated people to each other. That gap is probably explained by the access, rules, and safety walls above.

**Bottom line:** as a venture-backed consumer app, I’d pass unless you already have a corrections or nonprofit partner ready to pilot. As a nonprofit, mail-based peer-correspondence program, it’s worth testing. If you want a startup in this space, the more realistic wedge is outside-to-inside—but that market is crowded and low-trust, so another profile directory won’t win. A safety-first, explicitly platonic, interest-based matching layer with real operations could.

One tactical point: don’t market it as a “social network” or dating app. “Correspondence program” is more accurate and more likely to get institutional approval.

If you tell me the country/state you’re targeting, I can narrow the actual rules and competitors.

**User**

Why you repeated the output twice?

**Assistant**

You’re right to flag it. I only generated one answer, and my transcript shows one final response, so this looks like the terminal/client rendered the same message twice rather than two separate answers. The content was identical, so nothing substantive changed.

No action needed unless it persists after a refresh; if it does, tell me and I’ll look into it. Sorry for the noise.

**User**

Still repeated output. The paragraph "You're right to flag it." (till "so nothing substantive changed") displayed twice. The "No action needed" paragraph displayed once.

**Assistant**

That pattern is a client-side rendering bug, not a second message. I sent one copy of each paragraph; my transcript contains no duplicate. The first paragraph repeating while the second doesn’t suggests the UI repainted the first streamed chunk twice during incremental rendering—often a terminal refresh, scrollback, or partial-output artifact.

I can’t inspect your render buffer from here. Try clearing the screen, resizing the pane, or restarting the TUI. If it persists, tell me the client and version and I’ll help narrow it. I’ll keep replies shorter to reduce the chance of a repaint.

**User**

Client is codex.

**Assistant**

Confirmed—this is a Codex TUI bug, not duplicate model output. It matches [openai/codex#47538](https://github.com/openai/codex/issues/47538), reproduced on `codex-cli 0.169.0`—the version installed here.

What happened: the response stream disconnected after the first paragraph. Codex retried. The TUI didn’t discard the partial first attempt; it appended the retry’s stream, which began again with that same paragraph. That’s why paragraph one appears twice and paragraph two once—that exact pattern is the fingerprint of a mid-stream reconnect.

On a successful retry it usually collapses to one copy, but the duplicate can remain in scrollback. The saved session normally still has one copy, so this is display-only. My earlier “generic repaint” explanation was directionally right but too vague.

Current state: latest stable is still `0.169.0`, the issue is open, and there’s no stable fix to recommend. Clearing scrollback or starting a new session removes the visual artifact; avoiding long responses on a flaky connection makes it less likely. Check for an update later.

<!-- TRANSCRIPT-CONTINUES -->
I'm considering a pen friends app to connect people staying in different prisons. What's your thought?

And is there existing app with the same or similar idea?

**My honest take: strong human need, weak consumer-app shape.**

I'm reading this as **incarcerated person ↔ incarcerated person**. If you mean outside volunteers writing in, that's a different market.

The need is real: isolation is severe, and letters are one of the few low-cost, high-dignity ways to connect. But the exact product—prisoners browsing and matching with each other—runs into three walls:

1. **Access.** Most incarcerated people don't have open internet or app-store access. Tablets are locked down, and contact lists are approved. You can't assume a smartphone.
2. **Rules.** In the US federal system, inmate-to-inmate correspondence is only permitted in narrow cases: immediate family, or parties/witnesses in a legal action, with possible exceptional approvals under [28 CFR § 540.17](https://www.law.cornell.edu/cfr/text/28/540.17). State systems vary; unauthorized contact can be disciplined. Having a family member manage the profile doesn't solve this—the correspondence itself is what's regulated.
3. **Safety and privacy.** Prison is not a neutral social graph. Matching can expose people to enemies, co-defendants, abusers, gang conflicts, or scams. Ordinary mail is screened; a digital platform creates a searchable record. You'd need facility verification, exclusion lists, human moderation, 18+ only, no money requests, and a block/report path—but collecting that data on a vulnerable population is itself a risk.

The lack of a direct competitor is a signal, not just an opportunity. Distribution is controlled by corrections and existing vendors, and both sides are hard to acquire and pay.

**What I'd build instead:** a mail-first, facility-approved correspondence program in one jurisdiction. Prisoners request an intro form by mail; program staff digitize it; a human matches on interests, language, and preferences; first letters go through a PO box; both sides opt in before exchanging direct addresses. No photos or charges by default. The software is a coordinator dashboard and safety workflow, not a prisoner-facing social app.

**Existing landscape (as of Nov 2026):**

| Segment | Examples | What they do |
|---|---|---|
| Outside-to-inside directories | WriteAPrisoner.com, PrisonPenPals.com, Inmate.com, Friends4Prisoners, PrisonFriendship, Wire of Hope, LttR | Incarcerated people post profiles; outside people browse and write by mail. Closest existing category. |
| Closest app UX | [Beyond Walls Connect](https://apps.apple.com/us/app/beyond-walls-connect/id6799259201) | Browse/filter US inmate profiles, save and report; no direct messaging; correspondence via mail or approved providers. Still outside-to-inside. |
| Send mail/photos | Penmate, Sendline, Pelipost, Flikshop, Pigeonly, TextBehind, Inmate Photos | You already know who you're writing to; they handle printing, postage, and facility rules. |
| Approved-contact comms | Ameelio, JPay/CorrLinks, GettingOut/myViaPath, Securus, ConnectNetwork | Family/friend communication, not discovery or matching. |

I couldn't find a mainstream app that matches incarcerated people to each other. That gap is probably explained by the access, rules, and safety walls above.

**Bottom line:** as a venture-backed consumer app, I'd pass unless you already have a corrections or nonprofit partner ready to pilot. As a nonprofit, mail-based peer-correspondence program, it's worth testing. If you want a startup in this space, the more realistic wedge is outside-to-inside—but that market is crowded and low-trust, so another profile directory won't win. A safety-first, explicitly platonic, interest-based matching layer with real operations could.

One tactical point: don't market it as a "social network" or dating app. "Correspondence program" is more accurate and more likely to get institutional approval.

If you tell me the country/state you're targeting, I can narrow the actual rules and competitors.

Why you repeated the output twice?

That pattern is a client-side rendering bug, not a second message. I sent one copy of each paragraph; my transcript contains no duplicate. The first paragraph repeating while the second doesn't suggests the UI repainted the first streamed chunk twice during incremental rendering—often a terminal refresh, scrollback, or partial-output artifact.

I can't inspect your render buffer from here. Try clearing the screen, resizing the pane, or restarting the TUI. If it persists, tell me the client and version and I'll help narrow it. I'll keep replies shorter to reduce the chance of a repaint.

Client is codex.

Confirmed—this is a Codex TUI bug, not duplicate model output. It matches [openai/codex#47538](https://github.com/openai/codex/issues/47538), reproduced on `codex-cli 0.169.0`—the version installed here.

What happened: the response stream disconnected after the first paragraph. Codex retried. The TUI didn't discard the partial first attempt; it appended the retry's stream, which began again with that same paragraph. That's why paragraph one appears twice and paragraph two once—that exact pattern is the fingerprint of a mid-stream reconnect.

On a successful retry it usually collapses to one copy, but the duplicate can remain in scrollback. The saved session normally still has one copy, so this is display-only. My earlier "generic repaint" explanation was directionally right but too vague.

Current state: latest stable is still `0.169.0`, the issue is open, and there's no stable fix to recommend. Clearing scrollback or starting a new session removes the visual artifact; avoiding long responses on a flaky connection makes it less likely. Check for an update later.

Back to the pen friend idea. The mail is exchanged via the traditional mail (snailmail), forwarding via someone or some organization outside the wall. It will be anonymous, and the mail will be reviewed by both the forwarder to ensure there is no identifiable personal information. The app is used by the forwarders.

This is the first version I'd actually consider piloting. It fixes the two biggest problems: incarcerated people don't need devices, and a human layer can screen for safety. But I'd change "anonymous" to **pseudonymous**, and I'd make **one organization the clearinghouse**, not two independent forwarders.

**Anonymity is the wrong promise.** Anonymous *to each other* is the right goal. Anonymous to the program or the prison is not workable: the prison sees the envelope and screens ordinary mail, and the program needs real identities to verify eligibility, screen conflicts, and act on threats. Handwriting, facility details, and personal stories can re-identify people anyway. Promise: "We remove direct identifiers and use pseudonyms. We know who you are; the facility may too." Don't promise more.

**Use one clearinghouse.** If two forwarders each see half the identity, neither can screen for co-defendants, enemies, victims, or no-contact orders. Redaction standards will drift, and the chain of custody gets weaker. One organization, one PO box, one identity layer, one review standard. Local volunteers can help, but under the same policy—not as independent mail handlers.

**Make the program the sender of record.** Don't forward the original letter with redactions. Receive it, transcribe/retype it, and send a new letter from the program. That reduces handwriting re-identification and avoids ambiguity about tampering with mail. The recipient's prison will see the program's return address; that's unavoidable. Get written facility approval and know whether they treat it as third-party correspondence. In the US federal system, inmate-to-inmate mail is restricted under [28 CFR § 540.17](https://www.law.cornell.edu/cfr/text/28/540.17), and state systems vary. A program that hides its purpose will get shut down.

**Operational rules I'd bake in:**
- 18+ only; verified identity and facility; written informed consent.
- No legal mail, money, photos, enclosures, stamps, or direct contact info.
- Conflict screening: same facility, co-defendants, known enemies, no-contact orders, victim/witness issues.
- Two-person review for redaction and high-risk content; trained reviewers; escalation for threats, self-harm, contraband, gang communication, and witness intimidation.
- A clear reporting policy: what gets reported to authorities, and what doesn't. Participants must know before they write.
- Data minimization: encrypt letters, restrict access, delete content after delivery where possible, keep only audit metadata. The program is a new surveillance point—treat that as a liability.
- AI can flag names/addresses, but humans make the final call.

**The forwarder app** is case management for a mailroom, not a social network: intake and verification, pseudonymous IDs, matching, mail routing and chain of custody, redaction checklists and versioning, conflict checks, delivery tracking, exception handling, incident reports, access controls, retention/deletion, and metrics. It should make human review faster and auditable, not automate trust.

**Business reality:** manual review is labor-intensive. Don't charge incarcerated people per letter. Fund it through grants, a nonprofit, or a DOC contract. Pilot with one state/facility and 20–50 people; measure delivery rate, turnaround, retention, safety incidents, and participant-reported isolation—not recidivism. If you want a software business, sell this workflow to existing pen pal nonprofits and DOC programs rather than running the mailroom yourself.

**The make-or-break question** is not UX. It's: will the target facility deliver a letter from your program to an inmate when the original author is another inmate, and what sender/identity disclosures will it require? Get that answer in writing before building.

Verdict: worth a pilot as a supervised, pseudonymous, mail-based program with a corrections or nonprofit partner. Without that partner and legal review, I wouldn't build it. The app is supporting infrastructure; the product is trust and operations.

It can be semi-anoymous. Prisoner A and B use different forwarders a and b, A only knows a, B only knows b, a knows A and b but not B, b knows B and A but not a. The letter will be reviewed by both a and b but the original envelope will be discarded.

Your model is close, but as written it has a leak: **b knows A and B**, so b can link both prisoners. That defeats the two-forwarder design. The symmetric version is stronger:

```
A — a — b — B

a knows A and b, but not B.
b knows B and a, but not A.
```

Neither forwarder knows both prisoners; they know each other for routing. If the asymmetry is deliberate—a knows b but b doesn't know a—explain what threat it addresses. It adds little and creates real operational problems: b can't authenticate a, coordinate exceptions, or return mail. If b must stay blind to a, use a blind PO box plus a shared routing code; otherwise mutual knowledge between forwarders is simpler and safer. The important secret is the **prisoners' identities**, not the forwarders'.

**What this actually protects:** A's identity from b, and B's identity from a—assuming no collusion, no content leaks, and no central operator who sees both sides. It does **not** protect either prisoner from their own forwarder, the app operator, the prison, or legal process. Both forwarders review the content, so both see the conversation. "Original envelope discarded" removes metadata, not identifying details in the letter. This is pseudonymity, not anonymity.

**Workflow I'd use:**
1. A sends to a.
2. a logs minimal receipt metadata, destroys A's original envelope, transcribes/redacts the letter into a clean copy, assigns a case code, and sends it to b.
3. b reviews the **redacted clean copy**, applies a second redaction pass, and sends it to B.
4. Reverse the process for B → A.

Never let b see A's original envelope, handwriting, postmark, or return address. Never forward the original letter; recreate it. The second reviewer should see the first reviewer's clean copy, not the original—otherwise the first redaction is pointless.

**Keep the identity layer separate from the content layer.** The identity custodian knows A and B and their facilities; content reviewers see only case codes and pseudonyms. The app should enforce that with role-based access, audit logs, encryption, retention limits, and a rule that contraband/threat evidence is preserved rather than shredded. If a and b share one central app, the operator can see both sides; treat that operator as a trusted third party and say so.

**The prison-facing reality doesn't change.** The facility still sees the program's envelope and screens the contents. The program must be the sender of record and approved; it cannot hide from the prison. Cross-inmate correspondence rules still apply—US federal rules are narrow under [28 CFR § 540.17](https://www.law.cornell.edu/cfr/text/28/540.17), and states vary. The make-or-break question remains: will the facility deliver a letter from your program when the original author is another inmate, and what sender/identity disclosures will it require?

**Verdict:** this is a viable pilot—if you fix the topology to the symmetric version, keep identities out of the content-review layer, and get facility approval. Call it **pseudonymous** or **identity-protected**, not anonymous. Start manually with 10–20 pairs in one facility; the app should encode the mailroom protocol after the protocol works, not before.

Yeah, there is a typo, it should be b knows B and a but not A. Only A-a and b-B need physical mail, and if the original letter need to be recreated, then a-b can be digital. Whether a and b will disclose that they are not the original author depends on a and b themselves. A can never know if the letter really comes from B, or is actually written by b or a.

Agree on the corrected graph: `A — a — b — B`, where a knows A and b, b knows B and a, and neither knows the other prisoner. That's a coherent two-hop relay. Disagree on leaving disclosure to a and b: that should be a single program-wide policy, not an individual choice.

**What you've designed is pseudonymity, not authenticity.** A and B each trust their own forwarder, but neither can verify the other prisoner wrote the letter. a or b can alter, forge, delay, or drop letters. If a and b collude, they can link A and B. If the app is centralized, the operator can link them too. That's inherent to the model—not necessarily fatal, but it changes the product.

If A may be receiving something b wrote while thinking it's from B, that's deception unless A was told mediation is possible. A "pen friend" relationship implies the other person is the author. I'd make this a condition of participation:

> Letters are relayed and transcribed by the program. Content is unchanged except for redactions. Forwarders may not write on behalf of participants. We cannot guarantee authorship beyond our chain of custody.

Then A and B can consent. If a forwarder wants to write a note, it must be clearly labeled as a note from the forwarder—not mixed into the participant's letter.

**Preserve as much authenticity as the format allows.** If the physical letter is recreated, have a scan the original handwriting and send the image to b; b prints it and mails it. A then sees B's handwriting, which is harder to forge and preserves more of the human presence. If a facility requires typed mail, use a faithful transcription with a visible label: "Transcribed by the program from an original letter; redactions only." Don't let "recreate" become "rewrite."

**Operational rules I'd enforce centrally:**
- Uniform disclosure to both participants before matching.
- Forwarders may transcribe, translate with a label, and redact; they may not add, remove, or invent substantive content.
- Two-person review for redaction; audit samples; removal for violations.
- No legal mail, money, photos, enclosures, or direct contact info.
- Clear incident/reporting policy; participants know reviewers read the mail.
- Minimal metadata; encrypted a–b transfer; delete content after delivery where possible. If the app operator can see both sides, say so.

**The digital middle is the weak link.** If a–b is email or a central app, the operator sees content and metadata. Use end-to-end encrypted transfer if you don't want that; otherwise treat the operator as a trusted third party. The prisons also still see the endpoint mail, and the digital middle is invisible to them—so get written approval from both facilities and disclose the network. Hiding the relay from corrections is a good way to get shut down.

**Verdict:** this is viable as a **mediated, pseudonymous correspondence program**—not as a direct prisoner-to-prisoner pen-friend network. The honest promise is "safe, facilitated correspondence," not "you are definitely writing to B." If that's acceptable, pilot it manually with 10–20 pairs, one facility pair, before building the app. The app's job is to enforce roles, labels, audit, and routing—not to create trust it can't technically guarantee.

Agree with the end to end encryption communication between a and b. But other things can not be enforced. If a send a scan of the original handwriting of A to b, then that may reveal the identity of A to b.

You're right—scanning the original handwriting conflicts with keeping A's identity from b. Handwriting, paper, postmark, phrasing, and local references are all identifying. If anonymity from b is a hard requirement, **drop the scan and use a faithful transcription**. That means giving up the main authenticity signal; be explicit about that tradeoff.

This is the core constraint: in your architecture, you can have **pseudonymity** or **verifiable authorship**, but not both. Without a device/key held by B, or forwarding the original physical letter, A cannot verify that B wrote the letter. a and b can always forge, alter, delay, or drop content. E2E encryption protects the a–b link from the network and the app operator; it does **not** protect A from a or b.

So I'd separate what the app can enforce from what it can only govern:

| Property | Enforceable? | How |
|---|---|---|
| Confidentiality of a–b transfer | Yes | E2E encryption |
| Role separation: a can't see B, b can't see A | Partly | access control, case codes, no identity in content |
| Faithful transcription | No | contract, attestation, audit, termination |
| Authorship by B | No | impossible without keys or physical original |
| No impersonation | No | policy and consequences, not technical proof |
| Disclosure of mediation | No | make it a condition of participation |
| Facility approval | No | external written approval |

The app can require a checkbox attestation before each send—"I transcribed this faithfully and added no content"—and keep an audit log. That's not proof, but it creates accountability and a basis for removal. Random audits, two-person review, and a written operating agreement between a and b are the realistic controls. If a and b are independent organizations, you cannot technically stop them colluding or writing letters themselves.

**What I'd change in the product promise:** don't call it direct prisoner-to-prisoner pen friends. Call it **facilitated, pseudonymous correspondence**. Tell participants up front:

> Your forwarder knows you. The other forwarder does not know your identity. Letters are transcribed by the program; content is not independently verified. We cannot guarantee the other person wrote every word. Forwarders may not add content, but this is a trust and audit obligation, not a technical guarantee.

That is honest, and A can decide whether that's acceptable. Optional disclosure by a and b is not acceptable—uniform disclosure should be a condition of participation.

If authenticity matters more than anonymity, the architecture has to change: B needs a key/device to sign letters, or the original physical letter must be forwarded unaltered. Both conflict with your anonymity goal. Pick which property is primary and don't promise both.

Do the prison operators of A and B need to know the identity of both A and B by regulation?

No universal answer—it depends on the country, state, and facility. But for the US federal system, the practical answer is **yes, effectively**: an approved A–B correspondence requires both institutions to know who the other inmate is.

Under [28 CFR § 540.17](https://www.law.cornell.edu/cfr/text/28/540.17), inmate-to-inmate correspondence is limited to immediate family or legal parties/witnesses, with possible exceptional approval. The rule then requires:

- approval by the appropriate unit manager at **each** institution, or the wardens of **both** institutions if one is non-federal or approval is exceptional; and
- staff at the **sending and receiving institutions** may inspect and read the correspondence.

The regulation doesn't use the sentence "both prisons must know both identities," but the approval and inspection scheme functionally requires it. Each approval authority has to know who the other confined person is and where they are housed. A blanket approval of "some anonymous prisoner at another facility" is not what the rule contemplates.

State systems vary. Many require prior approval and disclosure of the other confined person. Indiana, for example, requires prior Department approval and a "Request to Correspond with Another Confined Person" form directed to the warden or designee; the inmate must establish that the exchange is in the best interests of both confined persons and the facilities. Some states are stricter; some may allow program-level arrangements. You have to check both facilities' rules.

The key distinction for your design:

| Legal framing | What the facilities know |
|---|---|
| **A–B inmate correspondence** | Both facilities approve the pair; each effectively knows the other inmate's identity. |
| **Program-to-inmate correspondence** | Each facility knows its own prisoner and the program; the other prisoner may be hidden. |
| **Program as a cutout for A–B mail** | Likely treated as circumvention if discovered; mail may be rejected and the prisoner disciplined. |

So you can hide A from b and B from a, but you probably **cannot** hide B from A's prison and A from B's prison while relying on the approved inmate-to-inmate pathway. If you want the facilities to know only their own prisoner plus the program, you need explicit written approval for that program-level model from both facilities—not an assumption. The program's return address will be visible on the envelope anyway; truly anonymous mail is likely to be rejected.

Bottom line: assume both facilities need to know both identities for a lawful A–B correspondence. If they don't, you're likely outside the approved pathway unless a specific DOC has authorized a program-level exception. Get local counsel and written facility approval before building around it.

Since this will be a world wide app, the app itself cannot handle all the country, state, and facility. So I think this need to be left to the forwarder, if is required by regulation.

Agree with the architecture: facility-level compliance should be federated to local forwarders. A worldwide app cannot encode every prison's mail rules. **Disagree with the liability conclusion** that the app can therefore be hands-off. "Leave it to the forwarder" works only if the platform becomes a trust registry and sets baseline rules—not a blind switchboard.

The distinction:

| Platform owns | Forwarder owns |
|---|---|
| Vetting and contracting forwarders | Local legal entity and facility relationships |
| Supported-jurisdiction registry and gating | Facility approvals and participant eligibility |
| Baseline global policies | Local mail handling, review, redaction |
| Data protection, E2E, security, retention | Local reporting obligations and staff training |
| Incident intake, audit, suspension | Local identity verification and consent |
| Payment/sanctions checks if applicable | Local counsel and regulatory compliance |

**Why the platform can't fully outsource it:**
- If you match, curate, set rules, and take a fee, you may be more than a passive conduit. The more control you exercise, the more responsibility you may have.
- "Worldwide" triggers privacy, intermediary-liability, sanctions, child-safety, and data-transfer issues that vary by market. Your role—host, marketplace, joint controller, or software vendor—matters.
- Individual volunteers are not an accountability layer. A forwarder should be a legal entity with insurance, references, training, background checks, and a written operating agreement.
- One bad forwarder can destroy trust in the whole network. The platform needs the ability to suspend a forwarder and stop matching in that jurisdiction.

**What "delegated compliance" should mean in practice:**
- Only onboard legal entities, not anonymous individuals.
- Maintain a registry keyed to **facility location**, not the forwarder's location. Both endpoint jurisdictions must be supported.
- Require forwarders to attest that required approvals exist before a match or batch is allowed. "No approval needed" should require a jurisdiction-level assessment, not just a checkbox.
- Audit samples, handle complaints, and suspend first, investigate second.
- Enforce baseline prohibitions globally: 18+, no legal mail, no money, no photos, no direct contact info, no minors.
- Keep A–B data E2E encrypted; minimize metadata; use DPAs and clear retention rules.
- Do not allow a forwarder in a permissive country to serve a facility in a restrictive one as a workaround. The facility's rules control.

**If you truly want to be hands-off, change the business model:** license the software to local forwarders/nonprofits. Each runs its own instance and matching pool; you're a software vendor, not the network operator. That reduces your operational liability surface, but also gives up the global network effect. If you operate the global matching network, you are the operator and cannot fully delegate the trust layer.

**Launch strategy:** build globally, launch corridor-by-corridor. Pick one country/state pair with a real forwarder and written facility approval. A worldwide waitlist is fine; worldwide matching on day one is not.

Bottom line: **federated compliance, not outsourced compliance.** The app doesn't need to know every facility rule; it needs to know which forwarder is approved for which facility, require evidence, and block everything else. That's the minimum defensible model.

Still too many work. Your suggestion that each forwarder run their own instance of software is a good idea. But they can still form a federated network, similar to Mastodon. And no one owns the network.

Yes—federated self-hosted instances are a better fit than a single global operator. But "no one owns the network" is not the same as "no one has responsibility." Each instance operator is still the legal/operational controller for its data, prisoners, forwarders, and mail. The protocol and software still need a steward for security, interoperability, branding, and abuse response.

The right model is **permissioned federation**, not Mastodon-style open federation. Mastodon is public-by-default and anyone can join; that would be dangerous here. A malicious instance could invent prisoners, scrape profiles, or send abusive mail. Instances should manually allowlist peers, exchange signed instance keys, and be able to revoke or block each other. Think **federated private clubs or email relays**, not a public social network.

| Layer | Who owns it |
|---|---|
| Prisoner identities, forwarders, mail, local compliance | Each instance/forwarder |
| Server hosting, backups, staff, incident response | Each instance/forwarder |
| Protocol spec, reference software, security fixes | Foundation/maintainers |
| Trust/allowlist decisions | Each instance, via web of trust |
| Brand and "certified instance" mark | Foundation/trademark holder |
| The network itself | No one |

**What federation actually requires:**
- Each forwarder runs an instance and holds only its own prisoner identities.
- Instances exchange signed, E2E-encrypted messages; no central PII directory.
- Match requests go only to trusted peer instances—no global search or public profile pool.
- Each instance keeps its own blocklist; shared blocklists are voluntary.
- A lightweight foundation or maintainer group owns the spec, reference implementation, security response, and trademark—not the network.
- Instances can fork or leave without killing the network.

**The hard parts are not hosting:**
- **Trust/Sybil resistance:** manual allowlists, instance key verification, audits.
- **Discovery:** introductions between trusted instances, not a global directory.
- **Revocation:** no central authority, so peer notifications and blocklists must work.
- **Moderation:** each instance moderates its own users; reports and blocks propagate.
- **Legal:** each instance is a data controller/operator; cross-border transfers and facility approvals remain local problems.
- **Sustainability:** who pays for protocol maintenance, security audits, and docs? A foundation, grants, or instance support contracts.

**If you want to reduce forwarder workload, offer a managed appliance or hosting cooperative**—a one-click instance with updates, backups, mailroom workflow, and compliance templates. Each forwarder still owns its instance and data, but doesn't need a sysadmin.

Verdict: build the federated network, but make it permissioned and governed just enough to survive. Start with two or three trusted instances, manual federation, no public directory. Automate only after the trust model works. This is the right way to be global without being a global operator.

Why it cannot be a open one? Anyone can join.

It can be **open-source**, **open-protocol**, and **open to new forwarders applying**. It cannot be **open-federated** in the sense that any instance is automatically trusted. The unit of trust is the operator, not the software.

| Open layer | Safe here? |
|---|---|
| Anyone can read/run the software | Yes |
| Anyone can implement the protocol | Yes |
| Any legitimate forwarder can apply | Yes, with verification |
| Any instance is auto-accepted into federation | No |

The failure mode is concrete. A malicious instance joins. It invents a prisoner profile, matches with A, and gains A's trust. It extracts personal details, sends threats, arranges contraband, or publishes A's identity. A's prison sees unauthorized contact; A loses mail privileges or faces discipline. A's instance can block the malicious one afterward, but the harm is already done. The attacker can rejoin under a new domain and key. Because letters are E2E encrypted, no central moderator can catch it. Because no one owns the network, no one can revoke the bad instance globally.

Open federation also creates **more work**, not less. Every instance still has to vet peers, handle abuse reports, detect fake instances, manage legal requests, and defend against spam. You've moved the gatekeeping from one central place to many small forwarders—the operators least equipped to do it. Permissioned federation makes trust explicit and reduces that work.

Mastodon is not actually "anyone is trusted." Instances block and defederate all the time. Email is open, and spam is the result. For a public social network, a bad peer is a nuisance you can block. For prisoners, a bad peer is a safety, legal, and physical-risk incident. The cost of a false accept is much higher than the cost of a false reject.

What I'd build instead:

- **Open source and open protocol.** Anyone can audit, fork, and implement.
- **Transparent admission.** Any legitimate forwarder can apply; not every instance is auto-trusted.
- **Probationary federation.** New instances start with limited matching and need vouches from existing instances.
- **Signed instance keys** and peer verification.
- **Baseline policies** accepted before federation.
- **Voluntary shared blocklists** and revocation notices.
- **Web of trust**, not a central gatekeeper. No one owns the network; instances own their trust decisions.

So the answer is: **open to join, not open to trust.** Anyone can run the software; not anyone can federate by default. If you insist on automatic trust for every instance, you're building an anonymity network, not a safe pen pal service. Those are different products.

"A malicious instance joins. It invents a prisoner profile, matches with A, and gains A’s trust." How can the malicious instance reach A? A is behind a. If the malicious instance can reach A, then it's a's fault.

You're right. In a permissioned, direct-peer federation, M cannot reach A unless a lets it in or a trusts someone who relays it. My example assumed open federation or transitive trust. That was too loose.

Reachability paths for M:

- **a auto-accepts all instances** → open federation → M reaches A.
- **a accepts transitive peers from b** → b's trust decisions become a's.
- **a imports profiles from a shared pool/directory** → M can inject fake profiles.
- **a is compromised or malicious** → A is compromised regardless of federation.
- **M sends physical mail directly or socially engineers A** → outside the app.

If none of those apply, M can't reach A. So "it's a's fault" is correct—and that's the point of the architecture. Trust decisions and liability live at the instance that owns the mailbox.

The design rule becomes: **open ecosystem, permissioned mailbox.**

- Anyone can run an instance and apply to join the network.
- a explicitly allowlists peers; no auto-federation.
- No transitive match routing by default; if a accepts b's introductions, a is trusting b's vetting.
- No global profile pool; match requests go only to direct, trusted peers.
- Signed instance keys, default-deny, blocklists, revocation.
- New instances start probationary or need vouches.

This preserves what you want: no central owner, anyone can participate, censorship resistance. It just doesn't give an unknown instance automatic access to A's mailbox.

Residual risks remain: a may be small or naive; b may relay M; a may be compromised; the network's reputation can suffer if a bad instance harms someone elsewhere. The platform can reduce that work with a default-deny peer list, vouching, audit templates, shared blocklists, and signed instance identities—but it cannot make a's trust decisions for it.

Also, if a is malicious, M isn't needed: a already knows A's identity and handles A's mail. Federation security ultimately depends on the local forwarder. That's inherent in your model, not a federation flaw.

So: **anyone can join the network; no one can join A's mailbox without a's consent.** That's the correct version of "open."

I still do not get your idea. A cafe is a public space, anyone can go to the cafe, but you can go to the cafe does not mean that you can talk to anyone in the cafe or at least every one in the cafe will talk to you.

We agree more than it seems. Your cafe analogy is exactly the right model. The distinction is between **"anyone can enter the cafe"** and **"anyone can sit at your table and talk to you."**

Mapping it:

| Cafe | Federation |
|---|---|
| Anyone can open or enter a cafe | Anyone can run or join an instance |
| Cafe has house rules | Instance has policies |
| You choose who sits at your table | a chooses which peers can match with A |
| Cafe can eject a harasser | a can block/defederate |
| Cafes can affiliate with each other | Instances federate by mutual agreement |
| No one owns all cafes | No one owns the network |
| A stranger can enter and approach you | A malicious instance can join and send a request |
| You can say no or ignore | a can reject the request |

So M can join the cafe. It cannot sit at A's table unless a seats it. If a auto-seats every stranger, that's a's policy and a's fault. That's exactly your point, and I agree.

The only place the cafe analogy breaks is that **A can't easily walk away**. In a cafe, you can ignore a stranger or leave. In prison mail, the letter is delivered, staff may read it, and A may face consequences before a can block the sender. That's why I'd make a's default "no," not "everyone gets a seat." The cafe can be public; the table is by invitation.

I think the confusion is semantic. "Open" can mean:

- **Open to join:** anyone can run an instance. Good.
- **Open to federate:** any instance can exchange messages with any other by default. Risky here.
- **Open to deliver:** any instance can put a letter in A's mailbox without a's consent. Bad.

I'm recommending "open to join, consent to deliver." You're describing a public cafe where people still choose whom to talk to. That's the same thing. The protocol just needs to make the table choice enforceable—signed peers, default-deny, allowlists, blocklists—so a doesn't have to manually fend off every stranger.

Mastodon is actually closer to a chain of cafes than one global room: instances choose whom to federate with, and can defederate. It's not a single public square where every message reaches everyone. That's the model I'd copy.

First, a will reject all requests from the forwarder m if a does not trust m; second, even if a decided to forward letters from m, a still check all letters forwarded by m.

Yes—that's the model. M can join the network, but it can't reach A unless a trusts it; even then, a reviews every letter. So M reaches a's moderation queue, not A's mailbox. That's open ingress, moderated delivery. The cafe analogy: M can enter the cafe and hand a letter to the host; the host reads it and decides whether to pass it to A. Fine.

What a's review solves:

- Direct injection into A's mailbox
- Obvious threats, scams, identifiers, contraband instructions
- Spam and low-quality content
- A malicious peer impersonating a legitimate peer at the network layer

What it doesn't solve:

| Risk | Does a's review solve it? |
|---|---|
| M invents a fake prisoner and writes plausible letters | No—a can't verify B's authorship |
| M lacks local facility approval | No—a needs m's attestation and jurisdiction check |
| M floods a with volume | No—needs quotas, rate limits, block |
| M learns A's profile from match requests | No—minimize metadata |
| a misses something harmful | No—a bears the review risk |
| a is compromised or lazy | No—A trusts a |

The important residual risk is **forged authorship and manipulation**. a can check a letter for abuse, but it cannot prove B wrote it. If m is malicious, m can invent a prisoner and write a convincing letter. a's review may pass it. So a still has to trust m as an organization, not just approve each letter.

Also, once a reviews and forwards content, it is not a passive conduit—it is a moderator with actual knowledge. That may increase its legal responsibility for what it lets through. It needs a policy, training, logging, and local counsel.

So the design is sound if:

- a vets m at the peer/entity level, not just per letter.
- a has the capacity to review everything; otherwise it becomes the bottleneck.
- a can rate-limit and block.
- a requires m to attest local approval and identity verification.
- a minimizes what it shares with m.

The label doesn't matter much. If "open" means anyone can submit, fine. Delivery is still moderated. The trust boundary is a's decision to federate with m and a's review process. That's local responsibility—exactly what you want.

Yes, local decision because no one owns the network. No single entity can decide who can join the network and who should be blocked (but a forwarder can set some filters, e.g. any forwarder blocked by at least 5 forwarders or any forwarder blocked by forwarders I trust. "M learns A's profile": acutally the profile is anonymous, when A asks a to forward a letter, A can require A forwarding a letter to someone who have some common interests and backgroud, say "someone who like rock climbing and is fluent in English", and a can broadcast this to forwarders a trusts. Assuming a and b is mutually trusted, and b thinks B is a suitable candicate, b can say "you can forward the letter to me", a cannot view B's profile in this matching process.

Yes—this is a coherent **blind-match protocol**, and I like it better than profile browsing. A never sees B's profile; b never sees A's identity; neither forwarder sees both prisoners. The match is mediated by local trust.

The flow:

```
A -> a: "match me with someone who likes rock climbing and speaks English"
a -> trusted peers: anonymized match request
b -> a: "I have a suitable candidate" + attestations
a -> b: A's letter (only after B consents)
b -> B: letter
```

That protects A from b and B from a. It also avoids a global profile directory. The cost is that **a can't verify the match or B's identity**; a relies on b's attestation. That's acceptable if a vets b as an organization, not just each letter.

A few design details I'd add:

- **"Anonymous profile" is really pseudonymous.** "Likes rock climbing and is fluent in English" may identify A in a small population. Keep criteria coarse, voluntary, and minimal. Avoid "background" unless you define it narrowly; it can become a proxy for race, religion, class, or other protected traits.
- **A's criteria leak to every peer a broadcasts to.** Limit fan-out, use coarse tags, and don't broadcast sensitive details. The more peers, the more metadata exposure.
- **b sees A's letter before B does.** b can use that content to infer or manipulate. a should review/redact before sending, and a must trust b. This is inherent.
- **b must have B's consent before A's letter is sent.** "I have a candidate" is not consent. b should confirm B is willing and eligible, then a forwards.
- **a can't independently verify B is 18+, facility-approved, or conflict-free.** b must attest. If b lies, a bears the risk. Put that in the operating agreement.
- **a should not reveal A's identity to b**, and b should not reveal B's profile to a. The protocol should enforce that structurally, not just by policy.

On blocking: "blocked by at least 5 forwarders" is gameable and can become a de facto global ban without due process. I'd make it **trust-weighted and advisory**:

- "Blocked by at least 5 forwarders I trust" is better than a raw count.
- A raw count can be Sybil-attacked by fake instances or used to isolate a legitimate forwarder.
- Make shared blocklists inputs to a's decision, not automatic network-wide bans.
- Require instance keys and legal-entity verification so creating five identities has a cost.
- Give blocked forwarders a way to appeal to peers. No central authority means reputation is social; transparency matters.

The matching protocol can be simple at first: a sends coarse criteria to trusted peers; b checks locally and responds with "candidate available" plus attestations, not a profile. If multiple peers respond, a chooses by trust policy, first response, or random—A can't compare profiles, which is the privacy tradeoff. If you later want A to choose among candidates, b can send a short anonymous introduction, but that starts to become a profile again.

Verdict: this is workable, and it keeps the network ownerless. The security boundary is a's decision to trust b and b's decision to verify B. The main risks are criteria leakage, b's forgery/manipulation, raw block-count gaming, and b seeing A's letter. Address those, and the blind-match model is sound enough for a manual pilot.

"Require instance keys and legal-entity verification so creating five identities has a cost." Still not necessary. Again, no one owns the network. a and b will check that if they think it is necessary. It's like anyone can go to an Irish pub and claim that they are Irish and the pub will not check their passport at the entrance. But whether other Irish people believe this claim is another thing. Actually, those Irish people may already know each other before they went to the Irish pub.

Fair—I agree with the Irish pub model: open entry, local belief, no central passport check. I was conflating two things:
1. Network membership: permissionless. No central authority.
2. Identity continuity: keys. Not a gatekeeper; a way to recognize the same instance. Like a face in the pub. Self-generated, verified peer-to-peer. No CA.
3. Legal-entity verification: optional/local. If a wants recourse/contract, it asks; if not, it accepts risk.
4. Reputation: local web of trust. No global ban. Shared blocklists advisory.

Without keys, an instance can impersonate b and a can't tell. That's not about trusting b's legitimacy; it's about recognizing the same actor. You can use keys without any central owner. If a and b already know each other, exchange fingerprints out-of-band. If they don't, vouch through trusted peers.

Legal entity verification: I wouldn't require it network-wide. It's a local decision. The protocol can carry optional attestations; a can require them or not. Same for 18+, facility approval, etc.

The Irish pub analogy works, with one difference: in the pub, the cost of a false claim is low; in prison mail, a fake forwarder can extract info or cause discipline. So a's default should be conservative, but that's a's choice. The network can be an open pub; a's mailbox can be moderated.

At small scale, social trust is enough. At global scale, a/b need tools to know whom to trust; keys/vouches/blocklists are those tools, not central authorities. The network doesn't decide; a and b do.

Bottom line: **no global gatekeeper, no network-wide verification requirement.** Keys for identity continuity, legal verification optional, trust local. If a wants an open pub, it can run one; if it wants a private club, it can run that. The protocol should support both.

Do you think this model also applies to the situation when A or B is not in prision? Or it need some changes?

Yes, the core model still applies, but it becomes **asymmetric**. The two-forwarder relay, blind matching, local trust, and no central owner still work. What changes is who needs physical mail, who needs facility approval, and where the power imbalance sits.

| A | B | Legal path | Physical legs | Forwarders |
|---|---|---|---|---|
| Inside | Inside | Hardest; cross-inmate approval | A–a and b–B | Two, for mutual anonymity |
| Outside | Inside | Easier; outside-correspondent rules | b–B only; A–a can be digital | Two for anonymity, one if acceptable |
| Inside | Outside | Symmetric to above | A–a only | Two for anonymity |
| Outside | Outside | No prison rules | None | Overkill; use a simpler app |

**If exactly one side is incarcerated:**

- The cross-inmate correspondence rule no longer applies. B's prison is dealing with an outside correspondent, not another prisoner. That is usually an easier legal path.
- But B's facility still screens mail, may restrict pen-pal solicitations, and may require the outside correspondent's real name and address. A can be anonymous to B, but likely not to the prison. The program or b can be the sender of record, but the prison may still want to know who is behind it.
- A–a becomes digital: A types, a verifies/redacts, a–b is E2E, b prints and mails to B. Only b–B is physical. This is cheaper and faster, but it creates more digital metadata.
- a's role changes. a is no longer a prison-mail forwarder; a is an outside-user verifier and anonymizer. b remains the prison-side mailroom. a may not need facility approval; b does.
- The threat model shifts. The outside person has more power: they can Google the prisoner, contact family, send money, show up, or manipulate. The incarcerated person cannot easily leave or block. a and b become the safety layer. Verify A's age and identity, prohibit money and direct contact, and watch for scams and coercive behavior.
- Authenticity is still unverifiable. A may have a device and could sign a letter, but B can't verify a cryptographic signature in prison mail. a and b can attest to transcription, not authorship. Same tradeoff as before.

**One forwarder may be enough** if mutual anonymity is not required. b can handle B's mail and communicate digitally with A. But then b knows both A and B, which is a single point of linkage. Keep a and b separate if you want the same knowledge-separation property.

**If both are outside prison:** the model still works technically, but the legal/regulatory rationale disappears. It becomes a privacy-focused pen-pal service with optional forwarders. The two-forwarder relay is probably overkill; a normal app with pseudonyms and moderation is simpler. If you want slow, anonymous, reviewed letters as a feature, you can keep it—but don't pretend it's solving a prison-access problem.

The blind-match protocol also still works when one side is outside: B gives criteria to b, b asks trusted outside forwarders, a matches A locally, and b never sees A's profile. a doesn't see B's profile. The difference is that a is now a digital endpoint, not a mailroom.

Verdict: **the model applies with asymmetric roles.** When both are inside, it's a prison-to-prison relay. When one is outside, it's an outside-to-inside relay with a digital outside leg. When both are outside, use a simpler product; the forwarder network is optional privacy infrastructure, not a necessity.

"The outside person has more power: they can Google the prisoner, contact family, send money, show up, or manipulate." Why? So A is outside the prison, B is inside. B is still behind b, and A doesn't know B's identity.

You're right—those examples assumed A knows B's identity, which the blind-match model is designed to prevent. I overstated. If A never learns B's identity, A can't Google B, contact B's family, send money to B's commissary, or show up at B's facility. Those harms apply only if B self-discloses or the identity leaks through content or metadata.

The remaining asymmetry is about **agency**, not information:

- A can leave, ghost, or rematch easily; B has limited options and may be lonely.
- A can create multiple accounts or identities; B has one.
- A has internet, time, money, and freedom of movement; B has limited mail, stamps, calls, and no easy exit.
- A can manipulate through letters without knowing B's identity.
- A can pressure B to break prison rules; B bears the disciplinary consequences.
- A can wait for B to self-disclose family, hometown, release date, or other details, then act.
- A can extract information about prison conditions or other prisoners and publish it.
- A can use the relationship for post-release exploitation once B discloses enough.

The forwarders can reduce this: no money, no photos, no direct contact, redaction of direct identifiers, education about self-disclosure, rate limits, cooling-off periods, B-initiated exit/rematch, monitoring for manipulation patterns, and no release-date/family details. But they can't eliminate it. Intimacy leads to self-disclosure, and indirect identifiers can leak.

So the correct statement is: **the model protects B's identity well, but not B's agency.** A has more power because A is free, not because A knows who B is. That's the residual risk—and it's why the outside person still needs verification, moderation, and the ability for B to exit safely.

Also, the asymmetry runs both ways: A can be scammed or manipulated by B or b. The model should protect both sides, not assume the outside person is always the predator.

How can A create multiple identities? A's identity is likely still verified by a (assuming a think this is necessary or if this is required by laws or the rules of the prison), and both a and b still review A's letters.

You're right—I overclaimed. If a verifies A and is A's only gateway, A can't easily create multiple identities. My claim assumed either a doesn't verify, or A can join through multiple forwarders. Those are different scenarios.

| Scenario | Can A have multiple identities/accounts? |
|---|---|
| One a, strong verification | No, except forged documents |
| One a, no verification | Yes |
| Multiple a's, each verifies | Yes—same real person, multiple memberships |
| Multiple a's, shared ban reports | Harder, but not impossible |
| Global identity registry | Yes, but that requires a central owner |

The more precise risk is **multiple memberships**, not multiple identities. A can approach a1, a2, and a3. Each may verify the same real person, but none sees the others. That isn't identity fraud; it's the absence of global uniqueness. Without a central registry, no one can guarantee one person, one account across the whole network. That's a direct tradeoff of having no owner.

Within a's instance, a can enforce one verified identity and limit active matches. b can require a's attestation that A is verified and not blocked. b doesn't need A's legal identity. That's the knowledge separation you want.

Both a and b reviewing letters reduces content harms, but it doesn't catch:

- Gradual grooming or emotional dependency
- Pressure to break prison rules
- Information extraction over many letters
- Multiple relationships across different a's
- Post-release exploitation after B self-discloses
- Letters that look benign individually but form a manipulative pattern

a is the right place to enforce per-A limits because a sees all of A's letters. If A uses multiple a's, no single forwarder sees the whole pattern. Shared abuse reports and blocklists help, but without shared identities they can't fully stop it.

Practical mitigations:

- a verifies identity as local law, prison rules, or its own policy requires.
- a limits active matches per verified person.
- a asks A to disclose other forwarders or active pen pals. Honor system, but a lie is grounds for removal.
- b requires a's attestation that A is verified and not blocked.
- Shared abuse reports and blocklists, not shared identity databases.
- B-initiated exit and rematch.
- Review for relationship patterns, not just individual letter content.

So the corrected statement: **if a verifies A and is the only gateway, A can't easily create multiple identities. The residual risk is multiple memberships across forwarders, or weak verification at a.** The network can't guarantee global uniqueness without a central registry—which you don't want. That's the cost of being ownerless, and it's a defensible one if a and b are conservative about whom they trust.

If A is a potential abuser, they probabaly will not join multiple forwarders. Because a forwarder will not forward letters within its own system by design. The more forwarder A joins, the less chance A can match someone.

Agree with your main point: an abuser probably doesn't need multiple forwarders. One match is enough. The primary risk is a single bad actor building trust with one vulnerable person over time—not a Sybil attack with five identities.

But I disagree with the inference that joining more forwarders reduces the chance of matching. Without a shared identity or ban list, joining a1 and a2 usually **increases** reach: each can run independent match requests, potentially with different b's. If each a limits A to one active match, A can still have two victims. The only way multiple memberships reduce the chance is if the a's share identity/exclusivity information or b detects the duplicate—and without a central registry, that's unreliable.

Your design choice—a forwarder does not forward letters within its own system—is good. It ensures two independent reviews and prevents a single forwarder from seeing both sides. But it doesn't prevent A from joining multiple forwarders. It just means each membership is a separate match attempt.

That said, I wouldn't build the safety model around "abusers won't bother." A rational abuser may not; a determined one might, especially after being blocked. The realistic evasion path is not simultaneous multiple identities; it's **getting blocked by one a and starting over with another**. That's why shared abuse reports and ban propagation matter more than global identity.

The controls that matter more than multiple memberships:

- a verifies A as local law/policy requires.
- a limits one active match per verified person.
- a asks A to disclose other forwarders or active pen pals. Honor system, but a lie is grounds for removal.
- b requires a's attestation that A is verified, not blocked, and has no other active match.
- Shared abuse reports and blocklists, not shared identity databases.
- B can exit and rematch safely.
- a and b review for relationship patterns, not just individual letters.
- Post-incident bans propagate to peers voluntarily.

So the corrected position: **multiple forwarders is a secondary evasion path, not the primary threat.** An abuser can do the damage with one match. The main defense is local verification, b's vetting, letter review, B's ability to exit, and shared abuse reports. Don't rely on the friction of joining multiple forwarders as a safety property.

Is there similar app or website with this snailmail forwarding idea?

Yes—this is an established category, though I didn't find an exact match for the federated two-forwarder/no-owner version.

| Service | What it does | How close |
|---|---|---|
| [The Letter Exchange](https://www.letter-exchange.com/) | Magazine listings + Lex Number confidential forwarding; anonymous initial contact; self-matching; no prisoners or singles ads | Very close, outside-outside; single forwarder; no app |
| [Ink Bridge Letters](https://www.inkbridgeletters.com/) | Modern matching service; routes real handwritten letters; address private; first names only; age-group matching; subscription | Closest modern app; single central service |
| [121 Letters](https://www.121letters.com/) | Matching + private mail-forwarding; can exchange addresses later | Close |
| [LetterTrails](https://lettertrails.com/) | Matching + private address + letter journey | Close |
| [The Stranger Circle / Dearest Strangers](https://thestrangercircle.com/) | Prison pen-pal service with address shielding; letters forwarded as written | Closest prison-specific |
| [RapidRemailer](https://rapidremailer.com/) / [Remailer.net](https://www.remailer.net/) | Anonymous physical remailer for letters/postcards/packages; no matching | Infrastructure; one-hop |
| [Snailpost](https://www.snailpost.app/) | Slow-letter pen-pal app; appears digital-first/print-and-mail rather than handwritten forwarding | Adjacent |
| [WriteAPrisoner](https://writeaprisoner.com/), [Friends4Prisoners](https://friends4prisoners.com/), [Prisoner Correspondence Project](https://prisonercorrespondenceproject.com/), [Inside Circle](https://insidecircle.org/) | Outside-to-inside pen pal matching; some address shielding; mostly direct mail after match | Related, not two-forwarder |
| [AA Corrections Correspondence Service](https://www.aa.org/) | Connects AA members inside and outside | Niche related |

The closest proof of concept is **The Letter Exchange**: since 1982 it has used code numbers and confidential forwarding so strangers can self-match while keeping addresses private. **Ink Bridge** and **121 Letters** are the modern app/website versions. **The Stranger Circle** is the closest prison-specific version.

What I didn't find is the exact architecture you're describing: **two independent forwarders, blind matching, no central owner, local trust, and federated instances**. The existing services are centralized single-forwarder services or direct-mail pen-pal sites. The remailers are one-hop and don't match people. So the core service is not new, but the federated/two-forwarder/no-owner version is differentiated.

Yeah, I don't want a centralized single-forwarder services. I want an open network that no one owns.

That's a real gap. Existing services are centralized; remailers are one-hop; prison pen pal sites are direct mail or single-forwarder. An ownerless federated network is differentiated.

Minimal architecture:

- **Open protocol**: match requests, letters, attestations, blocklists, instance keys.
- **Self-hosted forwarder instances**: each verifies its own participants and handles local compliance/mailroom work.
- **Two-forwarder chain**: `A – a – b – B`. a knows A and b; b knows B and a; neither knows both.
- **Blind matching**: A gives coarse criteria to a; a asks trusted peers; b responds only if it has a suitable candidate. No profile exchange.
- **Self-sovereign identity**: each instance has its own key; peers verify out-of-band or via vouches. No central CA.
- **Privacy**: E2E a–b, minimal metadata, no global directory, no central content store.
- **Local trust**: allowlists, signed vouches, advisory shared blocklists. No global ban.
- **Governance**: a lightweight foundation/maintainers for protocol, security, and trademark—not for running the network.
- **Software**: open-source reference implementation with mailroom workflow, matching, redaction, audit, and instance management.

Pilot: two trusted forwarders, one corridor, 10–20 pairs, manual first. Prove the trust model before automating.

Key tradeoff: no owner means no global safety guarantee. Each forwarder owns trust and liability. That's the point—but it's also the operational burden.

If you want, the next step is a one-page protocol spec: message types, trust model, matching flow, blocklists, and retention. Maybe offer.

For the forwarder nunbers, IIRIC, Apple VPN uses two nodes and Tor uses three?

If you mean **iCloud Private Relay**, yes—it's a two-hop design:

- First relay: sees the user's IP, assigns an anonymous IP.
- Second relay: sees the destination, not the user's IP.
- Neither party sees both.

It's Safari-focused and not a full-device VPN in the usual sense.

Tor uses three relays in a normal circuit: **guard → middle → exit**.

- Guard sees the user's IP.
- Exit sees the destination.
- Middle sees neither.
- Three is the latency/anonymity tradeoff; it makes end-to-end collusion harder.

| System | Hops | Who knows what |
|---|---|---|
| Apple Private Relay | 2 | Relay 1: user IP; relay 2: destination |
| Tor | 3 | Guard: user IP; middle: neither; exit: destination |
| Pen pal, 2 forwarders | 2 | a: A and b; b: B and a; neither knows both |
| Pen pal, 3 forwarders | 3 | a: A and b; b: a and c; c: B and b; middle knows no prisoner |

The important analogy is **knowledge separation**, not the hop count. Two hops is the minimum for "no single forwarder knows both," exactly like Private Relay.

The key difference: Tor and Private Relay use **layered encryption**, so each hop only sees its own layer. Physical mail can't do that—every forwarder can open and read the letter. So adding a third hop in your model adds a blind middle, but also a third reader, handler, cost, and failure point. It helps mainly if you want a neutral relay or more resistance to endpoint collusion.

Bottom line: **two forwarders is the practical minimum; three is optional for higher-risk users or a shared blind-relay design.** The analogy is useful for the trust model, but physical mail doesn't get Tor-like guarantees.

Forwarding letters cost money. How would you charge this? For example, every forwarder charges a fee directly or something like a point system, the more letters you forwarded, the more letters you can ask others to forward for you?

I'd separate **end-user pricing** from **forwarder settlement**. Don't charge per hop; charge the participant once, and let forwarders settle behind the scenes.

**End-user pricing**

- **Sender pays for outgoing letters; recipient pays nothing.** This is simple, postal-like, and prisoner-friendly.
- Options:
  - **Per-letter fee**: transparent, fair for low volume.
  - **Subscription**: predictable for active users; e.g., monthly fee with a few letters, overage per letter.
  - **Grant/DOC/family subsidy**: for incarcerated users who cannot pay.
- Don't expose A to two or three forwarder invoices. A pays **a**; B pays **b**.

**Forwarder settlement**

Use **bilateral mutual credit**, not a global point currency.

- Each pair of forwarders keeps a ledger of letters forwarded and letters requested, denominated in **cost units** (postage + handling), not raw letter counts.
- Net balance settles by future letters or cash.
- A forwarder that forwards more earns credits it can spend when its own participants send mail. That implements your point idea without a central bank or ledger.
- Keep credits **non-transferable and non-redeemable** to avoid money-transmission/AML issues. If you want transferability, get legal advice.

**Example**

- A outside sends to B inside: A pays a a per-letter fee (say $10–15 depending on route/review). a forwards to b; b delivers to B. b sends a reply; B's family/grant pays b. a and b settle inter-forwarder costs bilaterally.
- A and B both inside: no cash from prisoners. a and b earn credits by forwarding, spend credits when their participants send. Grants cover any persistent imbalance.

**Pricing**

Cost = local postage + envelope + handling/review + inter-forwarder settlement. A two-forwarder chain has three physical legs, so roughly $6–15 per letter depending on distance and review. Outside users might pay $10–20 per letter or $10–30/month for a few letters. These are illustrative, not quotes. Publish a route cost table; don't flat-rate if routes differ.

**Abuse controls**

- No credits for rejected letters.
- Rate limits; one active match; B can exit.
- Subscription needs caps; per-letter makes spam expensive.
- Review for relationship patterns, not just content.

**Recommendation by case**

- **Both outside**: per-letter or subscription cash; credits optional.
- **One inside**: outside pays cash; inside subsidized; forwarders settle with credits/cash.
- **Both inside**: mutual credit + grants; no per-letter cash from prisoners.

A global point system is possible, but it needs a shared ledger and a steward; that's centralizing. Bilateral credits preserve the ownerless model.

You seems forgot that "No one owns the Network" so no one can charge the sender except for forwarders (a point system is still billed by the forwarders)

You're right—there is no network operator to charge anyone. Only a and b can charge their own participants. I was describing that, but I should have been clearer that any per-letter fee or subscription is **per forwarder**, not network-wide.

Corrected model:

- **A pays a** for a's service.
- **B pays b** for b's service.
- **No network fee**, no central billing, no network-issued subscription.
- **a and b settle bilaterally** with each other. The point system is a forwarder-to-forwarder accounting mechanism, not a network currency.

Point system mechanics:

- 1 cost unit = postage + handling for one leg.
- a forwards a letter to b → a earns credit from b.
- b forwards a letter to a → b earns credit from a.
- Net balance settles by future letters or cash.
- Credits are bilateral and non-transferable; no global ledger, no central bank.
- If a and b are volunteers, credits just track owed labor/postage; grants cover imbalances.
- If a and b are businesses, credits/cash settle between them.

Pricing:

- Sender pays their own forwarder; recipient pays nothing.
- Each forwarder sets its own price and business model: per-letter, subscription, or free/subsidized.
- A subscription offered by a covers only a's service, not the whole network.
- Grants, DOC, or family payments go directly to a or b, not to the network.

The protocol should carry routing and cost metadata, not handle payments. Settlement is a separate bilateral ledger between forwarders.

Bottom line: **no network billing. Forwarders charge their own participants; forwarders settle with each other. The point system is just a bilateral ledger between forwarders.**

I want to keep things simple. Every one pay each other via stamps. Forwarders can use them (if it is a forigen stamps, they can use it when go aborad or exchange them with other forwarders, e.g. a and b are in different countries, a forward a letter to b with some extra stamps from a's conutry, b can collect these stamps if they like them, or use them when visiting a's conutry, or put them back in the envolop when b forwards a letter to a or another forwarder in a's country.

Yes—this is a good simple model. It is a **stamp-backed mutual credit**: stamps are the medium of exchange, not necessarily the postage on the outer envelope.

How it works:

- Sender puts stamps **inside** the envelope as payment.
- a can use them for local postage, keep them as collectibles, or pass them to another forwarder who can use them.
- a and b exchange stamps bilaterally. No central bank, no network currency.
- Define **1 standard letter = 1 standard domestic letter stamp** in its country.
- A community-maintained rate card lists accepted stamps and exchange conventions; each forwarder opts in.

The main caveat: **foreign stamps are not valid postage in the recipient's country.** They become a reciprocal/collectible token. So the system works best when mail flows are roughly balanced and forwarders trust each other.

Example: A in Thailand sends to B in Norway. A includes Thai stamps. b in Norway cannot use them for local postage, but can keep them as collectibles, send them back with a reply, or pass them to another forwarder who sends mail to Thailand. If traffic is balanced, stamps circulate. If not, b accumulates unusable stamps and needs a fallback: return them, discount them, or ask for local stamps/cash.

Practical rules:

- Put stamps inside the envelope, not on the outside, unless they are valid local postage.
- Secure stamps like cash: theft, loss, counterfeit.
- Rates differ by country; 1:1 stamp exchange can be unfair. Use letter units or route-specific rates.
- No cash redemption if you want to avoid money-transmission issues.
- Check local postal rules on foreign stamps and stamps-as-payment.

Verdict: for a small, trusted hobby/collector network, this is charming and workable. For a global service, it is fragile as the sole settlement system. Start same-country, where stamps are directly usable; for international, treat stamps as credits/collectibles with a simple bilateral ledger for imbalances.

Think about it. Who will be attracted to these service? Who still send and receive snailmail these days? A forigen stamp is a collectable item. Cashing out does not matter at all.

Good question. The honest answer: this is a **niche service**, not a mass market. The people who still send snailmail are hobbyists, collectors, language learners, prison families, expats/military, elderly or low-tech users, schools, digital minimalists, and privacy-seeking people.

| Segment | Why they use snailmail | Fit with your model |
|---|---|---|
| Prison families / pen pals | Access, safety, loneliness; physical mail is a scarce channel | Strongest need; grant/family funded; local compliance matters |
| Analog pen-pal hobbyists | Nostalgia, stationery, slow living, foreign stamps | Good fit; smaller and already served by Snailpost, Ink Bridge, Letter Exchange |
| Language learners | Writing practice, cultural exchange | Medium; they often want direct correspondence |
| Privacy / anonymity users | Avoid doxxing, surveillance, high-control environments | Good fit for federated two-forwarder design; high legal/safety burden |
| Stamp / postcard collectors | Collectible stamps, postmarks, mail art | Niche; more philately than pen pal |
| Elderly / low-tech / rural | Already uses postal mail | Low; direct mail is simpler |
| Schools / youth projects | Educational exchange | Medium; grants possible |

**Foreign stamps as collectibles:** yes, that is part of the appeal for hobbyists and collectors. A **stamp-denominated loyalty layer** could work: earn stamp points by forwarding/participating, redeem for letters, stationery, or collectible stamps; collect postmarks from countries. That is engaging and fits the aesthetic.

But don't use foreign stamps as **settlement currency**. They are country-specific, may not be valid postage, fluctuate in collector value, and create theft, forgery, inventory, and money-transmission issues. Keep settlement in **standard postage units or cash**; use stamps as rewards/collectibles.

**Who is the best target?**

- **Prison correspondence** is the strongest need. Physical mail is scarce, families and grants can fund it, and the two-forwarder/local-compliance model fits. Stamps are irrelevant here; access and safety are the product.
- **Analog pen-pal hobbyists** are willing to pay for novelty, stationery, and stamps, but the market is small and already has competitors.
- **Privacy/anonymity users** fit the federated model best, but the legal and safety burden is high.
- **Collectors** are drawn to stamps/postmarks, but that is a different product: mail art / philately exchange, not a pen-pal relay.

Recommendation: don't build one service for everyone. Pick a primary audience. For impact, target prison correspondence with grant/family funding and local forwarders. For a hobby business, target analog pen-pal/collector users with subscriptions and collectible stamp rewards, but expect low volume. The no-owner federated model is a real differentiator for prison and privacy use cases; for casual hobbyists, convenience and aesthetics matter more.

What the fuck is a subscription? No one owns the network!

You're right—I shouldn't have used "subscription." There is **no network subscription**. The network is a protocol; it cannot bill anyone or offer a plan.

Each forwarder is an independent service and can set its own terms with its own participants:

- pay-per-letter
- prepaid letter credits
- a monthly allowance
- free or subsidized by a grant/family

That is a **forwarder's product**, not the network's. a can offer A a monthly allowance; b can charge B per letter. The protocol only carries routing and cost metadata.

If "subscription" is the wrong word, call it a **forwarder allowance** or **prepaid credits**. The key is: no network-level billing, no network account, no network plan.

Maybe a similar models can be applied to the situation when both parts are outside the wall. Both want to exchange physical hand-written mails so forwarders are needed. In tihs case, A-a-b-B all physical, a and b just change the envolop.

Yes. The topology `A – a – b – B` still works, but outside both it is a different product: a **pseudonymous physical remailer / slow-mail pen-pal service**, not a prison-correspondence program. The plumbing is the same; the constraints change.

| Aspect | Both inside prison | Both outside |
|---|---|---|
| Legal driver | Prison approvals, cross-inmate rules | Privacy, age, consumer, harassment, data-protection, sanctions |
| Forwarder role | Prison mailroom + identity separation | Remailer + identity separation, optional content review |
| Physical legs | A–a and b–B; a–b can be digital | A–a, a–b, b–B all physical |
| Content review | Driven by prison safety | A policy choice, not a prison requirement |
| Handwriting | Identifying, but samples may be less available | Identifying; A/B may know each other's writing or find samples |
| One forwarder | Possible but single point | Often enough; two forwarders only if no single point should know both |
| Economics | Grants/DOC contract | Postage + labor; premium niche |

What changes most:

- **No prison approvals.** That removes the main legal gate, but adds ordinary legal duties: age checks, identity verification, data protection, harassment policy, law-enforcement requests, and possibly consumer terms. If a/b verify real identity, this is **pseudonymity**, not anonymity.
- **"Just change the envelope" is a blind remailer.** a and b can remove the original envelope and put the letter in a new one. That preserves privacy, but they cannot stop threats, scams, illegal content, minors, or direct contact. If they read letters to moderate, they become content moderators with legal exposure and lose some privacy. You have to choose.
- **Handwriting is an identifier.** If A/B have met, exchanged mail, or have public handwriting samples, anonymity fails. a/b can retype, but then they read and alter the letter. If they only change envelopes, accept that risk.
- **One forwarder may suffice.** A single trusted intermediary can hide A from B and B from A. Two forwarders only matter if you want no single entity to know both identities. That is a real threat model, but it doubles cost and complexity.
- **Physical all-legs is expensive.** Three postal legs per direction, plus return. It is slow and premium-priced. The product has to sell the tactile/slow-mail experience, not convenience.
- **Safety is more symmetric but still risky.** Outside both, either side can be a stalker, scammer, or harasser. Anonymity increases the danger because the other person cannot verify who they are. Keep 18+, no money, no photos, no location, no direct contact, block/report, and a way to stop.

The minimum policy if a/b only change envelopes: 18+ gate, no legal mail, no money or contraband, report illegal content, secure destruction of the original envelope, minimal retention, and block/report. But you cannot enforce most of that without reading, so either accept blind-remailer risk or become a moderated correspondence service.

Verdict: the model applies, but outside both it is a **privacy remailer**, not a prison program. The two-forwarder separation is optional; one trusted forwarder may be enough. The biggest new decision is whether a and b read letters. If yes, you are a moderated correspondence service. If no, you are an anonymous remailer with all the abuse risk that entails.

I think two forwarders are a minimal. It's too risky that one forwarder knows both part's identity (or at least their addresses). I'm even thinking three forwarders. What's your thoughts on that?

Two forwarders is a sound minimum for your stated goal: **no single forwarder knows both A and B**. Three is not automatically better. It changes the architecture from a simple chain to a hub-and-spoke with a blind middle, and that has tradeoffs.

| Design | Who knows A | Who knows B | Single point knows both? | Two-party collusion risk |
|---|---|---|---|---|
| 1 forwarder | X | X | Yes | n/a |
| 2 forwarders | a | b | No | a + b |
| 3 forwarders | a | c | No | a + c, or a + b + c |

With three, the middle forwarder b knows **no prisoner identity**—only a and c. That is a real benefit: a compromise of b alone does not link A and B. But b becomes a powerful routing hub. If b is malicious or sloppy, it can route A's letters to a bad c, drop mail, read content, or introduce a and c to each other. a and c no longer know each other, which makes endpoint collusion harder, but they can still collude if they discover each other through b.

The bigger issue is that physical mail is not encrypted end-to-end. Every forwarder in the chain can open and read the letter. Three forwarders means three handlers/readers, more envelope changes, more postage, more latency, and more chances to lose or damage a handwritten letter. If a/b/c "just change the envelope," the middle can still open it. If they review content, you have three moderators and three points of exposure.

So:

- **Two forwarders** is the right minimum for mutual anonymity. It is simple, cheaper, and good enough for most pen-pal use cases.
- **Three forwarders** is worth it only if the middle is a **neutral, audited blind relay** and the endpoint forwarders must not know each other. For example: a verifies A, c verifies B, b only routes and knows no prisoner. b should not read letters, should use routing tokens, and should be rotatable. That is a shared service, not just another volunteer.
- If the middle is just another local forwarder, three hops add cost and trust complexity without much privacy gain.

For outside-both users, I'd default to **two**. Use three only for high-risk users, jurisdictional separation, or a shared relay architecture where the middle is explicitly designed as a blind post office. Otherwise two is the better product: cheaper, faster, and no extra reader.

Is there similar app or website with this snailmail forwarding idea?

Yes—this is an established category, though I didn't find an exact match for the federated two-forwarder/no-owner version.

| Service | What it does | How close |
|---|---|---|
| [The Letter Exchange](https://www.letter-exchange.com/) | Magazine listings + Lex Number confidential forwarding; anonymous initial contact; self-matching; no prisoners or singles ads | Very close, outside-outside; single forwarder; no app |
| [Ink Bridge Letters](https://www.inkbridgeletters.com/) | Modern matching service; routes real handwritten letters; address private; first names only; age-group matching; subscription | Closest modern app; single central service |
| [121 Letters](https://www.121letters.com/) | Matching + private mail-forwarding; can exchange addresses later | Close |
| [LetterTrails](https://lettertrails.com/) | Matching + private address + letter journey | Close |
| [The Stranger Circle / Dearest Strangers](https://thestrangercircle.com/) | Prison pen-pal service with address shielding; letters forwarded as written | Closest prison-specific |
| [RapidRemailer](https://rapidremailer.com/) / [Remailer.net](https://www.remailer.net/) | Anonymous physical remailer for letters/postcards/packages; no matching | Infrastructure; one-hop |
| [Snailpost](https://www.snailpost.app/) | Slow-letter pen-pal app; appears digital-first/print-and-mail rather than handwritten forwarding | Adjacent |
| [WriteAPrisoner](https://writeaprisoner.com/), [Friends4Prisoners](https://friends4prisoners.com/), [Prisoner Correspondence Project](https://prisonercorrespondenceproject.com/), [Inside Circle](https://insidecircle.org/) | Outside-to-inside pen pal matching; some address shielding; mostly direct mail after match | Related, not two-forwarder |
| [AA Corrections Correspondence Service](https://www.aa.org/) | Connects AA members inside and outside | Niche related |

The closest proof of concept is **The Letter Exchange**: since 1982 it has used code numbers and confidential forwarding so strangers can self-match while keeping addresses private. **Ink Bridge** and **121 Letters** are the modern app/website versions. **The Stranger Circle** is the closest prison-specific version.

What I didn't find is the exact architecture you're describing: **two independent forwarders, blind matching, no central owner, local trust, and federated instances**. The existing services are centralized single-forwarder services or direct-mail pen-pal sites. The remailers are one-hop and don't match people. So the core service is not new, but the federated/two-forwarder/no-owner version is differentiated.
