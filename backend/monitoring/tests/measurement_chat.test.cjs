const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const script = readFileSync(path.join(__dirname, "../static/monitoring/measurement_chat.js"), "utf8");
const infoUrl = "https://www.chicagoparkdistrict.com/beach-faqs";

class Element {
  constructor(selectors = {}) {
    this.selectors = selectors;
    this.textContent = "";
    this.children = [];
    this.attributes = new Map();
    this.handlers = new Map();
    this.classList = { toggle: () => {} };
  }
  querySelector(selector) { return this.selectors[selector]; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(event, handler) { this.handlers.set(event, handler); }
  replaceChildren(...children) { this.children = children; }
  append(child) { this.children.push(child); }
  set innerHTML(_) { throw Error("Chat content must be rendered as text"); }
  set outerHTML(_) { throw Error("Chat content must be rendered as text"); }
  insertAdjacentHTML() { throw Error("Chat content must be rendered as text"); }
}

function setup(fetch, resumed) {
  const keys = ["badge", "question", "text", "period", "period-line", "information", "sources", "count", "history-link", "download-link", "login"];
  const fields = Object.fromEntries(keys.map(key => [key, new Element()]));
  fields.information.selectors.a = { href: infoUrl };
  const result = new Element(Object.fromEntries(keys.map(key => [`[data-result="${key}"]`, fields[key]])));
  result.hidden = true;
  const status = new Element();
  const sources = new Element();
  const button = new Element();
  const question = {
    value: "  senaste temperaturen  ",
    focused: false,
    focus() { this.focused = true; },
  };
  const form = new Element({ 'button[type="submit"]': button });
  form.action = "http://localhost/api/ai/chat/";
  form.elements = {
    namedItem(name) { return { question, csrfmiddlewaretoken: { value: "test-token" } }[name]; },
  };
  form.querySelectorAll = () => [];
  const panel = new Element({
    form, '[role="status"]': status, ".measurement-chat-result": result, ".measurement-chat-sources": sources,
    "#resumed-chat-answer": resumed ? { textContent: JSON.stringify(resumed) } : undefined,
  });
  panel.dataset = Object.fromEntries(
    ["loading", "complete", "clarify", "unavailable", "stale", "error", "accessError", "empty", "ai", "automatic", "until"]
      .map(key => [key, key]),
  );
  const document = {
    documentElement: { lang: "sv" },
    getElementById: () => panel,
    createElement: () => new Element(),
  };
  vm.runInNewContext(script, { document, fetch, Intl });
  return {
    question, button, status, result, fields, sources,
    submit(value) {
      if (value !== undefined) question.value = value;
      return form.handlers.get("submit")({ preventDefault() {} });
    },
  };
}

function answer(data = {}) {
  return { ok: true, json: async () => ({ status: "ok", text: "Fakta", source: "fallback",
    sources: [], scope: null, ...data }) };
}

test("sends one CSRF-protected question and renders untrusted content as text", async () => {
  const markup = "<script>throw new Error('must stay text')</script>";
  const time = "2026-12-02T05:10:00+00:00";
  let release;
  const calls = [];
  const pending = new Promise(resolve => { release = resolve; });
  const chat = setup((url, request) => {
    calls.push({ url, request });
    return pending;
  });
  chat.question.value = markup;
  const first = chat.submit();
  assert.equal(chat.status.textContent, "loading");
  assert.equal(chat.button.attributes.get("aria-disabled"), "true");
  assert.equal(chat.question.value, "");
  assert.equal(chat.question.focused, true);
  await chat.submit("Nästa fråga");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://localhost/api/ai/chat/");
  assert.equal(calls[0].request.headers["X-CSRFToken"], "test-token");
  assert.deepEqual(JSON.parse(calls[0].request.body), { question: markup });
  release(answer({
    text: markup, source: "ai", scope: { start: "2026-12-01T05:10:00+00:00", end: time },
    sources: [{ sensor_id: markup, value: 22.7, unit: "°C", timestamp: time }],
    history_url: "/chat/history/#svar-4",
    download_url: "/chat/history/4/answer.txt",
  }));
  await first;
  assert.equal(chat.result.hidden, false);
  assert.equal(chat.status.textContent, "complete");
  assert.equal(chat.fields.badge.textContent, "ai");
  assert.equal(chat.fields.question.textContent, markup);
  assert.equal(chat.question.value, "Nästa fråga");
  assert.equal(chat.fields.text.textContent, markup);
  assert.equal(chat.fields.sources.children[0].textContent, `${markup} · 22,7 °C · `);
  assert.equal(chat.fields.sources.children[0].children[0].dateTime, time);
  assert.equal(chat.fields["period-line"].hidden, false);
  assert.equal(chat.fields["history-link"].href, "/chat/history/#svar-4");
  assert.equal(chat.fields["download-link"].href, "/chat/history/4/answer.txt");
  assert.match(chat.fields.period.textContent, / – /);
  assert.equal(chat.button.attributes.has("aria-disabled"), false);
});

test("guest answer shows its own login link and a resumed answer displays without fetch", async () => {
  const url = "/chat/login/5971de0a-1cf3-48bd-adef-11783bf35917/";
  const guest = setup(async () => answer({ login_url: url }));
  await guest.submit();
  assert.equal(guest.fields.login.hidden, false);
  assert.equal(guest.fields.login.href, url);

  const restored = setup(() => { throw Error("A resumed answer must not send a new question"); }, {
    question: "Testfråga", text: "Samma svar", sources: [], status: "ok", source: "fallback",
    history_url: "/chat/history/#svar-4", download_url: "/chat/history/4/answer.txt",
  });
  assert.equal(restored.result.hidden, false);
  assert.equal(restored.fields.question.textContent, "Testfråga");
  assert.equal(restored.fields.text.textContent, "Samma svar");
  assert.equal(restored.fields.login.hidden, true);
});

test("shows usable states and recovers after access and network failures", async () => {
  let response = answer({ stale: true });
  const chat = setup(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  await chat.submit();
  assert.equal(chat.fields.badge.textContent, "automatic");
  assert.equal(chat.status.textContent, "stale");
  assert.equal(chat.question.value, "");
  response = { status: 403, ok: false };
  const draft = "  senaste temperaturen  ";
  await chat.submit(draft);
  assert.equal(chat.status.textContent, "accessError");
  assert.equal(chat.result.hidden, true);
  assert.equal(chat.question.value, draft);
  response = new Error("offline");
  await chat.submit();
  assert.equal(chat.status.textContent, "error");
  assert.equal(chat.question.value, draft);
  response = answer({ status: "clarify_period" });
  await chat.submit();
  assert.equal(chat.status.textContent, "clarify");
  response = answer({ status: "no_data" });
  await chat.submit(draft);
  assert.equal(chat.status.textContent, "unavailable");
  assert.equal(chat.sources.hidden, true);
  response = answer();
  await chat.submit(draft);
  assert.equal(chat.status.textContent, "complete");
  assert.equal(chat.result.hidden, false);
});

test("keeps a new draft when the previous request fails", async () => {
  let rejectRequest;
  const pending = new Promise((_, reject) => { rejectRequest = reject; });
  const chat = setup(() => pending);
  const request = chat.submit();
  chat.question.value = "Nästa fråga";
  rejectRequest(new Error("offline"));
  await request;
  assert.equal(chat.status.textContent, "error");
  assert.equal(chat.question.value, "Nästa fråga");
});

test("only shows the fixed official link for bathing information", async () => {
  let response = answer({ status: "bathing_information", information_url: "javascript:alert(1)" });
  const chat = setup(async () => response);
  await chat.submit();
  assert.equal(chat.fields.information.hidden, true);
  response = answer({ status: "bathing_information", information_url: infoUrl });
  await chat.submit("Är det säkert att bada?");
  assert.equal(chat.fields.information.hidden, false);
  assert.equal(chat.fields.information.selectors.a.href, infoUrl);
});
