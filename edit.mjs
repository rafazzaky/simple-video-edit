// Highlight compilation editor for The Blessed Ballers mini soccer community.
//
//   node edit.mjs "<Google Drive folder link>" [count] [seconds] [model 1-3] [notes] [bottom text] [opening quote]
//       Lists the videos in the folder (access: "Anyone with the link") and picks from them by
//       [count]: a number ("4") picks that many at random, a range ("3-7") picks those videos in
//       folder order, a comma list ("1,3,5") picks exactly those, in that order — then merges
//       them into one Reels of [seconds] plus a caption file and a cover image in outputDir.
//       Anything not given on the command line is asked for. The model menu shows the
//       estimated DeepSeek cost of every option; the actual cost is printed at the end.
//       [notes] is free text sent to DeepSeek as facts/instructions for this video (team
//       names, context, what to avoid...). Optional, skip with Enter or "".
//       [bottom text] is an optional small text block (e.g. venue + date) shown bottom-center
//       through the clips (not the end card). On the command line, "|"-separate the lines
//       ("Bestindo Sports Center|4 Oktober 2026"); interactively, you're asked how many lines
//       and then for each one. Skip with 0 lines or "".
//       [opening quote], if given at all, skips the interactive prompt: "" auto-picks one live
//       from Wikiquote, "Some quote|Player Name" uses that text instead ("|" and the name are
//       both optional — "Some quote" alone shows no attribution line).
//   node edit.mjs --test
//       Checks the video pipeline with synthetic clips (no Google Drive, no DeepSeek).
//
// Style follows VISUAL-GUIDELINE.md: full vertical 9:16 (center crop), punchier colors, a real
// football quote glowing over the opening clip, white flash on every cut, each clip trimmed
// around its key moment, corner logo,
// black end card with big logo.
// DeepSeek looks at frames from every clip to find the key moments, then writes the captions.
// Logo: put logo.svg (or .png) in this folder, matching "logo" in config.json.
// Needs: npm install and the DEEPSEEK_API_KEY environment variable. ffmpeg/ffprobe need no
// system install — a full system ffmpeg on PATH is preferred when present, otherwise the
// bundled (older, no blurdetect) build from npm is used automatically.
import { Resvg } from "@resvg/resvg-js";
import { removeBackground } from "@imgly/background-removal-node";
import * as ort from "onnxruntime-node";
import sharp from "sharp";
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
import { pathToFileURL } from "node:url";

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
// Backdrop for the intro poster text: a mild darken only — no blur. A blurred backdrop read as
// "a mush of pixels" rather than footage; the rest of the frame (the player included) should
// stay sharp, with the text legible through its own outline/shadow instead of a smeared scene.
const INTRO_BG_GRADE = "eq=contrast=1.05:brightness=-0.12:saturation=0.85";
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

// ---------- Opening quote: live from Wikiquote, not AI-written or AI-recalled ----------

// A pool of well-known players to search Wikiquote for — not the quotes themselves (those come
// live from each player's own Wikiquote page every run). Add/remove names freely; a name with no
// Wikiquote page, or no sourced quotes on it, is just skipped.
const QUOTE_PLAYERS = [
  "Pelé", "Diego Maradona", "Zinedine Zidane", "Johan Cruyff", "Lionel Messi",
  "Cristiano Ronaldo", "Andrea Pirlo", "Zlatan Ibrahimović", "Thierry Henry", "Ronaldinho",
  "Xavi Hernández", "Andrés Iniesta", "Franz Beckenbauer", "Michel Platini", "Paolo Maldini",
  "Roberto Baggio", "Francesco Totti", "David Beckham", "Steven Gerrard", "Frank Lampard",
  "Didier Drogba", "Kaká", "Luís Figo", "Raúl González", "Carles Puyol", "Iker Casillas",
  "Gianluigi Buffon", "Marco van Basten", "Rivaldo", "Romário", "Eusébio",
  "Alfredo Di Stéfano", "Bobby Charlton", "George Best", "Luka Modrić", "Toni Kroos",
  "Neymar", "Kylian Mbappé", "Xabi Alonso", "Gerd Müller", "Wayne Rooney",
];

