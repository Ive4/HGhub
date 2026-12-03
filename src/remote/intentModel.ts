type ModelIntent = "pause" | "resume" | "previous" | "next" | "episodes" | "sources";

const examples: Record<ModelIntent, string[]> = {
  pause: ["暂停播放", "先暂停画面", "把电视停一停", "停住现在的视频", "暂停一下视频", "先暂停一下"],
  resume: ["继续播放", "接着放视频", "恢复播放", "继续看这一集", "从刚才接着看", "电视可以继续播了"],
  previous: ["切到上一集", "回到上一个分集", "播放前面一集", "切换上一话", "选上一集", "往回切一个分集"],
  next: ["切到下一集", "播放后面的分集", "跳到下一个分集", "切换下一话", "接下来一集", "往后切一个分集"],
  episodes: ["打开分集列表", "显示选集面板", "把选集打开", "列出分集", "我来选集", "能看看分集列表吗"],
  sources: ["打开换源面板", "显示片源选择", "切换播放片源", "打开来源列表", "看看可用片源", "我要换个播放源"],
};

function features(text: string) {
  const normalized = text.replace(/[\s，。？、！,.?!]+/gu, "");
  const grams = new Map<string, number>();
  for (let index = 0; index < normalized.length; index++) {
    for (let size = 1; size <= 3 && index + size <= normalized.length; size++) {
      const gram = normalized.slice(index, index + size);
      grams.set(gram, size === 1 ? 0.5 : 1);
    }
  }
  const length = Math.hypot(...grams.values()) || 1;
  for (const [gram, count] of grams) grams.set(gram, count / length);
  return grams;
}

function centroid(utterances: string[]) {
  const grams = new Map<string, number>();
  for (const utterance of utterances) {
    for (const [gram, count] of features(utterance)) {
      grams.set(gram, (grams.get(gram) ?? 0) + count);
    }
  }
  const length = Math.hypot(...grams.values());
  for (const [gram, count] of grams) grams.set(gram, count / length);
  return grams;
}

const labels: ModelIntent[] = ["pause", "resume", "previous", "next", "episodes", "sources"];
const model = labels.map(intent => ({ intent, weights: centroid(examples[intent]) }));

export function classifyPlayback(text: string): ModelIntent | undefined {
  const input = features(text);
  const ranked = model.map(({ intent, weights }) => {
    let score = 0;
    for (const [gram, value] of input) score += (weights.get(gram) ?? 0) * value;
    return { intent, score };
  }).sort((left, right) => right.score - left.score);
  const [first, second] = ranked;
  if (first.score >= 0.28 && first.score - second.score >= 0.085) return first.intent;
}
