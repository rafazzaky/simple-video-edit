// Highlight compilation editor for The Blessed Ballers mini soccer community.
//
//   node edit.mjs "<Google Drive folder link>" [count] [seconds] [model 1-3]
//       Picks [count] random videos from the folder (access: "Anyone with the link"), merges
//       them into one Reels of [seconds] plus a caption file and a cover image in outputDir.
//       Anything not given on the command line is asked for. The model menu shows the
//       estimated DeepSeek cost of every option; the actual cost is printed at the end.
//   node edit.mjs --test
//       Checks the video pipeline with synthetic clips (no Google Drive, no DeepSeek).
//
// Style follows VISUAL-GUIDELINE.md: full vertical 9:16 (center crop), punchier colors, outlined
// hook text with a red accent bar, white flash on every cut, each clip trimmed around its key
// moment, one slow-mo replay for the best moment, corner logo, black end card with big logo.
// DeepSeek looks at frames from every clip to find the key moments, then writes the captions.
// Logo: put logo.svg (or .png) in this folder, matching "logo" in config.json.
// Needs: ffmpeg, npm install, and the DEEPSEEK_API_KEY environment variable.
import { Resvg } from "@resvg/resvg-js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const run = promisify(execFile);
const cfg = JSON.parse(fs.readFileSync("config.json", "utf8"));
const W = 1080, H = 1920, END_SEC = 3, MAX_FRAMES = 24, DEFAULT_SEC = 20;
const GRADE = "eq=contrast=1.08:saturation=1.25"; // footage stays bright and vivid
const FILL = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

async function ff(bin, args, cwd) {
  try {
    return (await run(bin, args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
  } catch (e) {
    const tail = String(e.stderr || e.message).trim().split("\n").slice(-6).join("\n");
    throw new Error(`${bin} failed:\n${tail}`);
  }
}

async function probe(file) {
  const j = JSON.parse(await ff("ffprobe", ["-v", "error", "-show_entries",
    "format=duration:stream=codec_type", "-of", "json", file]));
  return { dur: Number(j.format.duration), hasAudio: j.streams.some((s) => s.codec_type === "audio") };
}

// ---------- Google Drive (public folder, no API) ----------

const VIDEO = /\.(mp4|mov|m4v|mkv)$/i;
const unescapeHtml = (s) => s.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const ACCESS_HINT = 'Make sure its access is "Anyone with the link".';

// ponytail: uses the embeddedfolderview page (unofficial, no subfolders).
// If it ever stops working, switch to the Google Drive API.
async function listVideos(folderId) {
  const res = await fetch(`https://drive.google.com/embeddedfolderview?id=${folderId}`);
  if (!res.ok) throw new Error(`Could not open the folder (HTTP ${res.status}). ${ACCESS_HINT}`);
  const html = await res.text();
  return [...html.matchAll(/id="entry-([\w-]{20,})"[\s\S]*?flip-entry-title">([^<]*)</g)]
    .map(([, id, name]) => ({ id, name: unescapeHtml(name) }))
    .filter((f) => VIDEO.test(f.name));
}

async function download(file, dir, i) {
  const res = await fetch(`https://drive.usercontent.google.com/download?id=${file.id}&export=download&confirm=t`);
  if (!res.ok || (res.headers.get("content-type") || "").startsWith("text/html")) {
    throw new Error(`Could not download ${file.name}. ${ACCESS_HINT}`);
  }
  const dest = path.join(dir, `${i}-${path.basename(file.name)}`);
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest));
  return dest;
}

// ---------- DeepSeek: model choice and cost ----------

// Only deepseek-flash can see images, so it always watches the frames. The modes differ in
// how long it thinks, and whether deepseek-v4-pro (text only, stronger writer) rewrites the
// hook, cover title and captions from flash's notes.
const MODES = [
  { label: "Budget", about: "deepseek-flash watches and writes, short thinking",
    vision: { model: "deepseek-flash", effort: "low" } },
  { label: "Careful", about: "deepseek-flash thinks longer: more accurate moments and cover frame",
    vision: { model: "deepseek-flash", effort: "high" } },
  { label: "Best", about: "Careful + deepseek-v4-pro rewrites hook, cover title and captions",
    vision: { model: "deepseek-flash", effort: "high" }, writer: { model: "deepseek-v4-pro", effort: "high" } },
];
const DEFAULT_MODE = 2;
// Token counts for the estimate. A 512 px frame measured 311 tokens (16 Dec 2026); the rest are
// ponytail: rough guesses for output and thinking. The actual cost is printed after every run:
// adjust these when the estimate keeps missing.
const EST = { frame: 320, prompt: 2500, out: { low: 2500, high: 6000 }, writerIn: 3500, writerOut: 5000 };

// DeepSeek charges half price off-peak. Peak: 01:00-04:00 and 06:00-10:00 UTC, Mon-Fri.
// ponytail: Chinese public holidays (off-peak all day) are not detected, so the estimate
// shows the peak price then, never less than the real one.
function isPeak(d = new Date()) {
  const day = d.getUTCDay(), h = d.getUTCHours();
  return day >= 1 && day <= 5 && ((h >= 1 && h < 4) || (h >= 6 && h < 10));
}

function costUsd(model, { hit = 0, miss = 0, out = 0 }) {
  const p = cfg.deepseekPrices.models[model];
  return (isPeak() ? 1 : 0.5) * (hit * p.inputHit + miss * p.inputMiss + out * p.output) / 1e6;
}

function estimateUsd(mode, frameCount) {
  const v = mode.vision;
  let usd = costUsd(v.model, { miss: frameCount * EST.frame + EST.prompt, out: EST.out[v.effort] });
  if (mode.writer) usd += costUsd(mode.writer.model, { miss: EST.writerIn, out: EST.writerOut });
  return usd;
}

const usdText = (x) => `$${x.toFixed(4)}`;

async function askMode(frameCount, arg) {
  const p = cfg.deepseekPrices;
  const list = MODES.map((m, i) =>
    `  ${i + 1}. ${m.label.padEnd(8)} ≈ ${usdText(estimateUsd(m, frameCount))}  ${m.about}`).join("\n");
  const answer = arg || await ask(`AI model (DeepSeek prices from ${p.source}, checked ${p.checked}; ` +
    `now ${isPeak() ? "peak" : "off-peak, half price"}):\n${list}\nChoose 1-${MODES.length} (Enter = ${DEFAULT_MODE}) `);
  const n = Number(answer || DEFAULT_MODE);
  if (!MODES[n - 1]) throw new Error(`Model choice must be 1 to ${MODES.length}.`);
  return MODES[n - 1];
}

async function chat({ model, effort }, system, content) {
  const res = await fetch("https://api.deepseek.com/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 16000, reasoning_effort: effort, response_format: { type: "json_object" },
      messages: [{ role: "system", content: system }, { role: "user", content }] }),
  });
  if (!res.ok) {
    const hint = res.status === 401 ? " (wrong DeepSeek key)" : res.status === 402 ? " (DeepSeek balance is empty)" : "";
    throw new Error(`DeepSeek HTTP ${res.status}${hint}: ${(await res.text()).slice(0, 300)}`);
  }
  const body = await res.json();
  // DeepSeek's JSON mode sometimes returns empty content.
  const text = body.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error(`${model} returned an empty answer. Run it again.`);
  const u = body.usage ?? {};
  return { out: JSON.parse(text),
    usd: costUsd(model, { hit: u.prompt_cache_hit_tokens, miss: u.prompt_cache_miss_tokens, out: u.completion_tokens }) };
}

