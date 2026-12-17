# Reels Visual Guideline: The Blessed Ballers

Style reference for the compilation videos made by `edit.mjs`. Based on the 35 latest Reels of
@fcbarcelona, @chelseafc and @bvb09 (pulled on 16 Dec 2026 through Panggil.net), adapted to
phone footage from community matches and to our own logo.

> Source limits: what was analyzed is each Reel's data (length, views, caption) and its cover
> image. The videos themselves were not watched frame by frame, so animation details inside
> their videos are not covered here. Section 6 explains how to fill that gap.

## 1. What the three clubs do

| Club | Most watched | Visible patterns |
| --- | --- | --- |
| FC Barcelona | 24.0M (11 s), 16.4M (34 s), 14.1M (10 s) | Handheld phone footage from the touchline, close to players. Covers have no text, just a celebration. Almost no graphics. |
| Chelsea | Goalkeeper saves 4.2M (11 s) and 3.5M (7 s), goal 3.7M (20 s) | Match action gets ~5× the views of other content (~0.7M). Covers are faces or mid-air moments in a dark, cinematic grade. A horizontal clip is sometimes placed whole in the middle of a dark screen. |
| Borussia Dortmund | Stadium atmosphere and fans singing together 1.0–1.5M, "assist counter" 0.96M (16 s) | Togetherness and atmosphere beat goal clips (0.46M). One simple, funny graphic gimmick: a cut-out player face plus an emoji counter "A A A ✓". |

Captions across all three accounts: 3–8 words, 1–2 emoji, often wordplay.
Examples: "What a save! 🧤", "Need a goal? Call Gabriel Jesus. ☎️", "@fabio.silva goes top bins 🔥🎯".

## 2. Principles

1. **Moment first, graphics second.** Big clubs barely decorate action clips. Graphics help people understand (who, why it matters), they are not decoration.
2. **Short wins.** The most watched videos run 7–34 seconds. Our target is **15–20 seconds**; 30 only when there are many good moments.
3. **The first second must be action.** No title screen. The hook text sits on top of a clip that is already moving.
4. **Emotion is content too.** Celebrations, high fives, laughing on the bench and teammates cheering are worth as much as goals. This matters most for a community (the BVB lesson).
5. **One gimmick per video, at most.** For example a goal counter, "skill of the week" or a zoom on a face. More than one looks busy and cheap.
6. **Cover = a sharp, emotional frame plus a short title** that says what the video is about, in a minimalist sport layout (section 4).

## 3. Fonts, colors and graphics borrowed from the references

We take the *style* of the three clubs, not their protected assets. Each club uses its own
custom, licensed typeface and trademarked crest, so we use free look-alikes instead.

### Fonts
The clubs use condensed, heavy, all-caps sans-serif type on screen and on shirts. Free
(SIL Open Font License, safe for commercial use) equivalents:

