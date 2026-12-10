const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");
const stationData = require("../static/monitoring/station-data.js");
const { locations, readingsForLocations, matchingLocations } = stationData;

const now = Date.parse("2026-12-09T12:00:00Z");
const maxAge = 300_000;

function reading(id, metric, value, age = 0, status = "OK") {
  return {
    sensor_id: id + "-" + metric, metric, value, status,
    timestamp: new Date(now - age).toISOString(),
    unit: metric === "temperature" ? "°C" : "NTU",
  };
}

test("groups actual sensor IDs and retains zero readings without inventing missing metrics", () => {
  const [ohio, street63, rainbow] = locations;
  const supplied = reading(ohio.id, "turbidity", 0);
  const actual = readingsForLocations([
    supplied, reading(street63.id, "temperature", 19),
    reading(street63.id, "turbidity", 7), reading("unmapped", "temperature", 23),
  ], now, maxAge);
  assert.equal(actual.length, 3);
  assert.equal(actual[0].measurements[0].state, "missing");
  assert.equal(actual[0].measurements[1].reading, supplied);
  assert.equal(actual[0].state, "missing");
  assert.equal(actual[1].state, "ok");
  assert.equal(actual[2].id, rainbow.id);
  assert.equal(actual[2].state, "missing");
  assert.equal(actual[2].lastReading, -Infinity);
});

test("combines search and status and distinguishes stale anomalies from current ones", () => {
  const [ohio, street63, rainbow] = locations;
  const actual = readingsForLocations([
    reading(ohio.id, "temperature", 23),
    reading(ohio.id, "turbidity", 36, maxAge + 1, "ANOMALY"),
    reading(street63.id, "temperature", 40, 0, "ANOMALY"),
    reading(rainbow.id, "temperature", 19), reading(rainbow.id, "turbidity", 4, maxAge),
  ], now, maxAge);
  assert.deepEqual(actual.map(site => site.state), ["stale", "anomaly", "ok"]);
  assert.deepEqual(matchingLocations(actual, "  BEACH ", "anomaly").map(site => site.id), [street63.id]);
  assert.deepEqual(matchingLocations(actual, "OHIO", "stale").map(site => site.id), [ohio.id]);
  assert.equal(matchingLocations(actual, "OHIO", "ok").length, 0);
});

test("rejects mismatched metrics and non-numeric measurements and retains timestamps for stale data", () => {
  const ohio = locations[0];
  const malformed = { ...reading(ohio.id, "temperature", 22), metric: "turbidity" };
  const invalid = reading(ohio.id, "turbidity", NaN);
  assert.equal(readingsForLocations([malformed, invalid], now, maxAge)[0].state, "missing");
  const old = reading(ohio.id, "temperature", 20, maxAge + 5);
  assert.equal(readingsForLocations([old], now, maxAge)[0].lastReading, Date.parse(old.timestamp));
});

function mountStationSearch() {
  const document = { activeElement: null };
  class Element extends EventTarget {
    dataset = {};
    children = [];

    constructor(tag) { super(); this.tag = tag; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    contains(node) { return this === node || this.children.some(child => child instanceof Element && child.contains(node)); }
    querySelectorAll(tag) {
      return this.children.filter(child => child instanceof Element).flatMap(child =>
        child.tag === tag ? [child] : child.querySelectorAll(tag)
      );
    }
    querySelector(tag) { return this.querySelectorAll(tag)[0]; }
    setAttribute() {}
    focus() { document.activeElement = this; }
  }

  const ids = ["query", "status", "suggestions", "results", "result-count", "tile-status", "map", "zoom-in", "zoom-out", "map-reset"];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()]));
  const { query, status: filter, suggestions } = nodes;
  query.parentElement = new Element();
  query.parentElement.append(query, suggestions);
  query.value = "";
  filter.value = "ok";
  suggestions.hidden = true;
  document.querySelector = () => ({ dataset: { empty: "No matching sites" } });
  document.getElementById = id => nodes[id.slice("station-".length)];
  document.createElement = tag => new Element(tag);
  const source = readFileSync(path.join(__dirname, "../static/monitoring/station-map.js"), "utf8");
  const window = {};
  vm.runInNewContext(source, { document, stationData, window, Date: { now: () => now, parse: Date.parse } });
  return {
    document, query, suggestions, results: nodes.results, count: nodes["result-count"],
    refresh(readings) { window.updateStationMap(readings, maxAge); },
    search(value) {
      query.focus();
      query.value = value;
      query.dispatchEvent(new Event("input"));
    },
  };
}

test("keeps open search suggestions and filtered results in sync as station status changes", () => {
  const [ohio] = locations;
  const { document, query, suggestions, results, count, refresh, search } = mountStationSearch();
  const updateOhio = (value, status = "OK") => refresh([
    reading(ohio.id, "temperature", 20), reading(ohio.id, "turbidity", value, 0, status),
  ]);

  updateOhio(10);
  search("Ohio");
  const option = suggestions.querySelector("button");
  assert.equal(option.textContent, ohio.name);
  option.focus();
  updateOhio(11);
  assert.equal(suggestions.querySelector("button"), option);
  assert.equal(document.activeElement, option);

  updateOhio(31, "ANOMALY");
  assert.equal(count.textContent, "0 / 3");
  assert.equal(results.querySelectorAll("button").length, 0);
  assert.equal(suggestions.hidden, true);
  assert.equal(suggestions.querySelectorAll("button").length, 0);
  assert.equal(document.activeElement, query);

  updateOhio(9);
  assert.equal(count.textContent, "1 / 3");
  assert.equal(suggestions.hidden, false);
  assert.equal(suggestions.querySelector("button").textContent, ohio.name);

  query.dispatchEvent(Object.assign(new Event("keydown"), { key: "Escape" }));
  updateOhio(8);
  assert.equal(suggestions.hidden, true);
});
