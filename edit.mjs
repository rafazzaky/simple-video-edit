// Highlight compilation editor for The Blessed Ballers mini soccer community.
//
//   node edit.mjs "<Google Drive folder link>" [count] [seconds] [model 1-3] [notes]
//       Lists the videos in the folder (access: "Anyone with the link") and picks from them by
//       [count]: a number ("4") picks that many at random, a range ("3-7") picks those videos in
//       folder order, a comma list ("1,3,5") picks exactly those, in that order — then merges
//       them into one Reels of [seconds] plus a caption file and a cover image in outputDir.
//       Anything not given on the command line is asked for. The model menu shows the
//       estimated DeepSeek cost of every option; the actual cost is printed at the end.
//       [notes] is free text sent to DeepSeek as facts/instructions for this video (team
//       names, context, what to avoid...). Optional, skip with Enter or "".
//   node edit.mjs --test
//       Checks the video pipeline with synthetic clips (no Google Drive, no DeepSeek).
//
// Style follows VISUAL-GUIDELINE.md: full vertical 9:16 (center crop), punchier colors, outlined
// hook text with a red accent bar, white flash on every cut, each clip trimmed around its key
// moment, one slow-mo replay for the best moment, corner logo, black end card with big logo.
// DeepSeek looks at frames from every clip to find the key moments, then writes the captions.
// Logo: put logo.svg (or .png) in this folder, matching "logo" in config.json.
// Needs: npm install and the DEEPSEEK_API_KEY environment variable. ffmpeg/ffprobe need no
// system install — a full system ffmpeg on PATH is preferred when present, otherwise the
// bundled (older, no blurdetect) build from npm is used automatically.
import { Resvg } from "@resvg/resvg-js";
import { removeBackground } from "@imgly/background-removal-node";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const run = promisify(execFile);
// Prefers a full system ffmpeg (newer, has every filter incl. blurdetect) when one is on PATH;
// falls back to the bundled @ffmpeg-installer build (older, missing blurdetect — see
// sharpestNear) so the editor works with no system install at all. Checked once at startup.
function systemFfmpegHasDrawtext() {
  try {
    return /drawtext/.test(execFileSync("ffmpeg", ["-filters"], { encoding: "utf8" }));
  } catch {
    return false;
  }
}
function hasSystemFfprobe() {
  try {
    execFileSync("ffprobe", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const BIN = {
  ffmpeg: systemFfmpegHasDrawtext() ? "ffmpeg" : ffmpegInstaller.path,
  ffprobe: hasSystemFfprobe() ? "ffprobe" : ffprobeInstaller.path,
};
const cfg = JSON.parse(fs.readFileSync("config.json", "utf8"));
const W = 1080, H = 1920, END_SEC = 3, MAX_FRAMES = 24, DEFAULT_SEC = 20;
const END_LOGO_CY = Math.round(H * 0.385); // vertical center the end-card logo/glow sit around
// Footage color grade, chosen by "footageLook" in config.json.
// "vivid": bright and punchy, the original look.
// "cinematic": the football-aesthetic-edit look (teal shadows, warm highlights, vignette,
// light grain) — contrast up, saturation down, colorbalance splits the tone, subtle noise.
const LOOKS = {
  vivid: "eq=contrast=1.08:saturation=1.25",
  cinematic: "eq=contrast=1.15:saturation=0.85:gamma=0.92," +
    "colorbalance=rs=-0.08:bs=0.12:rm=0.04:bm=-0.03:rh=0.08:bh=-0.06," +
    "vignette=PI/6,noise=alls=8:allf=t+u",
};
const GRADE = LOOKS[cfg.footageLook] || LOOKS.vivid;
const FILL = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1`;
const clamp = (x, lo, hi) => Math.min(Math.max(x, lo), hi);

async function ff(bin, args, cwd) {
  try {
    return (await run(BIN[bin] ?? bin, args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout;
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

// Milliseconds to "1m 20s" / "45s", for progress ETAs.
function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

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
async function analyze(clips, frames, mode, adminNotes) {
  const hints = clips.map((c, i) => `${i + 1}. ${c.name.replace(/\.\w+$/, "")}`).join("\n");
  const session = cfg.nextSession ? `\nNext session: ${cfg.nextSession}` : "";
  const extra = adminNotes ? `\nNotes from the admin for this video (true facts/instructions, follow them):\n${adminNotes}` : "";
  const seen = await chat(mode.vision, visionPrompt(), [
    ...frames.flatMap((f) => [{ type: "text", text: `Clip ${f.clip}, second ${f.t.toFixed(1)}:` },
      { type: "image_url", image_url: { url: `data:image/jpeg;base64,${fs.readFileSync(f.file).toString("base64")}` } }]),
    { type: "text", text: `The frames above come from ${clips.length} clips that will be merged into one video.\nClip file names (may contain hints):\n${hints}${session}${extra}` },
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
      `Notes per clip:\n${notes}\n\nKey moment scores:\n${moments}\n\nCover photo: from clip ${cover.clip + 1}${coverNote}.${session}${extra}\n\nFirst draft:\n${draft}`);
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
  let log;
  try {
    log = await ff("ffmpeg", ["-v", "error", "-ss", from.toFixed(2), "-t", "1.5", "-i", c.file,
      "-vf", "fps=8,blurdetect,metadata=print:file=-", "-f", "null", "-"]);
  } catch (e) {
    // Some ffmpeg builds don't have blurdetect; skip the sharpness refinement rather than fail.
    if (!/No such filter: 'blurdetect'/.test(e.message)) throw e;
    return clamp(t, 0, c.dur - 0.1);
  }
  let best = { t: clamp(t, 0, c.dur - 0.1), blur: Infinity }, at = 0;
  for (const line of log.split("\n")) {
    const pts = line.match(/pts_time:([\d.]+)/), blur = line.match(/lavfi\.blur=([\d.]+)/);
    if (pts) at = Number(pts[1]);
    if (blur && Number(blur[1]) < best.blur) best = { t: from + at, blur: Number(blur[1]) };
  }
  return best.t;
}

// ---------- subject cutout ("text behind the player" look) ----------
//
// Runs a local ONNX segmentation model (@imgly/background-removal-node, no API key, no per-call
// cost) on a still frame and returns a transparent PNG with only the player left. Used so a big
// title/hook can sit behind the subject instead of over it, football-aesthetic-edit style.
// Never throws: on any failure the caller falls back to the plain layout/footage.
async function removeBg(file, outFile, model) {
  const blob = await removeBackground(file, { model, output: { format: "image/png" } });
  fs.writeFileSync(outFile, Buffer.from(await blob.arrayBuffer()));
  return outFile;
}

async function cutout(file, outFile, model) {
  try {
    return await removeBg(file, outFile, model);
  } catch (e) {
    console.log(`ℹ Cutout skipped (${e.message}).`);
    return null;
  }
}

// Cuts the player out of every frame of the first `min(3, clip.take)` seconds of the opening
// clip, so the video can open with the hook text behind them instead of over the footage.
// This is much slower than the single cover cutout (one model run per frame, ~30/second), which
// is why it is only done for a few seconds and only when cfg.cutoutEffect is on. Returns null —
// render() then falls back to the plain hook-over-footage opening — when disabled or on error.
async function prepareIntroCutout(clip, work) {
  if (!cfg.cutoutEffect) return null;
  const nominalSec = Math.min(3, clip.take);
  if (nominalSec < 0.5) return null;
  try {
    const dir = fs.mkdtempSync(path.join(work, "intro-"));
    await ff("ffmpeg", ["-v", "error", "-y", "-ss", clip.start.toFixed(3), "-t", nominalSec.toFixed(3),
      "-i", clip.file, "-vf", `${FILL},${GRADE},fps=30`, path.join(dir, "f%04d.png")]);
    const frames = fs.readdirSync(dir).filter((f) => f.endsWith(".png")).sort();
    if (!frames.length) return null;
    console.log(`✂ Cutting the player out of the intro, frame by frame (${frames.length} frames; ` +
      `each one is a separate AI pass, so this is the slowest step — typically several minutes)…`);
    const start = Date.now();
    for (const [i, f] of frames.entries()) {
      await removeBg(path.join(dir, f), path.join(dir, f), "small");
      const done = i + 1;
      if (done % 10 === 0 || done === frames.length) {
        const elapsedMs = Date.now() - start;
        const etaMs = (elapsedMs / done) * (frames.length - done);
        const eta = done === frames.length ? "" : `, ~${fmtDuration(etaMs)} left`;
        console.log(`  ${done}/${frames.length} (${fmtDuration(elapsedMs)} elapsed${eta})`);
      }
    }
    return { dir, introSec: frames.length / 30 };
  } catch (e) {
    console.log(`ℹ Intro cutout skipped (${e.message}).`);
    return null;
  }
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

// "Text behind the player" cover (see VISUAL-GUIDELINE.md): same logo/kicker/meta chrome as
// coverOverlay(), but the title sits big and centered in Archivo Black — the player cutout is
// layered on top of this afterwards, so the subject appears to stand in front of the type.
function editorialOverlay(title, clipCount) {
  const lines = title.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2);
  const size = Math.min(230, Math.floor(980 / (Math.max(...lines.map((l) => l.length)) * 0.6)));
  const lead = Math.round(size * 0.92);
  const firstBase = 960 - (lead * (lines.length - 1)) / 2 + size * 0.35;
  const { text: ink, red, yellow, background } = Object.fromEntries(
    Object.entries(cfg.colors).map(([k, v]) => [k, v.replace(/^0x/, "#")]));
  const hasLogo = cfg.logo && fs.existsSync(cfg.logo);
  const logo = hasLogo
    ? `<image x="80" y="262" width="88" height="88" xlink:href="data:image/${/\.svg$/i.test(cfg.logo) ? "svg+xml" : "png"};base64,${fs.readFileSync(cfg.logo).toString("base64")}"/>`
    : "";
  const t = (x, y, weight, size, extra, s, family = cfg.fontFamily) =>
    `<text x="${x}" y="${y}" font-family="${family}" font-weight="${weight}" font-size="${size}" ${extra}>${xml(s)}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">
  <defs>
    <linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${background}" stop-opacity="0.6"/>
      <stop offset="0.25" stop-color="${background}" stop-opacity="0"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#t)"/>
  ${logo}
  ${t(hasLogo ? 190 : 80, 318, 600, 30, `letter-spacing="5" fill="${ink}" fill-opacity="0.9"`, cfg.community.toUpperCase())}
  <rect x="80" y="372" width="72" height="8" fill="${red}"/>
  ${t(80, 460, 600, 36, `letter-spacing="8" fill="${yellow}"`, cfg.coverKicker)}
  ${lines.map((l, i) => t(W / 2, firstBase + i * lead, 900, size,
    `text-anchor="middle" letter-spacing="-2" fill="${ink}" stroke="${background}" stroke-width="${Math.round(size * 0.045)}" paint-order="stroke"`,
    l, cfg.fontDisplayFamily)).join("\n  ")}
  ${t(80, 1790, 600, 30, `letter-spacing="6" fill="${ink}" fill-opacity="0.6"`, cfg.coverFooter.replace("{n}", clipCount))}
</svg>`;
  return new Resvg(svg, { font: { fontFiles: [cfg.font, cfg.fontSecondary, cfg.fontDisplay], loadSystemFonts: false,
    defaultFontFamily: cfg.fontFamily } }).render().asPng();
}

// cover: { clip (index), second, title } from analyze(). When cfg.cutoutEffect is on, the
// player is cut out of the frame and placed in front of a big centered title (editorialOverlay);
// any failure (model error, etc.) falls back to the classic bottom-left title layout.
async function saveCover(clips, cover, outFile) {
  const c = clips[cover.clip];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-cover-"));
  const at = (await sharpestNear(c, cover.second)).toFixed(2);

  let cut = null;
  if (cfg.cutoutEffect) {
    const frame = path.join(work, "frame.png");
    await ff("ffmpeg", ["-v", "error", "-y", "-ss", at, "-i", c.file, "-frames:v", "1", "-vf", FILL, frame]);
    cut = await cutout(frame, path.join(work, "cutout.png"), "medium");
  }
  const overlay = path.join(work, "overlay.png");
  fs.writeFileSync(overlay, (cut ? editorialOverlay : coverOverlay)(cover.title, clips.length));

  const filter = `[0:v]${FILL},eq=contrast=1.06:saturation=0.88:brightness=-0.02,vignette=PI/6[bg];[bg][1:v]overlay` +
    (cut ? "[bgtext];[bgtext][2:v]overlay" : "");
  await ff("ffmpeg", ["-v", "error", "-y", "-ss", at, "-i", c.file, "-i", overlay, ...(cut ? ["-i", cut] : []),
    "-frames:v", "1", "-filter_complex", filter, "-q:v", "2", path.resolve(outFile)]);
  fs.rmSync(work, { recursive: true, force: true });
}

// Radial glow + medallion rings behind the end-card logo (see VISUAL-GUIDELINE.md, end card):
// a designed badge moment instead of a flat background, so the splash makes the logo the hero
// rather than a small mark next to text. Static (the logo itself does the animating).
function endGlowPng() {
  const { red, yellow, background } = Object.fromEntries(
    Object.entries(cfg.colors).map(([k, v]) => [k, v.replace(/^0x/, "#")]));
  const cx = W / 2, cy = END_LOGO_CY;
  const ticks = [45, 135, 225, 315].map((deg) => {
    const rad = (deg * Math.PI) / 180, r1 = 372, r2 = 408;
    const x1 = cx + r1 * Math.cos(rad), y1 = cy + r1 * Math.sin(rad);
    const x2 = cx + r2 * Math.cos(rad), y2 = cy + r2 * Math.sin(rad);
    return `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" ` +
      `stroke="${yellow}" stroke-width="4" stroke-opacity="0.5" stroke-linecap="round"/>`;
  }).join("\n  ");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs>
    <radialGradient id="glow" cx="${cx}" cy="${cy}" r="480" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="${red}" stop-opacity="0.35"/>
      <stop offset="45%" stop-color="${yellow}" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="${background}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="${background}"/>
  <circle cx="${cx}" cy="${cy}" r="480" fill="url(#glow)"/>
  <circle cx="${cx}" cy="${cy}" r="312" fill="none" stroke="${yellow}" stroke-width="3" stroke-opacity="0.45"/>
  <circle cx="${cx}" cy="${cy}" r="360" fill="none" stroke="${red}" stroke-width="2" stroke-opacity="0.3"/>
  ${ticks}
</svg>`;
  return new Resvg(svg).render().asPng();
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
  fs.copyFileSync(cfg.fontDisplay, path.join(work, "fontDisplay.ttf"));
  fs.copyFileSync(cfg.fontJersey, path.join(work, "fontJersey.ttf"));
  fs.writeFileSync(path.join(work, "hook.txt"), hook);
  fs.writeFileSync(path.join(work, "end1.txt"), cfg.endCardTitle);
  // The next session is optional: leave "nextSession" empty in config.json to hide it.
  fs.writeFileSync(path.join(work, "end2.txt"), [cfg.nextSession, cfg.endCardSubtitle].filter(Boolean).join("\n"));
  fs.writeFileSync(path.join(work, "replay.txt"), cfg.replayLabel);
  const { background, text: ink, red, blue, yellow } = cfg.colors;
  // Text without a box: outline + soft shadow keeps it readable on any footage.
  // Everything sits below the top 15% and above the bottom 20% (covered by Instagram's UI).
  // No text_align=C: the bundled ffmpeg (@ffmpeg-installer) predates that drawtext option.
  // x=(w-text_w)/2 still centers the block; a shorter second line just isn't individually
  // re-centered within it.
  const text = (f, size, y, extra = "") =>
    `drawtext=fontfile=font.ttf:textfile=${f}:expansion=none:fontcolor=${ink}:fontsize=${size}` +
    `:line_spacing=10:borderw=5:bordercolor=black@0.85:shadowy=6:shadowcolor=black@0.5:x=(w-text_w)/2:y=${y}${extra}`;
  // Same as text(), but the big poster font used for the "text behind the player" intro.
  const posterText = (f, size, y) =>
    `drawtext=fontfile=fontDisplay.ttf:textfile=${f}:expansion=none:fontcolor=${ink}:fontsize=${size}` +
    `:line_spacing=6:borderw=8:bordercolor=black@0.85:shadowy=8:shadowcolor=black@0.6:x=(w-text_w)/2:y=${y}`;
  const bar = (color, y, extra = "") => `drawbox=x=(iw-160)/2:y=${y}:w=160:h=12:color=${color}:t=fill${extra}`;
  const flash = "fade=t=in:d=0.15:color=white"; // short white flash at the start of a cut
  const logo = logoPng(work);
  if (logo) fs.writeFileSync(path.join(work, "endglow.png"), endGlowPng());
  // "Text behind the player" opening: cfg.cutoutEffect cuts the player out of the first few
  // seconds frame by frame so the hook text can sit behind them. Falls back to the plain
  // hook-over-footage opening below on any failure (slow model, no suitable frame, etc.).
  const intro = await prepareIntroCutout(clips[0], work);

  const g = [];
  let segs = "", n = 0, total = END_SEC;

  // ---- clip 0: the hook opening ----
  {
    const c = clips[0];
    const audio0 = c.hasAudio
      ? `[0:a]aresample=44100,aformat=channel_layouts=stereo`
      : `anullsrc=r=44100:cl=stereo,atrim=duration=${c.take}`;
    if (intro) {
      const { introSec } = intro, restSec = c.take - introSec, introIdx = clips.length;
      // split=3: base0 feeds forrep0 (replay source) plus two more copies — baseIntro and
      // baseRest each get used by exactly one downstream filter below (a link can only be
      // consumed once; reusing the same pad label twice is a filtergraph error).
      g.push(
        `[0:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,split=3[baseIntro][baseRest][forrep0]`,
        `${audio0},asplit=3[aintro][arest0][arsrc0]`,
        // Intro: darker, blurred backdrop behind the big poster text, player cutout on top.
        `[baseIntro]trim=start=0:end=${introSec.toFixed(3)},setpts=PTS-STARTPTS,` +
          `boxblur=14:2,eq=contrast=1.05:brightness=-0.22:saturation=0.7,${posterText("hook.txt", 170, "h*0.4")}[texti]`,
        `[${introIdx}:v]format=rgba[cuti]`,
        `[texti][cuti]overlay=format=auto,fps=30[v0a]`,
        `[aintro]atrim=duration=${introSec.toFixed(3)},asetpts=PTS-STARTPTS[a0a]`,
        `[baseRest]trim=start=${introSec.toFixed(3)}:end=${c.take.toFixed(3)},setpts=PTS-STARTPTS,fps=30[v0b]`,
        `[arest0]atrim=start=${introSec.toFixed(3)}:duration=${restSec.toFixed(3)},asetpts=PTS-STARTPTS[a0b]`,
      );
      segs += `[v0a][a0a][v0b][a0b]`;
      n += 2;
    } else {
      g.push(`[0:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,split=2[base0][forrep0]`);
      // Hook: red accent bar + text fading in over 0.25 s, shown for 3 seconds.
      const hookText = `,${bar(red, "ih*0.18-36", ":enable='lt(t,3)'")},${text("hook.txt", 120, "h*0.18", ":alpha='min(1,t/0.25)':enable='lt(t,3)'")}`;
      g.push(`[base0]fps=30${hookText}[v0]`, `${audio0},asplit=2[a0][arsrc0]`);
      segs += `[v0][a0]`;
      n++;
    }
    total += c.take;

    if (c.rep > 0) {
      // Replay: 1.2× zoom, white flash, small yellow "REPLAY" tag with black text.
      const from = c.repFrom.toFixed(2), dur = c.rep.toFixed(2);
      g.push(`[forrep0]trim=start=${from}:duration=${dur},setpts=2*(PTS-STARTPTS),fps=30,` +
          `crop=iw/1.2:ih/1.2,scale=${W}:${H},setsar=1,${flash},` +
          `drawtext=fontfile=fontJersey.ttf:textfile=replay.txt:expansion=none:fontcolor=${background}:fontsize=48` +
          `:box=1:boxcolor=${yellow}:boxborderw=14:x=(w-text_w)/2:y=h*0.17[rv0]`,
        `[arsrc0]atrim=start=${from}:duration=${dur},asetpts=PTS-STARTPTS,atempo=0.5[ra0]`);
      segs += `[rv0][ra0]`;
      n++;
      total += c.rep * 2;
    } else {
      g.push(`[forrep0]nullsink`, `[arsrc0]anullsink`);
    }
  }

  // ---- clips 1+: unchanged (no hook, no cutout) ----
  clips.slice(1).forEach((c, idx) => {
    const i = idx + 1;
    const { rep } = c;
    const audio = c.hasAudio
      ? `[${i}:a]aresample=44100,aformat=channel_layouts=stereo`
      : `anullsrc=r=44100:cl=stereo,atrim=duration=${c.take}`;
    // fps=30 is applied only after the replay is slowed down, so 60 fps phone clips give
    // smooth slow-mo (not choppy 15 fps).
    // ponytail: static center crop. Horizontal footage keeps only ~1/3 of the pitch width,
    // action near the edges can fall out of frame. Upgrade: a crop that follows the ball.
    g.push(
      `[${i}:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,split=2[base${i}][forrep${i}]`,
      `[base${i}]fps=30,${flash}[v${i}]`,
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
          `drawtext=fontfile=fontJersey.ttf:textfile=replay.txt:expansion=none:fontcolor=${background}:fontsize=48` +
          `:box=1:boxcolor=${yellow}:boxborderw=14:x=(w-text_w)/2:y=h*0.17[rv${i}]`,
        `[arsrc${i}]atrim=start=${from}:duration=${dur},asetpts=PTS-STARTPTS,atempo=0.5[ra${i}]`);
      segs += `[rv${i}][ra${i}]`;
      n++;
      total += rep * 2;
    } else {
      g.push(`[forrep${i}]nullsink`, `[arsrc${i}]anullsink`);
    }
  });

  // Logo: small and slightly transparent in the top right during clips. On the end card it's
  // the hero: big (560px) and fades in over the first 0.35s against a radial glow + medallion-
  // ring backdrop (endGlowPng) instead of a flat background.
  const L = clips.length + (intro ? 1 : 0);
  const G = L + 1; // endglow.png, only present alongside the logo
  if (logo) g.push(
    // loop turns the single still frame into a real stream so fade() below can actually
    // animate over time (a bare single-frame input only gets evaluated once). trim is required
    // here: loop=-1 alone is a genuinely infinite stream, and with no consumer that naturally
    // bounds it (unlike endbg below, which flows into a trim of its own) ffmpeg will keep
    // grinding on it indefinitely instead of finishing. total is already the full video length.
    `[${L}:v]loop=loop=-1:size=1:start=0,trim=duration=${total.toFixed(3)},fps=30,split=2[lg1][lg2]`,
    `[lg1]scale=150:-1,format=rgba,colorchannelmixer=aa=0.85[wm]`,
    // Fixed hero size + fade in (no scale animation: a time-varying scale broke on the older
    // bundled ffmpeg fallback, and the fallback has to actually work, not just the good one).
    `[lg2]scale=560:560,format=rgba,fade=t=in:st=0:d=0.35:alpha=1[lgbig]`,
    `[${G}:v]loop=loop=-1:size=1:start=0,trim=duration=${END_SEC},fps=30,format=yuv420p[endbg]`,
  );
  g.push(
    (logo
      // shortest=1: without it, overlay runs to the LONGER of its two inputs by default — lgbig
      // is now bounded to the full video length (see above), not just END_SEC, so this is what
      // actually keeps the end card at END_SEC instead of stretching across the whole video.
      ? `[endbg][lgbig]overlay=x='(W-w)/2':y='${END_LOGO_CY}-h/2':format=auto:shortest=1,format=yuv420p,`
      : `color=c=${background}:s=${W}x${H}:d=${END_SEC}:r=30,format=yuv420p,`) +
      `${flash},` +
      `${text("end1.txt", 100, `${END_LOGO_CY + 440}`, ":alpha='if(lt(t,0.4),0,min(1,(t-0.4)/0.3))'")},` +
      `${bar(blue, `${END_LOGO_CY + 550}`)},` +
      `${text("end2.txt", 54, `${END_LOGO_CY + 590}`, ":alpha='if(lt(t,0.5),0,min(1,(t-0.5)/0.3))'")}[end]`,
    `anullsrc=r=44100:cl=stereo,atrim=duration=${END_SEC}[ae]`,
    `${segs}[end][ae]concat=n=${n + 1}:v=1:a=1[cv][a]`,
    logo ? `[cv][wm]overlay=W-w-40:40:enable='lt(t,${(total - END_SEC).toFixed(2)})'[v]` : `[cv]null[v]`,
  );

  await ff("ffmpeg", ["-v", "error", "-y",
    // -ss/-t before -i: each input only uses its `take` seconds around the moment.
    ...clips.flatMap((c) => ["-ss", c.start.toFixed(3), "-t", c.take.toFixed(3), "-i", path.resolve(c.file)]),
    ...(intro ? ["-framerate", "30", "-i", path.join(intro.dir, "f%04d.png")] : []),
    ...(logo ? ["-i", logo, "-i", path.join(work, "endglow.png")] : []),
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

// Parses the "how many to use" answer against the numbered list the user was just shown:
//   "4"       -> 4 random videos
//   "3-7"     -> videos 3 to 7, in that order, no shuffle
//   "1,3,5,8" -> exactly those videos, in the order given, no shuffle
function pickVideos(videos, answer) {
  const range = answer.match(/^(\d+)\s*-\s*(\d+)$/);
  if (range) {
    const from = Number(range[1]), to = Number(range[2]);
    if (from < 1 || to > videos.length || from > to) {
      throw new Error(`Range must be within 1-${videos.length} and in order, e.g. 3-7.`);
    }
    return { picked: videos.slice(from - 1, to), random: false };
  }
  if (answer.includes(",")) {
    const idx = answer.split(",").map((s) => Number(s.trim()));
    if (idx.some((n) => !Number.isInteger(n) || n < 1 || n > videos.length)) {
      throw new Error(`Each number in the list must be from 1 to ${videos.length}.`);
    }
    return { picked: idx.map((n) => videos[n - 1]), random: false };
  }
  const count = Number(answer);
  if (!Number.isInteger(count) || count < 1 || count > videos.length) {
    throw new Error(`Must be a number from 1 to ${videos.length}, a range like 3-7, or a list like 1,3,5.`);
  }
  return { picked: shuffle(videos).slice(0, count), random: true };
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

async function main(link, countArg, secArg, modeArg, notesArg) {
  const folderId = link?.match(/\/folders\/([\w-]{20,})/)?.[1];
  if (!folderId) throw new Error('Usage: node edit.mjs "<Google Drive folder link>" [count] [seconds] [model 1-3] [notes]');
  if (!process.env.DEEPSEEK_API_KEY) throw new Error("DEEPSEEK_API_KEY is not set.");

  const videos = await listVideos(folderId);
  if (!videos.length) throw new Error(`No videos in that folder, or it isn't shared yet. ${ACCESS_HINT}`);
  console.log(`Found ${videos.length} videos:\n${videos.map((f, i) => `  ${i + 1}. ${f.name}`).join("\n")}`);

  const countAnswer = (countArg || await ask(`How many to use? ` +
    `(a number = that many at random; "3-7" = that range in order; "1,3,5" = exactly those, in that order) `)).trim();
  const { picked, random } = pickVideos(videos, countAnswer);
  const count = picked.length;
  const target = Number(secArg || await ask(`Final video length in seconds? (Enter = ${DEFAULT_SEC}) `) || DEFAULT_SEC);
  const minSec = END_SEC + count * 2; // at least 2 seconds per clip on average
  if (!(target >= minSec)) throw new Error(`${count} videos need at least ${minSec} seconds.`);
  const mode = await askMode(count * framesPerClip(count), modeArg);
  const notes = (notesArg ?? await ask("Catatan untuk AI? (opsional, Enter untuk lewati) ")).trim();
  rl?.close();

  console.log(`${random ? "🎲 Randomly picked" : "📋 Using"}:\n${picked.map((f) => `   - ${f.name}`).join("\n")}`);
  const runStart = Date.now();
  const willCutout = cfg.cutoutEffect && cfg.logo && fs.existsSync(cfg.logo);
  const steps = ["Download clips", "Find key moments & write captions", "Render video", "Build cover"];
  const step = (n) => console.log(`\n[${n}/${steps.length}] ${steps[n - 1]}…`);

  step(1);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-clips-"));
  const raw = [];
  for (const [i, f] of picked.entries()) {
    console.log(`  ⬇ (${i + 1}/${picked.length}) ${f.name}`);
    const file = await download(f, work, i);
    raw.push({ file, name: f.name, ...(await probe(file)) });
  }

  step(2);
  console.log(`  Model: ${mode.label}`);
  const copy = await analyze(raw, await extractFrames(raw, work), mode, notes);
  console.log(`  💵 DeepSeek cost for this video: ${usdText(copy.usd)}`);
  const clips = plan(raw, target);
  const fmt = (s) => s.toFixed(1);
  for (const [i, c] of clips.entries()) {
    console.log(`  ⏱ Clip ${i + 1}: ${fmt(c.start)}s–${fmt(c.start + c.take)}s (moment at ${fmt(c.moment)}s, score ${c.score}/5)` +
      (c.rep ? ` + ${fmt(c.rep * 2)}s slow-mo replay` : ""));
  }

  step(3);
  if (willCutout) console.log(`  The video opening cuts the player out frame by frame (see below) — ` +
    `this step alone is usually the slowest part of the whole run.`);
  const base = `highlights-${new Date().toLocaleString("sv-SE").slice(0, 19).replace(/\D/g, "")}`;
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  const outVideo = path.join(cfg.outputDir, `${base}.mp4`);
  const outText = path.join(cfg.outputDir, `${base}.txt`);
  const outCover = path.join(cfg.outputDir, `${base}-cover.jpg`);
  const total = await render(clips, copy.hook, outVideo);

  step(4);
  await saveCover(clips, copy.cover, outCover);
  const options = copy.captions.map((c, i) => `=== OPTION ${i + 1} ===\n${c}\n\n${cfg.hashtags}`).join("\n\n");
  fs.writeFileSync(outText, `TEXT ON VIDEO:\n${copy.hook}\n\nCOVER TITLE:\n${copy.cover.title}\n\n${options}\n\nAI model: ${mode.label} (DeepSeek cost ${usdText(copy.usd)})${notes ? `\n\nNotes given: ${notes}` : ""}\n\nClips used:\n${picked.map((f) => `- ${f.name}`).join("\n")}\n`);
  fs.rmSync(work, { recursive: true, force: true });

  console.log(`\n✔ Done in ${fmtDuration(Date.now() - runStart)} (video is ${fmt(total)}s). ` +
    `Upload these files to the "result" folder in Google Drive:\n` +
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
  else await main(...process.argv.slice(2, 7));
} catch (e) {
  rl?.close();
  console.error(`✖ ${e.message}`);
  // exitCode, not process.exit(): on Windows, forcing an exit while fetch connections are
  // still closing can crash Node (UV_HANDLE_CLOSING).
  process.exitCode = 1;
}
