#!/usr/bin/env node
/**
 * Deterministic Zero-Token Pre-Sync for Vietlott QuantMatrix Pro
 * Fetches live 6/55 + 6/45 draws, prepends missing draws to empiricalSeed2026.ts,
 * recalibrates GAME_CONFIGS via buildDynamicGameConfigForDate, and bumps UI/API fallbacks.
 */

import { execFileSync } from "node:child_process";
import dns from "node:dns";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

dns.setDefaultResultOrder("ipv4first");

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(REPO_ROOT, "package.json"));
const ts = require("typescript");

const SEED_FILE = path.join(REPO_ROOT, "src/data/empiricalSeed2026.ts");

const SOURCES = {
  power655Jsonl:
    "https://raw.githubusercontent.com/vietvudanh/vietlott-data/main/data/power655.jsonl",
  mega645Jsonl:
    "https://raw.githubusercontent.com/vietvudanh/vietlott-data/main/data/power645.jsonl",
  minhNgocPower:
    "https://www.minhngoc.net.vn/ket-qua-xo-so/dien-toan-vietlott/power-6x55.html",
  minhNgocMega:
    "https://www.minhngoc.net.vn/ket-qua-xo-so/dien-toan-vietlott/mega-6x45.html",
};

const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];
const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

async function fetchTextWithFallback(url) {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "VietlottQuantMatrixPro-Sync/4.2" },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return await res.text();
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  } catch (err) {
    if (process.platform === "win32") {
      return execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-WindowStyle",
          "Hidden",
          "-Command",
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Invoke-WebRequest -Uri $env:VIETLOTT_FETCH_URL -UseBasicParsing -TimeoutSec 15 -Headers @{ 'User-Agent' = 'VietlottQuantMatrixPro-Sync/4.2' }).Content",
        ],
        {
          env: { ...process.env, VIETLOTT_FETCH_URL: url },
          encoding: "utf8",
          windowsHide: true,
          maxBuffer: 20 * 1024 * 1024,
          timeout: 22000,
        }
      );
    }
    throw err;
  }
}