// MediaWiki markup down to plain text: [[w:X|Y]] / [[X|Y]] -> Y, [[X]] -> X, ''italic''/'''bold'''
// stripped, [url text] -> text, {{templates}} and <!--comments--> dropped.
function cleanWikitext(s) {
  return s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\{\{[^{}]*\}\}/g, "")
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]+)\]\]/g, "$1")
    .replace(/\[https?:\/\/\S+\s+([^\]]+)\]/g, "$1")
    .replace(/\[https?:\/\/\S+\]/g, "")
    .replace(/'''?/g, "")
    .replace(/<[^>]+>/g, "")
    .trim();
}

// Fetches `player`'s Wikiquote page and pulls out their OWN quotes with whatever source
// Wikiquote itself cites — never the "Quotes about <player>" section (that's other people
// talking about them, not their own words) and never a quote with no source line at all (same
// standard as the "Unsourced" sections Wikiquote itself calls out). No API key: Wikiquote's
// MediaWiki API is public, read-only, and free.
async function fetchPlayerQuotes(player) {
  const url = `https://en.wikiquote.org/w/api.php?action=parse&page=${encodeURIComponent(player)}` +
    `&prop=wikitext&redirects=1&format=json`;
  const res = await fetch(url, { headers: { "User-Agent": "BlessedBallersEditor/1.0 (community highlight video tool)" } });
  if (!res.ok) return [];
  const data = await res.json();
  const wikitext = data?.parse?.wikitext?.["*"];
  if (!wikitext) return [];

  const quotes = [];
  let inSection = false, current = null;
  const flush = () => { if (current) { quotes.push(current); current = null; } };
  for (const raw of wikitext.split("\n")) {
    const line = raw.trim();
    const heading = line.match(/^==\s*(.+?)\s*==$/);
    if (heading) {
      flush();
      const title = heading[1].toLowerCase();
      inSection = title === "quotes" || title === "attributed";
      continue;
    }
    if (!inSection) continue;
    if (/^\*\s+/.test(line) && !line.startsWith("**")) {
      flush();
      current = { quote: cleanWikitext(line.replace(/^\*\s*/, "")), sourceLines: [] };
    } else if (line.startsWith("**") && current) {
      const cleaned = cleanWikitext(line.replace(/^\*+\s*/, ""));
      if (cleaned) current.sourceLines.push(cleaned);
    }
  }
  flush();

  return quotes
    .filter((q) => q.quote.length >= 20 && q.quote.length <= 260 && q.sourceLines.length > 0)
    .map((q) => ({ quote: q.quote, player, source: `Wikiquote (${player}): ${q.sourceLines.join("; ")}` }));
}

// Tries random, not-yet-tried players until `count` quotes are gathered or the pool runs out —
// `seen` is shared across "search more" rounds so a fresh batch never repeats a player already
// shown. A player with a network hiccup, no page, or no usable quotes is just skipped.
async function gatherQuoteOptions(count, seen) {
  const pool = QUOTE_PLAYERS.filter((n) => !seen.has(n)).sort(() => Math.random() - 0.5);
  const picked = [];
  for (const name of pool) {
    if (picked.length >= count) break;
    seen.add(name);
    try {
      const qs = await fetchPlayerQuotes(name);
      if (qs.length) picked.push(qs[Math.floor(Math.random() * qs.length)]);
    } catch { /* network hiccup: skip this player, try the next one */ }
  }
  return picked;
}

const SEARCH_MORE_WORDS = new Set(["cari lagi", "lagi", "more", "search", "cari"]);

// Interactive picker: shows a few live-fetched quotes, lets the user pick one, ask for a fresh
// batch ("cari lagi"), or type their own opening line instead of any of the options — falls
// back to config.json's static "footballQuotes" list if Wikiquote can't be reached at all or
// the whole pool is exhausted without a usable quote.
async function pickQuoteInteractive() {
  const seen = new Set();
  for (let round = 0; round < 10; round++) {
    console.log(round === 0 ? "\nMencari quote pesepakbola dari Wikiquote…" : "\nMencari pilihan lain…");
    let options = [];
    try {
      options = await gatherQuoteOptions(4, seen);
    } catch { options = []; }
    if (!options.length) break;
    options.forEach((q, i) => console.log(`  ${i + 1}. "${q.quote}" — ${q.player}`));
    const ans = (await ask(`Pilih salah satu (1-${options.length}, Enter = 1), ketik "cari lagi" untuk opsi baru, ` +
      `atau ketik kalimat sendiri untuk input manual: `)).trim();
    if (ans === "") return options[0];
    const idx = Number(ans);
    if (Number.isInteger(idx) && idx >= 1 && idx <= options.length) return options[idx - 1];
    if (SEARCH_MORE_WORDS.has(ans.toLowerCase())) continue; // fresh batch
    // Anything else is the user's own opening line, typed directly — not a Wikiquote pick, so
    // no source to cite and the player name (for the small attribution line) is optional.
    const player = (await ask('Nama pemain untuk baris kecil di bawahnya? (opsional, Enter untuk kosongkan) ')).trim();
    return { quote: ans, player, source: "Input manual" };
  }
  console.log("  Tidak dapat quote baru dari Wikiquote — pakai daftar cadangan di config.json.");
  if (!Array.isArray(cfg.footballQuotes) || !cfg.footballQuotes.length) {
    throw new Error('config.json needs a non-empty "footballQuotes" list (quote/player/source) as a fallback.');
  }
  return cfg.footballQuotes[Math.floor(Math.random() * cfg.footballQuotes.length)];
}

// ---------- DeepSeek: model choice and cost ----------

// Only deepseek-flash can see images, so it always watches the frames. The modes differ in
// how long it thinks, and whether deepseek-v4-pro (text only, stronger writer) rewrites the
// cover title and captions from flash's notes.
const MODES = [
  { label: "Budget", about: "deepseek-flash watches and writes, short thinking",
    vision: { model: "deepseek-flash", effort: "low" } },
  { label: "Careful", about: "deepseek-flash thinks longer: more accurate moments and cover frame",
    vision: { model: "deepseek-flash", effort: "high" } },
  { label: "Best", about: "Careful + deepseek-v4-pro rewrites cover title and captions",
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
- This is a friendly community match, not a conflict. Words like "ribut", "baku hantam", "berantem", "rusuh" or "tawuran" read as an actual fight even when you mean "intense/chaotic in a fun way" — describe the game action itself (a scramble for the ball, a messy goalmouth moment, a near-miss) instead of a word that implies a real fight broke out.
- Write like you're talking straight to a friend, not a brochure, press release, or a literal translation from English. Vary the rhythm: a 1-3 word fragment is fine, don't force every line into the same shape.
- Replace empty adjectives (cepat, mudah, terbaik, canggih, seru) with a concrete detail that's actually visible instead of just asserting it.
- Don't force slang ("gue/lo", "guys", stacked "-nya") unless the voice above already calls for it — everyday, semi-casual Jakarta Indonesian is the default.
- No generic hype words, no forced three-point symmetric lists. Never use these words/phrases, in Indonesian or English: ${cfg.bannedPhrases.join(", ")}.
- At most 2 emoji per caption, no stacked exclamation marks. No hashtags (they are added automatically).
- Do not open with a cliché rhetorical question like "Siapa yang setuju?" or "Pernah ngerasain...?".
- Before answering, say each line to yourself the way you'd say it out loud to a friend — if a line sounds stiff or translated, rewrite it.`;
}

const HOOK_SPEC = `- hook: big text over the first 3 seconds. 2-6 words, at most 2 lines separated by "\\n", each line at most 14 characters. No emoji. Make people stop scrolling.`;
const TITLE_SPEC = `2-4 words in Indonesian that tell what the video is about, based only on what is visible. It is printed on the cover photo, so it must also fit what that photo shows. At most 2 lines separated by "\\n", each line at most 12 characters. No emoji. Must differ from the hook.`;
const captionSpec = () => `- captions: exactly 3 options with different angles: (1) very short, 3-8 words plus 1-2 emoji, wordplay if it fits, (2) proud of the moments, 1-2 sentences, (3) an invite to play together${cfg.nextSession ? " that mentions the next session" : ""}, 1-3 sentences.`;
// Not a specific song title: trending audio changes too fast for a model to guess reliably, and
// a stale/wrong specific recommendation is worse than none. A mood + search keywords is durable
// advice (Reels/TikTok's own audio pickers are the actual up-to-date source).
const MUSIC_SPEC = `- music: in Indonesian, one short phrase for the mood/genre/tempo that fits this video (e.g. "upbeat, energik, build-up ke drop" or "santai, ringan, nostalgic"), then 2-3 search keywords (Indonesian or English, whichever people actually search) to type into Instagram's or TikTok's own audio picker to find a matching trending sound right now — not a specific song title.`;

const visionPrompt = () => `${persona()}

JSON fields:
- moments: one object {"clip", "second", "score"} for EVERY clip. Each frame is labeled with its clip number and second. "second" = your estimate of when the best moment of that clip happens. "score" 1-5 = how worth watching that moment is. Celebrations, high fives, laughing together and teammates cheering count as much as goals, shots, saves and skills: 5 = a goal, a great save or a big celebration, 1 = nothing happens.
- notes: one short factual sentence per clip in English about what is visible (who, what happens, mood), for another writer who can't see the frames.
${HOOK_SPEC}
- cover: {"clip", "second", "title"} for the Reels cover image. Pick the labeled frame that works best as a cover: sharp, players large and clearly visible, faces or a celebration if possible, never a blurry or empty wide shot. "title" = ${TITLE_SPEC}
${captionSpec()}
${MUSIC_SPEC}

Answer with JSON only, shaped like this example:
{"moments": [{"clip": 1, "second": 8.5, "score": 4}, {"clip": 2, "second": 3, "score": 2}], "notes": ["...", "..."], "hook": "SABTU KEMARIN\\nRAME BANGET", "cover": {"clip": 1, "second": 9.2, "title": "SABTU\\nPENUH GOL"}, "captions": ["...", "...", "..."], "music": "Upbeat, energik, build-up ke drop. Coba cari: \\"sports hype\\", \\"football edit\\", \\"energetic beat drop\\"."}`;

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
  const music = isText(out.music) ? out.music : "";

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
  return { hook: hook.toUpperCase(), captions, cover: { ...cover, title: cover.title.toUpperCase() }, usd, music };
}


// ---------- ffmpeg ----------

// Split the target duration across clips in proportion to their moment score (score 5 gets 3×
// the share of score 1). Each clip is trimmed to `take` seconds around its moment (70% before,
// 30% after).
// ponytail: a clip shorter than its share is used whole and the leftover is not redistributed,
// so the total can end up slightly under the target.
function plan(clips, target) {
  const weight = (c) => 1 + c.score;
  const sum = clips.reduce((s, c) => s + weight(c), 0);
  return clips.map((c) => {
    const share = (target - END_SEC) * weight(c) / sum;
    const take = Math.min(c.dur, share);
    const start = clamp(c.moment - take * 0.7, 0, c.dur - take);
    return { ...c, take, start };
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
// Returns { t, blur }: blur is blurdetect's score at that frame (lower = sharper), or null when
// blurdetect isn't available on this ffmpeg build — callers that gate on blur should treat null
// as "unknown, don't block on it" rather than as "sharp".
async function sharpestNear(c, t) {
  const from = clamp(t - 0.75, 0, Math.max(0, c.dur - 1.5));
  let log;
  try {
    log = await ff("ffmpeg", ["-v", "error", "-ss", from.toFixed(2), "-t", "1.5", "-i", c.file,
      "-vf", "fps=8,blurdetect,metadata=print:file=-", "-f", "null", "-"]);
  } catch (e) {
    // Some ffmpeg builds don't have blurdetect; skip the sharpness refinement rather than fail.
    if (!/No such filter: 'blurdetect'/.test(e.message)) throw e;
    return { t: clamp(t, 0, c.dur - 0.1), blur: null };
  }
  let best = { t: clamp(t, 0, c.dur - 0.1), blur: Infinity }, at = 0;
  for (const line of log.split("\n")) {
    const pts = line.match(/pts_time:([\d.]+)/), blur = line.match(/lavfi\.blur=([\d.]+)/);
    if (pts) at = Number(pts[1]);
    if (blur && Number(blur[1]) < best.blur) best = { t: from + at, blur: Number(blur[1]) };
  }
  return best;
}

// ---------- subject cutout ("text behind the player" look) ----------
//
// Runs a local ONNX segmentation model (@imgly/background-removal-node, no API key, no per-call
// cost) on a still frame and returns a transparent PNG with only the player left. Used so a big
// title/hook can sit behind the subject instead of over it, football-aesthetic-edit style.
// Never throws: on any failure the caller falls back to the plain layout/footage.
async function removeBg(file, outFile, model) {
  // As a file: URL — a bare Windows path ("C:\…") is read as a URL with protocol "c:" and rejected.
  const blob = await removeBackground(pathToFileURL(path.resolve(file)).href, { model, output: { format: "image/png" } });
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

// A failed/garbage segmentation typically comes out nearly empty or nearly solid (the model
// found "everything" or "nothing"). Used to keep bad masks off the cover — see saveCover().
async function maskCoverageOk(file) {
  try {
    const { data } = await sharp(file).ensureAlpha().extractChannel(3).raw().toBuffer({ resolveWithObject: true });
    let opaque = 0;
    for (const v of data) if (v > 20) opaque++;
    const ratio = opaque / data.length;
    return ratio > 0.02 && ratio < 0.8;
  } catch {
    return true; // can't tell: don't block the cover on a measurement failure
  }
}

// A directional (horizontal) motion-blur backdrop for the cover, behind the sharp player
// cutout — the look referenced from the community's own match-poster designs. ffmpeg has no
// motion-blur filter of its own, and its `convolution` filter caps out at 7x7 (too short a
// streak to read as motion at 1080px wide), so this uses sharp's arbitrary-size convolve kernel:
// a `taps`-wide horizontal box kernel smears the image along one axis. sharp requires both
// kernel dimensions to be at least 3, so height is 3 rather than 1 — a touch of vertical
// softening too, but negligible next to a 21px-wide horizontal streak.
async function motionBlurFrame(file, outFile, taps = 21, rows = 3) {
  await sharp(file)
    .convolve({ width: taps, height: rows, kernel: Array(taps * rows).fill(1), scale: taps * rows })
    .toFile(outFile);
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

// Picks white, yellow or blue (the logo's own palette) for the intro poster text, based on how
// bright the graded/blurred backdrop actually is — so it reads well against this specific
// footage instead of always being the same fixed color. Defaults to white on any failure.
async function pickHookColor(clip, sec) {
  try {
    const log = await ff("ffmpeg", ["-v", "error", "-ss", clip.start.toFixed(3), "-t", sec.toFixed(3),
      "-i", clip.file, "-vf", `${FILL},${GRADE},${INTRO_BG_GRADE},signalstats,metadata=print:file=-`,
      "-f", "null", "-"]);
    const vals = [...log.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)].map((m) => Number(m[1]));
    if (!vals.length) return cfg.colors.text;
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    return avg > 140 ? cfg.colors.blue : avg > 70 ? cfg.colors.yellow : cfg.colors.text;
  } catch {
    return cfg.colors.text;
  }
}

// ---------- toon effect (AnimeGANv2) ----------
//
// cfg.toonModel (AnimeGANv2, Hayao/Ghibli style) is licensed for non-commercial use only — see
// models/AnimeGANv2-LICENSE.txt. Fine for this community's non-commercial Reels; swap the model
// (and update this note) before using this project somewhere that needs a commercial license.
const TOON_W = 544, TOON_H = 960; // half-res: plenty for a stylized effect, ~4x faster than full-res
let toonSession;
async function getToonSession() {
  toonSession ??= await ort.InferenceSession.create(path.resolve(cfg.toonModel));
  return toonSession;
}

// Runs one frame through AnimeGANv2 (NHWC float32, normalized to [-1,1] in and out — see the
// model's own convention) and overwrites it in place, upscaled back to full frame size.
async function toonFrame(file) {
  const session = await getToonSession();
  const { data } = await sharp(file).resize(TOON_W, TOON_H).toColorspace("srgb").raw()
    .toBuffer({ resolveWithObject: true });
  const input = new Float32Array(TOON_W * TOON_H * 3);
  for (let i = 0; i < input.length; i++) input[i] = data[i] / 127.5 - 1;
  const out = await session.run({ "generator_input:0": new ort.Tensor("float32", input, [1, TOON_H, TOON_W, 3]) });
  const outData = out["generator/G_MODEL/out_layer/Tanh:0"].data;
  const outBuf = Buffer.alloc(TOON_W * TOON_H * 3);
  for (let i = 0; i < outBuf.length; i++) outBuf[i] = clamp(Math.round((outData[i] + 1) * 127.5), 0, 255);
  await sharp(outBuf, { raw: { width: TOON_W, height: TOON_H, channels: 3 } })
    .resize(W, H).png().toFile(file);
}

// Stylizes the last cfg.toonDuration seconds of a clip into anime-style art, frame by frame, so
// the video can briefly "go anime" before the cut to the next clip. Mirrors
// prepareIntroCutout's shape (frame extraction -> per-frame model pass -> PNG sequence) and the
// same graceful-fallback contract: null on any failure or when cfg.toonEffect is off, and
// render() then just uses the clip's footage unchanged for that window.
async function prepareToon(clip, work) {
  if (!cfg.toonEffect) return null;
  const sec = Math.min(cfg.toonDuration, clip.take);
  if (sec < 0.5) return null;
  try {
    const dir = fs.mkdtempSync(path.join(work, "toon-"));
    const from = clip.take - sec;
    await ff("ffmpeg", ["-v", "error", "-y", "-ss", (clip.start + from).toFixed(3), "-t", sec.toFixed(3),
      "-i", clip.file, "-vf", `${FILL},${GRADE},fps=30`, path.join(dir, "f%04d.png")]);
    const frames = fs.readdirSync(dir).filter((f) => f.endsWith(".png")).sort();
    if (!frames.length) return null;
    console.log(`🎨 Turning the last ${sec.toFixed(1)}s of a clip into anime-style art (${frames.length} frames)…`);
    const start = Date.now();
    for (const [i, f] of frames.entries()) {
      await toonFrame(path.join(dir, f));
      const done = i + 1;
      if (done % 10 === 0 || done === frames.length) {
        const elapsedMs = Date.now() - start;
        const eta = done === frames.length ? "" : `, ~${fmtDuration((elapsedMs / done) * (frames.length - done))} left`;
        console.log(`  ${done}/${frames.length} (${fmtDuration(elapsedMs)} elapsed${eta})`);
      }
    }
    return { dir, sec: frames.length / 30 };
  } catch (e) {
    console.log(`ℹ Toon effect skipped (${e.message}).`);
    return null;
  }
}

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Minimalist sport cover (see VISUAL-GUIDELINE.md): sharp photo in a darker cinematic grade,
// soft gradients, small logo + community name at the top, kicker, red rule and a big
// left-aligned title at the bottom, short meta line. All key text sits inside the centre 3:4
// area that the Instagram profile grid shows (y 240-1680).
// Optional venue/date block, styled after the clean, minimal-sans look of trendy Jakarta cafe
// Instagram posts: Inter, no stroke, small, left-aligned, sitting between the title and the
// meta line. Empty cfg.coverSchedule (the default is set) hides it entirely.
const scheduleBlock = (t, ink) => cfg.coverSchedule
  ? cfg.coverSchedule.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2)
    .map((l, i) => t(80, 1655 + i * 40, i === 0 ? 650 : 450, 34,
      `letter-spacing="0.2" fill="${ink}" fill-opacity="${i === 0 ? 1 : 0.75}"`, l, cfg.fontEndCardFamily))
    .join("\n  ")
  : "";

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
  const t = (x, y, weight, size, extra, s, family = cfg.fontFamily) =>
    `<text x="${x}" y="${y}" font-family="${family}" font-weight="${weight}" font-size="${size}" ${extra}>${xml(s)}</text>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}">
  <defs>
    <linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0.38" stop-color="${background}" stop-opacity="0"/>
      <stop offset="0.72" stop-color="${background}" stop-opacity="0.75"/><stop offset="1" stop-color="${background}" stop-opacity="0.95"/></linearGradient>
    <linearGradient id="t" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${background}" stop-opacity="0.55"/>
      <stop offset="0.22" stop-color="${background}" stop-opacity="0"/></linearGradient>
    <filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${size * 0.05}"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#t)"/><rect width="${W}" height="${H}" fill="url(#b)"/>
  ${logo}
  ${t(hasLogo ? 190 : 80, 318, 600, 30, `letter-spacing="5" fill="${ink}" fill-opacity="0.9"`, cfg.community.toUpperCase())}
  <rect x="80" y="${kicker - 64}" width="72" height="8" fill="${red}"/>
  ${t(80, kicker, 600, 36, `letter-spacing="8" fill="${yellow}"`, cfg.coverKicker)}
  ${/* Soft glow in the title's own color sits behind the sharp title — reads better against a
      busy photo than a harsh black edge, without needing to know the photo's colors up front. */ ""}
  ${lines.map((l, i) => t(74, firstBase + i * lead, 800, size, `fill="${ink}" filter="url(#glow)" opacity="0.6"`, l)).join("\n  ")}
  ${lines.map((l, i) => t(74, firstBase + i * lead, 800, size, `fill="${ink}"`, l)).join("\n  ")}
  ${scheduleBlock(t, ink)}
  ${t(80, 1790, 600, 30, `letter-spacing="6" fill="${ink}" fill-opacity="0.6"`, cfg.coverFooter.replace("{n}", clipCount))}
</svg>`;
  return new Resvg(svg, { font: { fontFiles: [cfg.font, cfg.fontSecondary, cfg.fontEndCard], loadSystemFonts: false,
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
    <filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${size * 0.05}"/></filter>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#t)"/>
  ${logo}
  ${t(hasLogo ? 190 : 80, 318, 600, 30, `letter-spacing="5" fill="${ink}" fill-opacity="0.9"`, cfg.community.toUpperCase())}
  <rect x="80" y="372" width="72" height="8" fill="${red}"/>
  ${t(80, 460, 600, 36, `letter-spacing="8" fill="${yellow}"`, cfg.coverKicker)}
  ${/* Same glow-behind-sharp-title treatment as coverOverlay() — see the comment there. */ ""}
  ${lines.map((l, i) => t(W / 2, firstBase + i * lead, 900, size,
    `text-anchor="middle" letter-spacing="-2" fill="${ink}" filter="url(#glow)" opacity="0.6"`, l, cfg.fontDisplayFamily)).join("\n  ")}
  ${lines.map((l, i) => t(W / 2, firstBase + i * lead, 900, size,
    `text-anchor="middle" letter-spacing="-2" fill="${ink}" stroke="${background}" stroke-width="${Math.round(size * 0.045)}" paint-order="stroke"`,
    l, cfg.fontDisplayFamily)).join("\n  ")}
  ${scheduleBlock(t, ink)}
  ${t(80, 1790, 600, 30, `letter-spacing="6" fill="${ink}" fill-opacity="0.6"`, cfg.coverFooter.replace("{n}", clipCount))}
</svg>`;
  return new Resvg(svg, { font: { fontFiles: [cfg.font, cfg.fontSecondary, cfg.fontDisplay, cfg.fontEndCard], loadSystemFonts: false,
    defaultFontFamily: cfg.fontFamily } }).render().asPng();
}

// cover: { clip (index), second, title } from analyze(). When cfg.cutoutEffect is on, the
// player is cut out of the frame and placed in front of a big centered title (editorialOverlay);
// any failure (model error, a too-blurry frame, or a mask that looks like a failed
// segmentation) falls back to the classic bottom-left title layout — a cutout silhouette makes
// blur and edge artifacts more visible, not less, so it's not worth risking on a shaky frame.
async function saveCover(clips, cover, outFile) {
  const c = clips[cover.clip];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-cover-"));
  const { t: atNum, blur } = await sharpestNear(c, cover.second);
  const at = atNum.toFixed(2);

  let cut = null, frame = null;
  if (cfg.cutoutEffect && (blur === null || blur < 0.45)) {
    frame = path.join(work, "frame.png");
    await ff("ffmpeg", ["-v", "error", "-y", "-ss", at, "-i", c.file, "-frames:v", "1", "-vf", FILL, frame]);
    const attempt = await cutout(frame, path.join(work, "cutout.png"), "medium");
    cut = attempt && (await maskCoverageOk(attempt)) ? attempt : null;
  }
  const overlay = path.join(work, "overlay.png");
  fs.writeFileSync(overlay, (cut ? editorialOverlay : coverOverlay)(cover.title, clips.length));

  let filter, inputs;
  if (cut) {
    // Backdrop: the same frame the cutout came from, motion-blurred — the look referenced from
    // the community's own match-poster designs (one sharp subject over a blurred, grainy
    // background), not the plain vignette treatment below. Grain goes over the whole composite
    // (subject and text included), not just the backdrop — a uniform film-grain overlay, same as
    // the reference posters.
    const blurred = path.join(work, "blurred.png");
    await motionBlurFrame(frame, blurred);
    filter = `[0:v]eq=contrast=1.06:saturation=0.82:brightness=-0.04,vignette=PI/6[bg];` +
      `[bg][1:v]overlay[bgtext];[bgtext][2:v]overlay,noise=alls=10:allf=t+u`;
    inputs = ["-i", blurred, "-i", overlay, "-i", cut];
  } else {
    filter = `[0:v]${FILL},eq=contrast=1.06:saturation=0.88:brightness=-0.02,vignette=PI/6[bg];[bg][1:v]overlay`;
    inputs = ["-ss", at, "-i", c.file, "-i", overlay];
  }
  await ff("ffmpeg", ["-v", "error", "-y", ...inputs, "-frames:v", "1", "-filter_complex", filter, "-q:v", "2", path.resolve(outFile)]);
  fs.rmSync(work, { recursive: true, force: true });
}

// Backdrop behind the end-card logo (see VISUAL-GUIDELINE.md, end card). A stacked-echo version
// (fainter repeats of the logo radiating outward) was tried and dropped — it read as a dizzying
// "vertigo" effect rather than motion. Flat is the safer default; a future version can revisit a
// single, subtle treatment if one is wanted, but it should be one deliberate layer, not a ripple.
function endGlowPng() {
  const { background } = Object.fromEntries(
    Object.entries(cfg.colors).map(([k, v]) => [k, v.replace(/^0x/, "#")]));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" fill="${background}"/>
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

// Exact rendered pixel width of one line at a given font/size, via a throwaway ffmpeg pass
// (cropdetect on white-on-black text) — a per-character estimate undershot at least once in
// practice (a 14-character hook line ran off the canvas), so this measures instead of guessing.
async function measureTextWidth(line, fontFile, size, work) {
  const f = path.join(work, `measure-${Math.random().toString(36).slice(2)}.txt`);
  fs.writeFileSync(f, line);
  try {
    // cropdetect logs its result at the "info" level, and only to stderr — "-v error" (silent)
    // plus reading .stdout (cropdetect never writes there) meant this always returned 0, which
    // made fitTextSize treat every line as already narrow enough and return `max` unshrunk. The
    // crop width it reports is already the ink-only width (no separate offset to subtract).
    // The measurement canvas is wider than the video (W*3): a canvas the same width as the video
    // would clip oversized text at that same edge, making it measure as "barely over" instead of
    // reporting how wide it truly is — which hid just how far a long line (e.g. a user-authored
    // CTA sentence) was from actually fitting.
    const { stderr } = await run(BIN.ffmpeg ?? "ffmpeg",
      ["-v", "info", "-f", "lavfi", "-i", `color=c=black:s=${W * 3}x400`,
        // Bare file name (ffmpeg runs in `work`): a full Windows path's "\" and "C:" break the filter.
        "-vf", `drawtext=fontfile=${fontFile}:textfile=${path.basename(f)}:expansion=none:fontsize=${size}:fontcolor=white:x=10:y=10,cropdetect=24:2:0`,
        "-frames:v", "2", "-f", "null", "-"],
      { cwd: work, maxBuffer: 64 * 1024 * 1024 });
    const m = [...stderr.matchAll(/crop=(\d+):/g)];
    return m.length ? Number(m[m.length - 1][1]) : 0;
  } finally {
    fs.rmSync(f, { force: true });
  }
}

// Shrinks from `max` down to `floor` until every line measures within `maxWidth` at this font.
async function fitTextSize(lines, fontFile, max, maxWidth, work, floor = 40) {
  for (let size = max; size > floor; size -= 6) {
    const widths = await Promise.all(lines.map((l) => measureTextWidth(l, fontFile, size, work)));
    if (Math.max(...widths) <= maxWidth) return size;
  }
  return floor;
}

// For a long single string (e.g. a user-authored end-card CTA) that doesn't fit `maxWidth` on
// one line at any legible size: wraps it across more lines (splitting on word boundaries, evenly
// by word count) instead of shrinking it down to an illegibly tiny single line. Tries 1 line
// first, so short strings behave exactly like fitTextSize and are never wrapped unnecessarily.
// Splits are packed greedily by character count (a cheap proxy for pixel width within one font)
// toward `n` roughly-even lines, rather than by raw word count — an even word count can still
// land a long word right at the break and leave one line far wider than the other.
function greedySplit(words, n) {
  const target = words.reduce((s, w) => s + w.length + 1, 0) / n;
  const lines = [];
  let cur = [], curLen = 0;
  for (const w of words) {
    if (cur.length && curLen + w.length + 1 > target && lines.length < n - 1) {
      lines.push(cur.join(" "));
      cur = [];
      curLen = 0;
    }
    cur.push(w);
    curLen += w.length + 1;
  }
  if (cur.length) lines.push(cur.join(" "));
  return lines;
}

async function wrapAndFitText(text, fontFile, max, maxWidth, work, floor = 36, maxLines = 3) {
  const words = text.split(/\s+/).filter(Boolean);
  for (let n = 1; n <= maxLines; n++) {
    const lines = greedySplit(words, n);
    const size = await fitTextSize(lines, fontFile, max, maxWidth, work, floor);
    const widths = await Promise.all(lines.map((l) => measureTextWidth(l, fontFile, size, work)));
    if (Math.max(...widths) <= maxWidth || n === maxLines) return { lines, size };
  }
}

// A true soft glow — ffmpeg's drawtext has no blur of its own, so a tinted hard outline is the
// closest it gets on its own. This renders the text on an otherwise-transparent source instead,
// splits it into a sharp copy and a copy to blur, and returns both pad names so the caller can
// overlay glow-then-sharp onto any backdrop (overlayGlowText does exactly that). Pushed onto `g`.
function pushGlowLayer(g, label, fontFile, textFile, size, y, color, durSec, extra = "") {
  g.push(
    `color=c=black@0.0:s=${W}x${H}:r=30:d=${durSec},format=rgba,` +
      `drawtext=fontfile=${fontFile}:textfile=${textFile}:expansion=none:fontcolor=${color}:fontsize=${size}` +
      `:line_spacing=6:x=(w-text_w)/2:y=${y}${extra}[${label}0]`,
    `[${label}0]split=2[${label}s][${label}g0]`,
    `[${label}g0]gblur=sigma=${Math.max(6, Math.round(size * 0.09))}[${label}g]`,
  );
  return { sharp: `${label}s`, glow: `${label}g` };
}

function overlayGlowText(g, bgPad, layer, outPad) {
  g.push(
    `[${bgPad}][${layer.glow}]overlay=format=auto[${outPad}_g]`,
    `[${outPad}_g][${layer.sharp}]overlay=format=auto[${outPad}]`,
  );
}

// Draws each of `files` (one line per file) as its own glow layer, composited in sequence onto
// `bgPad` — a single multi-line drawtext centers the whole block on its widest line but then
// left-aligns every other line to that same edge instead of centering each one (see
// bottomText/end2 elsewhere in render() for the same fix), which matters here since a wrapped
// quote's lines are rarely all the same width. Returns the final pad name (always `outPad`).
function stackGlowLines(g, label, bgPad, files, fontFile, size, baseY, pitch, color, durSec, extra, outPad) {
  let pad = bgPad;
  files.forEach((file, i) => {
    const layer = pushGlowLayer(g, `${label}${i}`, fontFile, file, size, `(${baseY})+${i}*${pitch}`, color, durSec, extra);
    const next = i === files.length - 1 ? outPad : `${label}${i}mid`;
    overlayGlowText(g, pad, layer, next);
    pad = next;
  });
  return pad;
}

// clips: output of plan() → one video. Returns the expected duration.
async function render(clips, quote, outFile, bottomLines = []) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bb-"));
  // Font and text files live in the work folder so the ffmpeg filters can use relative names
  // (Windows paths with "C:" would need escaping inside a filter).
  fs.copyFileSync(cfg.font, path.join(work, "font.ttf"));
  fs.copyFileSync(cfg.fontDisplay, path.join(work, "fontDisplay.ttf"));
  fs.copyFileSync(cfg.fontEndCard, path.join(work, "fontEndCard.ttf"));
  fs.copyFileSync(cfg.fontBottomText, path.join(work, "fontBottomText.ttf"));
  fs.writeFileSync(path.join(work, "end1.txt"), cfg.endCardTitle);
  const { background, text: ink, blue } = cfg.colors;
  // Everything sits below the top 15% and above the bottom 20% (covered by Instagram's UI).
  // Hook/poster text uses pushGlowLayer/overlayGlowText (a true soft glow) instead of a plain
  // drawtext call — see those for why. cleanText (end card, bottom info line) stays simple: a
  // designed, controlled graphic background doesn't need glow or legibility armor.
  const cleanText = (f, size, y, extra = "") =>
    `drawtext=fontfile=fontEndCard.ttf:textfile=${f}:expansion=none:fontcolor=${ink}:fontsize=${size}` +
    `:line_spacing=10:x=(w-text_w)/2:y=${y}${extra}`;
  // Bottom info line: a clean grotesque (Inter) in quote marks, Off-White-poster style —
  // deliberately a different, plainer face than the end card's Designer.
  const bottomText = (f, size, y, extra = "") =>
    `drawtext=fontfile=fontBottomText.ttf:textfile=${f}:expansion=none:fontcolor=${ink}:fontsize=${size}` +
    `:line_spacing=10:x=(w-text_w)/2:y=${y}${extra}`;
  const bar = (color, y, extra = "") => `drawbox=x=(iw-160)/2:y=${y}:w=160:h=12:color=${color}:t=fill${extra}`;
  const flash = "fade=t=in:d=0.15:color=white"; // short white flash at the start of a cut
  const logo = logoPng(work);
  if (logo) fs.writeFileSync(path.join(work, "endglow.png"), endGlowPng());
  // "Text behind the player" opening: cfg.cutoutEffect cuts the player out of the first few
  // seconds frame by frame so the hook text can sit behind them. Falls back to the plain
  // hook-over-footage opening below on any failure (slow model, no suitable frame, etc.).
  const intro = await prepareIntroCutout(clips[0], work);
  // Opening text: a real, attributed football quote (picked in main() from a small curated,
  // source-checked list — not AI-generated, so there's no risk of a misquote or a made-up
  // attribution) instead of AI-written hook copy. It wraps the same way the end-card CTA does
  // (wrapAndFitText) since a real quote can run well past the old short hook's 2-line/
  // 14-character limit; the attribution line sits right below it, in its own smaller size.
  // Measured against the font files already copied into `work` above (fontDisplay.ttf etc.),
  // NOT the original cfg.font* paths: measureTextWidth's ffmpeg subprocess runs with cwd=work,
  // so a repo-relative path like "./fonts/Designer.otf" can't be found there and ffmpeg quietly
  // substitutes a different font — the measurement would then fit a font nobody actually draws
  // with, letting the real (and differently-sized) glyphs overflow anyway.
  // The attribution line is optional: a manually-typed opening line (see pickQuoteInteractive())
  // doesn't have to name anyone, unlike a real Wikiquote-sourced quote. Uppercased for display
  // only (matches the rest of the on-video text's all-caps style) — main()'s .txt file keeps the
  // natural case, since that's the actual record of what was said/sourced.
  const hasPlayer = Boolean(quote.player && quote.player.trim());
  const playerLine = hasPlayer ? `- ${quote.player.toUpperCase()}` : "";
  const quoteUpper = quote.quote.toUpperCase();
  // Floor left at wrapAndFitText's own default (36): a higher floor here once left a 3rd line of
  // a long quote stuck at a size that still overflowed 950px under Archivo Black (a notably wide
  // font) — wrapAndFitText gives up and returns its best effort once maxLines is reached, so the
  // floor has to be low enough to actually reach a fit, not just low enough to look reasonable.
  // maxLines raised to 5 (from the default 3, still used for the shorter end-card CTA): a real
  // quote can run much longer than that CTA ever does, and there's plenty of vertical room below
  // the hook position before the bottom-20% safe boundary even at 5 lines plus the attribution.
  const { lines: quotePosterLines, size: posterSize } =
    await wrapAndFitText(quoteUpper, "fontDisplay.ttf", 150, 950, work, undefined, 5);
  const { lines: quoteClassicLines, size: classicHookSize } =
    await wrapAndFitText(quoteUpper, "font.ttf", 110, 950, work, undefined, 5);
  const playerPosterSize = hasPlayer ? await fitTextSize([playerLine], "fontDisplay.ttf", 46, 850, work, 26) : 0;
  const playerClassicSize = hasPlayer ? await fitTextSize([playerLine], "font.ttf", 38, 850, work, 22) : 0;
  const posterPitch = Math.round(posterSize * 1.3);
  const classicPitch = Math.round(classicHookSize * 1.3);
  quotePosterLines.forEach((l, i) => fs.writeFileSync(path.join(work, `quotePoster${i}.txt`), l));
  quoteClassicLines.forEach((l, i) => fs.writeFileSync(path.join(work, `quoteClassic${i}.txt`), l));
  if (hasPlayer) fs.writeFileSync(path.join(work, "player.txt"), playerLine);
  const hookColor = intro ? await pickHookColor(clips[0], intro.introSec) : ink;
  // Same idea for the end-card text, measured against its own font.
  const end1Size = await fitTextSize([cfg.endCardTitle], "fontEndCard.ttf", 100, 900, work);
  // A general join CTA, not the next session's schedule (that's for caption 3 only) — a fixed
  // schedule on the end card goes stale once that session passes. Wrapped (not just shrunk) if
  // it's long: a free-text config value like a full CTA sentence can run well past one line's
  // worth of width even at a small size, and forcing it onto one line anyway made it illegibly
  // tiny — see wrapAndFitText.
  const { lines: end2Lines, size: end2Size } =
    await wrapAndFitText(cfg.endCardSubtitle, "fontEndCard.ttf", 54, 900, work);
  end2Lines.forEach((l, i) => fs.writeFileSync(path.join(work, `end2_${i}.txt`), l));
  const end2Pitch = Math.round(end2Size * 1.3);
  // Optional bottom-center text (venue, date...) shown through the clips, not the end card
  // (which already has its own venue/time line) — see main()'s "bottom text" question. All-caps,
  // bold (fontBottomText is Inter Bold): the Off-White-poster look this was modeled on. Each line
  // gets its own drawtext call so it can be centered independently — a single multi-line
  // drawtext left-aligns every line to the longest one instead of centering each (no text_align
  // support on the older bundled-ffmpeg fallback, so this has to be done by hand, not relied on).
  const bottomUpper = bottomLines.map((l) => l.toUpperCase());
  bottomUpper.forEach((l, i) => fs.writeFileSync(path.join(work, `bottomtext${i}.txt`), l));
  const bottomSize = bottomLines.length ? await fitTextSize(bottomUpper, "fontBottomText.ttf", 44, 900, work) : 0;
  const bottomPitch = Math.round(bottomSize * 1.3);

  // Toon effect: cfg.toonCount body clips (never the hook) briefly "go anime" in their last
  // cfg.toonDuration seconds. clipIndex -> { dir, sec }, only for the clips where it actually
  // succeeded. Picked by timeline position, not randomly: a random pick tended to land near the
  // end of the video (nothing stopped it from landing in the last clip); cfg.toonPosition
  // (default 0.15, i.e. ~15% in) is where it should actually show up, so the eligible clip whose
  // own start time is closest to that point in the timeline wins.
  const approxTotal = END_SEC + clips.reduce((s, c) => s + c.take, 0);
  const toonTargetT = approxTotal * (cfg.toonPosition ?? 0.15);
  const clipStarts = []; // clipStarts[i] = that clip's start time in the final video
  for (let i = 0, t = 0; i < clips.length; i++) { clipStarts[i] = t; t += clips[i].take; }
  const toonEligible = clips.map((c, i) => i).slice(1);
  const toonPicks = toonEligible
    .sort((a, b) => Math.abs(clipStarts[a] - toonTargetT) - Math.abs(clipStarts[b] - toonTargetT))
    .slice(0, Math.max(0, cfg.toonCount));
  const toonResults = new Map();
  for (const i of toonPicks) {
    const result = await prepareToon(clips[i], work);
    if (result) toonResults.set(i, result);
  }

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
      // Higher up than the classic hook (h*0.18): most of the action after the center-crop
      // tends to sit mid-to-lower frame, so this is less likely to land on the player.
      const textY = "h*0.28";
      // cutoutTextLayer: "behind" (default) draws the text first, player cutout on top of it —
      // the look this was built for. "front" draws the text last, on top of everything, so a
      // messy cutout mask never costs legibility (no occlusion risk either way).
      const front = cfg.cutoutTextLayer === "front";
      // split=2: baseIntro and baseRest each get used by exactly one downstream filter below (a
      // link can only be consumed once; reusing the same pad label twice is a filtergraph error).
      g.push(
        `[0:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,split=2[baseIntro][baseRest]`,
        `${audio0},asplit=2[aintro][arest0]`,
        // Intro backdrop: darkened only, no blur, so the rest of the frame stays sharp.
        `[baseIntro]trim=start=0:end=${introSec.toFixed(3)},setpts=PTS-STARTPTS,${INTRO_BG_GRADE}[bgi]`,
        `[${introIdx}:v]format=rgba[cuti]`,
      );
      const introQuoteFiles = quotePosterLines.map((_, i) => `quotePoster${i}.txt`);
      const introPlayerY = `(${textY})+${introQuoteFiles.length}*${posterPitch}+16`;
      if (front) {
        // front: cutout composited first, glowing text drawn last on top of everything.
        g.push(`[bgi][cuti]overlay=format=auto,fps=30[v0pre]`);
        const afterQuote = stackGlowLines(g, "introq", "v0pre", introQuoteFiles, "fontDisplay.ttf",
          posterSize, textY, posterPitch, hookColor, introSec.toFixed(3), "", "introqdone");
        if (hasPlayer) {
          const playerLayer = pushGlowLayer(g, "introp", "fontDisplay.ttf", "player.txt", playerPosterSize,
            introPlayerY, hookColor, introSec.toFixed(3));
          overlayGlowText(g, afterQuote, playerLayer, "v0a");
        } else {
          g.push(`[${afterQuote}]null[v0a]`);
        }
      } else {
        // behind: glowing text composited onto the backdrop first, cutout on top of that.
        const afterQuote = stackGlowLines(g, "introq", "bgi", introQuoteFiles, "fontDisplay.ttf",
          posterSize, textY, posterPitch, hookColor, introSec.toFixed(3), "", "introqdone");
        if (hasPlayer) {
          const playerLayer = pushGlowLayer(g, "introp", "fontDisplay.ttf", "player.txt", playerPosterSize,
            introPlayerY, hookColor, introSec.toFixed(3));
          overlayGlowText(g, afterQuote, playerLayer, "bgitext");
        } else {
          g.push(`[${afterQuote}]null[bgitext]`);
        }
        g.push(`[bgitext][cuti]overlay=format=auto,fps=30[v0a]`);
      }
      g.push(
        `[aintro]atrim=duration=${introSec.toFixed(3)},asetpts=PTS-STARTPTS[a0a]`,
        `[baseRest]trim=start=${introSec.toFixed(3)}:end=${c.take.toFixed(3)},setpts=PTS-STARTPTS,fps=30[v0b]`,
        `[arest0]atrim=start=${introSec.toFixed(3)}:duration=${restSec.toFixed(3)},asetpts=PTS-STARTPTS[a0b]`,
      );
      segs += `[v0a][a0a][v0b][a0b]`;
      n += 2;
    } else {
      g.push(`[0:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,fps=30[base0]`);
      // Quote: glowing text fading in over 0.25 s, shown for 3 seconds. The attribution line
      // sits right below it, smaller.
      const classicExtra = ":alpha='min(1,t/0.25)':enable='lt(t,3)'";
      const classicQuoteFiles = quoteClassicLines.map((_, i) => `quoteClassic${i}.txt`);
      const afterQuote = stackGlowLines(g, "q0", "base0", classicQuoteFiles, "font.ttf", classicHookSize,
        "h*0.18", classicPitch, ink, c.take.toFixed(3), classicExtra, "q0done");
      if (hasPlayer) {
        const playerLayer = pushGlowLayer(g, "p0", "font.ttf", "player.txt", playerClassicSize,
          `(h*0.18)+${classicQuoteFiles.length}*${classicPitch}+16`, ink, c.take.toFixed(3), classicExtra);
        overlayGlowText(g, afterQuote, playerLayer, "v0");
      } else {
        g.push(`[${afterQuote}]null[v0]`);
      }
      g.push(`${audio0}[a0]`);
      segs += `[v0][a0]`;
      n++;
    }
    total += c.take;
  }

  // ---- clips 1+: no hook/cutout, but may carry the toon effect ----
  const toonBase = clips.length + (intro ? 1 : 0);
  const toonInputIdx = new Map([...toonResults.keys()].map((i, k) => [i, toonBase + k]));
  clips.slice(1).forEach((c, idx) => {
    const i = idx + 1;
    const audio = c.hasAudio
      ? `[${i}:a]aresample=44100,aformat=channel_layouts=stereo`
      : `anullsrc=r=44100:cl=stereo,atrim=duration=${c.take}`;
    // ponytail: static center crop. Horizontal footage keeps only ~1/3 of the pitch width,
    // action near the edges can fall out of frame. Upgrade: a crop that follows the ball.
    const toon = toonResults.get(i);
    if (toon) {
      const normalSec = c.take - toon.sec, toonIdx = toonInputIdx.get(i);
      g.push(
        `[${i}:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,fps=30[base${i}]`,
        `${audio},asplit=2[anorm${i}][atoon${i}]`,
        `[base${i}]trim=start=0:end=${normalSec.toFixed(3)},setpts=PTS-STARTPTS,${flash}[v${i}a]`,
        `[anorm${i}]atrim=duration=${normalSec.toFixed(3)},asetpts=PTS-STARTPTS[a${i}a]`,
        // The toon PNG sequence replaces the footage for this window; another flash marks the
        // cut into the stylized look, same as any other cut.
        `[${toonIdx}:v]format=yuv420p,fps=30,${flash}[v${i}b]`,
        `[atoon${i}]atrim=start=${normalSec.toFixed(3)}:duration=${toon.sec.toFixed(3)},asetpts=PTS-STARTPTS[a${i}b]`,
      );
      segs += `[v${i}a][a${i}a][v${i}b][a${i}b]`;
      n += 2;
    } else {
      g.push(
        `[${i}:v]setpts=PTS-STARTPTS,${FILL},${GRADE},format=yuv420p,fps=30,${flash}[v${i}]`,
        `${audio}[a${i}]`,
      );
      segs += `[v${i}][a${i}]`;
      n++;
    }
    total += c.take;
  });

  // Logo: small and slightly transparent in the top right during clips. On the end card it's
  // the hero: big (560px) and fades in over the first 0.35s against a radial glow + medallion-
  // ring backdrop (endGlowPng) instead of a flat background.
  const L = toonBase + toonResults.size;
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
      `${cleanText("end1.txt", end1Size, `${END_LOGO_CY + 440}`, ":alpha='if(lt(t,0.4),0,min(1,(t-0.4)/0.3))'")},` +
      `${bar(blue, `${END_LOGO_CY + 550}`)},` +
      // One drawtext per line, each centered independently (see bottomText above for why).
      `${end2Lines.map((_, i) => cleanText(`end2_${i}.txt`, end2Size, `${END_LOGO_CY + 590}+${i * end2Pitch}`,
        ":alpha='if(lt(t,0.5),0,min(1,(t-0.5)/0.3))'")).join(",")}[end]`,
    `anullsrc=r=44100:cl=stereo,atrim=duration=${END_SEC}[ae]`,
    `${segs}[end][ae]concat=n=${n + 1}:v=1:a=1[cv][a]`,
    logo ? `[cv][wm]overlay=W-w-40:40:enable='lt(t,${(total - END_SEC).toFixed(2)})'[cv2]` : `[cv]null[cv2]`,
    // Optional bottom-center info line(s) through the clips; off during the end card, which
    // already has its own CTA line (cleanText("end2_*.txt", ...) above).
    bottomLines.length
      ? `[cv2]${bottomUpper.map((_, i) => bottomText(`bottomtext${i}.txt`, bottomSize, `h*0.87+${i * bottomPitch}`,
          `:enable='lt(t,${(total - END_SEC).toFixed(2)})'`)).join(",")}[v]`
      : `[cv2]null[v]`,
  );

  await ff("ffmpeg", ["-v", "error", "-y",
    // -ss/-t before -i: each input only uses its `take` seconds around the moment.
    ...clips.flatMap((c) => ["-ss", c.start.toFixed(3), "-t", c.take.toFixed(3), "-i", path.resolve(c.file)]),
    ...(intro ? ["-framerate", "30", "-i", path.join(intro.dir, "f%04d.png")] : []),
    ...[...toonResults.values()].flatMap((t) => ["-framerate", "30", "-i", path.join(t.dir, "f%04d.png")]),
    ...(logo ? ["-i", logo, "-i", path.join(work, "endglow.png")] : []),
    "-filter_complex", g.join(";"), "-map", "[v]", "-map", "[a]",
    // slow + crf 18 over veryfast/20: the render itself is short (15-20s of footage), so the
    // extra encode time is negligible next to the cutout/toon passes, but it noticeably reduces
    // artifacts from Instagram/TikTok's own re-compression on upload.
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", path.resolve(outFile)], work);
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

// Non-interactive quote pick (quoteArg given on the CLI): one live Wikiquote fetch, no prompt,
// same static-list fallback as the interactive picker.
async function pickQuoteAuto() {
  let options = [];
  try { options = await gatherQuoteOptions(1, new Set()); } catch { options = []; }
  if (options.length) return options[0];
  if (!Array.isArray(cfg.footballQuotes) || !cfg.footballQuotes.length) {
    throw new Error('config.json needs a non-empty "footballQuotes" list (quote/player/source) as a fallback.');
  }
  return cfg.footballQuotes[Math.floor(Math.random() * cfg.footballQuotes.length)];
}

async function main(link, countArg, secArg, modeArg, notesArg, bottomTextArg, quoteArg) {
  const folderId = link?.match(/\/folders\/([\w-]{20,})/)?.[1];
  if (!folderId) throw new Error('Usage: node edit.mjs "<Google Drive folder link>" [count] [seconds] [model 1-3] [notes] [bottom text] [opening quote]');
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
  // Optional small text block (venue, date...) shown bottom-center through the clips (not the
  // end card, which already has its own). bottomTextArg (CLI use) is "|"-separated lines.
  let bottomLines;
  if (bottomTextArg !== undefined) {
    bottomLines = bottomTextArg ? bottomTextArg.split("|").map((l) => l.trim()).filter(Boolean) : [];
  } else {
    const n = Number((await ask("Teks tambahan di bagian bawah video? Berapa baris? (opsional, Enter = 0) ")).trim() || 0);
    if (!Number.isInteger(n) || n < 0) throw new Error("Jumlah baris teks tambahan harus angka 0 atau lebih.");
    bottomLines = [];
    for (let i = 0; i < n; i++) bottomLines.push((await ask(`  Baris ${i + 1}: `)).trim());
  }
  // Opening text: a real football quote, fetched live from Wikiquote (not AI-written or
  // AI-recalled, so there's no risk of a misquote or a made-up attribution) — see
  // pickQuoteInteractive()/pickQuoteAuto(). quoteArg (CLI use) skips the prompt: "" auto-picks
  // one, "text|Player" uses that text manually (player optional, "|" to omit it).
  let quote;
  if (quoteArg !== undefined) {
    if (quoteArg) {
      const [text, player] = quoteArg.split("|");
      quote = { quote: text.trim(), player: (player ?? "").trim(), source: "Input manual" };
    } else {
      quote = await pickQuoteAuto();
    }
  } else {
    quote = await pickQuoteInteractive();
  }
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
    console.log(`  ⏱ Clip ${i + 1}: ${fmt(c.start)}s–${fmt(c.start + c.take)}s (moment at ${fmt(c.moment)}s, score ${c.score}/5)`);
  }

  step(3);
  if (willCutout) console.log(`  The video opening cuts the player out frame by frame (see below) — ` +
    `this step alone is usually the slowest part of the whole run.`);
  const base = `highlights-${new Date().toLocaleString("sv-SE").slice(0, 19).replace(/\D/g, "")}`;
  fs.mkdirSync(cfg.outputDir, { recursive: true });
  const outVideo = path.join(cfg.outputDir, `${base}.mp4`);
  const outText = path.join(cfg.outputDir, `${base}.txt`);
  const outCover = path.join(cfg.outputDir, `${base}-cover.jpg`);
  const total = await render(clips, quote, outVideo, bottomLines);

  step(4);
  await saveCover(clips, copy.cover, outCover);
  const options = copy.captions.map((c, i) => `=== OPTION ${i + 1} ===\n${c}\n\n${cfg.hashtags}`).join("\n\n");
  const music = copy.music
    ? `\n\nMUSIC (add in the Instagram/TikTok app, search in its own audio picker — a specific ` +
      `song isn't suggested here since trending audio changes too fast to guess reliably):\n${copy.music}`
    : "";
  const attribution = quote.player && quote.player.trim() ? `\n- ${quote.player}` : "";
  fs.writeFileSync(outText, `TEXT ON VIDEO:\n"${quote.quote}"${attribution}\n(Source: ${quote.source})\n\nCOVER TITLE:\n${copy.cover.title}\n\n${options}\n\nAI model: ${mode.label} (DeepSeek cost ${usdText(copy.usd)})${notes ? `\n\nNotes given: ${notes}` : ""}${music}\n\nClips used:\n${picked.map((f) => `- ${f.name}`).join("\n")}\n`);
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
  // Clip A: horizontal 60 fps with sound, key moment in the middle (score 5). Longer than clip B
  // so its share at a 20s target (~12.75s) never runs into its own duration — without a replay
  // carving a few seconds back out of its share (removed per feedback), that used to be the only
  // thing keeping a high-score clip's share under its file length in this synthetic scenario.
  // Clip B: vertical 30 fps without sound, key moment at the end (score 1).
  await ff("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=60:d=16",
    "-f", "lavfi", "-i", "sine=f=440:d=16", "-shortest", "-c:v", "libx264", "-c:a", "aac", a]);
  await ff("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=720x1280:r=30:d=12", "-c:v", "libx264", b]);
  const raw = [{ file: a, ...(await probe(a)), moment: 8, score: 5 }, { file: b, ...(await probe(b)), score: 1 }];
  raw[1].moment = raw[1].dur;
  // Sample SVG logo, so the SVG → PNG → overlay path gets tested too.
  cfg.logo = path.join(tmp, "logo.svg");
  fs.writeFileSync(cfg.logo, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="45" fill="#f5c400"/></svg>`);
  for (const target of [8, 20]) {
    const clips = plan(raw, target);
    assert.ok(clips[0].take > clips[1].take, "a higher score must get a longer share");
    for (const c of clips) {
      assert.ok(c.start >= 0 && c.start + c.take <= c.dur + 1e-9, "the trim must stay inside the clip");
      assert.ok(c.moment >= c.start && c.moment <= c.start + c.take, "the moment must be inside the trim");
    }
    // No player on the 8s pass, one on the 20s pass — exercises both the with- and
    // without-attribution render paths (manual input can omit the player entirely).
    const testQuote = target === 8
      ? { quote: "A good football team should be like a complete orchestra.", player: "", source: "Input manual" }
      : { quote: "Playing football is very simple, but playing simple football is the hardest thing there is.", player: "Johan Cruyff" };
    const expected = await render(clips, testQuote, out, ["Bestindo Sports Center", "4 Oktober 2026"]);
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
  const { t } = await sharpestNear(raw[0], 9);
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
  else await main(...process.argv.slice(2, 9));
} catch (e) {
  rl?.close();
  console.error(`✖ ${e.message}`);
  // exitCode, not process.exit(): on Windows, forcing an exit while fetch connections are
  // still closing can crash Node (UV_HANDLE_CLOSING).
  process.exitCode = 1;
}