| Use | Font | Status |
| --- | --- | --- |
| Hook text, labels | **Barlow Condensed ExtraBold** | Used by the editor: `fonts/BarlowCondensed-ExtraBold.ttf` |
| Secondary text (small lines) | Barlow Condensed SemiBold | Downloaded: `fonts/BarlowCondensed-SemiBold.ttf` |
| Alternatives with the same feel | Bebas Neue, Oswald, Anton | All OFL, from Google Fonts |
| "Text behind the player" poster title (section 3b, section 4) | **Archivo Black** | Used by the editor: `fonts/ArchivoBlack-Regular.ttf` |
| End card title/subtitle, cover schedule block | **Designer** (dafont, "free for personal use" license — see `fonts/LICENSE-Designer.txt`; fine for this community's unmonetized Reels, not clearly cleared for commercial use) | Used by the editor: `fonts/Designer.otf` |
| Bottom-center text block (optional, visible through the video body — section 4) | **Inter** (static Bold, instanced from the variable font with `fonttools`), uppercase with curly quotes, styled after streetwear/cafe posters | Used by the editor: `fonts/Inter-Bold.ttf` |

To change the font, put the `.ttf` in `fonts/` and update `"font"` in `config.json`. The poster
title font is separate: `"fontDisplay"` / `"fontDisplayFamily"`; the end card/cover-schedule's is
`"fontEndCard"` / `"fontEndCardFamily"`; the bottom-text block's is `"fontBottomText"` /
`"fontBottomTextFamily"` — kept deliberately different from the end-card font so the two don't
visually compete.

### Colors
Colors themselves can't be copyrighted, but exact brand codes next to football imagery can make
a video look like official club content. So we use our logo's colors, which already sit in the
same family, plus one highlight inspired by the references:

| Role | Color | Inspired by |
| --- | --- | --- |
| Base, end card | Black `#0D0C0C` | Chelsea's dark cinematic covers; our logo outline |
| Main text | White `#F2F2F2` | All three |
| Accent 1 (cover kicker rule) | Red `#E54644` | Barcelona's blue-and-garnet pairing; our logo |
| Accent 2 (end card bar) | Blue `#3567A2` | Barcelona and Chelsea blue; our logo |
| Highlight (hook text over bright/dark footage, cover kicker) | Signal yellow `#FFD60A` | Dortmund's yellow and black (not their exact brand code) |

**Footage grade**, set by `"footageLook"` in `config.json`:

| Look | What it does | When |
| --- | --- | --- |
| `vivid` | Bright and punchy: contrast +8%, saturation +25%. The original look. | Daytime footage, when colors are already flat and need to pop. |
| `cinematic` (default) | Contrast +15%, saturation −15%, teal shadows / warm highlights (`colorbalance`), soft vignette, light film grain. The grade common to football-aesthetic edit accounts on Instagram — moodier and more "produced" than raw phone footage. | Evening/indoor matches, or whenever the community wants the more cinematic feel. |

> Section 6 ordinarily pulls fresh references through Panggil.net before writing a style change
> like this. This one is based on the football-aesthetic-edit genre's well-established
> conventions (teal/orange grading, vignette, grain) rather than a fresh pull — worth re-checking
> against live accounts next time section 6 is repeated.

### 3b. "Text behind the player" (cutout effect)
Editorial football photography sometimes runs a big number or word behind the player, with the
player cut out in front of it (not a box or banner — the subject genuinely overlaps the type).
Reference: a magazine-style cover with a bold match-clock number behind a player wearing a face
guard, the player's head breaking into the bottom of the digits.

We reproduce this with a local background-removal model (no API key, no per-call cost — see
`cutout()` / `prepareIntroCutout()` in `edit.mjs`), not with any club's actual photo:

| Where | What happens | Falls back to |
| --- | --- | --- |
| Cover | The chosen cover frame is cut out once; the title is drawn big and centered in Archivo Black behind it (`editorialOverlay()`), the cutout placed on top. | Classic bottom-left title cover (`coverOverlay()`) if the cutout fails. |
| Video opening | The first ~3 seconds of the opening clip are cut out frame by frame (slow — a model run per frame); the quote is drawn big against a darkened (not blurred) backdrop, higher up than the classic layout (`h*0.28`) to reduce overlap with the player, who moves in front of it. | The plain quote-over-footage opening (same as before this feature) on any failure. |

Toggle with `"cutoutEffect"` in `config.json`. The video version meaningfully slows down
rendering (one model run per frame for those 3 seconds) — turn it off if that's not worth the
render time. Earlier versions blurred the whole backdrop; dropped because it read as "a mush of
pixels" rather than footage — a mild darken is enough for the text to stay legible, and the rest
of the frame (including the player) stays sharp. `"cutoutTextLayer"`: `"behind"` (default) keeps
the look this was built for; set it to `"front"` to draw the text last, on top of everything —
useful when a particular clip's cutout mask comes out messy, since the text then never depends
on it for legibility.

### 3c. Toon effect (AnimeGANv2)
A brief "goes anime" beat: the last `"toonDuration"` seconds (default 1.2s) of `"toonCount"`
(default 1) body clips — never the hook — are stylized frame by frame with AnimeGANv2
(Hayao/Ghibli style) before the cut to the next clip. See `toonFrame()` / `prepareToon()` in
`edit.mjs`.

> **License:** `models/AnimeGANv2_Hayao.onnx` is licensed for **non-commercial use only** (the
> Hugging Face listing's `license:apache-2.0` tag is wrong — the model card's actual terms say
> academic/non-commercial, contact the author for commercial use). Fine for this community's
> unmonetized Reels; if this project is ever reused somewhere that needs a commercial license,
> swap the model first. A clearly-licensed alternative exists
> (`instruction-tuning-sd/cartoonizer`, genuinely MIT) but it's a full Stable Diffusion
> pipeline — tens of seconds to minutes per frame on CPU, not practical for per-frame video at
> this project's scale. A pure-ffmpeg approximation (`edgedetect=mode=colormix` + posterize) was
> also considered: zero licensing risk and instant, but looks "cartoon-ish" rather than anime.

Toggle with `"toonEffect"` in `config.json`. Runs at half resolution (544×960, ~4x fewer pixels
than the full frame) and upscales back — plenty for a stylized effect, and meaningfully faster
than full-res would be. Falls back to the plain clip (that window just plays unstylized) on any
failure, same contract as the cutout effect.

### Graphic types
| Type | Seen at | How we use it |
| --- | --- | --- |
| Raw handheld footage, no overlays on action | Barcelona | Default for every clip |
| Cover built around one strong photo | Barcelona, Chelsea | Editor saves a designed `*-cover.jpg` automatically (section 4) |
| Horizontal clip placed whole on a dark background | Chelsea | Option for very wide shots where the center crop cuts players out (not automatic yet) |
| Cut-out face + emoji counter gimmick | Dortmund | Idea for a manual "player of the week" or goal counter video |
| Dark cinematic grade on portraits | Chelsea | Covers and player highlight posts |

### Never use
- Club crests, logos, names or sponsor logos.
- The clubs' own custom typefaces.
- Their footage or music. Add music from the Instagram app, which handles the licensing.

## 4. Editor specification

### Typography
- One condensed bold font, all caps for on-video text.
- Opening quote: a real, sourced football quote, fetched live from Wikiquote and picked
  interactively before rendering starts (`pickQuoteInteractive()`/`gatherQuoteOptions()` in
  `edit.mjs`; `"footballQuotes"` in `config.json` is only the fallback if Wikiquote is
  unreachable) — not AI-written or AI-recalled, so word count and length vary with whatever the
  quote actually says. Uppercased for display, matching the rest of the on-video text (the
  generated `.txt` file keeps the natural case, since that's the actual record of what was
  said/sourced). It wraps across up to 5 lines (`wrapAndFitText`, same mechanism as the end-card
  CTA, but a quote can run far longer than that CTA ever does) and shrinks to fit rather than
  being hand-constrained to a word/character limit the way the old AI-written hook was. The
  player's name sits right below it in smaller text ("- PLAYER NAME"), its own separately-sized
  `drawtext` layer — optional: a manually-typed opening line can skip it, in which case that
  layer is left out of the filtergraph entirely rather than drawing an empty "- " line.
- No black boxes, outlines or bars behind/around text — see the glow bullet below for how it stays readable instead.
- **A true soft glow, not a black outline, wherever the text's own color is already doing the
  work of standing out from the scene** (the quote/poster text, the cover title): a black outline
  reads against anything by brute contrast but looks flat and, at least once in practice, the
  wrong size entirely (see below). `pickHookColor()` already chose a color to suit the footage,
  so glow instead of fighting the scene with black. ffmpeg's `drawtext` has no blur of its own —
  a tinted hard border was tried first and looked stiff/plasticky — so the video renders the text
  on its own transparent layer (`pushGlowLayer`/`overlayGlowText` in `edit.mjs`), blurs one copy
  with `gblur`, and composites blur-then-sharp onto the backdrop. The cover uses the SVG
  equivalent, `feGaussianBlur`, the same way.
- **Measure, don't estimate, when sizing text to fit the canvas.** A per-character-width formula
  undershot in practice (a 14-character hook line still ran off the 1080px canvas). `fitTextSize`
  /`measureTextWidth` render the actual line through a throwaway ffmpeg pass (on a canvas wider
  than the video itself, so an oversized line is measured accurately instead of clipping at the
  same edge the video would) and shrink the size until it truly fits, measuring against the exact
  font file the real render uses — for the quote/poster text and the end-card text alike.
- **Wrap before shrinking to illegible.** A long single-line config value (e.g. the end card's
  join CTA) can run past one line's width at any legible size. `wrapAndFitText` packs it across up
  to 3 lines instead, splitting on word boundaries by character count (a cheap proxy for pixel
  width) rather than word count, so a long word landing mid-split doesn't leave one line far wider
  than the other.
- **Multi-line text gets one `drawtext` call per line, each centered independently** — a single
  multi-line `drawtext` left-aligns every line to the longest one instead of centering each, and
  the per-line `text_align` option isn't available on the older bundled-ffmpeg fallback this
  project falls back to, so it can't be relied on.
- All text stays out of the top 15% and bottom 20% of the screen (covered by Instagram's UI).

### Motion
- Text comes in fast (0.2–0.3 s) and leaves fast. No animation that slows things down.
- Cuts between clips: hard cut plus a short white flash (≤0.15 s).
- Logo: small and slightly transparent in the top right corner during clips; the hero of the end card (below).
- Opening, when `cutoutEffect` is on (section 3b): the player is cut out and placed in front of the quote instead of it sitting over plain footage.

No slow-mo replay: an earlier version zoomed in and slowed down the best-scored moment with a
"REPLAY" tag, but the moment DeepSeek picks as best isn't always the clearest one on screen —
replaying an unclear moment just draws more attention to the ambiguity. Dropped rather than kept
as a maybe-wrong highlight.

### Structure of a 15–20 second video
| Part | Length | Content |
| --- | --- | --- |
| Opening | 0–3 s | Best clip + a real football quote, with the player's name below it |
| Body | ~10–14 s | 2–4 moments |
| End card | 3 s | Logo splash (below): title + a general join CTA (`endCardSubtitle`), not a specific schedule — a fixed date on the end card goes stale once that session passes |

**Bottom-center text (optional, user-entered at edit time).** Your own lines (venue, date, a
short tag — whatever you type when asked "Teks tambahan di bagian bawah video?"), top-to-bottom
in the order given, drawn at `h*0.87` and visible across the whole video body (not just the end
card). Styled after streetwear/cafe posters — Off-White specifically: Inter Bold, uppercase,
curly quotation marks around each line, no stroke/shadow — using `fontBottomText`, deliberately
different from the end card's `fontEndCard` font so the two don't compete. Leave it at 0 lines
to skip.

### End card ("logo splash")
Not a slide — a designed badge moment built around the logo, since it's the one brand asset we
fully own (section 3: "Never use" bars club crests/typefaces). The logo carries the end card,
text is secondary:

| Element | Treatment |
| --- | --- |
| Backdrop | Flat (`cfg.colors.background`) — `endGlowPng()`. Two earlier versions were tried and dropped: abstract radial-glow + ring/tick accents (didn't tie back to the logo), then larger/fainter echoes of the logo stacked behind it (read as a dizzying "vertigo" effect rather than motion). Flat is the safer default; revisit with one deliberate layer, not a ripple, if a backdrop is wanted again. |
| Logo | Hero-sized (560 px, up from 420 px), fades in over the first 0.35 s, then holds — not a static drop-in. (A scale-up zoom was tried too, but a time-varying `scale` broke on the older bundled ffmpeg fallback; fade alone works on both.) |
| Title / subtitle | **Designer** (dafont, personal-use license — see fonts/LICENSE-Designer.txt — fine for this community's unmonetized Reels), no outline/shadow (the backdrop here is a designed, controlled graphic, not raw footage, so it doesn't need the legibility armor the quote/poster text uses) — fades in after the logo (title at 0.4 s, subtitle at 0.5 s), so the sequence reads logo-first, text-second. |

Only drawn when a logo is configured (`cutoutEffect`-style graceful fallback: no logo → the
plain flat-background end card, unchanged).

### Cover (minimalist sport aesthetic)
Inspired by editorial sports design: one strong photo, lots of empty space, small tracked
labels, one big condensed title, a single color accent. The schedule block (above) borrows a
second reference: the clean, quiet, minimal-sans aesthetic common to trendy Jakarta (Selatan)
cafe Instagram posts — lots of negative space, muted/warm neutral tones, uncluttered
composition, type that doesn't shout. Worth leaning on more broadly as the cover evolves, not
just for that one block.

**Frame choice and quality gates**
1. DeepSeek picks the labeled frame that works best as a cover: sharp, players large and clearly visible, faces or a celebration if possible, never a blurry or empty wide shot.
2. The editor then checks ±0.75 s around that frame and takes the sharpest one (least motion blur).
3. If that sharpest frame is still quite blurry (blurdetect score ≥ 0.45) or the resulting player
   cutout looks like a failed segmentation (near-empty or near-solid mask — `maskCoverageOk()`),
   the editorial/cutout treatment is skipped for the cover and it falls back to the classic
   layout. A cutout silhouette makes blur and mask seams more visible, not less; the classic
   layout's vignette hides them better. None of this touches which *frame* gets picked — only
   whether the cutout treatment is attempted on it.

**Layout (1080×1920)**
| Element | Style | Position |
| --- | --- | --- |
| Photo | Full bleed, slightly darker and less saturated, soft vignette | Whole frame |
| Gradients | Black fading in at the top (light) and the bottom (strong) | Top 22%, bottom 62% |
| Logo + community name | Logo 88 px, name SemiBold 30 px, wide letter spacing | Top left |
| Red rule | 72×8 px, `red` | Above the kicker |
| Kicker | "MATCH HIGHLIGHTS", SemiBold 36 px, wide letter spacing, `yellow` | Above the title |
| Title | 2–4 words in Indonesian from DeepSeek, ExtraBold up to 180 px, left aligned, max 2 lines | Bottom left, last line ends at y 1600 |
| Schedule (optional) | Venue + date, Designer (`fontEndCard`), 34 px, left aligned, 2 lines max — `"coverSchedule"` in `config.json` (empty = hidden). Styled after the clean minimal-sans look of trendy Jakarta (Selatan) cafe Instagram posts: no stroke, tight tracking, quiet rather than loud. | y 1655–1695, below the title |
| Meta line | "{n} MOMEN · MINI SOCCER JAKARTA", SemiBold 30 px, 60% white | Very bottom |

Everything important sits between y 240 and 1680, the centre 3:4 area the Instagram profile
grid shows. Only the schedule block and meta line fall outside it, visible when the Reels is opened.

**"Text behind the player" variant:** when `cutoutEffect` succeeds (section 3b), the layout
changes to a centered title in Archivo Black with the cutout player placed on top, logo/kicker/
meta line unchanged. Falls back to the layout above on any cutout failure.

**Backdrop, same variant:** referenced from the community's own match-poster designs (one sharp
subject over a motion-blurred, grainy background) rather than the plain vignette the classic
layout uses — the same frame the cutout came from, horizontally motion-blurred (`motionBlurFrame`
in `edit.mjs`; ffmpeg has no motion-blur filter of its own and its `convolution` filter caps out
at 7×7, too short a streak at 1080px wide, so this uses `sharp`'s arbitrary-size convolve kernel
instead), plus a uniform film-grain pass (ffmpeg's `noise` filter, the same one the cinematic
video grade uses) over the whole composite — subject and text included, not just the backdrop.

### Captions
- Option 1: 3–8 words + 1–2 emoji, wordplay if possible.
- Option 3 invites people to play; it mentions the next session only when one is set.
- The banned phrase list in `config.json` always applies.

### Music recommendation
The `.txt` output also carries a mood/genre suggestion plus search keywords for Instagram's and
TikTok's own audio pickers (the `music` field from the vision-model JSON). Deliberately not a
specific song title — trending audio turns over too fast for the AI to guess one that's still
current, and a stale/wrong title would be worse than a mood pointer.

## 5. Settings in config.json

| Key | What it controls |
| --- | --- |
| `font`, `fontSecondary`, `fontFamily` | Bold and secondary font files, and their family name (the cover needs the name) |
| `fontDisplay`, `fontDisplayFamily` | Poster font + family name for the "text behind the player" title (section 3b) |
| `fontEndCard`, `fontEndCardFamily` | Font + family name for the end card and the cover's schedule block |
| `coverKicker`, `coverFooter` | Small texts on the cover; `{n}` becomes the number of clips |
| `coverSchedule` | Optional venue/date block on the cover (section 4, Cover); `\n`-separated, empty = hidden |
| `colors` | `background`, `text`, `red`, `blue`, `yellow` (ffmpeg hex, e.g. `0xE54644`) |
| `nextSession` | Schedule mentioned in caption 3 only (not drawn on the end card — see `endCardSubtitle`); empty = hidden |
| `endCardTitle`, `endCardSubtitle` | Fixed on-video text (Indonesian, for the audience) |
| `footageLook` | `"vivid"` or `"cinematic"` (section 3) |
| `cutoutEffect` | `true`/`false` — "text behind the player" on the cover and video opening (section 3b) |
| `cutoutTextLayer` | `"behind"` (default) or `"front"` — where the quote text sits relative to the player cutout in the video opening (section 3b) |
| `footballQuotes` | Fallback list of `{ quote, player, source }` for the opening text, used only if the live Wikiquote fetch fails — not AI-generated (section 4, Typography) |
| `toonEffect`, `toonCount`, `toonDuration`, `toonModel` | The "goes anime" beat (section 3c): on/off, how many body clips, how many seconds each, which ONNX model |
| `toonPosition` | Where in the timeline (0–1) the "goes anime" beat should land; the eligible clip nearest that point is picked instead of a random one (section 3c) |
| `fontBottomText`, `fontBottomTextFamily` | Font + family name for the optional bottom-center text block, visible through the whole video body (section 4, Structure) |

## 6. Researching graphic design trends

Repeat once a month, or before changing the style. Takes about 30 minutes.

**1. Collect references**
- **Instagram/TikTok football accounts.** Ask Claude to pull the latest Reels of 3–5 accounts through Panggil.net (`instagram_reels`, free) and sort them by views. Mix big clubs with accounts closer to us: Indonesian Liga 1 clubs, futsal and mini soccer communities, grassroots football creators.
- **Watch the top 5 by views of each account** in the Instagram app and save them to a collection called "Design reference".
- **Design galleries:** search Behance and Dribbble for "football social media", "matchday motion graphics", "sports reels template"; Pinterest for "football instagram design".
- **Trend reports:** yearly design trend articles from Adobe, Canva and Envato, filtered to what fits sports video.

**2. Note the same things for every reference**

| Look at | Questions |
| --- | --- |
| Hook | What appears in the first second? Text or action? How many words? |
| Typography | Condensed or wide? Outline, box or shadow? Where on screen? |
| Color | Grade bright or dark? Which accent colors? |
| Motion | How does text enter and leave? Which transitions? How long is each shot? |
| Gimmick | Is there one special element (counter, cut-out, stats, emoji)? |
| Length and ending | Total length? How does it end (logo, call to action, loop)? |
| Performance | Views compared with that account's average. Only copy patterns from above-average videos. |

**3. Decide and update**
- Keep a trend only if it appears in at least 2 of the accounts and fits phone footage.
- Write the change into this guideline first (what, why, and which reference it came from).
- Then ask Claude to apply it to `edit.mjs` / `config.json` and run `npm test`.
- Try one change at a time for 2–3 posts and compare views with the previous posts before keeping it.

**Legal check before using a trend:** recreate the *idea* with our own colors, fonts and footage.
Don't download templates, music, logos or fonts unless their license allows commercial use
(OFL fonts, CC0 graphics, licensed template packs).
