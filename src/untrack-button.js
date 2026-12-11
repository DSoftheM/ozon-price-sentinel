function createUntrackButton(getId, tr) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ops-untrack";
  button.hidden = true;
  button.onclick = async () => {
    const id = getId();
    if (!id || !confirm(tr("Stop tracking this product? You can restore it in Settings.", "Перестать отслеживать этот товар? Его можно восстановить в настройках."))) return;
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({type: "UNTRACK", id});
      if (!result?.ok) throw Error();
    } catch {
      alert(tr("Could not stop tracking.", "Не удалось снять товар с отслеживания."));
    } finally { button.disabled = false; }
  };
  return button;
}

function labelProductActions(track, status, chart, untrack, tr) {
  const actions = [
    [track, tr("Track this product", "Отслеживать этот товар"), "M12 5v14M5 12h14"],
    [status, tr("Tracking this product", "Товар отслеживается"), "m5 12 4 4L19 6"],
    [chart, tr("Open chart", "Открыть график"), "M3 4v16h18M6 15l5-6 4 3 5-7"],
    [untrack, tr("Stop tracking", "Перестать отслеживать"), "M5 12h14"],
  ];
  for (const [control, label, path] of actions) {
    control.setAttribute("aria-label", label);
    if (control.firstElementChild) continue;
    control.innerHTML = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
  }
  status.setAttribute("role", "status");
  status.tabIndex = 0;
}
