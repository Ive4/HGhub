import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

export async function testAndroidTv({ browser, connectPage, dispatch, base, ui, root, report }) {
  const androidAgent = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36";
  const page = await browser.newPage({ userAgent: androidAgent + " HGhubTV", viewport: { width: 1280, height: 720 } });
  await connectPage(page);
  await page.addInitScript(() => localStorage.setItem("hpp.preferences", JSON.stringify({ homeMode: "all", autoNext: false })));
  await page.goto(`${ui}tests/plugins.html`);
  const nav = page.getByRole("navigation", { name: "主导航" });
  const home = nav.getByRole("button", { name: "首页", exact: true });
  const search = nav.getByRole("button", { name: "搜索", exact: true });
  const focused = async locator => {
    await page.waitForFunction(element => element === document.activeElement, await locator.elementHandle(), { timeout: 3000 });
  };
  const press = key => page.keyboard.press(key);
  await focused(home);
  await press("ArrowRight");
  await focused(search);
  assert.equal(await home.getAttribute("aria-current"), "page");
  await press("Enter");
  assert.equal(await search.getAttribute("aria-current"), "page");
  await press("Escape");
  assert.equal(await home.getAttribute("aria-current"), "page");

  await press("ArrowDown");
  const add = page.getByRole("button", { name: "添加片源", exact: true });
  await focused(add);
  await press("Enter");
  await page.getByRole("heading", { name: "插件中心", exact: true }).waitFor();
  await press("Escape");
  await focused(add);

  const code = (await readFile(join(root, "tests/fixtures/plugin-local.js"), "utf8")).replaceAll("__FIXTURE_BASE__", base);
  assert((await dispatch({ action: "import", params: { code } })).ok);
  await page.evaluate(() => window.dispatchEvent(new Event("hpp.changed")));
  await search.focus();
  await press("Enter");
  await page.locator(".refined-source-list").getByText("本地虚构影院", { exact: true }).waitFor();
  const searchField = page.getByRole("textbox", { name: "搜索所有插件" });
  await press("ArrowDown");
  await focused(searchField);
  assert.equal(await searchField.getAttribute("inputmode"), "none");
  await press("Enter");
  assert.equal(await searchField.getAttribute("inputmode"), null);
  await searchField.fill("虚构");
  await press("Enter");
  const work = page.getByRole("button", { name: /合成影像/ });
  await work.focus();
  await press("Enter");
  const detail = page.getByRole("dialog", { name: "作品详情" });
  await detail.waitFor();
  await press("Escape");
  await focused(work);
  await press("Enter");
  await detail.getByRole("button", { name: "立即播放", exact: true }).focus();
  await press("Enter");

  const player = page.locator(".mode-full");
  const pause = player.getByRole("button", { name: "暂停", exact: true });
  await page.waitForFunction(() => document.querySelector(".mode-full video")?.currentTime > 0.2);
  await focused(pause);
  await press("Enter");
  await player.getByRole("button", { name: "播放", exact: true }).waitFor();
  const seek = player.getByRole("slider", { name: "播放进度" });
  await page.waitForFunction(() => document.querySelector(".mode-full video")?.duration > 5);
  await press("ArrowUp");
  await focused(seek);
  const beforeSeek = Number(await seek.inputValue());
  await press("Enter");
  await press("ArrowRight");
  assert(Number(await seek.inputValue()) >= beforeSeek + 4.5);
  await press("Escape");
  await focused(seek);
  assert.equal(await seek.getAttribute("data-tv-adjusting"), null);

  const episodes = player.getByRole("button", { name: "选集", exact: true });
  await episodes.focus();
  await press("Enter");
  const panel = player.getByRole("dialog", { name: "选集" });
  await panel.waitFor();
  for (const key of ["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"]) {
    await press(key);
    assert(await panel.evaluate(element => element.contains(document.activeElement)));
  }
  await press("Escape");
  await focused(episodes);
  await press("Enter");
  await panel.getByRole("button", { name: "HLS 清单", exact: true }).focus();
  await press("Enter");
  await player.locator(".hg-watch-title").getByText(/HLS 清单/).waitFor();
  await page.waitForFunction(() => document.querySelector(".mode-full video")?.currentTime > 0.2);
  if (await panel.isVisible()) await press("Escape");
  await press("Escape");
  await focused(work);

  const phone = await browser.newPage({ userAgent: androidAgent, viewport: { width: 390, height: 844 } });
  await connectPage(phone);
  await phone.goto(`${ui}tests/plugins.html`);
  const phoneNav = phone.getByRole("navigation", { name: "主导航" });
  await phoneNav.waitFor();
  assert.match(await phoneNav.getAttribute("class"), /hg-tabbar/);
  await Promise.all([page.close(), phone.close()]);
  report.passed.push("Android TV keyboard navigation, focus restoration, MP4 pause and seek, HLS episode selection and Android phone navigation");
}
