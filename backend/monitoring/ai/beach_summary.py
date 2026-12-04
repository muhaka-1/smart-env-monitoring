"""Complete, verified status blocks grouped by the sensor's beach."""
from collections import defaultdict

from django.utils.translation import gettext as _, override

from ..models import Reading

BEACH_NAMES = {
    "ohio-street-beach": "Ohio Street Beach",
    "63rd-street-beach": "63rd Street Beach",
    "rainbow-beach": "Rainbow Beach",
}


def _beach_name(item):
    slug = item["sensor"].removesuffix("-" + item["metric"])
    return BEACH_NAMES.get(slug, slug)


def _status_and_trend(item):
    statuses = {"OK": "OK", "ANOMALY": _("Avvikelse")}
    trends = {
        "rising": _("Högre än tidigare medelvärde"),
        "falling": _("Lägre än tidigare medelvärde"),
        "steady": _("Ungefär oförändrat"),
        "unknown": _("Otillräckligt underlag"),
    }
    status = statuses.get(item.get("status"), _("Okänd status"))
    trend = trends.get(item.get("trend"), trends["unknown"])
    return status, trend


def beach_readings(items, language):
    with override(language):
        metrics = dict(Reading.Metric.choices)
        groups = defaultdict(list)
        for item in items:
            status, trend = _status_and_trend(item)
            stale = item.get("stale", False)
            groups[_beach_name(item)].append({
                "metric": str(metrics.get(item["metric"], item["metric"])),
                "value": item["value"],
                "unit": item["unit"],
                "threshold": item["threshold"],
                "status": status,
                "stale": stale,
                "trend": "" if stale else trend,
                "quality": _("Misstänkt sensorfel") if not stale and item.get("data_quality") == "sensor_fault" else "",
            })
    return [{"name": name, "readings": readings} for name, readings in sorted(groups.items())]


def beach_blocks(items, statements, language):
    with override(language):
        groups = defaultdict(list)
        for item, statement in zip(items, statements, strict=True):
            beach = _beach_name(item)
            status, trend = _status_and_trend(item)
            if item.get("stale", False):
                detail = _("Senaste status: %(status)s. Mätningen är inaktuell eller saknar giltig tid.") % {"status": status}
            else:
                detail = _("Status: %(status)s. Trend: %(trend)s.") % {
                    "status": status, "trend": trend}
                if item.get("data_quality") == "sensor_fault":
                    detail += " " + _("Misstänkt sensorfel") + "."
            groups[beach].append(statement + " " + detail)
        return [beach + ": " + " ".join(lines) for beach, lines in sorted(groups.items())]