// ---------- DeepSeek: key moments, hook text and captions ----------

function persona() {
  const examples = cfg.captionExamples.length
    ? "\nCaptions the admin likes (copy the voice, not the content):\n" +
      cfg.captionExamples.map((c) => `---\n${c}`).join("\n") + "\n---"
    : "";
  return `You are the Instagram admin of "${cfg.community}", a mini soccer community in Jakarta. You write for a Reels that compiles several moments from the community's own matches.

Voice: ${cfg.voice}${examples}
Write the hook, cover title and captions in Indonesian.

Rules so it does not read like AI writing:
- Only describe what is actually visible in the frames or stated in the notes and hints. Never invent player names, scores or events.
- Short, specific sentences. No generic hype words. Never use these phrases: ${cfg.bannedPhrases.join(", ")}.
- At most 2 emoji per caption. No hashtags (they are added automatically).
- Do not open with a cliché rhetorical question like "Siapa yang setuju?" or "Pernah ngerasain...?".`;
}

const HOOK_SPEC = `- hook: big text over the first 3 seconds. 2-6 words, at most 2 lines separated by "\\n", each line at most 14 characters. No emoji. Make people stop scrolling.`;
const TITLE_SPEC = `2-4 words in Indonesian that tell what the video is about, based only on what is visible. It is printed on the cover photo, so it must also fit what that photo shows. At most 2 lines separated by "\\n", each line at most 12 characters. No emoji. Must differ from the hook.`;
const captionSpec = () => `- captions: exactly 3 options with different angles: (1) very short, 3-8 words plus 1-2 emoji, wordplay if it fits, (2) proud of the moments, 1-2 sentences, (3) an invite to play together${cfg.nextSession ? " that mentions the next session" : ""}, 1-3 sentences.`;

