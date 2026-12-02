import { openPluginCenter } from "./frontend-navigation.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";

export async function testPluginSync({ page, dispatch, root, report }) {
  let body;
  let revision = 0;
  const file = "/dav/hghub-plugin-config.json";
  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== "Basic ZGF2OmZpeHR1cmU=") {
      response.writeHead(401).end();
      return;
    }
    if (request.method === "PROPFIND" && request.url === "/dav/" && request.headers.depth === "0") {
      response.writeHead(207).end('<D:multistatus xmlns:D="DAV:"/>');
      return;
    }
    if (request.url !== file) {
      response.writeHead(404).end();
      return;
    }
    const etag = `"${revision}"`;
    if (request.method === "GET") {
      if (body === undefined) response.writeHead(404).end();
      else response.writeHead(200, { "Content-Type": "application/json", ETag: etag }).end(body);
    } else if (request.method === "PUT") {
      const accepted = body === undefined ? request.headers["if-none-match"] === "*" : request.headers["if-match"] === etag;
      if (!accepted) {
        response.writeHead(412).end();
        return;
      }
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      body = Buffer.concat(chunks).toString();
      revision++;
      response.writeHead(201).end();
    } else {
      response.writeHead(405).end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));

  try {
    const id = "fixture.sync-ui";
    const code = (await readFile(join(root, "src-tauri/crates/hpp/tests/fixtures/synthetic.js"), "utf8"))
      .replace("fixture.source", id).replace("虚构影视源", "同步测试源");
    assert.equal((await dispatch({ action: "import", params: { code } })).ok, true);
    await page.reload();
    await openPluginCenter(page);
    const toggle = page.getByRole("switch", { name: "启用 同步测试源", exact: true });
    await toggle.waitFor();
    await page.getByRole("button", { name: "WebDAV 同步", exact: true }).click();
    const panel = page.getByRole("region", { name: "WebDAV 同步" });
    assert.equal(await panel.getByRole("radio", { name: "合并", exact: true }).isChecked(), true);
    assert.equal(await panel.getByLabel("WebDAV 地址").isVisible(), true);
    assert.equal(await panel.getByLabel("WebDAV 地址").inputValue(), "https://dav.jianguoyun.com/dav/HGhub/");
    assert.equal(await panel.getByLabel("坚果云账号邮箱").isVisible(), true);
    assert.equal(await panel.getByLabel("坚果云第三方应用密码").isVisible(), true);
    const directory = `http://127.0.0.1:${server.address().port}/dav/`;
    await panel.getByLabel("WebDAV 地址").fill(directory);
    await panel.getByLabel("WebDAV 账号").fill("dav");
    await panel.getByLabel("WebDAV 密码").fill("wrong");
    await panel.getByRole("button", { name: "测试连接" }).click();
    await panel.getByRole("alert").waitFor();
    assert.equal(await panel.getByRole("button", { name: "上传本机配置" }).isEnabled(), false);
    await panel.getByLabel("WebDAV 密码").fill("fixture");
    await panel.getByRole("button", { name: "测试连接" }).click();
    await panel.getByText("连接成功", { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("hpp.webdav.connection"))), { url: directory, username: "dav" });

    const upload = panel.getByRole("button", { name: "上传本机配置" });
    const confirm = panel.getByRole("button", { name: "确认上传" });
    const cancel = panel.getByRole("button", { name: "取消" });
    await upload.click();
    await panel.getByText("已上传本机插件配置", { exact: true }).waitFor();
    assert.equal(JSON.parse(body).plugins[id].enabled, true);

    const remote = JSON.parse(body);
    const groupKey = "f".repeat(64);
    const subscription = "https://test.example/source/list.json";
    remote.plugins["fixture.missing"] = { enabled: true, settings: {} };
    remote.groups[groupKey] = false;
    remote.order.push("fixture.missing");
    remote.subscriptions.push({ location: subscription, kind: "kazumi" });
    body = JSON.stringify(remote);
    revision++;

    await upload.click();
    await panel.getByRole("heading", { name: "合并到远端" }).waitFor();
    await confirm.waitFor();
    await cancel.click();
    assert.equal(revision, 2);
    await upload.click();
    await panel.getByText("保留 1 个远端独有插件组", { exact: true }).waitFor();
    await confirm.click();
    await panel.getByText("已上传本机插件配置", { exact: true }).waitFor();
    assert.equal(revision, 3);
    assert.equal(JSON.parse(body).groups[groupKey], false);
    assert.ok(JSON.parse(body).plugins["fixture.missing"]);

    await toggle.click();
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="启用 同步测试源"]')?.getAttribute("aria-checked") === "false");
    const pull = panel.getByRole("button", { name: "拉取配置并预览" });
    await pull.click();
    await panel.getByText("启用插件 · 同步测试源", { exact: true }).waitFor();
    await panel.getByText("本机未安装的插件 · fixture.missing", { exact: true }).waitFor();
    await panel.getByText(`新增订阅 · ${subscription}`, { exact: true }).waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "false");
    await cancel.click();
    assert.equal((await dispatch({ action: "updates.state", params: {} })).value.subscriptions.length, 0);
    const preferences = await page.evaluate(() => JSON.parse(localStorage.getItem("hpp.preferences")));
    await pull.click();
    await panel.getByRole("button", { name: "应用到本机" }).click();
    await panel.getByText("已应用远端插件配置", { exact: true }).waitFor();
    await page.waitForFunction(() => document.querySelector('[role="switch"][aria-label="启用 同步测试源"]')?.getAttribute("aria-checked") === "true");
    const list = await dispatch({ action: "list", params: {} });
    assert.deepEqual(list.value.map(plugin => plugin.meta.id), [id]);
    assert.equal((await dispatch({ action: "updates.state", params: {} })).value.subscriptions[0].location, subscription);
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("hpp.preferences"))), preferences);

    const withoutSubscription = JSON.parse(body);
    withoutSubscription.subscriptions = [];
    body = JSON.stringify(withoutSubscription);
    revision++;
    await pull.click();
    await panel.getByText("没有可应用的变更。", { exact: true }).waitFor();
    assert.equal(await panel.getByRole("button", { name: "应用到本机" }).isEnabled(), false);
    await panel.getByRole("radio", { name: "覆盖", exact: true }).check();
    await panel.getByRole("heading", { name: "应用前预览" }).waitFor({ state: "hidden" });
    await pull.click();
    await panel.getByText(`移除订阅 · ${subscription}`, { exact: true }).waitFor();
    assert.equal((await dispatch({ action: "updates.state", params: {} })).value.subscriptions.length, 1);
    await panel.getByRole("button", { name: "应用到本机" }).click();
    await panel.getByText("已应用远端插件配置", { exact: true }).waitFor();
    assert.equal((await dispatch({ action: "updates.state", params: {} })).value.subscriptions.length, 0);

    await upload.click();
    await panel.getByRole("heading", { name: "覆盖远端配置" }).waitFor();
    await confirm.click();
    await panel.getByText("已上传本机插件配置", { exact: true }).waitFor();
    assert.deepEqual(Object.keys(JSON.parse(body).plugins), [id]);
    assert.deepEqual(JSON.parse(body).groups, {});
    const openSync = page.getByRole("button", { name: "WebDAV 同步", exact: true });
    await openSync.click();
    await panel.waitFor({ state: "hidden" });
    await openSync.click();
    assert.equal(await panel.getByLabel("WebDAV 地址").inputValue(), directory);
    assert.equal(await panel.getByLabel("WebDAV 账号").inputValue(), "dav");
    report.passed.push("WebDAV UI defaults to merge, keeps remote-only groups, previews local changes and missing plugins, and supports confirmed overwrite in both directions");
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}
