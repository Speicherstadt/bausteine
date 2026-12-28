const KEY = "starlight-theme";

// Gesperrter Speicher wirft bei jedem Zugriff; umschalten soll die Seite trotzdem
const stored = () => {
  try {
    const value = localStorage.getItem(KEY);
    return value === "light" || value === "dark" ? value : "auto";
  } catch {
    return "auto";
  }
};

const store = (choice: string) => {
  try {
    localStorage.setItem(KEY, choice === "auto" ? "" : choice);
  } catch {
    // Dann gilt die Wahl nur für diese Seite
  }
};

const show = (choice: string) => {
  const system = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = choice === "auto" ? system : choice;
  for (const value of document.querySelectorAll<HTMLElement>("[data-theme-value]")) {
    value.hidden = value.dataset.themeValue !== choice;
  }
  for (const button of document.querySelectorAll<HTMLElement>("[data-theme-choice]")) {
    button.ariaPressed = String(button.dataset.themeChoice === choice);
  }
};

export const setUpThemeSelect = () => {
  show(stored());
  matchMedia("(prefers-color-scheme: light)").addEventListener("change", () => show(stored()));
  // Eine andere offene Seite hat umgestellt
  addEventListener("storage", (event) => (event as StorageEvent).key === KEY && show(stored()));
  for (const button of document.querySelectorAll<HTMLElement>("[data-theme-choice]")) {
    button.addEventListener("click", () => {
      const choice = button.dataset.themeChoice ?? "auto";
      store(choice);
      show(choice);
      const menu = button.closest("details");
      menu?.removeAttribute("open");
      menu?.querySelector("summary")?.focus();
    });
  }
};
