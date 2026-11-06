# Video plan (unit V3)

`planVideo` makes one model call that writes the motion prompt and the two lines of overlay copy: the intro headline and the CTA. Code then holds that plan to the rules in rubric H10. A plan that breaks a rule is repaired once. If it still breaks one, it is refused with `VIDEO_FAILURE_COPY.plan`.

| File | What it does |
| --- | --- |
| `plan.ts` | `planVideo`: the call, the one repair, the contact strip and the final copy |
| `prompt.ts` | The system prompt, the plan prompt, the repair prompt and the answer schema |
| `validate.ts` | `validateVideoPlan` and its rules: length, timing, CTA action, invented facts, owner notes and drawn text |
| `copy-guard.ts` | `contactHitsIn` and `stripContacts`: the rule that the model writes no contact |
| `owner-contact.ts` | `parseOwnerContact` and `checkEndCardContact`: the owner's end-card contact, held to one contact's shape and one line of the end card |
| `end-card-fit.ts` | `endCardFit` and `endCardContactFit`: whether a line sets on one line of V2-b's end-card pill (the CTA) or of the contact line under it, by `fitText` over the satori measurer |
| `brand-contacts.ts` | `brandContactsOf`: the profile's own contacts, for the form to prefill from |
| `contacts.ts` | Reads the contacts a source gives. `inventedContacts` is the second check on the model's copy |

## The contact rule: the model never writes a contact

From rounds 1 to 4, contacts were read out of the model's copy and compared with the brief. Each round, a critic found a new way to write an invented contact that got through ("IG: zobolagos", then "Find zobolagos on Instagram", then "zobo.in"). Detection always missed some. So the rule now works the other way round.

1. **The prompt** tells the model to write the headline and the CTA with no contact at all. That includes the brief's own number and the name of any channel, so the model writes "Order now", not "Order on WhatsApp". When the owner gave a contact, the prompt names it, so the CTA does not repeat it.
2. **The guard** (`contactHitsIn`) refuses any headline or CTA that has something that looks like a contact. That covers:
   - an `@`, or "(at)"
   - a run of 5 or more digits, which may be split by spaces, dashes, dots or brackets, or written out as words ("zero eight zero three", "double five")
   - a dotted host or a URL: "zobo.ng", "zobo . ng", "zobo dot ng", "zobo (dot) ng", "zobo·ng", "zobo•ng", "zobo_ng", "www", "https"
   - a platform, marketplace or contact word, wherever it appears: instagram, whatsapp (and "Watsapp", "Whatsap", "Whatapp"), tiktok, facebook, snapchat, youtube, linkedin, telegram, twitter, pinterest, chowdeck, linktree, paystack, email, gmail, hotmail, icloud, ig, fb, dm, yt, tg, tt, website, jumia, konga, glovo, selar, etsy, jiji, insta (but not "Insta-ready"), "text us", "inbox us", "link in (our|the|my) bio", "bio link"
   - an everyday word only where copy points at it as a channel, after "on", "via", "through" or "at", or before a colon, an @ or a spaced dash: x, snap, threads, signal, messenger, amazon, google, wa, gram, yahoo, outlook. "On X", "on WA: zobolagos" and "the gram: zobolagos" are caught; "Fine threads", "Messenger bags", "Signal red", "500 gram pack" and "X-mas" are not.
   - "call", "ring" or "phone" asking to be phoned: before us, me, now, today, our, to, or, and, anytime, a colon or a slash, or "call" ending the line ("Give us a call"). "Last call for zobo", "Call it a treat", "Gold ring" and "Phone cases" pass.

   The guard checks a folded copy of each word:
   - NFKC, lowercased
   - zero-width, joiner and tag characters removed
   - accents stripped
   - look-alike Cyrillic, Greek and Armenian letters and Latin small capitals ("ɪnstagram") made Latin
   - enclosed letters NFKC leaves alone (🅘, 🅸, regional indicators) made Latin
   - every script's digits made ASCII ("٠٨٠٩", "०८०९")
   - O for zero and l or I for one inside a digit run ("O8O9 111 2222")
   - letters written one at a time joined back up ("w h a t s a p p", "I.G.", "W.A")
   - words split into parts joined back up across any punctuation or symbol ("insta gram", "whats+app", "whats‐app")
   - digits used as letters read as letters ("1nstagram", "zobo.c0m")
   - a bracketed literal dot ("zobo[.]ng"), a fullwidth comma ("zobo，ng"), and a spelled-out "dot" before an English two-letter ending when it ends the line ("zobolagos dot in", not "polka dot in red")

   Prices ("₦15000"), quantities with a unit ("20000mAh", "500 ml", "34567 sold"), times ("8.00 - 22.00"), dates ("Dec 25 2026") and two-ended ranges ("500 - 1000") are not treated as contacts. Neither is a bare 4 to 6 digit price that starts on a non-zero digit, where a price word leads it ("for", "now", "was", "only", "from", "to", "over", "under", "just", "price", "priced"), "only" follows it, or the brief states that very number ("Bundle 12500" for a brief that says "₦12,500"). A dialling verb before it ("Call 15000", "Text 809111") always makes it a contact, stated or not. The ledger check still refuses a price the brief never gives.