async function fetchJsonlAll(url) {
  const text = await fetchTextWithFallback(url);
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

function parseDigits(raw) {
  if (!raw) return undefined;
  const digits = raw.replace(/[^0-9]/g, "");
  if (!digits) return undefined;
  const val = Number(digits);
  return Number.isFinite(val) && val > 0 ? val : undefined;
}

async function fetchMinhNgocJackpot(url, gameType) {
  try {
    const html = await fetchTextWithFallback(url);
    if (!html) return null;

    const idMatch =
      html.match(/id="DT6X[45]5_KY_VE"[^>]*>\s*#?(\d+)/i) ||
      html.match(/Kỳ vé:\s*<span[^>]*>#?(\d+)/i);

    const dateMatch =
      html.match(/Ng(?:à|&agrave;)y quay thưởng\s*(\d{1,2}\/\d{1,2}\/\d{4})/i) ||
      html.match(/NGÀY:\s*(\d{1,2}\/\d{1,2}\/\d{4})/i);

    let dateIso;
    if (dateMatch) {
      const parts = dateMatch[1].split("/");
      if (parts.length === 3) {
        dateIso = `${parts[2]}-${parts[1].padStart(2, "0")}-${parts[0].padStart(2, "0")}`;
      }
    }

    const firstUl = html.match(/<ul class="result-number">[\s\S]*?<\/ul>/i);
    let mainNums;
    let bonusNum;

    if (firstUl) {
      const ballMatches = [
        ...firstUl[0].matchAll(/<div class="finnish(\d) bool">(\d+)<\/div>/g),
      ];
      const main = [];
      for (const m of ballMatches) {
        const pos = parseInt(m[1], 10);
        const val = parseInt(m[2], 10);
        if (pos >= 1 && pos <= 6) {
          main.push(val);
        } else if (pos === 7) {
          bonusNum = val;
        }
      }
      if (main.length === 6) {
        mainNums = main.sort((a, b) => a - b);
      }
    }

    const minJp1 = gameType === "6/55" ? 30_000_000_000 : 12_000_000_000;
    const jp1Match = html.match(/id="DT6X[45]5_G_JACKPOT"[^>]*>\s*([0-9.,]+)/i);
    const w1Match = html.match(/id="DT6X[45]5_S_JACKPOT"[^>]*>\s*(\d+)/i);
    const jp1Winners =
      w1Match?.[1] !== undefined ? Number(w1Match[1]) : undefined;
    let jackpot1Vnd = parseDigits(jp1Match?.[1]);
    if (jp1Winners && jp1Winners > 1 && jackpot1Vnd && jackpot1Vnd < minJp1) {
      jackpot1Vnd = jackpot1Vnd * jp1Winners;
    }

    if (gameType === "6/55") {
      const jp2Match = html.match(/id="DT6X55_G_JACKPOT2"[^>]*>\s*([0-9.,]+)/i);
      const w2Match = html.match(/id="DT6X55_S_JACKPOT2"[^>]*>\s*(\d+)/i);
      const jp2Winners =
        w2Match?.[1] !== undefined ? Number(w2Match[1]) : undefined;
      let jackpot2Vnd = parseDigits(jp2Match?.[1]);
      if (
        jp2Winners &&
        jp2Winners > 1 &&
        jackpot2Vnd &&
        jackpot2Vnd < 3_000_000_000
      ) {
        jackpot2Vnd = jackpot2Vnd * jp2Winners;
      }
      return {
        gameType,
        drawId: idMatch?.[1] ? String(idMatch[1]).padStart(5, "0") : undefined,
        date: dateIso,
        numbers: mainNums,
        bonus: bonusNum,
        jackpot1Vnd,
        jackpot2Vnd,
        jp1Winners,
        jp2Winners,
      };
    }

    return {
      gameType,
      drawId: idMatch?.[1] ? String(idMatch[1]).padStart(5, "0") : undefined,
      date: dateIso,
      numbers: mainNums,
      jackpot1Vnd,
      jp1Winners,
    };
  } catch {
    return null;
  }
}

function formatUnderscoreInt(n) {
  return Math.round(Number(n))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "_");
}

function computeConsecPairs(sortedNums) {
  const details = [];
  let i = 0;
  while (i < sortedNums.length - 1) {
    if (sortedNums[i + 1] === sortedNums[i] + 1) {
      const start = sortedNums[i];
      let end = sortedNums[i + 1];
      let j = i + 1;
      while (j + 1 < sortedNums.length && sortedNums[j + 1] === sortedNums[j] + 1) {
        j++;
        end = sortedNums[j];
      }
      details.push(
        `${String(start).padStart(2, "0")}-${String(end).padStart(2, "0")}`
      );
      i = j + 1;
    } else {
      i++;
    }
  }
  let pairCount = 0;
  for (let k = 0; k < sortedNums.length - 1; k++) {
    if (sortedNums[k + 1] === sortedNums[k] + 1) pairCount++;
  }
  return {
    consecPairs: pairCount,
    consecDetail: details.length > 0 ? details.join(", ") : undefined,
  };
}

function buildHistoricalDraw(rawDraw, gameType, minhNgoc, fallbackCfg) {
  const is55 = gameType === "6/55";
  const midPoint = is55 ? 27 : 22;
  const id = String(rawDraw.id).padStart(5, "0");
  const date = rawDraw.date;
  const dt = new Date(`${date}T12:00:00Z`);
  const weekday = WEEKDAYS[dt.getUTCDay()];
  const numbers = rawDraw.result
    .slice(0, 6)
    .map(Number)
    .sort((a, b) => a - b);
  const bonus =
    is55 && rawDraw.result.length >= 7 ? Number(rawDraw.result[6]) : undefined;
  const sum = numbers.reduce((acc, n) => acc + n, 0);
  const oddCount = numbers.filter((n) => n % 2 !== 0).length;
  const oddEven = `${oddCount}O-${6 - oddCount}E`;
  const lowCount = numbers.filter((n) => n <= midPoint).length;
  const lowHigh = `${lowCount}L-${6 - lowCount}H`;
  const { consecPairs, consecDetail } = computeConsecPairs(numbers);

  const isMinhNgocMatch = minhNgoc && minhNgoc.drawId === id;
  const jackpot1Vnd =
    (isMinhNgocMatch && minhNgoc.jackpot1Vnd) ||
    (is55 ? fallbackCfg.minJackpot1Vnd : fallbackCfg.minJackpot1Vnd);
  const jp1Winners =
    isMinhNgocMatch && minhNgoc.jp1Winners !== undefined
      ? minhNgoc.jp1Winners
      : 0;

  const drawObj = {
    id,
    date,
    weekday,
    gameType,
    numbers,
    ...(is55 && bonus !== undefined ? { bonus } : {}),
    sum,
    oddEven,
    lowHigh,
    consecPairs,
    ...(consecDetail ? { consecDetail } : {}),
    jackpot1Vnd,
    ...(is55
      ? {
          jackpot2Vnd:
            (isMinhNgocMatch && minhNgoc.jackpot2Vnd) ||
            fallbackCfg.minJackpot2Vnd ||
            3_000_000_000,
        }
      : {}),
    jp1Winners,
    ...(is55
      ? {
          jp2Winners:
            isMinhNgocMatch && minhNgoc.jp2Winners !== undefined
              ? minhNgoc.jp2Winners
              : 0,
        }
      : {}),
  };

  return drawObj;
}

function serializeSeedDraw(draw, indent = "  ") {
  const lines = [
    `${indent}{`,
    `${indent}  id: "${draw.id}",`,
    `${indent}  date: "${draw.date}",`,
    `${indent}  weekday: "${draw.weekday}",`,
    `${indent}  gameType: "${draw.gameType}",`,
    `${indent}  numbers: [${draw.numbers.join(", ")}],`,
  ];
  if (draw.gameType === "6/55" && draw.bonus !== undefined) {
    lines.push(`${indent}  bonus: ${draw.bonus},`);
  }
  lines.push(`${indent}  sum: ${draw.sum},`);
  lines.push(`${indent}  oddEven: "${draw.oddEven}",`);
  lines.push(`${indent}  lowHigh: "${draw.lowHigh}",`);
  lines.push(`${indent}  consecPairs: ${draw.consecPairs},`);
  if (draw.consecDetail) {
    lines.push(`${indent}  consecDetail: "${draw.consecDetail}",`);
  }
  lines.push(`${indent}  jackpot1Vnd: ${formatUnderscoreInt(draw.jackpot1Vnd)},`);
  if (draw.gameType === "6/55" && draw.jackpot2Vnd !== undefined) {
    lines.push(`${indent}  jackpot2Vnd: ${formatUnderscoreInt(draw.jackpot2Vnd)},`);
  }
  lines.push(`${indent}  jp1Winners: ${draw.jp1Winners},`);
  if (draw.gameType === "6/55") {
    lines.push(`${indent}  jp2Winners: ${draw.jp2Winners ?? 0},`);
  }
  lines.push(`${indent}},`);
  return lines.join("\n");
}

function updateGameConfigBlock(seedText, gameKey, cfg, draws) {
  const blockRegex = new RegExp(
    `("${gameKey}":\\s*\\{[\\s\\S]*?\\n  \\},)`
  );
  const match = seedText.match(blockRegex);
  if (!match) {
    throw new Error(`Could not find GAME_CONFIGS["${gameKey}"] block`);
  }

  let block = match[1];
  const d0 = draws[0];
  const d1 = draws[1] ?? draws[0];

  block = block.replace(
    /latestDrawId:\s*"\d{5}",/,
    `latestDrawId: "${cfg.latestDrawId}",`
  );
  block = block.replace(
    /latestDrawDate:\s*"\d{4}-\d{2}-\d{2}",/,
    `latestDrawDate: "${cfg.latestDrawDate}",`
  );
  block = block.replace(
    /nextDrawId:\s*"\d{5}",/,
    `nextDrawId: "${cfg.nextDrawId}",`
  );
  block = block.replace(
    /currentJackpot1Vnd:\s*[0-9_]+,/,
    `currentJackpot1Vnd: ${formatUnderscoreInt(cfg.currentJackpot1Vnd)},`
  );
  if (gameKey === "6/55" && cfg.currentJackpot2Vnd !== undefined) {
    block = block.replace(
      /currentJackpot2Vnd:\s*[0-9_]+,/,
      `currentJackpot2Vnd: ${formatUnderscoreInt(cfg.currentJackpot2Vnd)},`
    );
  }
  block = block.replace(
    /seedMultiplier:\s*[0-9.]+,/,
    `seedMultiplier: ${Number(cfg.seedMultiplier).toFixed(2)},`
  );
  block = block.replace(
    /hotPool:\s*\[[\s\S]*?\],/,
    `hotPool: [\n      ${cfg.hotPool.join(", ")},\n    ],`
  );
  block = block.replace(
    /hotWeights:\s*\[[\s\S]*?\],/,
    `hotWeights: [\n      ${cfg.hotWeights.join(", ")},\n    ],`
  );
  block = block.replace(
    /coldOverduePool:\s*\[[^\]]*\],/,
    `coldOverduePool: [${cfg.coldOverduePool.join(", ")}],`
  );
  block = block.replace(
    /masterCorePool:\s*\[[^\]]*\],/,
    `masterCorePool: [${cfg.masterCorePool.join(", ")}],`
  );

  const w = cfg.learnedWeights;
  if (w) {
    const weightsBlock = [
      `learnedWeights: {`,
      `      shortSurge: ${w.shortSurge},`,
      `      lagRepeat: ${w.lagRepeat},`,
      `      companionLift: ${w.companionLift},`,
      `      multiHorizon: ${w.multiHorizon},`,
      `      survivalRebound: ${w.survivalRebound},`,
      `      neighborMagnet: ${w.neighborMagnet},`,
      `      bridgeMidpoint: ${w.bridgeMidpoint},`,
      `      decadeRebound: ${w.decadeRebound},`,
      `    },`,
    ].join("\n");
    block = block.replace(/learnedWeights:\s*\{[\s\S]*?\},/, weightsBlock);
  }

  const top2Block = [
    `recentDrawsTop2: [`,
    `      [${d0.numbers.join(", ")}], // #${d0.id} (${d0.date})`,
    `      [${d1.numbers.join(", ")}], // #${d1.id} (${d1.date})`,
    `    ],`,
  ].join("\n");
  block = block.replace(/recentDrawsTop2:\s*\[[\s\S]*?\n    \],/, top2Block);

  return seedText.replace(match[1], block);
}

