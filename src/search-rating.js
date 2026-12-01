(async () => {
  const hidden = "ops-low-search-rating";
  const results = '[data-widget="tileGridDesktop"], [data-widget^="searchResults"], [data-widget="catalogResults"]';
  const productLink = 'a[href*="/product/"]';
  const key = "searchRatingFilter";
  const settings = await chrome.storage.local.get([key, "language"]);
  const control = document.createElement("label");
  control.className = "ops-rating-control";
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = settings[key] === true;
  const caption = document.createElement("span");
  function translate(lang) {
    caption.textContent = lang === "en" ? "Rating 4.9+" : "Рейтинг 4,9+";
  }
  translate(settings.language);
  control.append(checkbox, caption);

  function number(text) {
    return Number(text?.trim().replace(",", "."));
  }
  function rating(card) {
    const value = card.querySelector('[itemprop="ratingValue"]');
    if (value) return number(value.getAttribute("content") || value.textContent);
    for (const el of card.querySelectorAll("[aria-label], [title]")) {
      const match = [el.getAttribute("aria-label"), el.title].join(" ")
        .match(/(?:рейтинг|оценка|rating)\s*[:·]?\s*([0-5](?:[.,]\d+)?)(?![\d.,])/i);
      if (match) return number(match[1]);
    }
    // Ozon also renders the star, score and review count as neighbouring spans.
    for (const el of card.querySelectorAll("span")) {
      const score = el.textContent.trim();
      if (!/^[0-5](?:[.,]\d+)?$/.test(score)) continue;
      const row = el.parentElement;
      if (row.querySelector("svg") || /отзыв|reviews?/i.test(row.textContent)) return number(score);
    }
    return NaN;
  }
  function cards(grid) {
    const found = new Set();
    for (const link of grid.querySelectorAll(productLink)) {
      let card = link.closest(".tile-root, [data-index], article");
      if (!card || card === grid || !grid.contains(card)) {
        // Find the repeated card wrapper in layouts without a named tile class.
        card = link;
        while (card.parentElement !== grid && !Array.from(card.parentElement.children)
          .some(sibling => sibling !== card && !sibling.matches("a") && sibling.querySelector(productLink))) {
          card = card.parentElement;
        }
        if (card.matches("a") || card.parentElement === grid && card.querySelectorAll('.tile-root, article').length) continue;
        const paths = new Set(Array.from(card.querySelectorAll(productLink), a => a.pathname.replace(/\/$/, "")));
        if (paths.size !== 1) continue;
      }
      found.add(card);
    }
    return found;
  }
  function apply() {
    const rejected = new Set();
    if (checkbox.checked) {
      for (const grid of document.querySelectorAll(results)) {
        for (const card of cards(grid)) {
          const score = rating(card);
          if (!(score >= 4.9 && score <= 5)) rejected.add(card);
        }
      }
    }
    for (const old of document.querySelectorAll("." + hidden)) {
      if (!rejected.has(old)) old.classList.remove(hidden);
    }
    for (const card of rejected) card.classList.add(hidden);
  }
  let frame = 0;
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; apply(); });
  }
  const observer = new MutationObserver(schedule);
  function route() {
    observer.disconnect();
    cancelAnimationFrame(frame);
    frame = 0;
    const isSearch = /^\/search(?:\/|$)/.test(location.pathname);
    const isCategorySearch = location.pathname.startsWith("/category/") &&
      new URLSearchParams(location.search).has("text");
    if (!isSearch && !isCategorySearch) {
      control.remove();
      for (const el of document.querySelectorAll("." + hidden)) el.classList.remove(hidden);
      return;
    }
    if (!control.isConnected) document.body.append(control);
    apply();
    if (checkbox.checked) observer.observe(document.body, {subtree:true, childList:true, characterData:true,
      attributes:true, attributeFilter:["aria-label", "title", "content", "href"]});
  }
  checkbox.onchange = () => {
    route();
    void chrome.storage.local.set({[key]:checkbox.checked});
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.language) translate(changes.language.newValue);
    if (changes[key]) { checkbox.checked = changes[key].newValue === true; route(); }
  });
  window.navigation?.addEventListener("currententrychange", route);
  window.addEventListener("popstate", route);
  route();
})();
