import { classifyPlayback } from "./intentModel.ts";

export type SmartAction =
  | { kind: "search"; query: string }
  | { kind: "pause" | "resume" | "episodes" | "sources" }
  | { kind: "seek"; seconds: number }
  | { kind: "episode"; direction: "previous" | "next" };

const digits = "零一二三四五六七八九";
const units = new Map([["十", 10], ["百", 100], ["千", 1000]]);

function spokenNumber(value: string): number {
  const normalized = value.normalize("NFKC");
  if (/^[0-9]+$/.test(normalized)) return Number(normalized);
  let total = 0;
  let digit = 0;
  let previousUnit = Infinity;
  for (const char of normalized.replace(/两/g, "二")) {
    const unit = units.get(char);
    if (unit) {
      if (unit >= previousUnit) return NaN;
      total += (digit || 1) * unit;
      digit = 0;
      previousUnit = unit;
    } else {
      const next = digits.indexOf(char);
      if (next < 0 || digit > 0) return NaN;
      digit = next;
    }
  }
  return total + digit;
}

const politePrefix = /^(?:(?:请问|请|能不能|能|可以|麻烦|帮我|给我|我想|在电视上|先)\s*)+/u;
const endPunctuation = /[.。？！?!]+$/u;
const searchPrefix = /^(?:看一下|看一看|看|搜索一下|搜索|搜一搜|搜一下|搜|找一找|找一下|查一下|找|查)\s*/u;
const timePhrase = /^([零一二两三四五六七八九十百千\d０-９]+)\s*(秒钟?|分钟?|小时)$/u;
const englishActions = new Map<string, SmartAction>([
  ["pause", { kind: "pause" }],
  ["pause playback", { kind: "pause" }],
  ["resume", { kind: "resume" }],
  ["resume playback", { kind: "resume" }],
  ["continue playing", { kind: "resume" }],
  ["show episodes", { kind: "episodes" }],
  ["show the episode list", { kind: "episodes" }],
  ["switch sources", { kind: "sources" }],
  ["change source", { kind: "sources" }],
]);
const englishUnits = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const englishTens = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const compoundSearch = /(?:然后|接着再|同时).*(?:暂停|播放|下一集|上一集|切换)|\b(?:and\s+then|then)\s+(?:pause|resume|skip|rewind|play|switch|search)\b/iu;

function englishNumber(value: string): number {
  if (/^\d+$/.test(value)) return Number(value);
  const unit = englishUnits.indexOf(value);
  if (unit >= 0) return unit;
  const [tens, ones] = value.split(/[- ]+/u);
  const count = englishTens.indexOf(tens);
  const remainder = ones === undefined ? 0 : englishUnits.indexOf(ones);
  return count >= 0 && remainder >= 0 && remainder < 10 ? (count + 2) * 10 + remainder : NaN;
}

function englishAction(command: string): SmartAction | null {
  const action = command.toLowerCase().replace(/\s+/gu, " ");
  const direct = englishActions.get(action);
  if (direct) return direct;
  const episode = action.match(/^(?:(?:play|go to|skip to) (?:the )?)?(next|previous) episode$/u);
  if (episode) return { kind: "episode", direction: episode[1] === "next" ? "next" : "previous" };
  const seek = action.match(/^(fast forward|skip forward|rewind|go back|skip back) (\d+|[a-z]+(?:[- ][a-z]+)?) (seconds?|minutes?|hours?)$/u);
  if (!seek) return null;
  const scale = seek[3].startsWith("minute") ? 60 : seek[3].startsWith("hour") ? 3600 : 1;
  const seconds = englishNumber(seek[2]) * scale;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 3600) return null;
  return { kind: "seek", seconds: /back|rewind/u.test(seek[1]) ? -seconds : seconds };
}

export function parseRemoteIntent(input: string): SmartAction | null {
  const phrase = input.trim().replace(endPunctuation, "").trim();
  if (!phrase || phrase.length > 1024) return null;
  const command = phrase.replace(politePrefix, "")
    .replace(/^(?:(?:please|could you|can you)[,，]?\s+)+/iu, "");
  if (/^(?:别|不要|不想|不用|不必|先别)/u.test(command)) return null;
  const prefix = command.match(searchPrefix) ?? command.match(/^(?:search(?:\s+for)?|find)\s+/iu);
  if (prefix) {
    const query = command.slice(prefix[0].length).replace(/^[,，]\s*|\s+[吗吧]$/gu, "").trim();
    if (!query || compoundSearch.test(query)) return null;
    const title = query.match(/^[《「“"](.+)[》」”"]$/u)?.[1] ?? query;
    return { kind: "search", query: title };
  }

  const action = command.replace(/(?:一下|一会儿|吧|好吗)$/u, "").trim();
  const inEnglish = englishAction(action);
  if (inEnglish) return inEnglish;
  if (/^(?:暂停(?:播放)?|停一停|停|先停)$/u.test(action)) return { kind: "pause" };
  if (/^(?:继续(?:播放|播)?|接着(?:看|播)|恢复播放)$/u.test(action)) return { kind: "resume" };
  if (/^(?:(?:打开|显示|查看)(?:一下)?|我想)?选集(?:面板|列表)?$/u.test(action)) return { kind: "episodes" };
  if (/^(?:换源|换个片源|换一个片源|切换片源|打开换源(?:面板)?)$/u.test(action)) return { kind: "sources" };
  const episode = action.match(/^(?:切到|播放|跳到|看)?([上下])一集$/u);
  if (episode) return { kind: "episode", direction: episode[1] === "上" ? "previous" : "next" };
  const seek = action.match(/^(往前快进|向前快进|往前跳|快进|往回退|向后退|退回|快退|后退)\s*(.+)$/u);
  if (!seek) {
    if (/[不要别]/u.test(action.replace(/我要|我想要|需要/g, "")) ||
        /然后|接着再|同时|还是|的时候|如果|选哪个|怎么|如何|正在|按钮|在哪|之前|有几个/u.test(action)) return null;
    const kind = classifyPlayback(action.replace(/^(?:(?:让|把)?电视(?:先)?|把)+/u, ""));
    if (kind === "previous" || kind === "next") return { kind: "episode", direction: kind };
    return kind ? { kind } : null;
  }
  const duration = seek[2].match(timePhrase);
  if (!duration) return null;
  const scale = duration[2].startsWith("分") ? 60 : duration[2] === "小时" ? 3600 : 1;
  const seconds = spokenNumber(duration[1]) * scale;
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 3600) return null;
  return { kind: "seek", seconds: /退/u.test(seek[1]) ? -seconds : seconds };
}
