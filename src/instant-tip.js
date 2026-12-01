const tip = document.createElement("div");
tip.className = "instant-tip";
tip.popover = "manual";
tip.setAttribute("role", "tooltip");
let anchor;

function hide() {
  anchor = null;
  if (tip.matches(":popover-open")) tip.hidePopover();
}

function show(event) {
  const target = event.target;
  const next = target.closest?.("[data-tip]") ||
    (event.type === "focusin" && target.matches("a, button, label") && target.querySelector("[data-tip]"));
  if (!next) return hide();
  if (anchor === next && tip.matches(":popover-open")) return;
  anchor = next;
  (next.closest("dialog[open]") || document.body).append(tip);
  tip.textContent = next.dataset.tip;
  tip.showPopover();
  const rect = next.getBoundingClientRect();
  tip.style.left = Math.max(4, Math.min(rect.left, innerWidth - tip.offsetWidth - 4)) + "px";
  const below = rect.bottom + 5;
  tip.style.top = (below + tip.offsetHeight <= innerHeight - 4
    ? below : Math.max(4, rect.top - tip.offsetHeight - 5)) + "px";
}

document.addEventListener("pointerover", show);
document.addEventListener("focusin", show);
for (const type of ["pointerout", "focusout", "scroll", "close"]) {
  document.addEventListener(type, () => { if (anchor) hide(); }, true);
}
document.addEventListener("keydown", event => { if (event.key === "Escape" && anchor) hide(); });
new MutationObserver(() => { if (anchor && !anchor.isConnected) hide(); })
  .observe(document.body, { childList: true, subtree: true });
