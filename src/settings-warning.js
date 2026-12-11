import {tr} from "./language.js";

const keys = ["headlessEnabled", "missingProfileLogins", "driveConfig", "driveError"];

export function watchSettingsWarnings(...buttons) {
  async function refresh() {
    const {headlessEnabled, missingProfileLogins = [], driveConfig, driveError} = await chrome.storage.local.get(keys);
    const profile = headlessEnabled && missingProfileLogins.length
      ? tr("Sign in required", "Нужен вход") + " — " + missingProfileLogins.join(", ") : "";
    let drive = "";
    if (driveConfig && driveError) {
      drive = ["interaction_required", "login_required", "consent_required"].includes(driveError)
        ? tr("Google Drive — sign in again", "Google Drive — войдите снова")
        : tr("Google Drive sync failed", "Ошибка синхронизации Google Drive");
    }
    for (const button of buttons) {
      const message = button.id === "tab-profile" ? profile : button.id === "tab-drive" ? drive : [profile, drive].filter(Boolean).join(" · ");
      if (message) {
        button.dataset.settingsWarning = "";
        button.setAttribute("aria-description", message);
        button.dataset.tip = message;
      } else if (button.hasAttribute("data-settings-warning")) {
        delete button.dataset.settingsWarning;
        button.removeAttribute("aria-description");
        if (button.id === "settings") button.dataset.tip = tr("Settings", "Настройки");
        else delete button.dataset.tip;
      }
    }
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && keys.some(key => key in changes)) void refresh();
  });
  document.addEventListener("languagechange", refresh);
  void refresh();
}
