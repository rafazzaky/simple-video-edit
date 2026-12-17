# Simple Video Edit

Turns raw mini soccer clips from a Google Drive folder into one ready-to-post Instagram Reels,
with captions and a cover image. Built for **The Blessed Ballers** community
([@theblessedballers_jkt](https://instagram.com/theblessedballers_jkt)).

You give it a Drive folder link, answer a few questions, and get:

| File | What it is |
| --- | --- |
| `highlights-<time>.mp4` | Vertical 9:16 video (1080×1920, 30 fps, libx264 `-preset slow -crf 18` — tuned for quality over encode speed since Instagram/TikTok re-compress it again on upload) |
| `highlights-<time>-cover.jpg` | Designed cover image to pick as the Reels cover |
| `highlights-<time>.txt` | Hook text, cover title, 3 caption options with hashtags, music mood/keyword suggestions for Instagram and TikTok, AI model used and its cost, clips used |

## What the editor does

1. Lists the videos in a public Google Drive folder and picks them: a number at random, a range ("3-7"), or an exact list ("1,3,5") in the order you give.
2. Sends a few frames of every clip to DeepSeek, which finds the key moment of each clip (goal, save, celebration…), scores it 1–5, picks the best cover frame and writes the hook, cover title and captions in Indonesian.
3. Cuts every clip around its key moment. Better moments get more time; the total matches the length you asked for.
4. Edits the video with ffmpeg:
   - full vertical crop and punchier colors
   - hook text with a red accent bar over the first 3 seconds (glowing in its own color, not a black outline, when it needs to stand out from the footage)
   - short white flash on every cut
   - one slow-mo replay (with zoom and a "REPLAY" tag) for the best moment
   - optionally, a brief clip or two "goes anime" (AnimeGANv2) for a second or so before the cut
   - community logo in the corner
   - optional bottom-center text block (your own lines, Off-White-poster style: Inter, uppercase, curly quotes), visible through the whole video body
   - end card logo splash: flat background, the logo fades in, then the title and a general join CTA (Designer font) — not a specific schedule, so it never goes stale
5. Builds the cover: the sharpest frame near the chosen moment, in a minimalist sport layout with title, logo and labels — skipped in favor of the classic layout if the frame's still blurry or the cutout looks like a failed mask.

The full style rules are in [VISUAL-GUIDELINE.md](VISUAL-GUIDELINE.md).

## Requirements

| Tool | Version | Why |
| --- | --- | --- |
| [Node.js](https://nodejs.org) | 20 or newer | Runs the editor |
| DeepSeek API key | — | Finds key moments and writes the copy ([platform.deepseek.com](https://platform.deepseek.com)) |

ffmpeg/ffprobe need no separate install — `npm install` pulls in a working build
(`@ffmpeg-installer/ffmpeg`, `@ffprobe-installer/ffprobe`). If a full ffmpeg is already on your
PATH (`ffmpeg -filters` lists `drawtext`), the editor uses that one instead — it's newer and has
one extra filter (`blurdetect`) the bundled build doesn't, used to sharpen the cover frame pick.
Neither is required; the bundled build works on its own.

## Setup

**1. Install the dependencies**

```bash
npm install
```

**2. Save your DeepSeek API key as an environment variable**

Windows (PowerShell). The key is typed hidden and never shows up in your history:
```powershell
$k = Read-Host "DeepSeek API key" -AsSecureString
[Environment]::SetEnvironmentVariable("DEEPSEEK_API_KEY", [System.Net.NetworkCredential]::new("", $k).Password, "User")
```
macOS/Linux: add `export DEEPSEEK_API_KEY="..."` to `~/.zshrc` or `~/.bashrc`.

Close and reopen the terminal (in VS Code, restart VS Code) so the variable is picked up.
Never put the key in `config.json` or any file in this repo.

**3. Check the logo**

The community logo is `logo.svg` in the repo root. To use another logo, replace that file
(SVG or PNG) or point `"logo"` in `config.json` to it.

**4. Run the self-test** (no Google Drive or DeepSeek needed)

```bash
npm test
```
It renders two short videos from synthetic clips and checks size, length, audio, frame rate,
the replay rules and the cover. Every line should end with ✓. Budget real time for it: the
"text behind the player" video intro (section 3b in the visual guideline) cuts the player out
frame by frame, which alone can take ~10 minutes per rendered video — normal, not stuck. Set
`"cutoutEffect": false` in `config.json` first if you just want a quick sanity check.

## Usage

**1. Prepare the Google Drive folder**

- Put the raw clips (`.mp4`, `.mov`, `.m4v`, `.mkv`) in one folder.
- Share the folder: **Share → General access → Anyone with the link → Viewer**.
- Copy the folder link.

**2. Run the editor**

```bash
node edit.mjs "https://drive.google.com/drive/folders/<folder-id>?usp=sharing"
```

It first lists every video in the folder with a number, then asks a few questions:

```
Found 72 videos:
  1. IMG_0501.mp4
  2. IMG_0502.mp4
  3. IMG_0503.mp4
  ...
How many to use? (a number = that many at random; "3-7" = that range in order; "1,3,5" = exactly those, in that order) 4
Final video length in seconds? (Enter = 20) 18
AI model (DeepSeek prices from https://api-docs.deepseek.com/quick_start/pricing, checked 2026-12-16; now off-peak, half price):
  1. Budget   ≈ $0.0030  deepseek-flash watches and writes, short thinking
  2. Careful  ≈ $0.0051  deepseek-flash thinks longer: more accurate moments and cover frame
  3. Best     ≈ $0.0173  Careful + deepseek-v4-pro rewrites hook, cover title and captions
Choose 1-3 (Enter = 2) 3
Catatan untuk AI? (opsional, Enter untuk lewati) final musim ini, lawan FC Garuda
Teks tambahan di bagian bawah video? Berapa baris? (opsional, Enter = 0) 2
  Baris 1: Bestindo Sports Center
  Baris 2: 4 Oktober 2026
```

"How many to use?" takes three shapes:

| Answer | Meaning |
| --- | --- |
| `4` | 4 videos, picked at random |
| `3-7` | Videos 3 to 7 from the numbered list, in that order (no shuffle) |
| `1,3,5,8` | Exactly those videos, in the order given (no shuffle) — the first one becomes the opening/hook clip |

The notes are free text sent straight to DeepSeek as true facts/instructions for this
video — team names, context, what to mention or avoid. It never invents facts on its own,
so anything not visible in the frames (names, the score, the occasion) only ends up in the
hook/captions if you say so here. Leave it empty to skip.

The bottom-text question is optional (Enter = 0 lines, nothing shown). When used, it draws
your own lines bottom-center, visible through the whole video — not just the end card —
styled after streetwear/cafe posters (Inter, uppercase, curly quotes around each line), e.g.
a venue + date for the next session.

To skip the questions, pass the answers as arguments:

```bash
node edit.mjs "<folder link>" 4 18 3 "final musim ini, lawan FC Garuda" "Bestindo Sports Center|4 Oktober 2026"
node edit.mjs "<folder link>" 3-7 18 3 "" ""
node edit.mjs "<folder link>" 1,3,5,8 18 3 "" ""
#                             │       │  │  │                            └ bottom-text lines, "|"-separated (optional, "" to skip)
#                             │       │  │  └ notes for DeepSeek (optional, "" to skip)
#                             │       │  └ model: 1 Budget, 2 Careful, 3 Best
#                             │       └ final length in seconds (at least 3 + 2 per clip)
#                             └ number, range ("3-7") or list ("1,3,5") of clips
```

While it runs it shows the clips it picked, the key moment found in each, and the actual
DeepSeek cost. A run with 3–6 clips usually takes 1–3 minutes, mostly downloading.

**3. Post it**

1. Open `ready-to-upload/` and watch the video.
2. Upload the `.mp4` to Instagram as a Reels. Pick `*-cover.jpg` as the cover (**Edit cover → Add from camera roll**).
3. Choose one of the three captions from the `.txt` file and adjust it if needed.
4. Add music in the Instagram/TikTok app (it handles the licensing; the video has only the
   original sound) — the `.txt` file's MUSIC section suggests a mood/genre and search keywords
   for each platform's own audio picker, not a specific song (trending audio changes too fast to
   guess reliably).
5. Optional: upload the three files to a `result` folder in Google Drive as an archive.

## AI models and cost

Only `deepseek-flash` can see images, so it always watches the frames. The three options:

| Option | What happens | When to use |
| --- | --- | --- |
| 1 Budget | `deepseek-flash` with short thinking does everything | Quick drafts |
| 2 Careful (default) | `deepseek-flash` thinks longer | Better key moments and cover frame |
| 3 Best | Careful, then `deepseek-v4-pro` rewrites the hook, cover title and captions | Best writing |

Costs are fractions of a US cent per video. The menu estimates each option before you choose:
input is measured (a frame is about 311 tokens), output is a rough guess. DeepSeek charges
half price off-peak; peak is 01:00–04:00 and 06:00–10:00 UTC, Monday to Friday
(08:00–11:00 and 13:00–17:00 WIB). The actual cost is printed after each run and saved in the
`.txt` file.

Prices are stored in `config.json` under `deepseekPrices`, taken from the
[official pricing page](https://api-docs.deepseek.com/quick_start/pricing). DeepSeek has no
pricing API, so update them by hand when the page changes (`checked` holds the date).

## Configuration

Everything you're likely to change is in [config.json](config.json):

| Key | What it controls |
| --- | --- |
| `outputDir` | Where results are saved (default `./ready-to-upload`) |
| `community`, `voice`, `captionExamples` | Who writes the captions and in which voice. Add captions you like to `captionExamples` to steer the style |
| `bannedPhrases` | Words the AI must never use |
| `hashtags` | Added under every caption |
| `nextSession` | Next match schedule, mentioned in caption 3 only (not on the end card). Leave empty (`""`) to hide it |
| `endCardTitle`, `endCardSubtitle`, `replayLabel` | Fixed text in the video. `endCardSubtitle` is the end card's join CTA (e.g. "Mau main mini soccer bareng? Silakan WA ke nomor yang ada di bio") — kept general, not a specific schedule, so it doesn't go stale |
| `coverKicker`, `coverFooter` | Small text on the cover; `{n}` becomes the number of clips |
| `coverSchedule` | Optional venue/date block on the cover, cafe-post style, see below. `\n`-separated, empty (`""`) to hide |
| `toonPosition` | Where in the timeline (0–1, fraction of total length) the "goes anime" beat should land; the nearest eligible clip to that point is picked, not a random one |
| `replaySeconds` | Maximum replay length before slow-mo |
| `colors` | `background`, `text`, `red`, `blue`, `yellow` as ffmpeg hex (`0xE54644`) |
| `logo` | Logo file (SVG or PNG) |
| `font`, `fontSecondary`, `fontFamily` | Bold and secondary font files and their family name |
| `fontDisplay`, `fontDisplayFamily` | Poster font for the "text behind the player" title, see below |
| `fontJersey`, `fontJerseyFamily` | Font for the REPLAY tag, styled after European club jersey numbers |
| `fontEndCard`, `fontEndCardFamily` | Font for the end card and the cover's schedule block (Designer by default — free for personal use, see License notes) |
| `fontBottomText`, `fontBottomTextFamily` | Font for the optional bottom-center text block (Inter by default), kept distinct from the end-card font |
| `footageLook` | `"vivid"` (bright/punchy) or `"cinematic"` (football-aesthetic-edit grade, default) |
| `cutoutEffect` | `true`/`false` — cuts the player out of the cover and video opening to put the title behind them instead of over them (see below) |
| `cutoutTextLayer` | `"behind"` (default) or `"front"` — put the video opening's hook text behind the player cutout, or on top of everything |
| `toonEffect`, `toonCount`, `toonDuration`, `toonModel` | The "goes anime" beat, see below |
| `deepseekPrices` | DeepSeek prices for the cost estimate |

### "Text behind the player"

When `cutoutEffect` is on (default), the editor cuts the player out of a frame with a local
background-removal model (`@imgly/background-removal-node` — no API key, no per-call cost, but
the first run downloads a model and every run is a bit slower) and puts the title behind them
instead of over them:

- **Cover:** always attempted; one model run on the chosen cover frame.
- **Video opening:** the first ~3 seconds of the hook clip are cut out frame by frame — noticeably
  slower to render (a model run per frame) — so the player appears to move in front of the hook
  text instead of the text sitting over plain footage. The backdrop is darkened but not blurred,
  and the text sits higher up (less likely to land on the player) than the classic hook. If a
  particular clip's cutout mask comes out messy, set `"cutoutTextLayer": "front"` to draw the
  text on top of everything instead — it stops depending on the cutout for legibility.

Either one falls back to the plain layout/footage on any failure, so it never breaks a run. Turn
`cutoutEffect` off in `config.json` to skip it (faster renders, classic layout). Details and the
reference this was modeled on are in [VISUAL-GUIDELINE.md](VISUAL-GUIDELINE.md) section 3b.

### "Goes anime" effect

When `toonEffect` is on (default), the last `toonDuration` seconds (default 1.2s) of
`toonCount` (default 1) body clips — never the hook, never the clip with the replay — are
stylized frame by frame with AnimeGANv2 before the cut to the next clip. Runs at half
resolution for speed, upscaled back. Falls back to the plain clip on any failure.

**License note:** `models/AnimeGANv2_Hayao.onnx` is **non-commercial use only** — see
[models/AnimeGANv2-LICENSE.txt](models/AnimeGANv2-LICENSE.txt). Fine for this community's
unmonetized Reels. If you reuse this project somewhere that needs a commercial license, swap
the model (and update `"toonModel"`) before turning this on. Set `"toonEffect": false` to skip
it entirely. Details and the alternatives considered are in
[VISUAL-GUIDELINE.md](VISUAL-GUIDELINE.md) section 3c.

## Project structure

```
edit.mjs              the editor (single file)
config.json           settings
VISUAL-GUIDELINE.md   style guide for the video and cover, plus how to research design trends
logo.svg              community logo
fonts/                Barlow Condensed + Archivo Black + Russo One + Inter (SIL Open Font License, see fonts/OFL*.txt)
                      + Designer (personal-use license, see fonts/LICENSE-Designer.txt)
models/               AnimeGANv2_Hayao.onnx for the "goes anime" effect (non-commercial license, see models/AnimeGANv2-LICENSE.txt)
ready-to-upload/      results (not committed)
```

## Troubleshooting

| Message | Fix |
| --- | --- |
| `DEEPSEEK_API_KEY is not set.` | Do setup step 3, then reopen the terminal or VS Code |
| `DeepSeek HTTP 401 (wrong DeepSeek key)` | Save the key again (setup step 3) |
| `DeepSeek HTTP 402 (DeepSeek balance is empty)` | Top up at [platform.deepseek.com](https://platform.deepseek.com) |
| `No videos in that folder…` / `Could not download…` | Set the folder to "Anyone with the link" (usage step 1) |
| `DeepSeek returned an empty answer` | Run it again; DeepSeek sometimes returns nothing |
| `ffmpeg failed` with a filter error | Rare: a system ffmpeg on PATH is being used (see Requirements) and it's missing a filter. Remove/rename it from PATH to fall back to the bundled build, or install a fuller ffmpeg |
| `Logo … not found` | Put `logo.svg` in the repo root or fix `"logo"` in `config.json` |

## Known limitations

- **Center crop:** horizontal footage is cropped to the middle third, so action near the edges can fall out of frame.
- **Key moments are estimates:** DeepSeek sees frames a few seconds apart, so a moment can be off by 1–2 seconds; trims are kept longer than the moment to compensate.
- **Google Drive listing** uses a public, unofficial folder page (no API key, no subfolders). If Google changes it, the listing has to switch to the Drive API.
- **Upload is manual:** results stay in `ready-to-upload/`.

## License notes

- Fonts: Barlow Condensed, © The Barlow Project Authors, [SIL Open Font License 1.1](fonts/OFL.txt); Archivo Black, © The Archivo Black Project Authors, [SIL Open Font License 1.1](fonts/OFL-ArchivoBlack.txt); Russo One, © Jovanny Lemonad, [SIL Open Font License 1.1](fonts/OFL-RussoOne.txt); Inter, © The Inter Project Authors, [SIL Open Font License 1.1](fonts/OFL-Inter.txt); Designer, **free for personal use only** (not clearly cleared for commercial use), see [fonts/LICENSE-Designer.txt](fonts/LICENSE-Designer.txt) — fine for this community's unmonetized Reels, contact the author for a commercial license before reusing elsewhere.
- Logo: © The Blessed Ballers. Not for reuse outside the community.
