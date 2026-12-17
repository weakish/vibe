(() => {
  const anchor = document.getElementById("herdroom-anchor");
  const trigger = document.getElementById("herdroom-trigger");
  const iconEl = document.getElementById("herdroom-icon");
  const menuEl = document.getElementById("herdroom-menu");
  const clockEl = document.getElementById("menu-clock");
  if (!anchor || !trigger || !iconEl || !menuEl || !clockEl) return;

  const MINUTE = 60_000;
  const POOL_LIMIT = 3;
  const SCHEDULES = [
    { minutes: 5, label: "Every 5 minutes" },
    { minutes: 15, label: "Every 15 minutes" },
    { minutes: 30, label: "Every 30 minutes" },
    { minutes: 60, label: "Every hour" },
    { minutes: 0, label: "Off", menuTitle: "Scheduled refresh off" },
  ];

  const snapshots = [
    [
      { agent: "grok", window: "weekly", remaining: 0.46, resets: "3d4h", detail: "SuperGrok" },
      { agent: "agy", window: "5h", remaining: 0.82, resets: "3h12m", detail: "Gemini Models" },
      { agent: "agy", window: "weekly", remaining: 0.889, resets: "5d18h", detail: "Gemini Models" },
      { agent: "agy", window: "5h", remaining: 0.94, resets: "4h40m", detail: "Claude Models" },
      { agent: "agy", window: "weekly", remaining: 0.96, resets: "6d2h", detail: "Claude Models" },
      { agent: "codex", window: "5h", remaining: 0.41, resets: "2h19m", detail: "Plus" },
      { agent: "codex", window: "weekly", remaining: 0.68, resets: "4d14h", detail: "Plus" },
      { agent: "opencode-go", window: "5h", remaining: 0.72, resets: "3h45m", detail: "" },
      { agent: "opencode-go", window: "weekly", remaining: 0.58, resets: "4d6h", detail: "" },
      { agent: "opencode-go", window: "monthly", remaining: 0.5, resets: "15d5h", detail: "" },
    ],
    [
      { agent: "grok", window: "weekly", remaining: 0.44, resets: "3d3h", detail: "SuperGrok" },
      { agent: "agy", window: "5h", remaining: 0.78, resets: "3h5m", detail: "Gemini Models" },
      { agent: "agy", window: "weekly", remaining: 0.875, resets: "5d18h", detail: "Gemini Models" },
      { agent: "agy", window: "5h", remaining: 0.94, resets: "4h33m", detail: "Claude Models" },
      { agent: "agy", window: "weekly", remaining: 0.96, resets: "6d2h", detail: "Claude Models" },
      { agent: "codex", window: "5h", remaining: 0.36, resets: "2h12m", detail: "Plus" },
      { agent: "codex", window: "weekly", remaining: 0.66, resets: "4d14h", detail: "Plus" },
      { agent: "opencode-go", window: "5h", remaining: 0.64, resets: "3h38m", detail: "" },
      { agent: "opencode-go", window: "weekly", remaining: 0.55, resets: "4d6h", detail: "" },
      { agent: "opencode-go", window: "monthly", remaining: 0.48, resets: "15d5h", detail: "" },
    ],
  ];

  const state = {
    snapshotIndex: 0,
    selectedPools: ["grok:", "agy:Gemini Models", "codex:codex"],
    schedule: SCHEDULES.find((schedule) => schedule.minutes === 15),
    lastUpdated: Date.now() - 8 * MINUTE,
    refreshOnOpen: false,
    refreshing: false,
    menuOpen: false,
    pinned: false,
    openSubmenu: null,
  };

  let closeTimer = null;
  let refreshTimer;
  let updatedLabel;
  let lastPeakHour = null;
  const clockFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  function formatPercent(value) {
    if (value == null) return "—";
    const pct = (value * 100).toFixed(1);
    return (pct.endsWith(".0") ? pct.slice(0, -2) : pct) + "%";
  }

  function poolKey(record) {
    if (record.agent === "agy") return `agy:${record.detail}`;
    if (record.agent === "codex") return "codex:codex";
    if (record.agent === "opencode-go") return "opencode-go:";
    return "grok:";
  }

  function poolTitle(key) {
    const [agent, pool] = key.split(":");
    if (agent === "grok") return "Grok";
    if (agent === "agy") return pool ? `Antigravity · ${pool}` : "Antigravity";
    if (agent === "opencode-go") return "OpenCode Go";
    return "Codex";
  }

  function buildMeters(records) {
    const map = new Map();
    for (const r of records) {
      const key = poolKey(r);
      const entry = map.get(key) || {
        key,
        agent: r.agent,
        title: poolTitle(key),
        weekly: null,
        fiveHour: null,
        monthly: null,
      };
      if (r.window === "weekly") entry.weekly = r.remaining;
      if (r.window === "5h" && r.agent !== "grok") entry.fiveHour = r.remaining;
      if (r.window === "monthly") entry.monthly = r.remaining;
      map.set(key, entry);
    }
    return Array.from(map.values());
  }

  function isOpenCodeGoPeakHour(date = new Date()) {
    const day = date.getUTCDay();
    if (day < 1 || day > 5) return false;
    const hour = date.getUTCHours();
    return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
  }

  function meterBarWidth(meter) {
    if (meter.monthly == null) return 4;
    const clamped = Math.min(Math.max(meter.monthly, 0), 1);
    return Math.round((1 + 3 * clamped) * 2) / 2;
  }

  function meterColorVar(meter) {
    if (meter.fiveHour == null) return "var(--meter-neutral)";
    if (meter.fiveHour < 0.2) return "var(--meter-warm)";
    if (meter.fiveHour <= 0.5) return "var(--meter-amber)";
    return "var(--meter-cool)";
  }

  function meterSummary(meter) {
    const weeklyUsed = meter.weekly == null ? "unavailable" : `${formatPercent(1 - meter.weekly)} used`;
    const parts = [`weekly ${weeklyUsed}`];
    if (meter.agent !== "grok") {
      const shortRem = meter.fiveHour == null ? "unavailable" : `${formatPercent(meter.fiveHour)} remaining`;
      parts.push(`5-hour ${shortRem}`);
    }
    if (meter.agent === "opencode-go" || meter.monthly != null) {
      const monthlyRem = meter.monthly == null ? "unavailable" : `${formatPercent(meter.monthly)} remaining`;
      parts.push(`monthly ${monthlyRem}`);
    }
    if (meter.agent === "opencode-go" && isOpenCodeGoPeakHour()) {
      parts.push("peak hours");
    }
    return `${meter.title}: ${parts.join(", ")}`;
  }

  function updateRefreshAge(now) {
    const minutes = Math.max(0, Math.floor((now - state.lastUpdated) / MINUTE));
    const age = minutes === 0 ? "just now" : `${minutes}m ago`;
    const status = state.refreshing ? `Refreshing… · last updated ${age}` : `Updated ${age}`;
    if (updatedLabel.textContent !== status) updatedLabel.textContent = status;
  }

  function updateClock() {
    const now = Date.now();
    const time = clockFormatter.format(now).replace(/,\s*/g, " ");
    if (clockEl.textContent !== time) clockEl.textContent = time;
    if (state.menuOpen) updateRefreshAge(now);
    const peak = isOpenCodeGoPeakHour(new Date(now));
    if (lastPeakHour !== null && peak !== lastPeakHour) {
      render();
    }
    lastPeakHour = peak;
  }

  function renderIcon(allMeters) {
    const selectedMeters = state.selectedPools
      .map((key) => allMeters.find((m) => m.key === key))
      .filter(Boolean);

    iconEl.innerHTML = "";
    if (selectedMeters.length === 0) {
      for (const height of ["55%", "90%", "35%"]) {
        const bar = document.createElement("span");
        bar.className = "placeholder";
        bar.style.setProperty("--height", height);
        iconEl.appendChild(bar);
      }
    } else {
      for (const meter of selectedMeters) {
        const bar = document.createElement("span");
        const usedPct = meter.weekly == null ? 0 : Math.round((1 - meter.weekly) * 1000) / 10;
        bar.style.setProperty("--used", `${usedPct}%`);
        bar.style.setProperty("--fill", meterColorVar(meter));
        bar.style.setProperty("--width", `${meterBarWidth(meter)}px`);
        if (meter.agent === "opencode-go" && isOpenCodeGoPeakHour()) {
          bar.classList.add("peak");
        }
        iconEl.appendChild(bar);
      }
    }

    const status = state.refreshing ? "Herdroom, refreshing" : "Herdroom";
    const lines = [status, ...selectedMeters.map(meterSummary)];
    const tooltipText = lines.join("\n");
    trigger.title = tooltipText;
    trigger.setAttribute("aria-label", tooltipText);
  }

  function makeSeparator() {
    const hr = document.createElement("hr");
    hr.className = "mac-menu-sep";
    return hr;
  }

  function onMouseHover(el, handler) {
    el.addEventListener("pointerenter", (e) => {
      if (e.pointerType && e.pointerType !== "mouse") return;
      handler();
    });
  }

  function syncSubmenus() {
    for (const sub of menuEl.querySelectorAll(".mac-submenu")) {
      const isOpen = sub.id === state.openSubmenu?.id;
      const button = sub.previousElementSibling;
      button.setAttribute("aria-expanded", String(isOpen));
      if (!isOpen && sub.contains(document.activeElement)) button.focus();
      sub.hidden = !isOpen;
    }
  }

  function setOpenSubmenu(id, pinned = false) {
    state.openSubmenu = id === null ? null : { id, pinned };
    syncSubmenus();
  }

  function menuItems(menu) {
    const items = menu.querySelectorAll('[role^="menuitem"]');
    return Array.from(items).filter((item) => item.closest('[role="menu"]') === menu);
  }

  function makeMenuItem(tag, id, role = "menuitem") {
    const item = document.createElement(tag);
    item.id = `herdroom-${id}`;
    item.tabIndex = -1;
    item.setAttribute("role", role);
    return item;
  }

  function makeMenuButton(id, onClick, role) {
    const button = makeMenuItem("button", id, role);
    button.type = "button";
    button.className = "mac-menu-item";
    button.addEventListener("click", (event) => {
      if (button.getAttribute("aria-disabled") !== "true") onClick(event);
    });
    return button;
  }

  function makeLabel(id, text, muted = false) {
    const label = makeMenuItem("div", id);
    label.className = muted ? "mac-menu-label muted" : "mac-menu-label";
    label.textContent = text;
    label.setAttribute("aria-disabled", "true");
    if (!muted) onMouseHover(label, () => setOpenSubmenu(null));
    return label;
  }

  function openSubmenu(sub, focusFirstItem) {
    setOpenSubmenu(sub.id, true);
    if (focusFirstItem) menuItems(sub)[0].focus();
  }

  function makeSubmenu(id, title, buildChildren) {
    const wrap = document.createElement("div");
    wrap.className = "mac-menu-submenu-wrap";
    wrap.setAttribute("role", "none");

    const sub = document.createElement("div");
    sub.id = `herdroom-${id}-menu`;
    sub.className = "mac-submenu";
    sub.setAttribute("role", "menu");

    const btn = makeMenuButton(id, (event) => {
      const fromKeyboard = event.detail === 0;
      const isPinned = state.openSubmenu?.id === sub.id && state.openSubmenu.pinned;
      if (!fromKeyboard && isPinned) {
        setOpenSubmenu(null);
      } else {
        openSubmenu(sub, fromKeyboard);
      }
    });
    btn.setAttribute("aria-haspopup", "menu");
    btn.setAttribute("aria-controls", sub.id);
    const titleEl = document.createElement("span");
    titleEl.textContent = title;
    const chevron = document.createElement("span");
    chevron.className = "mac-menu-chevron";
    chevron.setAttribute("aria-hidden", "true");
    chevron.textContent = "▸";
    btn.append(titleEl, chevron);

    sub.setAttribute("aria-labelledby", btn.id);
    buildChildren(sub);

    onMouseHover(wrap, () => {
      if (state.openSubmenu?.id !== sub.id) setOpenSubmenu(sub.id);
    });

    wrap.append(btn, sub);
    return wrap;
  }

  function makeOption(id, label, checked, onClick, { enabled = true, role = "menuitemcheckbox" } = {}) {
    const btn = makeMenuButton(id, onClick, role);
    btn.classList.add("mac-menu-option");
    btn.setAttribute("aria-checked", String(checked));
    if (!enabled) btn.setAttribute("aria-disabled", "true");
    const check = document.createElement("span");
    check.className = "mac-menu-check";
    check.setAttribute("aria-hidden", "true");
    check.textContent = checked ? "✓" : "";
    const textEl = document.createElement("span");
    textEl.textContent = label;
    btn.append(check, textEl);
    return btn;
  }

  function makeActionItem(id, label, shortcut, onClick, disabled = false) {
    const btn = makeMenuButton(id, onClick);
    if (disabled) btn.setAttribute("aria-disabled", "true");
    const textEl = document.createElement("span");
    textEl.textContent = label;
    const keyEl = document.createElement("span");
    keyEl.className = "mac-menu-shortcut";
    keyEl.setAttribute("aria-hidden", "true");
    keyEl.title = "macOS app shortcut";
    keyEl.textContent = shortcut;
    btn.append(textEl, keyEl);
    onMouseHover(btn, () => setOpenSubmenu(null));
    return btn;
  }

  function setRefreshSchedule(schedule) {
    state.schedule = schedule;
    window.clearInterval(refreshTimer);
    refreshTimer = schedule.minutes ? window.setInterval(triggerRefresh, schedule.minutes * MINUTE) : undefined;
  }

  function triggerRefresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    render();
    window.setTimeout(() => {
      state.snapshotIndex = (state.snapshotIndex + 1) % snapshots.length;
      state.lastUpdated = Date.now();
      state.refreshing = false;
      render();
    }, 650);
  }

  function renderScheduleOptions(sub) {
    for (const schedule of SCHEDULES) {
      if (schedule.minutes === 0) sub.append(makeSeparator());
      const chooseSchedule = () => {
        setRefreshSchedule(schedule);
        render();
      };
      sub.append(makeOption(
        `interval-${schedule.minutes}`, schedule.label, state.schedule === schedule, chooseSchedule,
        { role: "menuitemradio" },
      ));
    }
    sub.append(makeSeparator(), makeOption("refresh-on-open", "Refresh on Open", state.refreshOnOpen, () => {
      state.refreshOnOpen = !state.refreshOnOpen;
      render();
    }));
  }

  function renderPoolOptions(sub, allMeters) {
    sub.append(makeLabel("pool-limit", "Choose up to three pools", true), makeSeparator());
    for (const meter of allMeters) {
      const checked = state.selectedPools.includes(meter.key);
      const enabled = checked || state.selectedPools.length < POOL_LIMIT;
      const togglePool = () => {
        const selected = new Set(state.selectedPools);
        if (checked) selected.delete(meter.key);
        else selected.add(meter.key);
        state.selectedPools = allMeters.map((m) => m.key).filter((key) => selected.has(key));
        render();
      };
      sub.append(makeOption(`pool-${encodeURIComponent(meter.key)}`, meter.title, checked, togglePool, { enabled }));
    }
  }

  function renderMenu(records, allMeters) {
    const focusedItemId = menuEl.contains(document.activeElement) ? document.activeElement.id : null;
    const scrollTop = menuEl.scrollTop;
    const rows = records.map((record, index) => {
      const parts = [record.agent, record.window, formatPercent(record.remaining), record.resets, record.detail];
      return makeLabel(`quota-row-${index}`, parts.filter(Boolean).join("  "));
    });
    const scheduleTitle = state.schedule.menuTitle || state.schedule.label;
    updatedLabel = makeLabel("updated", "");
    updateRefreshAge(Date.now());
    menuEl.replaceChildren(
      ...rows,
      makeSeparator(),
      makeSubmenu("schedule", scheduleTitle, renderScheduleOptions),
      makeSubmenu("pools", "Menu Bar Pools", (sub) => renderPoolOptions(sub, allMeters)),
      updatedLabel,
      makeActionItem("refresh", state.refreshing ? "Refreshing…" : "Refresh", "⌘R", triggerRefresh, state.refreshing),
      makeActionItem("quit", "Quit", "⌘Q", closeMenu),
    );
    syncSubmenus();
    menuEl.scrollTop = scrollTop;
    if (focusedItemId) document.getElementById(focusedItemId)?.focus({ preventScroll: true });
  }

  function render() {
    const records = snapshots[state.snapshotIndex];
    const allMeters = buildMeters(records);
    renderIcon(allMeters);
    menuEl.hidden = !state.menuOpen;
    trigger.setAttribute("aria-expanded", String(state.menuOpen));
    if (state.menuOpen) renderMenu(records, allMeters);
  }

  function openMenu(pin = false) {
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    const wasOpen = state.menuOpen;
    state.menuOpen = true;
    if (pin) state.pinned = true;
    if (wasOpen) return;
    const age = Date.now() - state.lastUpdated;
    if (state.refreshOnOpen && !state.refreshing && (age < 0 || age >= MINUTE)) {
      triggerRefresh();
    } else {
      render();
    }
    menuEl.scrollTop = 0;
  }

  function closeMenu() {
    const restoreFocus = menuEl.contains(document.activeElement);
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    state.menuOpen = false;
    state.pinned = false;
    state.openSubmenu = null;
    render();
    if (restoreFocus) trigger.focus({ preventScroll: true });
  }

  function moveMenuFocus(menu, currentItem, key) {
    const items = menuItems(menu);
    const index = items.indexOf(currentItem);
    let next;
    switch (key) {
      case "Home": next = 0; break;
      case "End": next = items.length - 1; break;
      case "ArrowUp": next = index - 1; break;
      case "ArrowDown": next = index + 1; break;
    }
    if (menu === menuEl) setOpenSubmenu(null);
    items[(next + items.length) % items.length].focus();
  }

  function handleMenuKeys(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const item = event.target;
    const menu = item.closest('[role="menu"]');
    switch (event.key) {
      case "Tab":
        closeMenu();
        return;
      case "Escape":
        if (menu === menuEl) closeMenu();
        else setOpenSubmenu(null);
        break;
      case "ArrowLeft":
        if (menu === menuEl) return;
        setOpenSubmenu(null);
        break;
      case "ArrowRight": {
        const submenu = document.getElementById(item.getAttribute("aria-controls"));
        if (!submenu) return;
        openSubmenu(submenu, true);
        break;
      }
      case "Home":
      case "End":
      case "ArrowUp":
      case "ArrowDown":
        moveMenuFocus(menu, item, event.key);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  onMouseHover(anchor, () => openMenu(false));
  anchor.addEventListener("pointerleave", (e) => {
    if (e.pointerType && e.pointerType !== "mouse") return;
    if (state.menuOpen && !state.pinned) closeTimer = window.setTimeout(closeMenu, 180);
  });

  trigger.addEventListener("click", (e) => {
    if (state.menuOpen && state.pinned) {
      closeMenu();
    } else {
      openMenu(true);
      if (e.detail === 0) menuItems(menuEl)[0].focus();
    }
  });

  trigger.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    openMenu(true);
    const items = menuItems(menuEl);
    items[e.key === "ArrowUp" ? items.length - 1 : 0].focus();
  });

  menuEl.addEventListener("keydown", handleMenuKeys);

  function closeMenuOnOutsideInteraction(e) {
    if (state.menuOpen && !e.composedPath().includes(anchor)) {
      closeMenu();
    }
  }

  document.addEventListener("click", closeMenuOnOutsideInteraction);
  document.addEventListener("focusin", closeMenuOnOutsideInteraction);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.menuOpen && !e.defaultPrevented) closeMenu();
  });

  updateClock();
  window.setInterval(updateClock, 1000);
  setRefreshSchedule(state.schedule);
  render();
})();
