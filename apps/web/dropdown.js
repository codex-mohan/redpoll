/**
 * Custom dropdown.
 *
 * Wraps every native `<select>` in a console-styled listbox. The native select
 * stays in the document, visually hidden, because it is the form control that
 * screen readers and tests drive: choosing an option in the custom list writes
 * the value to the select and dispatches a bubbling `change`, so existing
 * listeners keep working without knowing the widget exists.
 */

let counter = 0;

function sync(select) {
  const wrapper = select.nextElementSibling;
  if (!wrapper?.classList?.contains("dropdown")) return;
  const trigger = wrapper.querySelector(".dropdown-trigger");
  const label = trigger.querySelector(".dropdown-label");
  const menu = wrapper.querySelector(".dropdown-menu");
  const current = select.selectedOptions[0];
  label.textContent = current?.textContent?.trim() || "Select";
  trigger.disabled = select.disabled;
  trigger.setAttribute("aria-disabled", String(select.disabled));
  menu.replaceChildren(
    ...Array.from(select.options).map((option, index) => {
      const item = document.createElement("li");
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(option.selected));
      item.dataset.value = option.value;
      item.dataset.index = String(index);
      if (option.selected) item.dataset.active = "true";
      item.textContent = option.textContent;
      return item;
    }),
  );
}

function choose(select, value) {
  if (select.value === value) return;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function position(menu, trigger) {
  menu.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  const rect = menu.getBoundingClientRect();
  const hitBottom = rect.bottom > window.innerHeight - 8;
  menu.dataset.placement = hitBottom ? "above" : "below";
}

function enhance(select) {
  if (select.dataset.enhanced) return;
  select.dataset.enhanced = "1";
  select.classList.add("sr-only");
  select.tabIndex = -1;
  // The combobox below is the single accessible control; the native select
  // remains only as the value holder and form fallback.
  select.setAttribute("aria-hidden", "true");
  const id = `dropdown-${++counter}`;
  const wrapper = document.createElement("div");
  wrapper.className = "dropdown";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "dropdown-trigger";
  trigger.id = `${id}-trigger`;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${id}-list`);
  const labelledBy = select.labels?.[0]?.id || select.labels?.[0]?.textContent;
  if (select.labels?.[0]?.id)
    trigger.setAttribute("aria-labelledby", select.labels[0].id);
  else if (labelledBy) trigger.setAttribute("aria-label", labelledBy.trim());
  const label = document.createElement("span");
  label.className = "dropdown-label";
  const chevron = document.createElement("span");
  chevron.className = "dropdown-chevron";
  chevron.setAttribute("aria-hidden", "true");
  trigger.append(label, chevron);
  const menu = document.createElement("ul");
  menu.className = "dropdown-menu";
  menu.id = `${id}-list`;
  menu.setAttribute("role", "listbox");
  menu.hidden = true;
  wrapper.append(trigger, menu);
  select.after(wrapper);

  const close = (focus) => {
    menu.hidden = true;
    delete menu.dataset.placement;
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  };
  const active = () => menu.querySelector('[data-active="true"]');
  const move = (delta) => {
    const items = [...menu.children];
    if (!items.length) return;
    const index = Math.max(0, items.indexOf(active()));
    const next = (index + delta + items.length) % items.length;
    for (const item of items) delete item.dataset.active;
    items[next].dataset.active = "true";
    items[next].scrollIntoView({ block: "nearest" });
  };
  const open = () => {
    if (trigger.disabled) return;
    sync(select);
    position(menu, trigger);
    const selected = active();
    if (selected) selected.scrollIntoView({ block: "nearest" });
  };

  trigger.addEventListener("click", () => {
    if (menu.hidden) open();
    else close(false);
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (menu.hidden) open();
      else move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (menu.hidden) {
        open();
      } else {
        const item = active();
        if (item) choose(select, item.dataset.value);
        close(true);
      }
    } else if (event.key === "Escape") {
      if (!menu.hidden) {
        event.preventDefault();
        close(true);
      }
    } else if (event.key === "Home" && !menu.hidden) {
      event.preventDefault();
      move(-menu.children.length);
    } else if (event.key === "End" && !menu.hidden) {
      event.preventDefault();
      move(menu.children.length);
    }
  });
  menu.addEventListener("click", (event) => {
    const item = event.target.closest?.('[role="option"]');
    if (!item) return;
    choose(select, item.dataset.value);
    close(true);
  });
  menu.addEventListener("mousemove", (event) => {
    const item = event.target.closest?.('[role="option"]');
    if (!item) return;
    for (const entry of menu.children) delete entry.dataset.active;
    item.dataset.active = "true";
  });
  document.addEventListener("pointerdown", (event) => {
    if (menu.hidden) return;
    if (!wrapper.contains(event.target)) close(false);
  });
  select.addEventListener("change", () => sync(select));
  new MutationObserver(() => sync(select)).observe(select, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["disabled"],
  });
  sync(select);
}

export function enhanceSelects(root = document) {
  for (const select of root.querySelectorAll("select")) enhance(select);
}

/** Re-reads the native selects after code changes their options or value. */
export function refreshSelects(root = document) {
  for (const select of root.querySelectorAll("select[data-enhanced]"))
    sync(select);
}
