const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

module.exports = async function verifyStatusPanel() {
  class Element {
    constructor() { this.children = []; this.dataset = {}; this.textContent = ""; }
    replaceChildren(...items) { this.children = items; }
    append(...items) { this.children.push(...items); }
  }
  const elements = Object.fromEntries(["ai-status", "ai-status-text", "ai-status-badge", "ai-status-meta"].map((id) => [id, new Element()]));
  elements["ai-status"].dataset = {
    summaryUrl: "/api/ai/summary/", labelAi: "AI-genererad", labelAuto: "Automatisk sammanfattning",
    labelLimit: "Gränsvärde", labelNoLimit: "Gränsvärde saknas", labelStale: "Inaktuellt värde",
    labelGenerated: "Skapad", labelAiNote: "Kontrollera värdena", labelError: "Kunde inte hämtas",
  };
  let result = { text: "6 mätpunkter\n\nOhio Street Beach: <script>untrusted</script>\n\nRainbow Beach: OK", source: "ai", model: "local-model", generated_at: new Date().toISOString() };
  let fail = false;
  const requests = [];
  const context = vm.createContext({
    document: { documentElement: { lang: "sv" }, getElementById: (id) => elements[id], createElement: () => new Element() },
    Date, Intl,
    setInterval: (callback, delay) => { assert.equal(delay, 60000); },
    fetch: async (url) => { requests.push(url); return { ok: !fail, status: 503, json: async () => result }; },
  });
  const source = fs.readFileSync(path.join(__dirname, "../static/monitoring/ai_status.js"), "utf8");
  vm.runInContext(source.replace("  refresh();", "  globalThis.runRefresh = refresh; globalThis.initialRefresh = refresh();"), context);
  await context.initialRefresh;
  assert.deepEqual(requests, ["/api/ai/summary/"]);
  assert.equal(elements["ai-status-text"].children.length, 3);
  assert.equal(elements["ai-status-text"].children[1].textContent, "Ohio Street Beach: <script>untrusted</script>");
  assert.equal(elements["ai-status-badge"].textContent, "AI-genererad");
  result = { ...result, text: "Ohio Street Beach: vanlig text", source: "fallback", model: null };
  await context.runRefresh();
  assert.equal(elements["ai-status-text"].children.length, 1);
  assert.equal(elements["ai-status-badge"].textContent, "Automatisk sammanfattning");
  assert.ok(!elements["ai-status-meta"].textContent.includes("local-model"));
  result = {
    ...result,
    text: "1 mätpunkt har ett senaste mätvärde.\n\nOhio Street Beach: tekniskt sensor-id",
    beaches: [{
      name: "Ohio Street Beach",
      readings: [
        { metric: "Temperatur", value: 22.9, unit: "°C", threshold: 25, status: "OK", stale: true, trend: "", quality: "" },
        { metric: "Turbiditet", value: 1, unit: "NTU", threshold: null, status: "OK", stale: false, trend: "Ungefär oförändrat", quality: "" },
      ],
    }],
  };
  await context.runRefresh();
  const [count, grid] = elements["ai-status-text"].children;
  assert.equal(count.textContent, "1 mätpunkt har ett senaste mätvärde.");
  const [title, readings] = grid.children[0].children;
  assert.equal(title.textContent, "Ohio Street Beach");
  assert.deepEqual(readings.children[0].children.map((node) => node.textContent),
    ["Temperatur", "22,9 °C", "OK · Gränsvärde 25,0 °C · Inaktuellt värde"]);
  assert.match(readings.children[1].children[2].textContent, /Gränsvärde saknas · Ungefär oförändrat/);

  fail = true;
  await context.runRefresh();
  assert.equal(elements["ai-status-text"].textContent, "Kunde inte hämtas");
  assert.equal(elements["ai-status-badge"].hidden, true);
  process.stdout.write("Beach summary paragraphs, labels, refresh, failure and safe text rendering: OK\n");
};
