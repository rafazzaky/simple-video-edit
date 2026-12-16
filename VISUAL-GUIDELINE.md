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
| Hook, end card title, labels | **Barlow Condensed ExtraBold** | Used by the editor: `fonts/BarlowCondensed-ExtraBold.ttf` |
| Secondary text (schedule, small lines) | Barlow Condensed SemiBold | Downloaded: `fonts/BarlowCondensed-SemiBold.ttf` |
| Alternatives with the same feel | Bebas Neue, Oswald, Anton | All OFL, from Google Fonts |

To change the font, put the `.ttf` in `fonts/` and update `"font"` in `config.json`.

### Colors
Colors themselves can't be copyrighted, but exact brand codes next to football imagery can make
a video look like official club content. So we use our logo's colors, which already sit in the
same family, plus one highlight inspired by the references:

| Role | Color | Inspired by |
| --- | --- | --- |
| Base, end card | Black `#0D0C0C` | Chelsea's dark cinematic covers; our logo outline |
| Main text | White `#F2F2F2` | All three |
| Accent 1 (hook bar) | Red `#E54644` | Barcelona's blue-and-garnet pairing; our logo |
| Accent 2 (end card bar) | Blue `#3567A2` | Barcelona and Chelsea blue; our logo |
| Highlight (REPLAY tag) | Signal yellow `#FFD60A` | Dortmund's yellow and black (not their exact brand code) |

Footage grade: bright and vivid (contrast +8%, saturation +25%). The dark cinematic grade is
for photos and portraits (covers, player cards), not for phone footage of evening matches.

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
- Hook: 2–6 words, max 2 lines of 14 characters, large (120 px ≈ 6% of screen height).
- No black boxes behind text: a thin outline plus soft shadow keeps it readable; a short red bar sits above the hook.
- All text stays out of the top 15% and bottom 20% of the screen (covered by Instagram's UI).

### Motion
- Text comes in fast (0.2–0.3 s) and leaves fast. No animation that slows things down.
- Cuts between clips: hard cut plus a short white flash (≤0.15 s).
- Replay: only for the best moment (highest score, at least 3/5), 2× slow-mo, light 1.2× zoom, small yellow "REPLAY" tag.
- Logo: small and slightly transparent in the top right corner; big only on the end card.

### Structure of a 15–20 second video
| Part | Length | Content |
| --- | --- | --- |
| Opening | 0–3 s | Best clip + hook text |
| Body | ~10–14 s | 2–4 moments, one replay for the best |
| End card | 3 s | Logo, call to play together; next session **optional** (leave `nextSession` empty in `config.json` to hide it) |

### Cover (minimalist sport aesthetic)
Inspired by editorial sports design: one strong photo, lots of empty space, small tracked
labels, one big condensed title, a single color accent.

**Frame choice**
1. DeepSeek picks the labeled frame that works best as a cover: sharp, players large and clearly visible, faces or a celebration if possible, never a blurry or empty wide shot.
2. The editor then checks ±0.75 s around that frame and takes the sharpest one (least motion blur).

**Layout (1080×1920)**
| Element | Style | Position |
| --- | --- | --- |
| Photo | Full bleed, slightly darker and less saturated, soft vignette | Whole frame |
| Gradients | Black fading in at the top (light) and the bottom (strong) | Top 22%, bottom 62% |
| Logo + community name | Logo 88 px, name SemiBold 30 px, wide letter spacing | Top left |
| Red rule | 72×8 px, `red` | Above the kicker |
| Kicker | "MATCH HIGHLIGHTS", SemiBold 36 px, wide letter spacing, `yellow` | Above the title |
| Title | 2–4 words in Indonesian from DeepSeek, ExtraBold up to 180 px, left aligned, max 2 lines | Bottom left, last line ends at y 1600 |
| Meta line | "{n} MOMEN · MINI SOCCER JAKARTA", SemiBold 30 px, 60% white | Very bottom |

Everything important sits between y 240 and 1680, the centre 3:4 area the Instagram profile
grid shows. Only the meta line falls outside it, visible when the Reels is opened.

### Captions
- Option 1: 3–8 words + 1–2 emoji, wordplay if possible.
- Option 3 invites people to play; it mentions the next session only when one is set.
- The banned phrase list in `config.json` always applies.

## 5. Settings in config.json

| Key | What it controls |
| --- | --- |
| `font`, `fontSecondary`, `fontFamily` | Bold and secondary font files, and their family name (the cover needs the name) |
| `coverKicker`, `coverFooter` | Small texts on the cover; `{n}` becomes the number of clips |
| `colors` | `background`, `text`, `red`, `blue`, `yellow` (ffmpeg hex, e.g. `0xE54644`) |
| `nextSession` | Schedule on the end card and in caption 3; empty = hidden |
| `endCardTitle`, `endCardSubtitle`, `replayLabel` | Fixed on-video text (Indonesian, for the audience) |
| `replaySeconds` | Maximum replay length before slow-mo |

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
