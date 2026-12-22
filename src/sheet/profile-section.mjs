/**
 * A Spellbook block on a spellcasting profile's own sheet: which spellbook item the book
 * uses, its known spells, its rules, and how the Spells tab shows it. The values are kept
 * on the actor, not on the profile. DESIGN.md §13.1, §13.3, §14.4, §21.3
 */

import { ACCESS, CSS, LOG, MODULE_ID } from "../const.mjs";
import { bookOverride, getConfig, setOverride, takesRules } from "../books.mjs";
import { eligibleSources, getPrimary, getSources, isAvailable, setPrimary } from "../sources.mjs";
import { knownIndex } from "../borrow.mjs";
import { readRules, readSubs, ruleList, subList } from "../rules.mjs";
import { openKnown } from "../apps/spellbook-window.mjs";
import { openRules } from "../apps/rules-window.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";

const M = `${CSS}profile`;
const t = (key, data) => _loc(key, data);
const esc = (text) => foundry.utils.escapeHTML(String(text ?? ""));

const row = (label, fields) => `
  <div class="form-group">
    <label>${esc(t(label))}</label>
    <div class="form-fields">${fields}</div>
  </div>`;

const button = (action, icon, text) =>
  `<button type="button" data-book-action="${action}"><i class="fa-solid ${icon}" inert></i> ${esc(text)}</button>`;

const checkbox = (key, label, checked) => `
  <div class="form-group stacked">
    <label class="checkbox"><input type="checkbox" data-book-key="${key}"${checked ? " checked" : ""}> ${esc(t(label))}</label>
  </div>`;

function primaryChoice(actor, bookId) {
  const primary = getPrimary(actor, bookId);
  const options = eligibleSources(actor, bookId)
    .map((item) => {
      const name = isAvailable(item) ? item.name : t("PF1ESB.Book.NotCarriedOption", { name: item.name });
      return `<option value="${esc(item.uuid)}"${item === primary ? " selected" : ""}>${esc(name)}</option>`;
    })
    .join("");
  return row(
    "PF1ESB.Book.Item",
    `<select data-book-primary><option value="">${esc(t("PF1ESB.Access.None"))}</option>${options}</select>`
  );
}

function render(app) {
  const actor = app.item.actor;
  const bookId = app.item.system.identifier;
  if (!actor || !takesRules(actor, bookId)) return null;

  const cfg = getConfig(actor, bookId);
  const over = bookOverride(actor, bookId);
  const learned = cfg.managed && cfg.access === ACCESS.learned;
  const rules = readRules(ruleList(actor, bookId)).length + readSubs(subList(actor, bookId)).length;

  return `
    <fieldset class="${M}">
      <legend class="form-header">${esc(t("PF1ESB.Profile.Title"))}</legend>
      ${learned ? primaryChoice(actor, bookId) : ""}
      ${learned ? row("PF1ESB.Known.Label", button("known", "fa-graduation-cap", t("PF1ESB.Known.Edit", { count: knownIndex(actor, bookId).size }))) : ""}
      ${row("PF1ESB.Rules.Label", button("rules", "fa-layer-group", t("PF1ESB.Rules.Edit", { count: rules })))}
      ${cfg.managed ? checkbox("showUnprepared", "PF1ESB.Tab.ShowUnprepared", over.showUnprepared === true) : ""}
      ${cfg.managed && cfg.access === ACCESS.all ? checkbox("autoFavor", "PF1ESB.Tab.AutoFavor", over.autoFavor === true) : ""}
    </fieldset>`;
}

function activate(app, el, { signal }) {
  const actor = app.item.actor;
  const bookId = app.item.system.identifier;

  el.addEventListener(
    "change",
    (event) => {
      const field = event.target;
      if (field.matches("[data-book-primary]")) {
        const item = getSources(actor).find((source) => source.uuid === field.value) ?? null;
        setPrimary(actor, bookId, item).catch((err) => console.error(LOG, "choosing a spellbook failed", err));
      } else if (field.dataset.bookKey) setOverride(actor, bookId, field.dataset.bookKey, field.checked);
    },
    { signal }
  );
  // The buttons only open windows, which check for themselves what may be changed.
  for (const btn of el.querySelectorAll("[data-book-action]")) btn.disabled = false;
  el.addEventListener(
    "click",
    (event) => {
      const action = event.target.closest("[data-book-action]")?.dataset.bookAction;
      if (action === "known") openKnown(actor, bookId);
      else if (action === "rules") openRules(actor, bookId);
    },
    { signal }
  );
}

export function registerProfileSection() {
  const section = registerSheetSection({
    id: `${MODULE_ID}.profile`,
    host: "SpellcastingSheetPF",
    part: "main",
    anchor: ".content",
    position: "beforeend",
    render,
    activate,
  });

  // What it shows is on the actor and its other items, whose changes don't redraw this sheet.
  const refresh = (actor) => {
    for (const profile of actor?.itemTypes?.spellcasting ?? []) {
      for (const app of Object.values(profile.apps)) {
        if (app instanceof pf1.applications.item.SpellcastingSheetPF) section.refresh(app);
      }
    }
  };
  Hooks.on("updateActor", (actor) => refresh(actor));
  for (const hook of ["createItem", "updateItem", "deleteItem"]) {
    Hooks.on(hook, (item) => {
      if (item.type !== "spell") refresh(item.actor);
    });
  }
}