function writePreservingLineEndings(filePath, rawLfContent, originalText) {
  const usesCrlf = originalText.includes("\r\n");
  const normalized = rawLfContent.replace(/\r\n/g, "\n");
  const finalText = usesCrlf ? normalized.replace(/\n/g, "\r\n") : normalized;
  fs.writeFileSync(filePath, finalText, "utf8");
}

function updateFallbackFiles(latestDate, latestPowerId, latestMegaId, dryRun) {
  const powerInt = Number(latestPowerId);
  const megaInt = Number(latestMegaId);
  const touched = [];

  const edits = [
    {
      relPath: "src/app/page.tsx",
      transform: (txt) =>
        txt
          .replace(
            /(getICTTelemetryClock\(new Date\(\)\)\.isoDate \|\|\s*")\d{4}-\d{2}-\d{2}(")/,
            `$1${latestDate}$2`
          )
          .replace(
            /(const getServerTodayIso = \(\) =>\s*")\d{4}-\d{2}-\d{2}(")/,
            `$1${latestDate}$2`
          )
          .replace(
            /(POWER_655_SEED_DRAWS\[0\]\?\.id\s*\?\?\s*)\d+/g,
            `$1${powerInt}`
          )
          .replace(
            /(MEGA_645_SEED_DRAWS\[0\]\?\.id\s*\?\?\s*)\d+/g,
            `$1${megaInt}`
          ),
    },
    {
      relPath: "src/components/ExecutiveHeader.tsx",
      transform: (txt) =>
        txt.replace(
          /(getICTTelemetryClock\(new Date\(")\d{4}-\d{2}-\d{2}(T19:00:00\+07:00"\)\))/,
          `$1${latestDate}$2`
        ),
    },
    {
      relPath: "src/components/RollingForecastMatrix.tsx",
      transform: (txt) =>
        txt
          .replace(
            /(getICTTelemetryClock\(new Date\(\)\)\.isoDate \|\|\s*")\d{4}-\d{2}-\d{2}(")/,
            `$1${latestDate}$2`
          )
          .replace(
            /(const getServerTodayIso = \(\) =>\s*")\d{4}-\d{2}-\d{2}(")/,
            `$1${latestDate}$2`
          ),
    },
    {
      relPath: "src/app/api/sync-vietlott/route.ts",
      transform: (txt) =>
        txt
          .replace(
            /(POWER_655_SEED_DRAWS\[0\]\?\.id\s*\?\?\s*)\d+/g,
            `$1${powerInt}`
          )
          .replace(
            /(MEGA_645_SEED_DRAWS\[0\]\?\.id\s*\?\?\s*)\d+/g,
            `$1${megaInt}`
          ),
    },
    {
      relPath: "src/components/RetrospectivePostMortem.tsx",
      transform: (txt) =>
        txt.replace(
          /(Latest Audited: Power #\{ledger\.powerReports\[0\]\?\.drawId \?\? ")\d{5}("\} • Mega #\{ledger\.megaReports\[0\]\?\.drawId \?\? ")\d{5}("\})/,
          `$1${latestPowerId}$2${latestMegaId}$3`
        ),
    },
  ];

  for (const edit of edits) {
    const absPath = path.join(REPO_ROOT, edit.relPath);
    const original = fs.readFileSync(absPath, "utf8");
    const lfText = original.replace(/\r\n/g, "\n");
    const updatedLf = edit.transform(lfText);
    if (updatedLf !== lfText) {
      touched.push(edit.relPath);
      if (!dryRun) {
        writePreservingLineEndings(absPath, updatedLf, original);
      }
    }
  }

  return touched;
}

async function loadTranspiledModules(tmpDir) {
  for (const rel of ["src/data/empiricalSeed2026.ts", "src/lib/vietlottData.ts"]) {
    let src = fs.readFileSync(path.join(REPO_ROOT, rel), "utf8");
    src = src.replace(
      /from\s+["']@\/data\/empiricalSeed2026["']/g,
      'from "./empiricalSeed2026.mjs"'
    );
    const out = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
      },
    });
    fs.writeFileSync(
      path.join(tmpDir, `${path.basename(rel, ".ts")}.mjs`),
      out.outputText,
      "utf8"
    );
  }
  const seedMod = await import(
    pathToFileURL(path.join(tmpDir, "empiricalSeed2026.mjs")).href
  );
  const dataMod = await import(
    pathToFileURL(path.join(tmpDir, "vietlottData.mjs")).href
  );
  return { ...seedMod, ...dataMod };
}

