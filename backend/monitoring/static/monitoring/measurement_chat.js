(() => {
  const panel = document.getElementById("measurement-chat");
  if (!panel) return;

  const form = panel.querySelector("form");
  const question = form.elements.namedItem("question");
  const csrfToken = form.elements.namedItem("csrfmiddlewaretoken");
  const submit = form.querySelector('button[type="submit"]');
  const status = panel.querySelector('[role="status"]');
  const result = panel.querySelector(".measurement-chat-result");
  const sources = panel.querySelector(".measurement-chat-sources");
  const field = (name) => result.querySelector(`[data-result="${name}"]`);
  const locale = document.documentElement.lang || "sv";
  const dates = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium", timeStyle: "medium", timeZone: "UTC",
  });
  const numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 21, useGrouping: false });
  let busy = false;
  const copy = field("copy");

  function showStatus(key, error = false) {
    status.classList.toggle("text-danger", error);
    status.textContent = panel.dataset[key];
  }

  function renderSource(source) {
    const item = document.createElement("li");
    const time = document.createElement("time");
    time.dateTime = source.timestamp;
    time.textContent = dates.format(new Date(source.timestamp));
    const value = typeof source.value === "number" ? numbers.format(source.value) : source.value;
    item.textContent = `${source.sensor_id} · ${value} ${source.unit} · `;
    item.append(time);
    return item;
  }

  function renderAnswer(answer, asked) {
    if (typeof answer.text !== "string" || !Array.isArray(answer.sources)) throw new Error();
    const ai = answer.source === "ai";
    const badge = field("badge");
    badge.textContent = panel.dataset[ai ? "ai" : "automatic"];
    badge.className = ai ? "badge bg-info text-dark" : "badge bg-secondary";
    field("question").textContent = asked;
    field("text").textContent = answer.text;

    const historyLink = field("history-link");
    if (historyLink) {
      historyLink.hidden = !/^\/chat\/history\/#svar-\d+$/.test(answer.history_url);
      if (!historyLink.hidden) historyLink.href = answer.history_url;
    }
    const downloadLink = field("download-link");
    if (downloadLink) {
      downloadLink.hidden = !/^\/chat\/history\/\d+\/answer\.txt$/.test(answer.download_url);
      if (!downloadLink.hidden) downloadLink.href = answer.download_url;
    }
    if (copy) copy.hidden = !downloadLink || downloadLink.hidden;
    const login = field("login");
    if (login) {
      login.hidden = !/^\/chat\/login\/[0-9a-f-]{36}\/$/.test(answer.login_url);
      if (!login.hidden) login.href = answer.login_url;
    }

    const period = field("period");
    const scope = answer.scope;
    field("period-line").hidden = !scope?.end;
    if (scope?.end) {
      const end = dates.format(new Date(scope.end));
      period.textContent = scope.start ? `${dates.format(new Date(scope.start))} – ${end}` : `${panel.dataset.until} ${end}`;
    }

    const information = field("information");
    information.hidden = answer.status !== "bathing_information" ||
      answer.information_url !== information.querySelector("a").href;

    field("sources").replaceChildren(...answer.sources.map(renderSource));
    field("count").textContent = numbers.format(answer.sources.length);
    sources.open = false;
    sources.hidden = answer.sources.length === 0;
    result.hidden = false;

    if (answer.status === "login_required") {
      showStatus("loginRequired");
    } else if (answer.status.startsWith("clarify_") || ["invalid_period", "unknown_location", "unsupported"].includes(answer.status)) {
      showStatus("clarify");
    } else if (["no_data", "insufficient_data"].includes(answer.status)) {
      showStatus("unavailable");
    } else {
      showStatus(answer.stale ? "stale" : "complete");
    }
  }

  if (copy) {
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(`${field("question").textContent}\n\n${field("text").textContent}`);
        showStatus("copied");
      } catch {
        showStatus("copyError", true);
      }
    });
  }

  for (const button of form.querySelectorAll("[data-example]")) {
    button.addEventListener("click", () => {
      if (busy) return;
      question.value = button.dataset.example;
      question.focus();
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const draft = question.value;
    const asked = draft.trim();
    if (!asked) {
      showStatus("empty", true);
      question.focus();
      return;
    }
    busy = true;
    question.value = "";
    question.focus();
    submit.setAttribute("aria-disabled", "true");
    result.hidden = true;
    showStatus("loading");
    let answered = false;
    try {
      const response = await fetch(form.action, {
        method: "POST",
        mode: "same-origin",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "X-CSRFToken": csrfToken.value,
        },
        body: JSON.stringify({ question: asked }),
      });
      if (response.status === 401 || response.status === 403) {
        showStatus("accessError", true);
      } else if (response.status === 429) {
        showStatus("rateError", true);
      } else if (!response.ok) {
        showStatus("error", true);
      } else {
        renderAnswer(await response.json(), asked);
        answered = true;
      }
    } catch {
      result.hidden = true;
      showStatus("error", true);
    } finally {
      if (!answered && question.value === "") question.value = draft;
      busy = false;
      submit.removeAttribute("aria-disabled");
    }
  });
  form.hidden = false;
  const resumed = panel.querySelector("#resumed-chat-answer");
  if (resumed) {
    const answer = JSON.parse(resumed.textContent);
    renderAnswer(answer, answer.question);
  }
})();
