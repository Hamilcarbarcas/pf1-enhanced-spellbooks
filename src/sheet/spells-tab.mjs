/**
 * Actor sheet changes. On the Spells tab of a book that has a Spellbook: the open
 * buttons, unprepared spells hidden, and preparation locked. On any casting book:
 * substitution, flexible slot, and metamagic buttons. On the inventory: an open button on
 * each spellbook item. A book's settings are on its profile's sheet (profile-section.mjs).
 * DESIGN.md §5.7, §13.1, §13.9, §13.10, §34.
 */

import { ACCESS, CSS, LOG, SOURCE_SUBTYPE } from "../const.mjs";
import { bookData, bookItem, bookOverride, getConfig, modeOf, spellBook, takesRules } from "../books.mjs";
import { isSource } from "../sources.mjs";
import { openFromItem, openSpellbook } from "../apps/spellbook-window.mjs";
import { openPrepare } from "../apps/prepare-window.mjs";
import { activeSubs, castBySubstitution, castFlexible, flexKey, isSubstitutable } from "../substitute.mjs";
import { castWithMetamagic, getMetamagics } from "../metamagic.mjs";

const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));
const esc = (text) => foundry.utils.escapeHTML(String(text ?? ""));

/** Whether nothing of a spell is prepared, by the book's own notion of prepared. */
function isUnprepared(item, mode) {
  if (item.system.atWill) return false;
  const prep = item.system.preparation ?? {};
  // A hybrid book toggles `value`; a prepared one counts `max`, which casting leaves alone.
  return ((mode === "hybrid" ? prep.value : prep.max) ?? 0) <= 0;
}

/** The cell of a row the system's own use button is in. */
const useCell = (row) => row.querySelector(".item-actions .item-action") ?? row.querySelector(".item-actions");

/** Add a cast button to a cell. Like the system's own, it works in Play mode only. */
function addCastButton(app, cell, { marker, tooltip, icon, cast }) {
  if (!cell || cell.querySelector(`.${marker}`)) return;
  const button = document.createElement("a");
  button.className = `item-control ${marker}`;
  button.dataset.tooltip = tooltip;
  button.innerHTML = `<i class="fa-solid ${icon}" inert></i>`;
  if (app.isPlay) {
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      cast();
    });
  } else button.classList.add("disabled");
  cell.append(button);
}

/** The button on a flexible slot that chooses the spell to cast from it. */
function addFlexButton(app, bookId, row, item) {
  addCastButton(app, useCell(row), {
    marker: `${CSS}flex-cast`,
    tooltip: "PF1ESB.Flex.Cast",
    icon: "fa-wand-sparkles",
    cast: () => castFlexible(app.actor, bookId, item),
  });
}

/**
 * The cast-by-substitution button, where the Domain/School mark sits. Outside the use
 * cell, since pf1-quick-actions covers that cell with its action menu on hover.
 */
function addSubstitutionButton(app, bookId, row, item) {
  addCastButton(app, row.querySelector(".spell-uses .domain-slots") ?? row.querySelector(".item-actions"), {
    marker: `${CSS}sub-cast`,
    tooltip: "PF1ESB.Sub.Cast",
    icon: "fa-bolt-lightning",
    cast: () => castBySubstitution(app.actor, bookId, item),
  });
}

/**
 * A cast-with-metamagic button on every spell of a book that casts from a pool, whether
 * or not it has a Spellbook. A book that fills slots applies metamagic when preparing. §20.4
 */
function addMetamagicButtons(app, tab, bookId) {
  const actor = app.actor;
  const mode = modeOf(bookData(actor, bookId));
  if (mode !== "spontaneous" && mode !== "hybrid") return;
  if (!actor.isOwner || !getMetamagics(actor).length) return;

  for (const row of tab.querySelectorAll("li.item[data-item-id]")) {
    const item = actor.items.get(row.dataset.itemId);
    // A flexible slot's stand-in is not a spell to change.
    if (item?.type !== "spell" || flexKey(item)) continue;
    addCastButton(app, useCell(row), {
      marker: `${CSS}meta-cast`,
      tooltip: "PF1ESB.Meta.Cast",
      icon: "fa-angles-up",
      cast: () => castWithMetamagic(actor, item),
    });
  }
}

