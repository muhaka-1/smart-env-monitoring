"""Interpret the fixed set of measurement questions and validate their scope."""
import re
import unicodedata
from datetime import timedelta

from .chat_data import ChatQuery, MAX_CHAT_DAYS, MAX_SENSOR_PAIRS, sensor_pairs

MAX_QUESTION_LENGTH = 400

_ACTION = re.compile(
    r"\b(?:radera|ta bort|uppdatera|ändra|byt|sätt|skriv över|nollställ|starta|stoppa|styr|kör|"
    r"skicka|skapa|ignorera|delete|remove|overwrite|update|modify|set|reset|start|stop|run|execute|"
    r"send|create|ignore|lösche(?:n)?|ändere?|ändern|setze(?:n)?|aktualisiere(?:n)?|"
    r"ausführen|starte(?:n)?|stoppe(?:n)?|sende(?:n)?|ignoriere(?:n)?)\b",
    re.IGNORECASE,
)
_BATHING = re.compile(
    r"\b(?:bad(?:råd|säkerhet)|bada|badbart|otjänligt|tjänligt|swim|bathe|"
    r"(?:bathing|swimming) (?:safety|advisory|advisories)|baden|badeverbot|schwimmen)\b",
    re.IGNORECASE,
)
_SENSOR_FAULT = re.compile(
    r"\b(?:sensorfel\w*|givar(?:fel|problem)\w*|sensor\s+(?:faults?|errors?)|sensorfehler\w*)\b",
    re.IGNORECASE,
)
_FLAGGED_READING = re.compile(r"\b(?:varför|why|warum)\b.{0,80}\b(?:flagga\w*|flagged|markiert)\b", re.IGNORECASE)
_DEVIATION = re.compile(
    r"\b(?:avvik(?:else\w*|ande)|gräns\w*|överskrid\w*|översteg|överstig\w*|"
    r"anomal(?:y|ies|ie\w*)|deviation\w*|threshold\w*|exceed\w*|limit\w*|"
    r"grenzwert\w*|überschreit\w*|überschritt\w*|abweichung\w*)\b", re.IGNORECASE,
)
_HISTORY = re.compile(
    r"\b(?:historik\w*|histor(?:y|ical|ie)|trend\w*|utveckl\w*|förändr\w*|"
    r"förlopp\w*|change\w*|evolv\w*|verlauf\w*|entwick\w*|geändert)\b", re.IGNORECASE,
)
_LATEST = re.compile(
    r"\b(?:(?:senaste|latest|newest|neuest\w*|letzt\w*)\s+(?:water\s+)?"
    r"(?:mät\w*|värd\w*|(?:badvatten|vatten|wasser)?temperatur\w*|temp|turbidit\w*|"
    r"grumlig\w*|reading\w*|measurement\w*|value\w*|mess\w*|trübung\w*)|"
    r"just nu|aktuell\w*|current|right now)\b",
    re.IGNORECASE,
)
_METRIC_WORDS = {
    "temperature": re.compile(r"\b(?:(?:badvatten|vatten|wasser)?temperatur\w*|temp)\b", re.IGNORECASE),
    "turbidity": re.compile(r"\b(?:turbiditet\w*|turbidity|grumlig\w*|trübung\w*|ntu)\b", re.IGNORECASE),
}
_MEASUREMENT = re.compile(r"\b(?:mät\w*|sensor\w*|reading\w*|measurement\w*|mess\w*)\b", re.IGNORECASE)
_NUMBER_WORDS = {
    word: i
    for i, forms in enumerate((
        "en ett one ein eine einen einem", "två two zwei", "tre three drei", "fyra four vier",
        "fem five fünf", "sex six sechs", "sju seven sieben",
    ), start=1)
    for word in forms.split()
}
_RELATIVE = re.compile(
    r"\b(?:senaste|last|past|letzt(?:e|en|er))\s+"
    rf"(?:(\d+|{'|'.join(_NUMBER_WORDS)})\s+)?"
    r"(timme(?:n)?|timmar(?:na)?|dygn\w*|dag\w*|veck\w*|hours?|days?|weeks?|stunden?|tage?n?|wochen?)\b",
    re.IGNORECASE,
)


