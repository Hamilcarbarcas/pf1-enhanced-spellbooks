/**
 * A spellbook item's sheet: its settings on the Advanced tab, and a Spells tab that
 * lists what it holds. DESIGN.md §5.2b, §13.9.
 */

import { CSS, LOG, MODULE_ID, TEMPLATES } from "../const.mjs";
import {
  PAGE_COST,
  SOURCE_TYPE,
  addSection,
  getEntries,
  getSection,
  getSections,
  getSourceConfig,
  isSource,
  pagesUsed,
  removeSection,
  resolveSections,
  setSectionConfig,
  setSourceConfig,
  storedPrice,
} from "../sources.mjs";
import { setOwner } from "../borrow.mjs";
import { groupByLevel, levelLabel } from "../apps/shared.mjs";
import { openFromItem } from "../apps/spellbook-window.mjs";
import { makeCollapsible } from "../common/sheet/collapse.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";

const M = `${CSS}source`;
const TAB = `${CSS}spells`;
const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));
const esc = (text) => foundry.utils.escapeHTML(String(text ?? ""));
const { DialogV2 } = foundry.applications.api;

/** A class tag as a name: the actor's own class when it has one, else the tag. */
function className(item, tag) {
  if (!tag) return t("PF1ESB.Source.AnyClass");
  return item.actor?.itemTypes?.class?.find((c) => c.system.tag === tag)?.name ?? tag;
}

/** Every class tag that casts, for the class fields' suggestions. */
const classTags = (item) =>
  [
    ...new Set([
      ...Object.keys(pf1.config.classCasterType ?? {}),
      ...(item.actor?.itemTypes?.class ?? []).map((c) => c.system.tag),
    ]),
  ].sort();

const classList = (item, id) =>
  `<datalist id="${id}">${classTags(item).map((tag) => `<option value="${esc(tag)}">`).join("")}</datalist>`;

const classListId = (app) => `${M}-classes-${app.id}`;

