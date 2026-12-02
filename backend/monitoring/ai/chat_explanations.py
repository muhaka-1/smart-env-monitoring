"""Compute optional explanations tied to the readings in the answer."""
from datetime import datetime
from decimal import Decimal

from django.utils import formats
from django.utils.translation import gettext as _

from .chat_text import DISPLAY_EXAMPLES


def explanation_claims(data, now):
    sources = {source["reading_id"]: source for source in data["sources"]}
    claims = {}
    for fact in data["facts"]:
        kind = fact["kind"]
        if kind == "latest":
            source = sources[fact["reading_id"]]
            seconds = int((now - datetime.fromisoformat(source["timestamp"])).total_seconds())
            claims["reading_age"] = {"reading_ids": [source["reading_id"]], "seconds": seconds}
        elif kind == "history" and fact["comparable"]:
            first, last = (sources[fact[key]] for key in ("first_id", "last_id"))
            ids = [first["reading_id"], last["reading_id"]]
            difference = Decimal(str(last["value"])) - Decimal(str(first["value"]))
            claims["net_change"] = {
                "reading_ids": ids, "value": str(difference), "unit": first["unit"],
                "direction": fact["direction"],
            }
            claims["elapsed_time"] = {"reading_ids": ids, "seconds": fact["elapsed_seconds"]}
        elif kind in {"exceedance", "sensor_fault"}:
            for reading_id in fact["matching_ids"][:DISPLAY_EXAMPLES]:
                source = sources[reading_id]
                limit = source["threshold_at_recording"]
                if limit is None or source["value"] <= limit:
                    continue
                difference = Decimal(str(source["value"])) - Decimal(str(limit))
                claims[f"above_limit_{reading_id}"] = {
                    "reading_ids": [reading_id], "value": str(difference), "unit": source["unit"],
                    "timestamp": source["timestamp"],
                }
    return claims


def render_explanation(ref, claim):
    if ref == "reading_age":
        return _("Mätningens ålder: %(seconds)s sekunder.") % {
            "seconds": formats.localize(claim["seconds"]),
        }
    if ref == "elapsed_time":
        seconds = Decimal(str(claim["seconds"])).normalize()
        return _("Tid mellan första och sista mätningen: %(seconds)s sekunder.") % {
            "seconds": formats.localize(seconds),
        }
    if ref == "net_change":
        return _("Skillnad från första till sista mätningen: %(value)s %(unit)s.") % {
            "value": formats.localize(Decimal(claim["value"])), "unit": claim["unit"],
        }
    return _("Vid %(timestamp)s låg värdet %(value)s %(unit)s över den sparade gränsen.") % {
        "timestamp": claim["timestamp"], "value": formats.localize(Decimal(claim["value"])),
        "unit": claim["unit"],
    }