/**
 * A hybrid book's preparations at one level, as the system counts them: every spell
 * with a use left, at its slot cost, against the ordinary preparations plus the
 * Domain/School pool. Null for a level it can't prepare.
 */
function preparedCount(actor, bookId, book, level) {
  const data = book.levels[level];
  const base = Number(data?.preparation?.max);
  if (!Number.isFinite(base)) return null;
  const pool = level > 0 ? Math.max(0, Number(data?.domain?.max) || 0) : 0;
  let used = 0;
  for (const spell of actor.itemTypes?.spell ?? []) {
    if (spellBook(spell) !== bookId || spell.system.level !== level || spell.system.atWill) continue;
    if ((spell.system.preparation?.value ?? 0) <= 0) continue;
    used += Math.max(1, Number(spell.system.slotCost) || 1);
  }
  return { used, max: base + pool };
}

/**
 * A spontaneous book's known spells at one level, as the system counts them: every spell
 * with a use left, at its slot cost, Domain spells first filling the Domain pool. Null for
 * a level with no limit.
 */
function knownCount(actor, bookId, book, level) {
  const data = book.levels[level];
  const max = Number(data?.known?.max);
  if (!Number.isFinite(max)) return null;
  let pool = level > 0 ? Math.max(0, Number(data?.domain?.max) || 0) : 0;
  let used = 0;
  for (const spell of actor.itemTypes?.spell ?? []) {
    if (spellBook(spell) !== bookId || spell.system.level !== level || spell.system.atWill) continue;
    if ((spell.system.preparation?.value ?? 0) <= 0) continue;
    const cost = Math.max(1, Number(spell.system.slotCost) || 1);
    if (spell.system.domain && pool > 0) pool -= cost;
    else used += cost;
  }
  return { used, max };
}

/**
 * On a level's heading, how many spells it holds against how many it may: known for a
 * book that knows a set number, prepared for a hybrid book. The system only says so
 * when the two differ. Any such book, with a Spellbook or not. §25
 */
function addKnownCounts(app, tab, bookId) {
  const actor = app.actor;
  const book = bookData(actor, bookId);
  const mode = modeOf(book);
  const hybrid = mode === "hybrid";
  if (!hybrid && mode !== "spontaneous") return;
  const keys = hybrid
    ? { count: "PF1ESB.Tab.PreparedCount", over: "PF1ESB.Tab.PreparedOver", under: "PF1ESB.Tab.PreparedUnder" }
    : { count: "PF1ESB.Tab.KnownCount", over: "PF1ESB.Tab.KnownOver", under: "PF1ESB.Tab.KnownUnder" };

  for (const header of tab.querySelectorAll("li.level-header[data-level]")) {
    if (header.querySelector(`.${CSS}known-count`)) continue;
    const level = Number(header.dataset.level);
    const counted = hybrid ? preparedCount(actor, bookId, book, level) : knownCount(actor, bookId, book, level);
    if (!counted) continue;
    const { used, max } = counted;

    const badge = document.createElement("label");
    badge.className = `${CSS}known-count`;
    badge.textContent = t(keys.count, { used, max });
    if (used > max) {
      badge.classList.add(`${CSS}over`);
      badge.dataset.tooltip = t(keys.over, { count: used - max });
    } else if (used < max) {
      badge.dataset.tooltip = t(keys.under, { count: max - used });
    }
    header.querySelector(".item-name")?.append(badge);
  }
}

