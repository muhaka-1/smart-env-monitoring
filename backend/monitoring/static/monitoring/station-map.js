(() => {
  const section = document.querySelector(".station-map-layout");
  if (!section) return;

  const labels = section.dataset;
  const numberFormat = new Intl.NumberFormat(labels.locale, { maximumFractionDigits: 2 });
  const dateFormat = new Intl.DateTimeFormat(labels.locale, { dateStyle: "medium", timeStyle: "short" });
  const query = document.getElementById("station-query");
  const filter = document.getElementById("station-status");
  const suggestions = document.getElementById("station-suggestions");
  const results = document.getElementById("station-results");
  const count = document.getElementById("station-result-count");
  const tileStatus = document.getElementById("station-tile-status");
  const mapFrame = document.getElementById("station-map");
  const zoomIn = document.getElementById("station-zoom-in");
  const zoomOut = document.getElementById("station-zoom-out");
  const reset = document.getElementById("station-map-reset");
  const markers = new Map();
  const markerSymbols = { ok: "✓", anomaly: "!", stale: "◷", missing: "–" };
  let stations = [];
  let selection = stationData.locations[0].id;
  let previousState = "";
  let searchSuggestionsOpen = false;

  function element(tag, className, value) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (value !== undefined) node.textContent = value;
    return node;
  }

  const map = window.L && L.map(mapFrame, {
    zoomControl: false, scrollWheelZoom: false, minZoom: 9, maxZoom: 19, zoomSnap: 0.5
  });
  const bounds = map && L.latLngBounds(stationData.locations.map(location => location.position));
  let overview = true;
  if (map) {
    map.attributionControl.setPrefix(false);
    const tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19,
      referrerPolicy: "strict-origin-when-cross-origin",
    });
    tiles.on("tileerror", () => { tileStatus.hidden = false; });
    tiles.on("load", () => { tileStatus.hidden = !mapFrame.querySelector(".leaflet-tile:not(.leaflet-tile-loaded)"); });
    tiles.addTo(map);
    const fitOverview = () => map.fitBounds(bounds, { padding: [32, 32], animate: false });
    zoomIn.addEventListener("click", () => { overview = false; map.zoomIn(); });
    zoomOut.addEventListener("click", () => { overview = false; map.zoomOut(); });
    reset.addEventListener("click", () => {
      overview = true;
      map.closePopup();
      fitOverview();
    });
    map.on("dragstart", () => { overview = false; });
    map.on("resize", () => { if (overview) fitOverview(); });
    map.on("zoomend", () => {
      zoomIn.disabled = map.getZoom() >= map.getMaxZoom();
      zoomOut.disabled = map.getZoom() <= map.getMinZoom();
    });
    reset.click();
  } else {
    tileStatus.hidden = false;
    zoomIn.disabled = zoomOut.disabled = reset.disabled = true;
  }

  function match() {
    return stationData.matchingLocations(stations, query.value, filter.value);
  }

  function stationMetrics(station) {
    const items = element("span", "station-card-metrics");
    for (const { metric, state, reading } of station.measurements) {
      const item = element("span", "station-metric");
      item.dataset.state = state;
      const value = element("strong", "", reading ? numberFormat.format(reading.value) : "—");
      if (reading) value.append(" ", element("small", "", reading.unit));
      item.append(element("span", "", labels[metric]), value);
      if (state === "stale" || state === "missing") item.append(element("span", "station-metric-status", labels[state]));
      items.append(item);
    }
    return items;
  }

  function readingTime(station) {
    const timestamp = Number.isFinite(station.lastReading) ? dateFormat.format(station.lastReading) : "—";
    return element("span", "station-card-time", labels.time + ": " + timestamp);
  }

  function stationPopup(station) {
    const popup = element("div", "station-popup");
    popup.append(element("strong", "", station.name), stationMetrics(station),
      element("div", "", labels[station.state]), readingTime(station));
    return popup;
  }

  function select(station, focusList = false, focusMap = false) {
    selection = station.id;
    for (const card of results.querySelectorAll("button")) {
      card.setAttribute("aria-pressed", String(card.dataset.stationId === selection));
      if (focusList && card.dataset.stationId === selection) card.focus();
    }
    for (const [id, marker] of markers) marker.getElement()?.setAttribute("aria-pressed", String(id === selection));
    if (map && focusMap) {
      overview = false;
      map.setView(station.position, Math.max(map.getZoom(), 14), { animate: false });
      markers.get(station.id)?.openPopup();
    }
  }

  function renderMarkers(matches) {
    for (const [id, marker] of markers) {
      if (!matches.some(station => station.id === id)) {
        marker.remove();
        markers.delete(id);
      }
    }
    for (const station of matches) {
      let marker = markers.get(station.id);
      if (!marker) {
        marker = L.marker(station.position, {
          icon: L.divIcon({ className: "station-marker", iconSize: [30, 30], iconAnchor: [15, 15] }),
        }).addTo(map).bindPopup(stationPopup(station));
        marker.on("click", () => {
          const selected = stations.find(item => item.id === station.id);
          select(selected);
        });
        marker.getElement().addEventListener("keydown", event => {
          if (event.key !== " ") return;
          event.preventDefault();
          marker.getElement().click();
        });
        markers.set(station.id, marker);
      } else {
        marker.setPopupContent(stationPopup(station));
      }
      const node = marker.getElement();
      node.dataset.state = station.state;
      node.textContent = markerSymbols[station.state];
      node.setAttribute("aria-label", station.name + " · " + labels[station.state]);
      node.setAttribute("aria-pressed", String(station.id === selection));
    }
  }

  function renderList(matches = match()) {
    const activeElement = document.activeElement;
    const focused = results.contains(activeElement) ? activeElement.dataset.stationId : undefined;
    const total = matches.length + " / " + stations.length;
    if (count.textContent !== total) count.textContent = total;
    const cards = matches.map(station => {
      const card = element("button", "station-card");
      card.type = "button";
      card.dataset.stationId = station.id;
      card.setAttribute("aria-pressed", String(station.id === selection));
      const name = element("span", "station-card-name");
      const dot = element("span", "station-dot");
      dot.dataset.state = station.state;
      name.append(dot, station.name);
      const status = element("span", "station-card-status", labels[station.state]);
      status.dataset.state = station.state;
      card.append(name, stationMetrics(station), status, readingTime(station));
      card.addEventListener("click", () => select(station, false, true));
      return card;
    });
    results.replaceChildren(...(cards.length ? cards : [element("p", "", labels.empty)]));
    if (focused && results.contains(document.activeElement) === false) {
      const focusedCard = cards.find(card => card.dataset.stationId === focused);
      focusedCard?.focus({ preventScroll: true });
    }
    if (map) renderMarkers(matches);
  }

  function closeSuggestions() {
    searchSuggestionsOpen = false;
    suggestions.hidden = true;
  }

  function renderSuggestions(matches) {
    const currentButtons = Array.from(suggestions.querySelectorAll("button"));
    if (currentButtons.length === matches.length &&
        currentButtons.every((button, index) => button.dataset.stationId === matches[index].id)) {
      suggestions.hidden = !matches.length;
      return;
    }
    const activeElement = document.activeElement;
    const focusedId = suggestions.contains(activeElement) ? activeElement.dataset.stationId : undefined;
    if (focusedId) query.focus({ preventScroll: true });
    const options = matches.map(station => {
      const option = element("li");
      const button = element("button", "", station.name);
      button.type = "button";
      button.dataset.stationId = station.id;
      button.addEventListener("click", () => {
        query.value = station.name;
        closeSuggestions();
        renderList();
        select(station, true, true);
      });
      option.append(button);
      return option;
    });
    suggestions.replaceChildren(...options);
    suggestions.hidden = !matches.length;
    if (focusedId) {
      Array.from(suggestions.querySelectorAll("button"))
        .find(button => button.dataset.stationId === focusedId)?.focus({ preventScroll: true });
    }
  }

  function refreshSearch() {
    const matches = match();
    renderList(matches);
    if (searchSuggestionsOpen) renderSuggestions(matches);
  }

  query.addEventListener("input", () => {
    if (query.value.trim()) searchSuggestionsOpen = true;
    else closeSuggestions();
    refreshSearch();
  });
  query.addEventListener("keydown", event => {
    const firstSuggestion = suggestions.querySelector("button");
    if (event.key === "Escape") closeSuggestions();
    if (!suggestions.hidden && firstSuggestion && ["ArrowDown", "Enter"].includes(event.key)) {
      event.preventDefault();
      if (event.key === "Enter") firstSuggestion.click();
      else firstSuggestion.focus();
    }
  });
  suggestions.addEventListener("keydown", event => {
    if (event.key === "Escape") { closeSuggestions(); query.focus(); }
  });
  query.parentElement.addEventListener("focusout", event => {
    if (!query.parentElement.contains(event.relatedTarget)) closeSuggestions();
  });
  filter.addEventListener("change", () => { closeSuggestions(); renderList(); });

  window.updateStationMap = (readings, staleAfter) => {
    stations = stationData.readingsForLocations(readings, Date.now(), staleAfter);
    const currentState = JSON.stringify(stations);
    if (currentState === previousState) return;
    previousState = currentState;
    refreshSearch();
  };
})();
