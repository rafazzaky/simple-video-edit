# Simple Video Edit

Turns raw mini soccer clips from a Google Drive folder into one ready-to-post Instagram Reels,
with captions and a cover image. Built for **The Blessed Ballers** community
([@theblessedballers_jkt](https://instagram.com/theblessedballers_jkt)).

You give it a Drive folder link, answer three questions, and get:

| File | What it is |
| --- | --- |
| `highlights-<time>.mp4` | Vertical 9:16 video (1080×1920, 30 fps) |
| `highlights-<time>-cover.jpg` | Designed cover image to pick as the Reels cover |
| `highlights-<time>.txt` | Hook text, cover title, 3 caption options with hashtags, AI model used and its cost, clips used |

## What the editor does

1. Lists the videos in a public Google Drive folder and picks the number you ask for at random.
2. Sends a few frames of every clip to DeepSeek, which finds the key moment of each clip (goal, save, celebration…), scores it 1–5, picks the best cover frame and writes the hook, cover title and captions in Indonesian.
3. Cuts every clip around its key moment. Better moments get more time; the total matches the length you asked for.
4. Edits the video with ffmpeg:
   - full vertical crop and punchier colors
   - hook text with a red accent bar over the first 3 seconds
   - short white flash on every cut
   - one slow-mo replay (with zoom and a "REPLAY" tag) for the best moment
   - community logo in the corner
   - end card with the big logo, call to action and (optionally) the next session
5. Builds the cover: the sharpest frame near the chosen moment, in a minimalist sport layout with title, logo and labels.

The full style rules are in [VISUAL-GUIDELINE.md](VISUAL-GUIDELINE.md).

## Requirements

| Tool | Version | Why |
| --- | --- | --- |
| [Node.js](https://nodejs.org) | 20 or newer | Runs the editor |
| [ffmpeg](https://ffmpeg.org) | 7 or newer | Cuts, edits and encodes the video |
| DeepSeek API key | — | Finds key moments and writes the copy ([platform.deepseek.com](https://platform.deepseek.com)) |

## Setup

**1. Install ffmpeg**

```powershell
# Windows
winget install Gyan.FFmpeg
```
```bash
# macOS
brew install ffmpeg
```
Open a new terminal afterwards and check it works: `ffmpeg -version`.

**2. Install the dependencies**

```bash
npm install
```

**3. Save your DeepSeek API key as an environment variable**

Windows (PowerShell). The key is typed hidden and never shows up in your history:
```powershell
$k = Read-Host "DeepSeek API key" -AsSecureString
[Environment]::SetEnvironmentVariable("DEEPSEEK_API_KEY", [System.Net.NetworkCredential]::new("", $k).Password, "User")
```
macOS/Linux: add `export DEEPSEEK_API_KEY="..."` to `~/.zshrc` or `~/.bashrc`.

Close and reopen the terminal (in VS Code, restart VS Code) so the variable is picked up.
Never put the key in `config.json` or any file in this repo.

**4. Check the logo**

The community logo is `logo.svg` in the repo root. To use another logo, replace that file
(SVG or PNG) or point `"logo"` in `config.json` to it.

**5. Run the self-test** (no Google Drive or DeepSeek needed)

```bash
npm test
```
It renders two short videos from synthetic clips and checks size, length, audio, frame rate,
the replay rules and the cover. Every line should end with ✓.

## Usage

**1. Prepare the Google Drive folder**

- Put the raw clips (`.mp4`, `.mov`, `.m4v`, `.mkv`) in one folder.
- Share the folder: **Share → General access → Anyone with the link → Viewer**.
- Copy the folder link.

**2. Run the editor**

```bash
node edit.mjs "https://drive.google.com/drive/folders/<folder-id>?usp=sharing"
```

It asks three questions:

```
Found 72 videos. How many to use? 4
Final video length in seconds? (Enter = 20) 18
AI model (DeepSeek prices from https://api-docs.deepseek.com/quick_start/pricing, checked 2026-12-16; now off-peak, half price):
  1. Budget   ≈ $0.0030  deepseek-flash watches and writes, short thinking
  2. Careful  ≈ $0.0051  deepseek-flash thinks longer: more accurate moments and cover frame
  3. Best     ≈ $0.0173  Careful + deepseek-v4-pro rewrites hook, cover title and captions
Choose 1-3 (Enter = 2) 3
```

To skip the questions, pass the answers as arguments:

```bash
node edit.mjs "<folder link>" 4 18 3
#                             │  │  └ model: 1 Budget, 2 Careful, 3 Best
#                             │  └ final length in seconds (at least 3 + 2 per clip)
#                             └ number of clips
```

While it runs it shows the clips it picked, the key moment found in each, and the actual
DeepSeek cost. A run with 3–6 clips usually takes 1–3 minutes, mostly downloading.

**3. Post it**

1. Open `ready-to-upload/` and watch the video.
2. Upload the `.mp4` to Instagram as a Reels. Pick `*-cover.jpg` as the cover (**Edit cover → Add from camera roll**).
3. Choose one of the three captions from the `.txt` file and adjust it if needed.
4. Add music in the Instagram app (it handles the licensing; the video has only the original sound).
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
| `nextSession` | Next match schedule, shown on the end card and in caption 3. Leave empty (`""`) to hide it |
| `endCardTitle`, `endCardSubtitle`, `replayLabel` | Fixed text in the video |
| `coverKicker`, `coverFooter` | Small text on the cover; `{n}` becomes the number of clips |
| `replaySeconds` | Maximum replay length before slow-mo |
| `colors` | `background`, `text`, `red`, `blue`, `yellow` as ffmpeg hex (`0xE54644`) |
| `logo` | Logo file (SVG or PNG) |
| `font`, `fontSecondary`, `fontFamily` | Bold and secondary font files and their family name |
| `deepseekPrices` | DeepSeek prices for the cost estimate |

## Project structure

```
edit.mjs              the editor (single file)
config.json           settings
VISUAL-GUIDELINE.md   style guide for the video and cover, plus how to research design trends
logo.svg              community logo
fonts/                Barlow Condensed (SIL Open Font License, see fonts/OFL.txt)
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
| `ffmpeg failed` / `'ffmpeg' is not recognized` | Install ffmpeg 7+ and open a new terminal |
| `Logo … not found` | Put `logo.svg` in the repo root or fix `"logo"` in `config.json` |

## Known limitations

- **Center crop:** horizontal footage is cropped to the middle third, so action near the edges can fall out of frame.
- **Key moments are estimates:** DeepSeek sees frames a few seconds apart, so a moment can be off by 1–2 seconds; trims are kept longer than the moment to compensate.
- **Google Drive listing** uses a public, unofficial folder page (no API key, no subfolders). If Google changes it, the listing has to switch to the Drive API.
- **Upload is manual:** results stay in `ready-to-upload/`.

## License notes

- Fonts: Barlow Condensed, © The Barlow Project Authors, [SIL Open Font License 1.1](fonts/OFL.txt).
- Logo: © The Blessed Ballers. Not for reuse outside the community.
