(async () => {
  let language = (await chrome.storage.local.get("language")).language;
  const ru = () => language !== "en";
  const tr = (en, russian) => ru() ? russian : en;
  const priceFrom = (value) => {
    const amount = String(value ?? "").trim().replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
    return /^\d+(?:\.\d{1,2})?$/.test(amount) ? Number(amount) : null;
  };
  const isVisible = (el) => {
    const style = getComputedStyle(el),
      box = el.getBoundingClientRect();
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      box.width > 0 &&
      box.height > 0
    );
  };
  const isOldPrice = (el, root) => {
    for (
      let node = el;
      node && node !== root.parentElement;
      node = node.parentElement
    ) {
      if (getComputedStyle(node).textDecorationLine.includes("line-through"))
        return true;
      if (node === root) break;
    }
    return false;
  };
  function pricesInPrimaryWidget(root) {
    const amount = /(\d+(?:\s+\d{3})*(?:[.,]\d{1,2})?)\s*₽/gu;
    const perUnit = /^\s*(?:за\s*(?:\d|шт|лист|кг|грамм|литр|мл|метр)|\/\s*(?:шт|лист|кг|г|л|м))/iu;
    const values = [];
    // Collect visible text in reading order. Thousands, the last three
    // digits, and the currency symbol may each occupy a different span.
    function visibleText(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      if (node.nodeType !== Node.ELEMENT_NODE) return "";
      if (["SCRIPT", "STYLE", "TEMPLATE"].includes(node.tagName)) return "";
      if (getComputedStyle(node).display !== "contents" && !isVisible(node)) return "";
      if (isOldPrice(node, root)) return "|";
      if (node.tagName === "BR") return " ";
      return Array.from(node.childNodes, visibleText).join("");
    }
    const text = visibleText(root).replace(/[\u200b\u2060\ufeff]/g, "");
    for (const match of text.matchAll(amount)) {
      if (perUnit.test(text.slice(match.index + match[0].length))) continue;
      const price = priceFrom(match[1]);
      if (price > 0 && price < 1e7) values.push(price);
    }
    return values;
  }
  function soldOutCard() {
    const headings = document.evaluate(
      '//*[text()[normalize-space(.)="Товар закончился" or normalize-space(.)="Нет в наличии"]]',
      document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null,
    );
    for (let i = 0; i < headings.snapshotLength; i++) {
      const heading = headings.snapshotItem(i);
      if (!isVisible(heading) || heading.closest('a,[data-widget*="recommend" i]')) continue;
      for (let node = heading; node && node !== document.body; node = node.parentElement) {
        const text = node.innerText || "";
        // Some layouts place the heading above both columns. In that case
        // narrow back down to the restock card before looking for its price.
        if (/узнать о поступлении/i.test(text)) {
          const restock = [...node.querySelectorAll('button,a,[role="button"]')]
            .find(el => isVisible(el) && /^узнать о поступлении$/i.test(el.innerText.trim()));
          for (let card = restock; card && node.contains(card); card = card.parentElement) {
            const content = card.innerText;
            if (/похожие предложения|рекомендуем также/i.test(content)) break;
            if (content.includes("₽")) return card;
          }
          if (restock) return restock;
        }
        if (/похожие предложения|рекомендуем также/i.test(text)) break;
        if (/узнать о поступлении/i.test(text) && text.includes("₽")) return node;
      }
      if (heading.innerText.trim() === "Товар закончился") return heading;
    }
    return null;
  }
  function extract() {
    const meta = document.querySelector('meta[property="og:title"]')?.content;
    const title =
      meta ||
      document.querySelector("h1")?.textContent?.trim() ||
      document.title.replace(" | OZON", "");
    const priceWidgets = [
      ...document.querySelectorAll(
        '[data-widget*="webPrice" i], [data-widget*="price" i]',
      ),
    ]
      .filter(isVisible)
      .sort(
        (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
      );
    // The first visible widget belongs to the product purchase card; later widgets can
    // be recommendations with unrelated, lower prices.
    const unavailable = soldOutCard();
    const candidates = unavailable ? pricesInPrimaryWidget(unavailable) : priceWidgets.length
      ? pricesInPrimaryWidget(priceWidgets[0])
      : [];
    const structured = [
      ...document.querySelectorAll('script[type="application/ld+json"]'),
    ]
      .flatMap((s) => {
        try {
          const x = JSON.parse(s.textContent);
          return [x, ...(x["@graph"] || [])];
        } catch {
          return [];
        }
      })
      .map((x) => priceFrom(x?.offers?.price))
      .find(Boolean);
    const price = candidates.length ? Math.min(...candidates) : structured;
    return price
      ? {
          title,
          price,
          inStock: unavailable ? false : null,
          url: location.href.split("?")[0],
          image: document.querySelector('meta[property="og:image"]')?.content,
        }
      : null;
  }
  function send(manualCheck = false) {
    const product = extract();
    if (product) chrome.runtime.sendMessage({ type: "PRODUCT_SEEN", product, manualCheck });
    return product;
  }
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const baseId = () =>
    location.pathname.match(/product\/[^/]+-(\d+)/)?.[1] ||
    btoa(location.pathname).replaceAll("=", "");
  const optionLabelPattern =
    /^(цвет|выберите размер|размер|вес товара|вес|объем|объём|вариант товара|вариант|название вкуса|вкус|аромат|комплектация|модель|color|choose size|size|weight|volume|flavou?r)/i;
  const compactText = (element) =>
    element?.textContent?.trim().replace(/\s+/g, " ") || "";
  const isOptionHeading = (text) =>
    optionLabelPattern.test(String(text).replace(/[:,.].*$/, "").trim());
  const optionIdentity = (group, value) =>
    `${group}:${value}`
      .toLocaleLowerCase()
      .replace(/[\s:,.]+/g, " ")
      .trim();
  const optionRoots = () => {
    const roots = new Set();
    // Use only blocks with an actual option heading. Names such as webDetailsSKU
    // and webReviewsVariantMode look tempting but are product/review widgets,
    // not selectable product variations.
    for (const element of document.querySelectorAll("*")) {
      const text = compactText(element);
      if (
        isVisible(element) &&
        element.children.length === 0 &&
        text.length < 80 &&
        optionLabelPattern.test(text.replace(/[:,.].*$/, ""))
      ) {
        const labelBox = element.getBoundingClientRect();
        // Ozon often uses links for alternate colours/weights. Find the nearest
        // labelled block that contains product-SKU links next to the heading.
        let node = element.parentElement;
        let foundSkuGroup = false;
        for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
          const hasNearbySku = [...node.querySelectorAll('a[href*="/product/"]')].some(
            (link) => {
              const box = link.getBoundingClientRect();
              return isVisible(link) && Math.abs(box.top - labelBox.top) < 170;
            },
          );
          if (hasNearbySku) {
            roots.add(node);
            foundSkuGroup = true;
            break;
          }
        }
        // This also covers in-page tiles, which have no href at all.
        if (!foundSkuGroup)
          roots.add(element.parentElement?.parentElement || element.parentElement);
      }
    }
    return [...roots].filter(Boolean);
  };
  const tileChoice = (leaf, root) => {
    const value = compactText(leaf);
    if (!value || value.length > 80) return null;
    for (let node = leaf; node && node !== root.parentElement; node = node.parentElement) {
      const text = compactText(node);
      const siblings = [...(node.parentElement?.children || [])].filter(
        (sibling) =>
          sibling !== node &&
          isVisible(sibling) &&
          compactText(sibling) &&
          compactText(sibling).length < 80,
      );
      // A selectable Ozon tile has the same compact text as its leaf and sits
      // beside at least one other tile. This avoids promoting the whole section.
      if (text === value && siblings.length && isVisible(node)) return node;
      if (node === root) break;
    }
    return null;
  };
  const optionGroupName = (button, optionRoot) => {
    const group =
      optionRoot ||
      button.closest('[role="radiogroup"], fieldset') ||
      button.parentElement;
    const heading = group?.querySelector(
      'h1, h2, h3, h4, legend, [role="heading"], [class*="title" i], [class*="label" i]',
    );
    const explicitLabel = [...(group?.querySelectorAll("*") || [])].find(
      (element) =>
        element.children.length === 0 &&
        optionLabelPattern.test(compactText(element).replace(/[:,.].*$/, "")),
    );
    const name =
      explicitLabel?.textContent?.trim() ||
      heading?.textContent?.trim() ||
      group?.getAttribute("aria-label") ||
      group?.getAttribute("data-widget") ||
      "Option";
    return name.replace(/\s+/g, " ").slice(0, 70);
  };
  const variantOptions = () => {
    const seen = new Set();
    const choices = new Map();
    for (const root of optionRoots()) {
      for (const element of root.querySelectorAll(
        'button, a[href*="/product/"], [role="radio"], [role="button"], [tabindex="0"], *',
      )) {
        if (!isVisible(element) || element.disabled) continue;
        const choice =
          element.matches(
            'button, a[href*="/product/"], [role="radio"], [role="button"], [tabindex="0"]',
          )
            ? element
            : element.children.length === 0
              ? tileChoice(element, root)
              : null;
        if (choice && compactText(choice).length < 80)
          choices.set(choice, root);
      }
    }
    return [...choices]
      .map(([button, root]) => {
        const value = compactText(button);
        const group = optionGroupName(button, root);
        const url = button.matches('a[href*="/product/"]')
          ? new URL(button.href, location.origin).href.split("?")[0]
          : null;
        const hasSkuLinks = Boolean(root.querySelector('a[href*="/product/"]'));
        return {
          button,
          value,
          label: `${group}: ${value}`,
          url,
          hasSkuLinks,
        };
      })
      .filter((option) => {
        // The group caption can be a sibling of its tiles. It is a description,
        // never a variation in its own right.
        if (isOptionHeading(option.value)) return false;
        // In groups whose alternatives are product links, Ozon's product
        // characteristics can be rendered nearby. A comma-separated value such
        // as “Апельсин, Лимон” is descriptive metadata, not a choice tile.
        if (option.hasSkuLinks && !option.url && /[,;:]/.test(option.value))
          return false;
        const identity = optionIdentity(
          option.label.slice(0, -option.value.length),
          option.value,
        );
        if (seen.has(identity)) return false;
        seen.add(identity);
        return true;
      });
  };
  async function extractVariant(variant, manualCheck = false) {
    const option = variantOptions().find(
      (item) =>
        item.label === variant.variantLabel ||
        item.value === variant.variantValue,
    );
    if (!option && soldOutCard()) {
      await chrome.runtime.sendMessage({ type: "CHECK_WITHOUT_PRICE" });
      return;
    }
    if (option) {
      option.button.click();
      await pause(900);
    }
    const product = extract();
    if (product)
      chrome.runtime.sendMessage({
        type: "PRODUCT_SEEN", manualCheck,
        product: {
          ...product,
          ...variant,
          inStock: product.inStock,
          price: product.price,
          image: product.image || variant.image,
        },
      });
    else await chrome.runtime.sendMessage({ type: "CHECK_WITHOUT_PRICE" });
  }
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "EXTRACT") send(msg.manualCheck);
    if (msg.type === "EXTRACT_VARIANT") extractVariant(msg.product, msg.manualCheck);
  });
  // Ozon may render dynamically. Regular tabs get one safe retry. An invisible
  // background check gets several retries because its price card can hydrate much
  // later; those retries stop as soon as a real price is found and the tab closes.
  async function checkPage() {
    if (send()) return;
    const { active } = await chrome.runtime.sendMessage({ type: "IS_BACKGROUND_CHECK" }) || {};
    if (!active) {
      setTimeout(send, 2500);
      return;
    }
    if (soldOutCard()) {
      await pause(400);
      if (!send()) await chrome.runtime.sendMessage({ type: "CHECK_WITHOUT_PRICE" });
      return;
    }
    let soldOutSince = null;
    for (const delay of [400, 600, 1000, 1500, 2000, 3000, 4000, 5000, 5000]) {
      await pause(delay);
      if (send()) return;
      if (!soldOutCard()) {
        soldOutSince = null;
        continue;
      }
      soldOutSince ??= Date.now();
      if (Date.now() - soldOutSince >= 1500) {
        await chrome.runtime.sendMessage({ type: "CHECK_WITHOUT_PRICE" });
        return;
      }
    }
    await chrome.runtime.sendMessage({ type: "CHECK_WITHOUT_PRICE" });
  }
  checkPage().catch(() => {});
  const button = document.createElement("button");
  button.className = "ops-track";
  const status = document.createElement("span");
  status.className = "ops-track ops-tracked";
  status.setAttribute("role", "status");
  const chart = document.createElement("button");
  chart.type = "button";
  chart.className = "ops-chart";
  const trackedIds = new Map();
  const pageKey = path => path.match(/\/product\/(?:[^/]+-)?(\d+)\/?$/)?.[1] || path.replace(/\/$/, "");
  function updateTrackLabel() {
    const tracked = trackedIds.has(pageKey(location.pathname));
    button.hidden = tracked;
    status.hidden = chart.hidden = !tracked;
    chart.textContent = tr("Open chart", "Открыть график");
    button.textContent = tr("Track this product", "Отслеживать этот товар");
    status.textContent = tr("✓ Tracking this product", "✓ Товар отслеживается");
  }
  function syncProducts(products = {}) {
    trackedIds.clear();
    for (const id of Object.keys(products)) trackedIds.set(id, id);
    for (const [id, product] of Object.entries(products)) {
      const url = URL.parse(product.url);
      if (url && (!product.variantId || product.variantUrl) && !trackedIds.has(pageKey(url.pathname)))
        trackedIds.set(pageKey(url.pathname), id);
    }
    updateTrackLabel();
  }
  chart.onclick = async () => {
    const id = trackedIds.get(pageKey(location.pathname));
    if (!id) return;
    try {
      const result = await chrome.runtime.sendMessage({type: "OPEN_PRODUCT_CHART", id});
      if (!result?.ok) throw new Error();
    } catch {
      alert(tr("Could not open the chart.", "Не удалось открыть график."));
    }
  };
  button.onclick = async () => {
    const product = extract();
    if (!product)
      return alert(
        tr("Could not find a price yet. Reload after the product page finishes loading.", "Цена пока не найдена. Обновите страницу после загрузки товара."),
      );
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({
        type: "TRACK",
        product: { ...product, groupId: baseId(), groupTitle: product.title },
      });
      if (!result?.ok) throw new Error(result?.error || "");
      syncProducts((await chrome.storage.local.get("products")).products);
    } catch (error) {
      alert(tr("Could not add this product.", "Не удалось добавить товар.") + " " + error.message);
    } finally {
      button.disabled = false;
    }
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.language) language = changes.language.newValue;
    if (changes.products) syncProducts(changes.products.newValue);
    else if (changes.language) updateTrackLabel();
  });
  syncProducts((await chrome.storage.local.get("products")).products);
  window.navigation?.addEventListener("currententrychange", updateTrackLabel);
  const panel = document.createElement("div");
  panel.className = "ops-product-actions";
  panel.append(status, chart, button);
  document.body.append(panel);
})();