function buildCombinedHistory(jsonlRows, existingSeedDraws, newlyBuiltDraws, gameType, baseCfg) {
  const seedById = new Map(existingSeedDraws.map((d) => [d.id, d]));
  const newById = new Map(newlyBuiltDraws.map((d) => [d.id, d]));
  const midPoint = gameType === "6/55" ? 27 : 22;

  const map = new Map();
  for (const row of jsonlRows) {
    const id = String(row.id).padStart(5, "0");
    if (newById.has(id)) {
      map.set(id, newById.get(id));
      continue;
    }
    if (seedById.has(id)) {
      map.set(id, seedById.get(id));
      continue;
    }
    const nums = row.result.slice(0, 6).map(Number).sort((a, b) => a - b);
    const bonus = gameType === "6/55" && row.result.length >= 7 ? Number(row.result[6]) : undefined;
    const sum = nums.reduce((acc, n) => acc + n, 0);
    const oddCount = nums.filter((n) => n % 2 !== 0).length;
    const lowCount = nums.filter((n) => n <= midPoint).length;
    const { consecPairs, consecDetail } = computeConsecPairs(nums);
    map.set(id, {
      id,
      date: row.date,
      weekday: WEEKDAYS[new Date(`${row.date}T12:00:00Z`).getUTCDay()],
      gameType,
      numbers: nums,
      ...(bonus !== undefined ? { bonus } : {}),
      sum,
      oddEven: `${oddCount}O-${6 - oddCount}E`,
      lowHigh: `${lowCount}L-${6 - lowCount}H`,
      consecPairs,
      ...(consecDetail ? { consecDetail } : {}),
      jackpot1Vnd: baseCfg.minJackpot1Vnd,
      ...(gameType === "6/55" ? { jackpot2Vnd: baseCfg.minJackpot2Vnd ?? 3_000_000_000 } : {}),
      jp1Winners: 0,
      ...(gameType === "6/55" ? { jp2Winners: 0 } : {}),
    });
  }

  for (const [id, draw] of seedById.entries()) {
    if (!map.has(id)) map.set(id, draw);
  }
  for (const [id, draw] of newById.entries()) {
    map.set(id, draw);
  }

  return Array.from(map.values()).sort((a, b) => b.date.localeCompare(a.date));
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run");
  const forceRecalibrate = args.has("--force-recalibrate");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vietlott-sync-"));
  try {
    const [powerRows, megaRows, powerJp, megaJp, mod] = await Promise.all([
      fetchJsonlAll(SOURCES.power655Jsonl),
      fetchJsonlAll(SOURCES.mega645Jsonl),
      fetchMinhNgocJackpot(SOURCES.minhNgocPower, "6/55"),
      fetchMinhNgocJackpot(SOURCES.minhNgocMega, "6/45"),
      loadTranspiledModules(tmpDir),
    ]);

    const {
      GAME_CONFIGS,
      POWER_655_SEED_DRAWS,
      MEGA_645_SEED_DRAWS,
      buildDynamicGameConfigForDate,
    } = mod;

    if (
      powerJp?.drawId &&
      powerJp.numbers?.length === 6 &&
      (!powerRows.at(-1) || Number(powerJp.drawId) > Number(powerRows.at(-1).id))
    ) {
      powerRows.push({
        date: powerJp.date || new Date().toISOString().slice(0, 10),
        id: powerJp.drawId,
        result: powerJp.bonus ? [...powerJp.numbers, powerJp.bonus] : powerJp.numbers,
      });
    }

    if (
      megaJp?.drawId &&
      megaJp.numbers?.length === 6 &&
      (!megaRows.at(-1) || Number(megaJp.drawId) > Number(megaRows.at(-1).id))
    ) {
      megaRows.push({
        date: megaJp.date || new Date().toISOString().slice(0, 10),
        id: megaJp.drawId,
        result: megaJp.numbers,
      });
    }

    const currentMaxPowerId = Number(POWER_655_SEED_DRAWS[0]?.id ?? 0);
    const currentMaxMegaId = Number(MEGA_645_SEED_DRAWS[0]?.id ?? 0);

    const missingPowerRaw = powerRows
      .filter((r) => Number(r.id) > currentMaxPowerId)
      .sort((a, b) => Number(b.id) - Number(a.id));
    const missingMegaRaw = megaRows
      .filter((r) => Number(r.id) > currentMaxMegaId)
      .sort((a, b) => Number(b.id) - Number(a.id));

    const newPowerDraws = missingPowerRaw.map((r) =>
      buildHistoricalDraw(r, "6/55", powerJp, GAME_CONFIGS["6/55"])
    );
    const newMegaDraws = missingMegaRaw.map((r) =>
      buildHistoricalDraw(r, "6/45", megaJp, GAME_CONFIGS["6/45"])
    );

    const hasNewDraws = newPowerDraws.length > 0 || newMegaDraws.length > 0;
    if (!hasNewDraws && !forceRecalibrate) {
      const latestDate =
        [POWER_655_SEED_DRAWS[0]?.date, MEGA_645_SEED_DRAWS[0]?.date]
          .filter(Boolean)
          .sort()
          .at(-1) ?? "";
      console.log(
        JSON.stringify(
          {
            changed: false,
            dryRun,
            syncedPowerDraws: [],
            syncedMegaDraws: [],
            latestPowerId: POWER_655_SEED_DRAWS[0]?.id,
            latestMegaId: MEGA_645_SEED_DRAWS[0]?.id,
            latestDate,
            touchedFiles: [],
          },
          null,
          2
        )
      );
      return;
    }

    const updatedPowerSeed = [...newPowerDraws, ...POWER_655_SEED_DRAWS];
    const updatedMegaSeed = [...newMegaDraws, ...MEGA_645_SEED_DRAWS];

    const combinedPower = buildCombinedHistory(
      powerRows,
      POWER_655_SEED_DRAWS,
      newPowerDraws,
      "6/55",
      GAME_CONFIGS["6/55"]
    );
    const combinedMega = buildCombinedHistory(
      megaRows,
      MEGA_645_SEED_DRAWS,
      newMegaDraws,
      "6/45",
      GAME_CONFIGS["6/45"]
    );

    const calPower = buildDynamicGameConfigForDate(
      "6/55",
      "9999-12-31",
      combinedPower
    );
    const calMega = buildDynamicGameConfigForDate(
      "6/45",
      "9999-12-31",
      combinedMega
    );

    const latestPowerId = updatedPowerSeed[0].id;
    const latestMegaId = updatedMegaSeed[0].id;
    const latestDate =
      [updatedPowerSeed[0].date, updatedMegaSeed[0].date].sort().at(-1) ??
      updatedPowerSeed[0].date;

    const latestDt = new Date(`${latestDate}T12:00:00Z`);
    const updatedLabel = `${MONTHS_SHORT[latestDt.getUTCMonth()]} ${latestDt.getUTCDate()}, ${latestDt.getUTCFullYear()}`;

    const seedOriginal = fs.readFileSync(SEED_FILE, "utf8");
    let seedLf = seedOriginal.replace(/\r\n/g, "\n");

    seedLf = updateGameConfigBlock(seedLf, "6/55", calPower, updatedPowerSeed);
    seedLf = updateGameConfigBlock(seedLf, "6/45", calMega, updatedMegaSeed);
    seedLf = seedLf.replace(
      /(Updated through )[A-Za-z]{3} \d{1,2}, \d{4}(; automatically superseded by Tier 1 Live Sync)/,
      `$1${updatedLabel}$2`
    );

    if (newPowerDraws.length > 0) {
      const insertPower = newPowerDraws.map((d) => serializeSeedDraw(d)).join("\n") + "\n";
      seedLf = seedLf.replace(
        /(export const POWER_655_SEED_DRAWS: HistoricalDraw\[\] = \[\n)/,
        `$1${insertPower}`
      );
    }

    if (newMegaDraws.length > 0) {
      const insertMega = newMegaDraws.map((d) => serializeSeedDraw(d)).join("\n") + "\n";
      seedLf = seedLf.replace(
        /(export const MEGA_645_SEED_DRAWS: HistoricalDraw\[\] = \[\n)/,
        `$1${insertMega}`
      );
    }

    const touchedFiles = [];
    if (seedLf !== seedOriginal.replace(/\r\n/g, "\n")) {
      touchedFiles.push("src/data/empiricalSeed2026.ts");
      if (!dryRun) {
        writePreservingLineEndings(SEED_FILE, seedLf, seedOriginal);
      }
    }

    const fallbackTouched = updateFallbackFiles(
      latestDate,
      latestPowerId,
      latestMegaId,
      dryRun
    );
    touchedFiles.push(...fallbackTouched);

    console.log(
      JSON.stringify(
        {
          changed: touchedFiles.length > 0,
          dryRun,
          forceRecalibrate,
          syncedPowerDraws: newPowerDraws.map((d) => ({
            id: d.id,
            date: d.date,
            numbers: d.numbers,
            bonus: d.bonus,
            jackpot1Vnd: d.jackpot1Vnd,
          })),
          syncedMegaDraws: newMegaDraws.map((d) => ({
            id: d.id,
            date: d.date,
            numbers: d.numbers,
            jackpot1Vnd: d.jackpot1Vnd,
          })),
          latestPowerId,
          latestMegaId,
          latestDate,
          recalibratedPowerWeights: calPower.learnedWeights,
          recalibratedMegaWeights: calMega.learnedWeights,
          touchedFiles,
        },
        null,
        2
      )
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("Deterministic pre-sync failed:", err);
  process.exit(1);
});
