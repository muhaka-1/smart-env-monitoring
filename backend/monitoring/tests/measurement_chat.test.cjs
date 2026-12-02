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

function setup(fetch) {
  const keys = ["badge", "question", "text", "period", "period-line", "information", "sources", "count"];
  const fields = Object.fromEntries(keys.map(key => [key, new Element()]));
  fields.information.selectors.a = { href: infoUrl };
  const result = new Element(Object.fromEntries(keys.map(key => [`[data-result="${key}"]`, fields[key]])));
  result.hidden = true;
  const status = new Element();
  const sources = new Element();
  const button = new Element();
  const question = { value: "  senaste temperaturen  " };
  const form = new Element({ 'button[type="submit"]': button });
  form.action = "http://localhost/api/ai/chat/";
  form.elements = {
    namedItem(name) { return { question, csrfmiddlewaretoken: { value: "test-token" } }[name]; },
  };
  form.querySelectorAll = () => [];
  const panel = new Element({
    form, '[role="status"]': status, ".measurement-chat-result": result, ".measurement-chat-sources": sources,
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
    submit() { return form.handlers.get("submit")({ preventDefault() {} }); },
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
  await chat.submit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://localhost/api/ai/chat/");
  assert.equal(calls[0].request.headers["X-CSRFToken"], "test-token");
  assert.deepEqual(JSON.parse(calls[0].request.body), { question: markup });
  release(answer({
    text: markup, source: "ai", scope: { start: "2026-12-01T05:10:00+00:00", end: time },
    sources: [{ sensor_id: markup, value: 22.7, unit: "°C", timestamp: time }],
  }));
  await first;
  assert.equal(chat.result.hidden, false);
  assert.equal(chat.status.textContent, "complete");
  assert.equal(chat.fields.badge.textContent, "ai");
  assert.equal(chat.fields.question.textContent, markup);
  assert.equal(chat.fields.text.textContent, markup);
  assert.equal(chat.fields.sources.children[0].textContent, `${markup} · 22,7 °C · `);
  assert.equal(chat.fields.sources.children[0].children[0].dateTime, time);
  assert.equal(chat.fields["period-line"].hidden, false);
  assert.match(chat.fields.period.textContent, / – /);
  assert.equal(chat.button.attributes.has("aria-disabled"), false);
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
  response = { status: 403, ok: false };
  await chat.submit();
  assert.equal(chat.status.textContent, "accessError");
  assert.equal(chat.result.hidden, true);
  response = new Error("offline");
  await chat.submit();
  assert.equal(chat.status.textContent, "error");
  response = answer({ status: "clarify_period" });
  await chat.submit();
  assert.equal(chat.status.textContent, "clarify");
  response = answer({ status: "no_data" });
  await chat.submit();
  assert.equal(chat.status.textContent, "unavailable");
  assert.equal(chat.sources.hidden, true);
  response = answer();
  await chat.submit();
  assert.equal(chat.status.textContent, "complete");
  assert.equal(chat.result.hidden, false);
});

test("only shows the fixed official link for bathing information", async () => {
  let response = answer({ status: "bathing_information", information_url: "javascript:alert(1)" });
  const chat = setup(async () => response);
  await chat.submit();
  assert.equal(chat.fields.information.hidden, true);
  response = answer({ status: "bathing_information", information_url: infoUrl });
  await chat.submit();
  assert.equal(chat.fields.information.hidden, false);
  assert.equal(chat.fields.information.selectors.a.href, infoUrl);
});
