(() => {
  const validModes = ["auto", "light", "dark"];
  const preference = window.matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  let mode = "auto";

  function applyTheme(value) {
    mode = validModes.includes(value) ? value : "auto";
    const effectiveTheme = mode === "auto" ? (preference.matches ? "dark" : "light") : mode;
    const previousTheme = root.dataset.bsTheme;

    root.dataset.theme = mode;
    root.dataset.bsTheme = effectiveTheme;
    document.querySelectorAll("[data-theme-select]").forEach((select) => {
      select.value = mode;
    });
    if (previousTheme !== effectiveTheme) {
      window.dispatchEvent(new Event("platform-theme-change"));
    }
  }

  try {
    applyTheme(localStorage.getItem("theme"));
  } catch {
    applyTheme("auto");
  }

  document.addEventListener("DOMContentLoaded", () => {
    document.querySelectorAll("[data-theme-select]").forEach((select) => {
      select.value = mode;
      select.closest(".theme-picker").hidden = false;
      select.addEventListener("change", () => {
        applyTheme(select.value);
        try {
          localStorage.setItem("theme", mode);
        } catch {
          // Keep the theme active on this page when browser storage is unavailable.
        }
      });
    });
  });
  preference.addEventListener("change", () => {
    if (mode === "auto") applyTheme("auto");
  });
  window.addEventListener("storage", (event) => {
    if (event.key === "theme" || event.key === null) applyTheme(event.newValue);
  });
})();
