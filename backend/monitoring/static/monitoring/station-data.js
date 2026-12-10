/* Station locations: Illinois Department of Public Health BeachGuard.
   IDs 369 (Ohio), 350 (63rd Street), and 371 (Rainbow). */
const stationData = (() => {
  const locations = [
    { id: "ohio-street-beach", name: "Ohio Street Beach", position: [41.89375, -87.61284] },
    { id: "63rd-street-beach", name: "63rd Street Beach", position: [41.78151, -87.57467] },
    { id: "rainbow-beach", name: "Rainbow Beach", position: [41.75962, -87.55094] },
  ];
  const metrics = ["temperature", "turbidity"];

  function readingsForLocations(readings, now, staleAfter) {
    const byId = new Map(readings.map(reading => [reading.sensor_id, reading]));
    return locations.map(location => {
      const measurements = metrics.map(metric => {
        const reading = byId.get(location.id + "-" + metric);
        if (!reading || reading.metric !== metric || !Number.isFinite(reading.value)) {
          return { metric, state: "missing" };
        }
        const timestamp = Date.parse(reading.timestamp);
        const state = !Number.isFinite(timestamp) || now - timestamp > staleAfter
          ? "stale"
          : reading.status === "ANOMALY" ? "anomaly" : "ok";
        return { metric, state, reading, timestamp };
      });
      const states = measurements.map(item => item.state);
      const state = ["anomaly", "stale", "missing", "ok"].find(candidate => states.includes(candidate));
      const lastReading = Math.max(...measurements.map(item => Number.isFinite(item.timestamp) ? item.timestamp : -Infinity));
      return { ...location, measurements, state, lastReading };
    });
  }

  function matchingLocations(locations, query, filter) {
    const normalized = query.trim().toLowerCase();
    return locations.filter(location =>
      (filter === "all" || location.state === filter) && location.name.toLowerCase().includes(normalized)
    );
  }

  return { locations, readingsForLocations, matchingLocations };
})();

if (typeof module !== "undefined") module.exports = stationData;
