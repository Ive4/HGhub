import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRemoteIntent } from "../src/remote/intent.ts";

test("search keeps the title users actually said", () => {
  for (const phrase of ["我想看火影忍者", "帮我找一下火影忍者", "能帮我搜一搜 火影忍者 吗？"]) {
    assert.deepEqual(parseRemoteIntent(phrase), { kind: "search", query: "火影忍者" });
  }
  assert.deepEqual(parseRemoteIntent("搜索《Next Episode ２》"), {
    kind: "search", query: "Next Episode ２",
  });
});

test("player commands return the intended action and amount", () => {
  const cases = [
    ["先暂停一下", { kind: "pause" }],
    ["继续播吧", { kind: "resume" }],
    ["往前快进三十秒", { kind: "seek", seconds: 30 }],
    ["帮我往回退一分钟", { kind: "seek", seconds: -60 }],
    ["切到下一集", { kind: "episode", direction: "next" }],
    ["上一集", { kind: "episode", direction: "previous" }],
    ["我想打开选集", { kind: "episodes" }],
    ["换个片源", { kind: "sources" }],
  ];
  for (const [phrase, action] of cases) assert.deepEqual(parseRemoteIntent(phrase), action, phrase);
});

test("ambiguous, negated and compound statements require editing", () => {
  for (const phrase of ["不要暂停", "暂停然后播放下一集", "我想看", "继续还是暂停", "挺好看的", "快进零秒", "快进9999小时"]) {
    assert.equal(parseRemoteIntent(phrase), null, phrase);
  }
});

test("the local model recognizes paraphrases outside the fixed command rules", () => {
  assert.deepEqual(parseRemoteIntent("让电视先暂停播放"), { kind: "pause" });
  assert.deepEqual(parseRemoteIntent("把上一个分集切出来"), { kind: "episode", direction: "previous" });
  assert.deepEqual(parseRemoteIntent("能不能在电视上显示分集列表"), { kind: "episodes" });
  assert.equal(parseRemoteIntent("播放暂停的时候我也不需要换源"), null);
});

test("English and mixed speech drive the same remote actions", () => {
  const cases = [
    ["Please search for The Last of Us.", { kind: "search", query: "The Last of Us" }],
    ["搜索 Arcane.", { kind: "search", query: "Arcane" }],
    ["Pause playback.", { kind: "pause" }],
    ["Resume playback.", { kind: "resume" }],
    ["Play the next episode.", { kind: "episode", direction: "next" }],
    ["Previous episode.", { kind: "episode", direction: "previous" }],
    ["Show episodes.", { kind: "episodes" }],
    ["Switch sources.", { kind: "sources" }],
    ["Fast forward thirty-five seconds.", { kind: "seek", seconds: 35 }],
    ["Go back one minute.", { kind: "seek", seconds: -60 }],
  ];
  for (const [phrase, action] of cases) assert.deepEqual(parseRemoteIntent(phrase), action, phrase);
  for (const phrase of ["Don't pause.", "Pause and resume.", "Search for Batman and then pause.", "Fast forward 0 seconds."]) {
    assert.equal(parseRemoteIntent(phrase), null, phrase);
  }
});