const visionPrompt = () => `${persona()}

JSON fields:
- moments: one object {"clip", "second", "score"} for EVERY clip. Each frame is labeled with its clip number and second. "second" = your estimate of when the best moment of that clip happens. "score" 1-5 = how worth watching that moment is. Celebrations, high fives, laughing together and teammates cheering count as much as goals, shots, saves and skills: 5 = a goal, a great save or a big celebration, 1 = nothing happens.
- notes: one short factual sentence per clip in English about what is visible (who, what happens, mood), for another writer who can't see the frames.
${HOOK_SPEC}
- cover: {"clip", "second", "title"} for the Reels cover image. Pick the labeled frame that works best as a cover: sharp, players large and clearly visible, faces or a celebration if possible, never a blurry or empty wide shot. "title" = ${TITLE_SPEC}
${captionSpec()}

Answer with JSON only, shaped like this example:
{"moments": [{"clip": 1, "second": 8.5, "score": 4}, {"clip": 2, "second": 3, "score": 2}], "notes": ["...", "..."], "hook": "SABTU KEMARIN\\nRAME BANGET", "cover": {"clip": 1, "second": 9.2, "title": "SABTU\\nPENUH GOL"}, "captions": ["...", "...", "..."]}`;

const writerPrompt = () => `${persona()}

You can't see the video. Another editor watched it and left notes and a first draft. Write a better version: more specific, more natural, funnier where it fits. Keep only facts that are in the notes.

JSON fields:
${HOOK_SPEC}
- coverTitle: ${TITLE_SPEC}
${captionSpec()}

Answer with JSON only, shaped like this example:
{"hook": "SABTU KEMARIN\\nRAME BANGET", "coverTitle": "SABTU\\nPENUH GOL", "captions": ["...", "...", "..."]}`;

const isText = (s) => typeof s === "string" && s.trim() !== "";