/** Spell rules on the Spells tab, with or without a Spellbook. §34 */
function decorateRules(app, tab, bookId) {
  const actor = app.actor;
  if (!takesRules(actor, bookId)) return;
  const cfg = getConfig(actor, bookId);
  const mode = modeOf(bookData(actor, bookId));
  tab.classList.add(`${CSS}ruled`);

  if (mode === "prepared" || mode === "hybrid") {
    const subs = activeSubs(actor, bookId);
    for (const row of tab.querySelectorAll("li.item[data-item-id]")) {
      const item = actor.items.get(row.dataset.itemId);
      if (item?.type !== "spell") continue;
      // A flexible slot's stand-in: its own button picks what to cast from it. §17
      if (flexKey(item)) {
        row.classList.add(`${CSS}flex`);
        addFlexButton(app, bookId, row, item);
        continue;
      }
      const unprepared = isUnprepared(item, mode);
      // A spell that can be cast by substitution stays in view with its own button. §15
      const substitutable = isSubstitutable(item, subs);
      if (cfg.managed) row.classList.toggle(`${CSS}unprepared`, unprepared && !substitutable);
      row.classList.toggle(`${CSS}sub-only`, unprepared && substitutable);
      if (substitutable) addSubstitutionButton(app, bookId, row, item);
    }
  }
}

/** On a book with a Spellbook: the bar of buttons over its spells, and unprepared ones hidden. */
function decorate(app, tab, bookId) {
  const actor = app.actor;
  const cfg = getConfig(actor, bookId);
  if (!cfg.managed) return;

  const shown = bookOverride(actor, bookId).showUnprepared === true;
  tab.classList.add(`${CSS}managed`);
  tab.classList.toggle(`${CSS}show-unprepared`, shown);

  if (tab.querySelector(`:scope > .${CSS}bar`)) return;
  const bar = document.createElement("div");
  bar.className = `${CSS}bar`;
  // A book with the whole class list has favored spells in place of a spellbook. §13.12
  const label = cfg.access === ACCESS.all ? "PF1ESB.Tab.OpenFavored" : "PF1ESB.Tab.Open";
  bar.innerHTML = `
    <button type="button" class="${CSS}open">
      <i class="fa-solid fa-book-open" inert></i> ${esc(t(label))}
    </button>
    <button type="button" class="${CSS}prepare">
      <i class="fa-solid fa-list-check" inert></i> ${esc(t("PF1ESB.Book.Prepare"))}
    </button>
    <button type="button" class="${CSS}settings" data-tooltip="PF1ESB.Tab.Settings">
      <i class="fa-solid fa-gear" inert></i>
    </button>`;
  tab.prepend(bar);

  bar.querySelector(`.${CSS}prepare`).addEventListener("click", (event) => {
    event.preventDefault();
    openPrepare(actor, bookId);
  });

  bar.querySelector(`.${CSS}open`).addEventListener("click", (event) => {
    event.preventDefault();
    openSpellbook(actor, bookId);
  });

  bar.querySelector(`.${CSS}settings`).addEventListener("click", (event) => {
    event.preventDefault();
    bookItem(actor, bookId)?.sheet.render({ force: true });
  });
}

/** An Open Spellbook button on each spellbook item's inventory row, where a use button would be. */
function addInventoryButtons(app, root) {
  const actor = app.actor;
  for (const row of root.querySelectorAll(`.item-list[data-list="${SOURCE_SUBTYPE}"] li.item[data-item-id]`)) {
    const cell = useCell(row);
    const item = actor.items.get(row.dataset.itemId);
    if (!cell || !isSource(item) || cell.querySelector(`.${CSS}open-item`)) continue;

    const button = document.createElement("a");
    button.className = `item-control ${CSS}open-item`;
    button.dataset.tooltip = "PF1ESB.Tab.Open";
    button.innerHTML = `<i class="fa-solid fa-book-open" inert></i>`;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openFromItem(item);
    });
    cell.append(button);
  }
}

export function registerSpellsTab() {
  // Rows are marked in place, so this can't be a section of the common injector. A part
  // that isn't named in `parts` was not redrawn and still has what was added to it.
  Hooks.on("renderActorSheetPF", (app, element, context, { parts }) => {
    try {
      if (parts.includes("spells")) {
        for (const tab of element.querySelectorAll(".spellcasting-profile[data-profile-id]")) {
          const bookId = tab.dataset.profileId;
          decorateRules(app, tab, bookId);
          decorate(app, tab, bookId);
          addMetamagicButtons(app, tab, bookId);
          addKnownCounts(app, tab, bookId);
        }
      }
      if (parts.includes("inventory")) addInventoryButtons(app, element);
    } catch (err) {
      console.error(LOG, "Spells tab changes failed", err);
    }
  });
}
