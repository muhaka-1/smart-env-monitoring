// "Läget just nu": hämtar sammanfattning och datakvalitet. Texten sätts med textContent (aldrig HTML).
(() => {
  const panel = document.getElementById("ai-status");
  if (!panel) return;
  const label = (name) => panel.dataset[name] || "";
  const $ = (id) => document.getElementById(id);
  const REFRESH_MS = 60000;
  const locale = document.documentElement.lang || "sv";
  const number = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  async function getJSON(url) {
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(String(response.status));
    return response.json();
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderBeaches(beaches) {
    const grid = element("div", "situation-beaches");
    for (const beach of beaches) {
      const card = element("section", "situation-beach");
      const readings = element("dl");
      card.append(element("h3", "h6", beach.name), readings);
      for (const reading of beach.readings) {
        const row = element("div", "situation-reading");
        const value = [number.format(reading.value), reading.unit].filter(Boolean).join(" ");
        const limit = reading.threshold === null
          ? label("labelNoLimit")
          : [label("labelLimit"), number.format(reading.threshold), reading.unit].filter(Boolean).join(" ");
        const details = [reading.status, limit, reading.stale ? label("labelStale") : reading.trend, reading.quality];
        row.append(
          element("dt", "", reading.metric),
          element("dd", "situation-reading-value", value),
          element("dd", "situation-reading-details", details.filter(Boolean).join(" · ")),
        );
        readings.append(row);
      }
      grid.append(card);
    }
    return grid;
  }

  function renderSummary(data) {
    const isAi = data.source === "ai";
    const paragraphs = data.text.split(/\n\n+/).filter(Boolean);
    const content = $("ai-status-text");
    if (!isAi && data.beaches?.length) {
      const grid = renderBeaches(data.beaches);
      if (panel.dataset.assessmentsUrl) content.replaceChildren(grid);
      else content.replaceChildren(element("p", "", paragraphs[0]), grid);
    } else {
      content.replaceChildren(...paragraphs.map((text) => element("p", "", text)));
    }
    const badge = $("ai-status-badge");
    badge.hidden = false;
    badge.textContent = isAi ? label("labelAi") : label("labelAuto");
    badge.className = "badge " + (isAi ? "bg-info text-dark" : "bg-secondary");
    const time = new Date(data.generated_at);
    const parts = [];
    if (!Number.isNaN(time.getTime())) {
      parts.push(`${label("labelGenerated")} ${time.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`);
    }
    if (isAi && data.model) parts.push(data.model);
    if (isAi) parts.push(label("labelAiNote"));
    $("ai-status-meta").textContent = parts.join(" · ");
  }

  function renderQuality(data) {
    const list = $("ai-quality-list");
    list.replaceChildren();
    const items = data.results || [];
    if (!items.length) {
      const li = document.createElement("li");
      li.textContent = label("labelNoFlags");
      list.append(li);
      return;
    }
    for (const item of items.slice(0, 5)) {
      const li = document.createElement("li");
      const when = new Date(item.timestamp).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
      li.textContent = `${item.sensor_id} · ${item.metric_label} ${item.value} ${item.unit} · ${item.kind_label}: ${item.reason_label} (${when})`;
      list.append(li);
    }
  }

  async function refresh() {
    try {
      renderSummary(await getJSON(panel.dataset.summaryUrl));
    } catch (error) {
      $("ai-status-text").textContent = label("labelError");
      $("ai-status-badge").hidden = true;
      $("ai-status-meta").textContent = "";
    }
    if (!panel.dataset.assessmentsUrl) return;
    try {
      renderQuality(await getJSON(panel.dataset.assessmentsUrl + "?limit=5"));
      $("ai-quality").hidden = false;
    } catch (error) {
      $("ai-quality").hidden = true;
    }
  }

  refresh();
  setInterval(refresh, REFRESH_MS);
})();
