/**
 * Custom dropdown.
 *
 * Wraps every native `<select>` in a console-styled listbox. The native select
 * stays in the document, visually hidden, because it is the value holder:
 * choosing an option in the custom list writes the value to the select and
 * dispatches a bubbling `change`, so existing listeners keep working without
 * knowing the widget exists. The combobox is the accessible control.
 */

let counter = 0;

function sync(select: HTMLSelectElement): void {
  const wrapper = select.nextElementSibling;
  if (
    !(wrapper instanceof HTMLElement) ||
    !wrapper.classList.contains("dropdown")
  )
    return;
  const trigger = wrapper.querySelector<HTMLButtonElement>(".dropdown-trigger");
  const label = trigger?.querySelector<HTMLElement>(".dropdown-label");
  const menu = wrapper.querySelector<HTMLUListElement>(".dropdown-menu");
  if (!trigger || !label || !menu) return;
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

function choose(select: HTMLSelectElement, value: string): void {
  if (select.value === value) return;
  select.value = value;
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function place(menu: HTMLUListElement, trigger: HTMLButtonElement): void {
  menu.hidden = false;
  trigger.setAttribute("aria-expanded", "true");
  const rect = menu.getBoundingClientRect();
  const hitBottom = rect.bottom > window.innerHeight - 8;
  menu.dataset.placement = hitBottom ? "above" : "below";
}

function enhance(select: HTMLSelectElement): void {
  if (select.dataset.enhanced) return;
  select.dataset.enhanced = "1";
  select.classList.add("sr-only");
  select.tabIndex = -1;
  // The combobox is the single accessible control; the native select remains
  // only as the value holder and form fallback.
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
  const label = select.labels?.[0];
  if (label?.id) trigger.setAttribute("aria-labelledby", label.id);
  else if (label?.textContent)
    trigger.setAttribute("aria-label", label.textContent.trim());
  const text = document.createElement("span");
  text.className = "dropdown-label";
  const chevron = document.createElement("span");
  chevron.className = "dropdown-chevron";
  chevron.setAttribute("aria-hidden", "true");
  trigger.append(text, chevron);
  const menu = document.createElement("ul");
  menu.className = "dropdown-menu";
  menu.id = `${id}-list`;
  menu.setAttribute("role", "listbox");
  menu.hidden = true;
  wrapper.append(trigger, menu);
  select.after(wrapper);

  const close = (focus: boolean): void => {
    menu.hidden = true;
    delete menu.dataset.placement;
    trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus();
  };
  const active = (): HTMLElement | null =>
    menu.querySelector<HTMLElement>('[data-active="true"]');
  const move = (delta: number): void => {
    const items = Array.from(menu.children) as HTMLElement[];
    if (!items.length) return;
    const index = Math.max(0, items.indexOf(active() as HTMLElement));
    const next = (index + delta + items.length) % items.length;
    for (const item of items) delete item.dataset.active;
    items[next].dataset.active = "true";
    items[next].scrollIntoView({ block: "nearest" });
  };
  const open = (): void => {
    if (trigger.disabled) return;
    sync(select);
    place(menu, trigger);
    active()?.scrollIntoView({ block: "nearest" });
  };

  trigger.addEventListener("click", () => {
    if (menu.hidden) open();
    else close(false);
  });
  trigger.addEventListener("keydown", (event: KeyboardEvent) => {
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
        if (item?.dataset.value !== undefined)
          choose(select, item.dataset.value);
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
  menu.addEventListener("click", (event: MouseEvent) => {
    const target = event.target;
    const item =
      target instanceof Element
        ? target.closest<HTMLElement>('[role="option"]')
        : null;
    if (item?.dataset.value === undefined) return;
    choose(select, item.dataset.value);
    close(true);
  });
  menu.addEventListener("mousemove", (event: MouseEvent) => {
    const target = event.target;
    const item =
      target instanceof Element
        ? target.closest<HTMLElement>('[role="option"]')
        : null;
    if (!item) return;
    for (const entry of Array.from(menu.children) as HTMLElement[])
      delete entry.dataset.active;
    item.dataset.active = "true";
  });
  document.addEventListener("pointerdown", (event: PointerEvent) => {
    if (menu.hidden) return;
    if (event.target instanceof Node && !wrapper.contains(event.target))
      close(false);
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

export function enhanceSelects(root: ParentNode = document): void {
  for (const select of root.querySelectorAll<HTMLSelectElement>("select"))
    enhance(select);
}

/** Re-reads the native selects after code changes their options or value. */
export function refreshSelects(root: ParentNode = document): void {
  for (const select of root.querySelectorAll<HTMLSelectElement>(
    "select[data-enhanced]",
  ))
    sync(select);
}