3. **Repair once, then strip.** A contact problem goes into the one repair like any other problem. If the repaired copy still has a contact, `stripContactCopy` removes every clause with a contact in it (clauses part at punctuation, brackets, "or" and "and"), and any one-word clause next to one unless it is the buyer's action. "Order: IG | zobolagos" keeps "Order" and loses the handle. If that leaves the CTA empty, or no longer naming the brief's action, code writes the brief's own verb as a plain invitation ("Order now"; "Message us" for a channel-only brief). If it leaves the headline empty, code uses the brief's own name for the offering, or else the brand name. The plan is refused only if some other rule still fails.
4. **Second check.** `finalizeVideoPlan` runs `inventedContacts` on the model's final headline and CTA, against the brief as its reader reads it (`readerBrief`) and the profile. A hit means the guard missed something. The model's copy is then stripped the same way, so the owner is never told to change a brief for the model's mistake.
5. **The end card's contact is the owner's** (Addendum F). The Make-a-video form has a "Contact on the end card" field, prefilled from `GET /api/video/brand-contacts` (`brandContactsOf`: the website field, and from the helpful links only profile URLs on a known platform and wa.me links; never a post, reel, share or video URL, a link labelled as a competitor's or a reference, or a number or handle written in prose). The value travels as `endCardContact` in the request body, the job input and `PlanVideoInput`, and is printed exactly as typed, ends trimmed.
   - No code path reads a contact out of the brief or picks one from the profile on the owner's behalf. A brief that gives a number, a competitor's handle or a reference site prints none of them; the owner's contact, or nothing, is what the end card shows.
   - `parseOwnerContact` accepts one contact: a phone number (7 to 15 digits, starting with 0 or +), an @handle, a platform label and a handle of 5 or more characters ("IG: zoborepublic"), an email, a web address on a country ending or a known business ending (`.com`, `.shop`, ...) or a wa.me link, each optionally after a channel label ("WhatsApp", "Call/WhatsApp", "Email:"), at most 40 characters on one line. A sentence ("Order on WhatsApp today"), two contacts, a bare word with no platform, a word after a platform ("Instagram lol"), a bare word after "X", a dotted phrase ("Order.now"), years ("2026 2027 2028"), a punycode host or a path with `..` is refused, with a message that names the field. Blank, NBSP-only and zero-width-only input is no contact.
   - The end card has two lines. The pill holds the model's CTA and nothing else. The line under it (V2-b's `domain` slot, 38 pixels per 1080, weight 400, as wide as the safe box) holds the owner's contact, or nothing. The job passes the contact to V2 as `OverlayRenderInput.endCardContact`; it is never joined to `plan.cta`, so a phone number never pushes the brief's action off the card ("Book your table" stays, with "WhatsApp 0700 000 0000" under it). With no contact there is no second line: the brand's website is never printed there on code's own choice.
   - `checkEndCardContact` holds the contact to one line of that second line for the aspect (`endCardContactFit`). The route checks it in the brand's own body face before anything is spent, and the job checks it again before planning. On 9:16 and 1:1 the line is 950 pixels of 38-pixel Montserrat Regular: every ordinary "WhatsApp <number>" and "Call/WhatsApp <number>" fits.
   - The model's CTA is held to one line of the pill (`ctaFitProblems`), and the repair is told so.
   - The brief's actions are read from `readerBrief` (its designer notes out, nothing else blanked), so "Ankara designer gowns, WhatsApp to order", "Our old-school zobo" and "Private dining for 10: book on..." keep their actions. Channel actions (WhatsApp, DM, call, email, message) are never asked of the CTA, since the model may not name a channel.

### Known trade-offs

- A dotted slogan on a two-letter ending ("Hot.Cold.Go", "Dive.In") is refused and sent to the repair. A lowercase "zobo.in" is an address, and a repair costs little.
- A bare invented word with no contact signal at all ("Order from zobolagos") is not a contact to the guard. Nothing in the word says that it is one.
- "Contact us" and "Reach us" pass: they name no channel, and the end card's contact says where.
- Four spelled digits ("zero eight oh three") and spelled digits across a comma ("eight one two, three four five") pass. Neither is a whole phone number, and counting across commas would flag countdowns.
- A platform one edit off ("Whtsapp", "Instgram", "lnstagram", "Instagrarn", "Tic Tok", "Facebok", "Telegrm") is caught, for the six names long enough that one edit cannot reach an everyday word. Two edits off ("Wassap"), "zobo d0t ng" and "0803-FOR-ZOBO" still pass: none of them carries a number or handle a buyer can reach.
- The contact line under the pill is V2's to draw: `overlay/render.ts` prints `input.endCardContact` verbatim there, or no line, and never the brand's website.
- The fit's boxes are read from V2's own `endCardLayout` (`end-card-fit.ts`), so the check and the drawing share one set of numbers; `end-card-fit.test.ts` pins them. Before integration a probe that rendered V2-b's end card agreed on 47 of 51 lines and was stricter on the other 4 (2% wrap slack, and an unbreakable email that would overflow V2-b's pill).