/** The settings section on the Advanced tab. The injector locks it on a sheet that can't be edited. */
function renderConfig(app) {
  const item = app.item;
  const cfg = getSourceConfig(item);
  // What the book physically is and costs is the GM's to set. §23
  const gm = game.user.isGM ? "" : " disabled";
  const isBook = cfg.type === SOURCE_TYPE.book;
  const typeOption = (value, key) =>
    `<option value="${value}"${cfg.type === value ? " selected" : ""}>${esc(t(key))}</option>`;
  const listId = classListId(app);
  // Further classes the book is written for, each its own list. §28.6
  const added = getSections(item).filter((part) => !part.main);
  const costOption = (value, key) =>
    `<option value="${value}"${cfg.pageCost === value ? " selected" : ""}>${esc(t(key))}</option>`;

  return `<div class="${M}">
    <h3 class="form-header ${M}-header"><i class="fa-solid fa-book-open"></i> ${esc(t("PF1ESB.Source.Title"))}</h3>
    <div class="${M}-body">
      <div class="form-group">
        <label>${esc(t("PF1ESB.Source.Type"))}</label>
        <div class="form-fields">
          <select data-key="type">
            ${typeOption(SOURCE_TYPE.book, "PF1ESB.Source.TypeBook")}
            ${typeOption(SOURCE_TYPE.familiar, "PF1ESB.Source.TypeFamiliar")}
          </select>
        </div>
      </div>
      <div class="form-group">
        <label data-tooltip="PF1ESB.Source.OwnerHint">${esc(t("PF1ESB.Source.Owner"))}</label>
        <div class="form-fields">
          <input type="text" data-key="owner" value="${esc(cfg.owner)}">
          ${
            item.actor
              ? `<button type="button" class="${M}-mine" data-tooltip="PF1ESB.Source.Mine"><i class="fa-solid fa-user-check" inert></i></button>`
              : ""
          }
        </div>
      </div>
      <div class="form-group">
        <label data-tooltip="PF1ESB.Source.ClassHint">${esc(t("PF1ESB.Source.Class"))}</label>
        <div class="form-fields">
          <input type="text" data-key="class" value="${esc(cfg.class)}" list="${listId}"
            placeholder="${esc(t("PF1ESB.Source.AnyClass"))}">
          ${classList(item, listId)}
        </div>
      </div>
      <div class="form-group">
        <label>${esc(t("PF1ESB.Source.MaxLevel"))}</label>
        <div class="form-fields">
          <input type="number" data-key="maxLevel" value="${cfg.maxLevel}" min="0" max="9" step="1">
        </div>
      </div>
      ${added
        .map(
          (part) => `
      <div class="form-group ${M}-section" data-section="${esc(part.id)}">
        <label data-tooltip="PF1ESB.Source.SectionHint">${esc(t("PF1ESB.Source.SectionLabel"))}</label>
        <div class="form-fields">
          <input type="text" data-section-key="class" value="${esc(part.class)}" list="${listId}">
          <input type="number" data-section-key="maxLevel" value="${part.maxLevel}" min="0" max="9" step="1"
            data-tooltip="PF1ESB.Source.MaxLevel">
          <button type="button" class="${M}-remove-section" data-tooltip="PF1ESB.Source.RemoveSection"><i class="fa-solid fa-trash" inert></i></button>
        </div>
      </div>`
        )
        .join("")}
      ${
        app.isEditable
          ? `
      <div class="form-group">
        <label></label>
        <div class="form-fields">
          <button type="button" class="${M}-add-section"${cfg.class ? "" : ' disabled data-tooltip="PF1ESB.Source.AddSectionHint"'}>
            <i class="fa-solid fa-plus" inert></i> ${esc(t("PF1ESB.Source.AddSection"))}
          </button>
        </div>
      </div>`
          : ""
      }
      ${
        isBook
          ? `
      <div class="form-group">
        <label data-tooltip="PF1ESB.Source.GmOnly">${esc(t("PF1ESB.Source.Pages"))}</label>
        <div class="form-fields">
          <input type="number" data-key="pages" value="${cfg.pages || ""}" min="0" step="1"
            placeholder="${esc(t("PF1ESB.Source.NoLimit"))}"${gm}>
        </div>
      </div>
      <div class="form-group">
        <label data-tooltip="PF1ESB.Source.GmOnly">${esc(t("PF1ESB.Source.PageCost"))}</label>
        <div class="form-fields">
          <select data-key="pageCost"${gm}>
            ${costOption(PAGE_COST.level, "PF1ESB.Source.CostLevel")}
            ${costOption(PAGE_COST.spell, "PF1ESB.Source.CostSpell")}
          </select>
        </div>
      </div>
      <div class="form-group">
        <label data-tooltip="PF1ESB.Source.BaseValueHint">${esc(t("PF1ESB.Source.BaseValue"))}</label>
        <div class="form-fields">
          <input type="number" data-key="baseValue" value="${cfg.baseValue ?? ""}" min="0" step="any"
            placeholder="${storedPrice(item)}"${gm}>
        </div>
      </div>`
          : ""
      }
    </div>
  </div>`;
}