// Finds the key moment of every clip and writes the hook, cover title and captions with the
// chosen mode. Sets c.moment and c.score on every clip (skipped clips: moment at the end,
// score 3). Returns the copy plus the actual cost in USD.
async function analyze(clips, frames, mode) {
  const hints = clips.map((c, i) => `${i + 1}. ${c.name.replace(/\.\w+$/, "")}`).join("\n");
  const session = cfg.nextSession ? `\nNext session: ${cfg.nextSession}` : "";
  const seen = await chat(mode.vision, visionPrompt(), [
    ...frames.flatMap((f) => [{ type: "text", text: `Clip ${f.clip}, second ${f.t.toFixed(1)}:` },
      { type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(f.file).toString("base64")}` } }]),
    { type: "text", text: `The frames above come from ${clips.length} clips that will be merged into one video.\nClip file names (may contain hints):\n${hints}${session}` },
  ]);
  const out = seen.out;
  if (!isText(out.hook) || !Array.isArray(out.captions)) throw new Error("DeepSeek's answer has the wrong format.");
  clips.forEach((c, i) => {
    const m = (Array.isArray(out.moments) ? out.moments : []).find((x) => Number(x?.clip) === i + 1);
    c.moment = clamp(Number.isFinite(Number(m?.second)) ? Number(m.second) : c.dur, 0, c.dur);
    c.score = clamp(Math.round(Number(m?.score)) || 3, 1, 5);
  });
  // Cover: DeepSeek's pick, or the best moment with the hook as title when it gave none.
  const best = clips.reduce((b, c, i) => (c.score > clips[b].score ? i : b), 0);
  const ci = Number(out.cover?.clip) - 1;
  const cover = {
    clip: clips[ci] ? ci : best,
    second: clips[ci] && Number.isFinite(Number(out.cover?.second)) ? Number(out.cover.second) : clips[best].moment,
    title: isText(out.cover?.title) ? out.cover.title : out.hook,
  };
  let { hook, captions } = out, usd = seen.usd;

  if (mode.writer) {
    const notes = (Array.isArray(out.notes) ? out.notes : []).map((n, i) => `${i + 1}. ${n}`).join("\n");
    const moments = clips.map((c, i) => `${i + 1}. score ${c.score}/5 at ${c.moment.toFixed(1)}s`).join("\n");
    const draft = JSON.stringify({ hook, coverTitle: cover.title, captions });
    const coverNote = out.notes?.[cover.clip] ? ` (${out.notes[cover.clip]})` : "";
    const wrote = await chat(mode.writer, writerPrompt(),
      `Notes per clip:\n${notes}\n\nKey moment scores:\n${moments}\n\nCover photo: from clip ${cover.clip + 1}${coverNote}.${session}\n\nFirst draft:\n${draft}`);
    // Keep flash's draft for anything the writer leaves out.
    if (isText(wrote.out.hook)) hook = wrote.out.hook;
    if (isText(wrote.out.coverTitle)) cover.title = wrote.out.coverTitle;
    if (Array.isArray(wrote.out.captions) && wrote.out.captions.length) captions = wrote.out.captions;
    usd += wrote.usd;
  }
  return { hook: hook.toUpperCase(), captions, cover: { ...cover, title: cover.title.toUpperCase() }, usd };
}


// ---------- ffmpeg ----------

// Split the target duration across clips in proportion to their moment score (score 5 gets 3×
// the share of score 1). Each clip is trimmed to `take` seconds around its moment (70% before,
// 30% after). Only the best clip (highest score, at least 3) gets a replay: `rep` seconds around
// the moment at half speed (costs rep × 2 seconds), capped at 40% of its share
// (rep ≤ share/5 and ≤ replaySeconds) and skipped when shorter than 1 second.
// ponytail: a clip shorter than its share is used whole and the leftover is not redistributed,
// so the total can end up slightly under the target.
function plan(clips, target) {
  const weight = (c) => 1 + c.score;
  const sum = clips.reduce((s, c) => s + weight(c), 0);
  const best = clips.reduce((b, c, i) => (c.score > clips[b].score ? i : b), 0);
  return clips.map((c, i) => {
    const share = (target - END_SEC) * weight(c) / sum;
    const maxRep = i === best && c.score >= 3 ? Math.min(cfg.replaySeconds, share / 5) : 0;
    const take = Math.min(c.dur, share - (maxRep >= 1 ? maxRep * 2 : 0));
    const rep = maxRep >= 1 ? Math.min(maxRep, take) : 0;
    const start = clamp(c.moment - take * 0.7, 0, c.dur - take);
    const repFrom = clamp(c.moment - start - rep * 0.6, 0, take - rep);
    return { ...c, take, rep, start, repFrom };
  });
}

// A few frames spread evenly over every clip, labeled with clip and second for DeepSeek.
// ponytail: moments are guessed from frames a few seconds apart, so they can be off by
// 1-2 seconds; that's why each trimmed clip is longer than the moment itself.
const framesPerClip = (count) => clamp(Math.floor(MAX_FRAMES / count), 2, 6);

async function extractFrames(clips, dir) {
  const per = framesPerClip(clips.length);
  const out = [];
  for (const [k, c] of clips.entries()) {
    for (let j = 0; j < per; j++) {
      const t = c.dur * (j + 0.5) / per, file = path.join(dir, `frame${k}-${j}.jpg`);
      await ff("ffmpeg", ["-v", "error", "-y", "-ss", t.toFixed(2), "-i", c.file,
        "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "5", file]);
      out.push({ file, clip: k + 1, t });
    }
  }
  return out;
}

// Sharpest moment within ±0.75 s of `t` (ffmpeg blurdetect: lower = sharper). DeepSeek's pick
// comes from a frame a few seconds apart from its neighbours, and phone footage is often
// motion-blurred, so we look around it for the cleanest frame.
async function sharpestNear(c, t) {
  const from = clamp(t - 0.75, 0, Math.max(0, c.dur - 1.5));
  const log = await ff("ffmpeg", ["-v", "error", "-ss", from.toFixed(2), "-t", "1.5", "-i", c.file,
    "-vf", "fps=8,blurdetect,metadata=print:file=-", "-f", "null", "-"]);
  let best = { t: clamp(t, 0, c.dur - 0.1), blur: Infinity }, at = 0;
  for (const line of log.split("\n")) {
    const pts = line.match(/pts_time:([\d.]+)/), blur = line.match(/lavfi\.blur=([\d.]+)/);
    if (pts) at = Number(pts[1]);
    if (blur && Number(blur[1]) < best.blur) best = { t: from + at, blur: Number(blur[1]) };
  }
  return best.t;
}

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Minimalist sport cover (see VISUAL-GUIDELINE.md): sharp photo in a darker cinematic grade,
// soft gradients, small logo + community name at the top, kicker, red rule and a big
// left-aligned title at the bottom, short meta line. All key text sits inside the centre 3:4
// area that the Instagram profile grid shows (y 240-1680).
function coverOverlay(title, clipCount) {
  const lines = title.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2);
  const size = Math.min(180, Math.floor(920 / (Math.max(...lines.map((l) => l.length)) * 0.47)));
  const lead = Math.round(size * 0.9), lastBase = 1600;
  const firstBase = lastBase - lead * (lines.length - 1);
  const kicker = Math.round(firstBase - size * 0.78 - 34);
  const { text: ink, red, yellow, background } = Object.fromEntries(
    Object.entries(cfg.colors).map(([k, v]) => [k, v.replace(/^0x/, "#")]));
  const hasLogo = cfg.logo && fs.existsSync(cfg.logo);
  const logo = hasLogo
    ? `<image x="80" y="262" width="88" height="88" xlink:href="data:image/${/\.svg$/i.test(cfg.logo) ? "svg+xml" : "png"};base64,${fs.readFileSync(cfg.logo).toString("base64")}"/>`
    : "";
  const t = (x, y, weight, size, extra, s) =>
    `<text x="${x}" y="${y}" font-family="${cfg.fontFamily}" font-weight="${weight}" font-size="${size}" ${extra}>${xml(s)}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">
  <defs>
    <linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0.38" stop-color="${background}" stop-opacity="0"/>
      <stop offset="0.72" stop-color="${background}" stop-opacity="0.75"/><stop offset="1" stop-color="${background}" stop-opacity="0.95"/></linearGradient>
    <linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${background}" stop-opacity="0.55"/>
      <stop offset="0.22" stop-color="${background}" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#t)"/><rect width="${W}" height="${H}" fill="url(#b)"/>
  ${logo}
  ${t(hasLogo ? 190 : 80, 318, 600, 30, `letter-spacing="5" fill="${ink}" fill-opacity="0.9"`, cfg.community.toUpperCase())}
  <rect x="80" y="${kicker - 64}" width="72" height="8" fill="${red}"/>
  ${t(80, kicker, 600, 36, `letter-spacing="8" fill="${yellow}"`, cfg.coverKicker)}
  ${lines.map((l, i) => t(74, firstBase + i * lead, 800, size, `fill="${ink}"`, l)).join("\n  ")}
  ${t(80, 1790, 600, 30, `letter-spacing="6" fill="${ink}" fill-opacity="0.6"`, cfg.coverFooter.replace("{n}", clipCount))}
</svg>`;
  return new Resvg(svg, { font: { fontFiles: [cfg.font, cfg.fontSecondary], loadSystemFonts: false,
    defaultFontFamily: cfg.fontFamily } }).render().asPng();
}

// cover: { clip (index), second, title } from analyze().
async function saveCover(clips, cover, outFile) {
  const c = clips[cover.clip];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-cover-"));
  const overlay = path.join(work, "overlay.png");
  fs.writeFileSync(overlay, coverOverlay(cover.title, clips.length));
  await ff("ffmpeg", ["-v", "error", "-y", "-ss", (await sharpestNear(c, cover.second)).toFixed(2), "-i", c.file,
    "-i", overlay, "-frames:v", "1", "-filter_complex",
    `[0:v]${FILL},eq=contrast=1.06:saturation=0.88:brightness=-0.02,vignette=PI/6[bg];[bg][1:v]overlay`,
    "-q:v", "2", path.resolve(outFile)]);
  fs.rmSync(work, { recursive: true, force: true });
}

// Logo from config: SVG is converted to PNG first (ffmpeg can't read SVG).
function logoPng(work) {
  if (!cfg.logo) return null;
  if (!fs.existsSync(cfg.logo)) {
    console.log(`ℹ Logo ${cfg.logo} not found, making the video without a logo.`);
    return null;
  }
  if (!/\.svg$/i.test(cfg.logo)) return path.resolve(cfg.logo);
  const out = path.join(work, "logo.png");
  fs.writeFileSync(out, new Resvg(fs.readFileSync(cfg.logo), { fitTo: { mode: "width", value: 840 } }).render().asPng());
  return out;
}

// clips: output of plan() → one video. Returns the expected duration.
async function render(clips, hook, outFile) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-"));
  // Font and text files live in the work folder so the ffmpeg filters can use relative names
  // (Windows paths with "C:" would need escaping inside a filter).
  fs.copyFileSync(cfg.font, path.join(work, "font.ttf"));
  fs.writeFileSync(path.join(work, "hook.txt"), hook);
  fs.writeFileSync(path.join(work, "end1.txt"), cfg.endCardTitle);
  // The next session is optional: leave "nextSession" empty in config.json to hide it.
  fs.writeFileSync(path.join(work, "end2.txt"), [cfg.nextSession, cfg.endCardSubtitle].filter(Boolean).join("\n"));
  fs.writeFileSync(path.join(work, "replay.txt"), cfg.replayLabel);
  const { background, text: ink, red, blue, yellow } = cfg.colors;
  // Text without a box: outline + soft shadow keeps it readable on any footage.
  // Everything sits below the top 15% and above the bottom 20% (covered by Instagram's UI).
  const text = (f, size, y, extra = "") =>
    `drawtext=fontfile=font.ttf:textfile=${f}:expansion=none:fontcolor=${ink}:fontsize=${size}:text_align=C` +
    `:line_spacing=10:borderw=5:bordercolor=black@0.85:shadowy=6:shadowcolor=black@0.5:x=(w-text_w)/2:y=${y}${extra}`;
  const bar = (color, y, extra = "") => `drawbox=x=(iw-160)/2:y=${y}:w=160:h=12:color=${color}:t=fill${extra}`;
  const flash = "fade=t=in:d=0.15:color=white"; // short white flash at the start of a cut
  const logo = logoPng(work);

  const g = [];
  let segs = "", n = 0, total = END_SEC;
  clips.forEach((c, i) => {
    const { rep } = c;
    const audio = c.hasAudio
      ? `[${i}:a]aresample=44100,aformat=channel_layouts=stereo`
      : `anullsrc=r=44100:cl=stereo,atrim=duration=${c.take}`;
    // Hook: red accent bar + text fading in over 0.25 s, shown for 3 seconds.
    const hookText = i === 0
      ? `,${bar(red, "ih*0.18-36", ":enable='lt(t,3)'")},${text("hook.txt", 120, "h*0.18", ":alpha='min(1,t/0.25)':enable='lt(t,3)'")}`
      : "";
    // fps=30 is applied only after the replay is slowed down, so 60 fps phone clips give
    // smooth slow-mo (not choppy 15 fps).
    // ponytail: static center crop. Horizontal footage keeps only ~1/3 of the pitch width,
    // action near the edges can fall out of frame. Upgrade: a crop that follows the ball.
    g.push(
      `[${i}:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,split=2[base${i}][forrep${i}]`,
      `[base${i}]fps=30${i > 0 ? `,${flash}` : ""}${hookText}[v${i}]`,
      `${audio},asplit=2[a${i}][arsrc${i}]`,
    );
    segs += `[v${i}][a${i}]`;
    n++;
    total += c.take;
    if (rep > 0) {
      // Replay: 1.2× zoom, white flash, small yellow "REPLAY" tag with black text.
      const from = c.repFrom.toFixed(2), dur = rep.toFixed(2);
      g.push(`[forrep${i}]trim=start=${from}:duration=${dur},setpts=2*(PTS-STARTPTS),fps=30,` +
          `crop=iw/1.2:ih/1.2,scale=${W}:${H},setsar=1,${flash},` +
          `drawtext=fontfile=font.ttf:textfile=replay.txt:expansion=none:fontcolor=${background}:fontsize=48` +
          `:box=1:boxcolor=${yellow}:boxborderw=14:x=(w-text_w)/2:y=h*0.17[rv${i}]`,
        `[arsrc${i}]atrim=start=${from}:duration=${dur},asetpts=PTS-STARTPTS,atempo=0.5[ra${i}]`);
      segs += `[rv${i}][ra${i}]`;
      n++;
      total += rep * 2;
    } else {
      g.push(`[forrep${i}]nullsink`, `[arsrc${i}]anullsink`);
    }
  });
  // Logo: small and slightly transparent in the top right during clips, big on the end card.
  const L = clips.length;
  if (logo) g.push(`[${L}:v]split=2[lg1][lg2]`, `[lg1]scale=150:-1,format=rgba,colorchannelmixer=aa=0.85[wm]`,
    `[lg2]scale=420:-1[lgbig]`);
  g.push(
    `color=c=${background}:s=${W}x${H}:d=${END_SEC}:r=30,format=yuv420p` +
      (logo ? `[endbg];[endbg][lgbig]overlay=(W-w)/2:H*0.42-h-60:format=auto,format=yuv420p,` : ",") +
      `${flash},${text("end1.txt", 100, "h*0.42")},${bar(blue, "ih*0.42+120")},${text("end2.txt", 54, "h*0.5")}[end]`,
    `anullsrc=r=44100:cl=stereo,atrim=duration=${END_SEC}[ae]`,
    `${segs}[end][ae]concat=n=${n + 1}:v=1:a=1[cv][a]`,
    logo ? `[cv][wm]overlay=W-w-40:40:enable='lt(t,${(total - END_SEC).toFixed(2)})'[v]` : `[cv]null[v]`,
  );

  await ff("ffmpeg", ["-v", "error", "-y",
    // -ss/-t before -i: each input only uses its `take` seconds around the moment.
    ...clips.flatMap((c) => ["-ss", c.start.toFixed(3), "-t", c.take.toFixed(3), "-i", path.resolve(c.file)]),
    ...(logo ? ["-i", logo] : []),
    "-filter_complex", g.join(";"), "-map", "[v]", "-map", "[a]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "128k",
    "-movflags", "+faststart", path.resolve(outFile)], work);
  fs.rmSync(work, { recursive: true, force: true });
  return total;
}

// ---------- main flow ----------

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Input lines are read through an iterator so none get lost, also when answers are
// sent all at once (for example through a pipe).
let rl, lines;
async function ask(question) {
  rl ??= readline.createInterface({ input: process.stdin });
  lines ??= rl[Symbol.asyncIterator]();
  process.stdout.write(question);
  const { value } = await lines.next();
  return (value ?? "").trim();
}

async function main(link, countArg, secArg, modeArg) {
  const folderId = link?.match(/\/folders\/([\w-]{20,})/)?.[1];
  if (!folderId) throw new Error('Usage: node edit.mjs "<Google Drive folder link>" [count] [seconds] [model 1-3]');
  if (!process.env.DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY is not set.");

  const videos = await listVideos(folderId);
  if (!videos.length) throw new Error(`No videos in that folder, or it isn't shared yet. ${ACCESS_HINT}`);

  const count = Number(countArg || await ask(`Found ${videos.length} videos. How many to use? `));
  if (!Number.isInteger(count) || count < 1 || count > videos.length) {
    throw new Error(`Count must be a number from 1 to ${videos.length}.`);
  }
  const target = Number(secArg || await ask(`Final video length in seconds? (Enter = ${DEFAULT_SEC}) `) || DEFAULT_SEC);
  const minSec = END_SEC + count * 2; // at least 2 seconds per clip on average
  if (!(target >= minSec)) throw new Error(`${count} videos need at least ${minSec} seconds.`);
  const mode = await askMode(count * framesPerClip(count), modeArg);
  rl?.close();

  const picked = shuffle(videos).slice(0, count);
  console.log(`🎲 Randomly picked:\n${picked.map((f) => `   - ${f.name}`).join("\n")}`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-clips-"));
  const raw = [];
  for (const [i, f] of picked.entries()) {
    console.log(`⬇ ${f.name}`);
    const file = await download(f, work, i);
    raw.push({ file, name: f.name, ...(await probe(file)) });
  }
  console.log(`👀 Finding key moments and writing captions (${mode.label})…`);
  const copy = await analyze(raw, await extractFrames(raw, work), mode);
  console.log(`💵 DeepSeek cost for this video: ${usdText(copy.usd)}`);
  const clips = plan(raw, target);
  const fmt = (s) => s.toFixed(1);
  for (const [i, c] of clips.entries()) {
    console.log(`⏱ Clip ${i + 1}: ${fmt(c.start)}s–${fmt(c.start + c.take)}s (moment at ${fmt(c.moment)}s, score ${c.score}/5)` +
      (c.rep ? ` + ${fmt(c.rep * 2)}s slow-mo replay` : ""));
  }

  console.log("🎬 Merging and editing the video…");
  const base = `highlights-${new Date().toLocaleString("sv-SE").slice(0, 19).replace(/\D/g, "")}`;
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  const outVideo = path.join(cfg.outputDir, `${base}.mp4`);
  const outText = path.join(cfg.outputDir, `${base}.txt`);
  const outCover = path.join(cfg.outputDir, `${base}-cover.jpg`);
  const total = await render(clips, copy.hook, outVideo);
  await saveCover(clips, copy.cover, outCover);
  const options = copy.captions.map((c, i) => `=== OPTION ${i + 1} ===\n${c}\n\n${cfg.hashtags}`).join("\n\n");
  fs.writeFileSync(outText, `TEXT ON VIDEO:\n${copy.hook}\n\nCOVER TITLE:\n${copy.cover.title}\n\n${options}\n\nAI model: ${mode.label} (DeepSeek cost ${usdText(copy.usd)})\n\nClips used:\n${picked.map((f) => `- ${f.name}`).join("\n")}\n`);
  fs.rmSync(work, { recursive: true, force: true });

  console.log(`✔ Done (${fmt(total)}s). Upload these files to the "result" folder in Google Drive:\n` +
    `  ${path.resolve(outVideo)}\n  ${path.resolve(outText)}\n  ${path.resolve(outCover)} (cover, pick it as the Reels cover)`);
}

async function selfTest() {
  // Cost math: peak window and mode ordering.
  assert.ok(isPeak(new Date("2026-12-16T02:30Z")), "Wednesday 02:30 UTC is peak");
  assert.ok(!isPeak(new Date("2026-12-16T05:00Z")), "05:00 UTC is off-peak");
  assert.ok(!isPeak(new Date("2026-12-19T02:30Z")), "Saturday is off-peak");
  const est = MODES.map((m) => estimateUsd(m, 24));
  assert.ok(est[0] > 0 && est[0] < est[1] && est[1] < est[2], `estimates should rise by mode: ${est}`);
  console.log(`Test cost: estimates for 24 frames ${est.map(usdText).join(" / ")} ✓`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bb-test-"));
  const a = path.join(tmp, "a.mp4"), b = path.join(tmp, "b.mp4");
  const out = path.join(tmp, "result.mp4"), cover = path.join(tmp, "cover.jpg");
  // Clip A: horizontal 60 fps with sound, key moment in the middle (score 5).
  // Clip B: vertical 30 fps without sound, key moment at the end (score 1).
  await ff("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=60:d=12",
    "-f", "lavfi", "-i", "sine=f=440:d=12", "-shortest", "-c:v", "libx264", "-c:a", "aac", a]);
  await ff("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=720x1280:r=30:d=12", "-c:v", "libx264", b]);
  const raw = [{ file: a, ...(await probe(a)), moment: 9, score: 5 }, { file: b, ...(await probe(b)), score: 1 }];
  raw[1].moment = raw[1].dur;
  // Sample SVG logo, so the SVG → PNG → overlay path gets tested too.
  cfg.logo = path.join(tmp, "logo.svg");
  fs.writeFileSync(cfg.logo, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="#f5c400"/></svg>`);
  // 8 seconds: no room for a replay. 20 seconds: clip A (the best) gets one, clip B never does.
  for (const target of [8, 20]) {
    const clips = plan(raw, target);
    assert.ok(clips[0].take > clips[1].take, "a higher score must get a longer share");
    assert.equal(clips[1].rep, 0, "only the best clip gets a replay");
    if (target === 20) assert.ok(clips[0].rep > 0, "the best clip should get a replay at 20 seconds");
    for (const c of clips) {
      assert.ok(c.start >= 0 && c.start + c.take <= c.dur + 1e-9, "the trim must stay inside the clip");
      assert.ok(c.moment >= c.start && c.moment <= c.start + c.take, "the moment must be inside the trim");
    }
    const expected = await render(clips, "GOL APA INI\nBARUSAN?!", out);
    const got = await probe(out);
    const meta = JSON.parse(await ff("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_packets",
      "-show_entries", "stream=width,height,nb_read_packets", "-of", "json", out])).streams[0];
    const frames = Number(meta.nb_read_packets);
    assert.equal(`${meta.width}x${meta.height}`, `${W}x${H}`);
    assert.ok(got.hasAudio, "the result must have audio");
    assert.ok(Math.abs(expected - target) < 0.01, `planned ${expected}s, target ${target}s`);
    assert.ok(Math.abs(got.dur - target) < 0.5, `duration ${got.dur}s, target ${target}s`);
    assert.ok(Math.abs(frames - target * 30) <= 5, `${frames} frames, expected about ${target * 30} (steady 30 fps)`);
    console.log(`Test ${target}s: ${meta.width}x${meta.height}, ${got.dur.toFixed(1)}s, ${frames} frames ✓`);
  }
  const t = await sharpestNear(raw[0], 9);
  assert.ok(t >= 8.25 - 1e-9 && t <= 9.75, `sharpest frame ${t}s should be within ±0.75s of 9s`);
  cfg.logo = "./logo.svg"; // the real logo, so the cover layout can be checked by eye
  await saveCover(raw, { clip: 0, second: 9, title: "SABTU\nPENUH GOL" }, cover);
  const c = JSON.parse(await ff("ffprobe", ["-v", "error", "-show_entries", "stream=width,height", "-of", "json", cover])).streams[0];
  assert.equal(`${c.width}x${c.height}`, `${W}x${H}`);
  console.log(`Test cover: ${c.width}x${c.height} ✓`);
  console.log(`Last result: ${out}\nCover: ${cover}`);
}

try {
  if (process.argv[2] === "--test") await selfTest();
  else await main(...process.argv.slice(2, 6));
} catch (e) {
  rl?.close();
  console.error(`✖ ${e.message}`);
  // exitCode, not process.exit(): on Windows, forcing an exit while fetch connections are
  // still closing can crash Node (UV_HANDLE_CLOSING).
  process.exitCode = 1;
}