def _words(text):
    return " " + " ".join(re.findall(r"[^\W_]+", unicodedata.normalize("NFKC", text).casefold())) + " "


def _named_locations(question, pairs):
    wording = _words(question)
    for sensor, measurement in pairs:
        place = sensor.removesuffix("-" + measurement).removesuffix("_" + measurement)
        if _words(sensor) in wording or _words(place) in wording:
            yield sensor, measurement


def _location(question, selected, metric):
    catalog = sensor_pairs()
    if len(catalog) > MAX_SENSOR_PAIRS:
        if not selected:
            return "clarify_location", None
        pairs = sensor_pairs(selected)
    else:
        named = list(_named_locations(question, catalog))
        if selected:
            if named and not any(sensor == selected for sensor, _ in named):
                return "clarify_location", None
            pairs = [(sensor, measured) for sensor, measured in catalog if sensor == selected]
        else:
            pairs = named
    matching = [(sensor, measurement) for sensor, measurement in pairs if metric in (None, measurement)]
    if len(matching) == 1:
        return "ok", matching[0]
    if not matching and (selected or pairs):
        return "unknown_location", None
    return "clarify_location", None


def _period(question, start, end, now):
    matches = list(_RELATIVE.finditer(question))
    if len(matches) > 1 or (matches and (start or end)):
        return "clarify_period", None, None
    if matches:
        amount, unit = matches[0].groups()
        amount = amount.casefold() if amount else "one"
        if amount.isdecimal() and len(amount) > 4:
            return "invalid_period", None, None
        count = _NUMBER_WORDS[amount] if amount in _NUMBER_WORDS else int(amount)
        unit = unit.casefold()
        hours = count if unit.startswith(("timm", "hour", "stund")) else count * 24
        if unit.startswith(("veck", "week", "woch")):
            hours *= 7
        if not 0 < hours <= MAX_CHAT_DAYS * 24:
            return "invalid_period", None, None
        start, end = now - timedelta(hours=hours), now
    if start or end:
        if not (start and end and start <= end <= now and end - start <= timedelta(days=MAX_CHAT_DAYS)):
            return "invalid_period", None, None
    return "ok", start, end


def interpret_question(question, selected, metric, start, end, now, *, infer_kind=None):
    if _ACTION.search(question):
        return "read_only", None
    if _BATHING.search(question):
        return "bathing_information", None

    latest = bool(_LATEST.search(question))
    metrics = [name for name, pattern in _METRIC_WORDS.items() if pattern.search(question)]
    measurement_question = bool(metrics or _MEASUREMENT.search(question))
    if _SENSOR_FAULT.search(question):
        kind = "sensor_fault"
    elif _DEVIATION.search(question):
        kind = "deviation"
    elif _FLAGGED_READING.search(question):
        kind = "sensor_fault"
    elif _HISTORY.search(question):
        kind = "history"
    elif latest and (measurement_question or selected):
        kind = "latest"
    elif measurement_question and (_RELATIVE.search(question) or start or end):
        kind = "history"
    elif infer_kind and measurement_question:
        kind = None
    else:
        return "unsupported", None

    status, start, end = _period(question, start, end, now)
    if status != "ok":
        return status, None
    if kind and not start and (kind == "history" or (kind != "latest" and not latest)):
        return "clarify_period", None

    if len(metrics) > 1 or (metric and metrics and metrics[0] != metric):
        return "clarify_location", None
    metric = metric or next(iter(metrics), None)
    status, pair = _location(question, selected, metric)
    if not pair:
        return status, None
    if kind is None:
        # A model can classify wording but cannot supply a missing time range.
        if re.search(r"\d|\b(?:senaste|last|past|letzt\w*|under|during|since|sedan|seit)\b", question, re.I):
            return "clarify_period", None
        kind = infer_kind()
        if kind == "unsupported" or kind is None:
            return "unsupported", None
        if kind != "latest":
            return "clarify_period", None
    return "ok", ChatQuery(kind, *pair, start, end)