function activateConfig(app, section) {
  const item = app.item;
  const listId = classListId(app);

  // No `name` on these, so the sheet's own submit skips them.
  for (const field of section.querySelectorAll("[data-key]")) {
    field.addEventListener("change", () => {
      const key = field.dataset.key;
      let value = field.value.trim();
      // The owner is a name and an id, written together.
      if (key === "owner") {
        return void setOwner(item, value).catch((err) => console.error(LOG, "saving a spellbook's owner failed", err));
      }
      if (key === "maxLevel") value = value === "" ? 9 : Math.clamp(Math.floor(Number(value) || 0), 0, 9);
      else if (key === "pages") value = Math.max(0, Math.floor(Number(value) || 0));
      else if (key === "baseValue") value = Math.max(0, Number(value) || 0);
      else if (key === "type") value = value === SOURCE_TYPE.familiar ? SOURCE_TYPE.familiar : SOURCE_TYPE.book;
      setSourceConfig(item, key, value).catch((err) => console.error(LOG, "saving a spellbook setting failed", err));
    });
  }

  for (const field of section.querySelectorAll("[data-section-key]")) {
    field.addEventListener("change", async () => {
      const sectionId = field.closest("[data-section]").dataset.section;
      const key = field.dataset.sectionKey;
      const value = key === "maxLevel" ? (field.value === "" ? 9 : Math.clamp(Math.floor(Number(field.value) || 0), 0, 9)) : field.value;
      const done = await setSectionConfig(item, sectionId, key, value).catch((err) => {
        console.error(LOG, "saving a spellbook section failed", err);
        return null;
      });
      if (done === null && key === "class") {
        ui.notifications.warn("PF1ESB.Source.SectionRefused", { localize: true });
        field.value = getSection(item, sectionId)?.class ?? "";
      }
    });
  }

  section.querySelector(`.${M}-add-section`)?.addEventListener("click", async (event) => {
    event.preventDefault();
    const tag = await DialogV2.prompt({
      window: { title: "PF1ESB.Source.AddSection" },
      content: `<div class="form-group"><label>${esc(t("PF1ESB.Source.Class"))}</label>
        <div class="form-fields"><input type="text" name="tag" list="${listId}-add" autofocus>
        ${classList(item, `${listId}-add`)}</div></div>`,
      ok: { callback: (event, button) => button.form.elements.tag.value.trim() },
      rejectClose: false,
    });
    if (!tag) return;
    const id = await addSection(item, tag).catch((err) => console.error(LOG, "adding a spellbook section failed", err));
    if (!id) ui.notifications.warn("PF1ESB.Source.SectionRefused", { localize: true });
  });

  for (const button of section.querySelectorAll(`.${M}-remove-section`)) {
    button.addEventListener("click", async (event) => {
      event.preventDefault();
      const part = getSection(item, button.closest("[data-section]").dataset.section);
      if (!part) return;
      const count = getEntries(part.list).length;
      if (count) {
        const confirmed = await DialogV2.confirm({
          window: { title: "PF1ESB.Source.RemoveSection" },
          content: `<p>${esc(t("PF1ESB.Source.RemoveSectionBody", { cls: className(item, part.class), count, name: item.name }))}</p>`,
          rejectClose: false,
        });
        if (!confirmed) return;
      }
      removeSection(item, part.id).catch((err) => console.error(LOG, "removing a spellbook section failed", err));
    });
  }

  section.querySelector(`.${M}-mine`)?.addEventListener("click", (event) => {
    event.preventDefault();
    setOwner(item, item.actor.name).catch((err) => console.error(LOG, "saving a spellbook's owner failed", err));
  });

  makeCollapsible(app, section, {
    key: "source",
    marker: M,
    configured: true,
    badge: getSections(item).reduce((sum, part) => sum + getEntries(part.list).length, 0) || "",
    title: t("PF1ESB.Source.Toggle"),
  });
}

