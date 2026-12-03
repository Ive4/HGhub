export function mountRemote(root, app) {
  const byId = id => root.querySelector("#" + id);
  const controls = byId("controls");
  const connect = byId("connect");
  const disconnect = byId("disconnect");
  const status = byId("status");
  const feedback = byId("feedback");
  const text = byId("text");
  const publicAddress = byId("public");
  const bind = byId("bind");
  const sendText = byId("send-text");
  const voiceButton = byId("voice");
  const code = app ? "" : location.hash.slice(1).split(".", 1)[0];
  if (!app && location.hash) history.replaceState(null, "", location.pathname);
  const lifetime = new AbortController();
  const listen = (element, event, handler) => element.addEventListener(event, handler, { signal: lifetime.signal });
  let token;
  let connected = !!app;
  let field;
  let boundField;
  let privateDraft = false;
  let actionId = 0;
  let busy = false;
  let speechAvailable = false;
  let timer;
  try {
    text.value = app ? app.readDraft() : sessionStorage.getItem("hghub-remote-draft") || "";
  } catch {
    // Private browser contexts may disable session storage.
  }

  async function request(path, body) {
    if (app) return app.request(path, body);
    const headers = { Accept: "application/json" };
    if (token) headers.Authorization = "Bearer " + token;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch("/v1/" + path, {
      method: body === undefined ? "GET" : "POST",
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      signal: lifetime.signal,
    });
    if (response.status === 204) return null;
    const data = await response.json();
    if (!response.ok) throw data;
    return data;
  }

  function fieldState() {
    const stale = !!field && text.value !== "" && field.id !== boundField;
    const appOnly = !app && field?.appOnly;
    byId("target").textContent = appOnly ? "「" + field.label + "」请使用已配对的手机 App 填写。" : field
      ? (stale ? "目标已变化，当前选中「" : "电视正在等待输入「") + field.label + "」。"
      : "请先在电视上选中要填写的输入框。";
    text.disabled = !!appOnly;
    text.classList.toggle("masked-draft", privateDraft || !!(app && field?.appOnly));
    bind.hidden = !stale || !!appOnly;
    sendText.disabled = busy || !field || stale || !!appOnly || !text.value.trim() || (!app && !publicAddress.checked);
  }

  function end(message) {
    token = undefined;
    connected = false;
    field = undefined;
    clearTimeout(timer);
    if (privateDraft) text.value = "";
    controls.hidden = true;
    disconnect.hidden = true;
    status.textContent = message;
    if (!app && text.value) {
      byId("retained-text").value = text.value;
      byId("retained-draft").hidden = false;
    }
    app?.onClose(message);
  }

  function disconnected(error) {
    if (app && error?.code === "offline") {
      end((busy ? "连接中断，电视未确认操作结果。" : "与电视的连接已中断。") + (privateDraft ? "请重新连接。" : "草稿已保留，请重新连接。"));
      return true;
    }
    if (error?.code !== "disconnected") return false;
    end(app ? (privateDraft ? "电视已断开，请返回设备列表重新连接。" : "电视已断开，草稿已保留。请返回设备列表重新连接。") : "电视已断开，草稿已保留，请重新扫码。");
    return true;
  }

  async function refresh() {
    if (!connected || lifetime.signal.aborted) return;
    try {
      const snapshot = await request("state");
      if (!connected || lifetime.signal.aborted) return;
      field = snapshot.field;
      if (!text.value) boundField = field?.id;
      fieldState();
      status.textContent = app ? "已连接" : "已连接电视";
    } catch (error) {
      if (connected && !lifetime.signal.aborted && !disconnected(error)) {
        status.textContent = "暂时无法联系电视，正在检查连接…";
      }
    }
    if (connected && !lifetime.signal.aborted) timer = setTimeout(refresh, 900);
  }

  async function join(takeover) {
    const prompt = byId("takeover");
    connect.hidden = true;
    prompt.hidden = true;
    try {
      const session = await request("redeem", { code, takeover });
      token = session.token;
      connected = true;
      controls.hidden = false;
      disconnect.hidden = false;
      await refresh();
    } catch (error) {
      if (error?.code === "occupied" && error.takeover) {
        prompt.dataset.takeover = error.takeover;
        prompt.hidden = false;
        byId("cancel-takeover").focus();
      } else {
        end(error?.message || "连接失败，请重新扫码。");
      }
    }
  }

  if (!app) {
    const prompt = byId("takeover");
    listen(connect, "submit", event => { event.preventDefault(); void join(); });
    listen(prompt, "submit", event => { event.preventDefault(); void join(prompt.dataset.takeover); });
    listen(byId("cancel-takeover"), "click", () => {
      prompt.hidden = true;
      delete prompt.dataset.takeover;
      connect.hidden = false;
      connect.querySelector("button").focus();
    });
  }

  listen(disconnect, "click", async () => {
    try {
      await request("disconnect", {});
      end(app ? (privateDraft ? "已断开。" : "已断开，草稿已保留。") : "已断开，草稿已保留。重新扫码可继续。");
    } catch (error) {
      if (connected && !disconnected(error)) status.textContent = error?.message || "未确认电视是否已断开。";
    }
  });

  async function send(action) {
    if (!connected || busy) return;
    busy = true;
    fieldState();
    feedback.textContent = "正在发送…";
    try {
      const result = await request("action", { id: ++actionId, action });
      feedback.textContent = result.message;
    } catch (error) {
      if (!disconnected(error)) feedback.textContent = error?.message || "电视未确认操作结果。";
    } finally {
      busy = false;
      fieldState();
    }
  }

  const search = byId("search");
  const queryInput = byId("query");
  const searchToggle = byId("search-toggle");
  if (searchToggle) {
    search.hidden = true;
    searchToggle.hidden = false;
    listen(searchToggle, "click", () => {
      search.hidden = !search.hidden;
      searchToggle.setAttribute("aria-expanded", String(!search.hidden));
      if (!search.hidden) queryInput.focus();
    });
  }
  listen(search, "submit", event => {
    event.preventDefault();
    const query = queryInput.value.trim();
    if (query) void send({ kind: "search", query });
  });

  listen(text, "input", () => {
    if (app) {
      privateDraft = text.value !== "" && (privateDraft || !!field?.appOnly);
      app.writeDraft(privateDraft ? "" : text.value);
    } else {
      publicAddress.checked = false;
      try { sessionStorage.setItem("hghub-remote-draft", text.value); } catch { /* keep the in-page draft */ }
    }
    if (boundField === undefined) boundField = field?.id;
    fieldState();
  });
  listen(publicAddress, "change", fieldState);
  listen(bind, "click", () => {
    boundField = field?.id;
    if (app && field?.appOnly) {
      privateDraft = true;
      app.writeDraft("");
    }
    fieldState();
  });
  listen(byId("fill"), "submit", event => {
    event.preventDefault();
    if (!sendText.disabled && field) {
      void send({ kind: "fill", field: field.id, value: text.value, public: publicAddress.checked });
    }
  });
  for (const button of root.querySelectorAll("[data-move], [data-action]")) {
    listen(button, "click", () => {
      const { move, action } = button.dataset;
      void send(move ? { kind: "move", direction: move } : { kind: action });
    });
  }

  if (app) {
    controls.hidden = false;
    disconnect.hidden = false;
    byId("public-note").hidden = true;
    publicAddress.closest("label").hidden = true;
    listen(voiceButton, "click", async () => {
      if (!speechAvailable) {
        app.openVoiceSettings();
        return;
      }
      voiceButton.disabled = true;
      try {
        const transcript = await app.voice();
        if (!transcript?.trim() || !connected || lifetime.signal.aborted) return;
        let action = app.parseIntent(transcript);
        if (!action) {
          const { field: target } = await request("state");
          if (!connected || lifetime.signal.aborted) return;
          if (target) action = { kind: "fill", field: target.id, value: transcript, public: false };
        }
        if (action) await send(action);
        else feedback.textContent = "没有匹配到指令。选中电视上的输入框后，可以用语音填字。";
      } catch (error) {
        if (!connected || lifetime.signal.aborted || disconnected(error)) return;
        feedback.textContent = error?.message || "语音暂不可用，请重试。";
      } finally {
        voiceButton.disabled = false;
      }
    });
    setCapabilities(app.smartCommands, app.speechEnabled);
    void refresh();
  } else {
    status.textContent = code ? "" : "请扫描电视上的二维码。";
    connect.hidden = !code;
  }

  function setCapabilities(smartCommands, speechEnabled) {
    speechAvailable = !!app && smartCommands && speechEnabled;
    voiceButton.hidden = !app;
    voiceButton.setAttribute("aria-label", speechAvailable ? "语音" : "语音设置");
  }

  return {
    dispose() { lifetime.abort(); clearTimeout(timer); },
    setCapabilities,
  };
}

const browser = document.querySelector("[data-remote-surface]");
if (browser) mountRemote(browser);