/** What the Spells tab shows: the book's spells, read-only. */
async function renderSpells(app) {
  const item = app.item;
  const cfg = getSourceConfig(item);
  const sections = getSections(item);
  const parts = (await resolveSections(item)).map(({ section, resolved }) => ({ part: section, resolved }));

  const row = (entry) => `
    <li class="${CSS}row${entry.missing ? ` ${CSS}missing` : ""}">
      ${entry.img ? `<img src="${esc(entry.img)}" alt="">` : ""}
      <a class="${CSS}row-name" data-uuid="${esc(entry.uuid)}">${esc(entry.name)}</a>
    </li>`;
  const level = (label, entries) => `
    <div class="${CSS}level">
      <h4 class="${CSS}level-head">
        <span class="${CSS}level-label">${esc(label)}</span>
        <span class="${CSS}level-count">${entries.length}</span>
      </h4>
      ${entries.length ? `<ol class="${CSS}level-rows">${entries.map(row).join("")}</ol>` : ""}
    </div>`;

  // One block per class the book is written for, headed when there is more than one. §28.6
  let levels = "";
  let used = 0;
  let total = 0;
  for (const { part, resolved } of parts) {
    const found = resolved.filter((entry) => !entry.missing);
    const missing = resolved.filter((entry) => entry.missing);
    const groups = new Map(groupByLevel(found).map((group) => [group.level, group.entries]));
    const top = Math.max(part.maxLevel, ...groups.keys());
    used += pagesUsed(found, cfg.pageCost);
    total += resolved.length;
    if (parts.length > 1) levels += `<h3 class="${TAB}-section-head">${esc(className(item, part.class))}</h3>`;
    for (let n = 0; n <= top; n++) levels += level(levelLabel(n), groups.get(n) ?? []);
    if (missing.length) levels += level(t("PF1ESB.Book.MissingGroup"), missing);
  }

  const pages = cfg.pages ? t("PF1ESB.Book.PagesOf", { used, total: cfg.pages }) : String(used);

  return `<div>
    <div class="${CSS}book-facts">
      <span><strong>${esc(t("PF1ESB.Book.Type"))}</strong> ${esc(sections.map((part) => className(item, part.class)).join(", "))}</span>
      <span><strong>${esc(t("PF1ESB.Book.Spells"))}</strong> ${total}</span>
      <span class="${cfg.pages && used > cfg.pages ? `${CSS}over` : ""}"><strong>${esc(t("PF1ESB.Book.Pages"))}</strong> ${esc(pages)}</span>
    </div>
    ${
      item.actor
        ? `<button type="button" class="${TAB}-open"><i class="fa-solid fa-book-open" inert></i> ${esc(t("PF1ESB.Tab.Open"))}</button>`
        : ""
    }
    <div class="${TAB}-list">${levels}</div>
  </div>`;
}

function activateSpells(app, panel) {
  const item = app.item;

  // Only opens a window, so it works on a sheet that can't be edited too.
  const button = panel.querySelector(`.${TAB}-open`);
  if (button) button.disabled = false;
  button?.addEventListener("click", (event) => {
    event.preventDefault();
    openFromItem(item);
  });

  for (const anchor of panel.querySelectorAll("a[data-uuid]")) {
    anchor.addEventListener("click", async (event) => {
      event.preventDefault();
      const doc = await fromUuid(anchor.dataset.uuid).catch(() => null);
      if (doc) doc.sheet.render({ force: true });
      else ui.notifications.warn("PF1ESB.Source.Missing", { localize: true });
    });
  }
}

/** Give spellbook items a Spells tab of the sheet's own, after Details. */
function declareTab() {
  const sheet = "pf1.applications.item.abstract.PhysicalItemSheetPF.prototype";
  libWrapper.register(
    MODULE_ID,
    `${sheet}._getTabsConfig`,
    function (wrapped, group) {
      const config = wrapped(group);
      if (group !== "primary" || !isSource(this.item)) return config;
      const tabs = [...config.tabs];
      tabs.splice(tabs.findIndex((tab) => tab.id === "details") + 1, 0, { id: TAB, label: "PF1ESB.Source.Tab" });
      return { ...config, tabs };
    },
    "WRAPPER"
  );
  libWrapper.register(
    MODULE_ID,
    `${sheet}._configureRenderParts`,
    function (wrapped, options) {
      const parts = wrapped(options);
      if (isSource(this.item)) parts[TAB] = { template: `${TEMPLATES}/source-tab.hbs`, templates: [], scrollable: [""] };
      return parts;
    },
    "WRAPPER"
  );
}

export function registerSourceSection() {
  declareTab();
  registerSheetSection({
    id: `${MODULE_ID}.source`,
    host: "item",
    part: "advanced",
    when: (app) => isSource(app.item),
    render: renderConfig,
    activate: activateConfig,
  });
  registerSheetSection({
    id: `${MODULE_ID}.source-spells`,
    host: "item",
    part: TAB,
    when: (app) => isSource(app.item),
    render: renderSpells,
    activate: activateSpells,
  });
}
