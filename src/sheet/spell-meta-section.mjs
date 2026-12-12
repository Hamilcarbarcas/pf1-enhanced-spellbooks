/**
 * A Metamagic section on a spell's Advanced tab: the facts the database wrote on it,
 * read-only, and the metamagics it always or never takes. Collapsed by default, since
 * few spells need either. DESIGN.md §20.10.2, §20.10.3
 */

import { CSS, LOG, MODULE_ID } from "../const.mjs";
import { factLines, spellMetaFlag } from "../metamagic-rules.mjs";

const M = `${CSS}spell-meta`;
const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));
const esc = (text) => foundry.utils.escapeHTML(String(text ?? ""));

/** Sheets whose section was left open, so a redraw keeps it open. */
const open = new WeakSet();

/** Every metamagic feat this world can name, `{ key, name }`: world items and Item packs. Read once. */
let known = null;

async function knownMetamagics() {
  if (known) return known;
  const flag = `flags.${MODULE_ID}.metamagic.enabled`;
  const found = new Map();
  const add = (entry) => {
    if (foundry.utils.getProperty(entry, flag) !== true) return;
    const key = entry.system?.tag || pf1.utils.createTag(entry.name);
    if (!found.has(key)) found.set(key, { key, name: entry.name });
  };
  for (const item of game.items ?? []) if (item.type === "feat") add(item);
  for (const pack of game.packs ?? []) {
    if (pack.metadata.type !== "Item") continue;
    try {
      const index = await pack.getIndex({ fields: [flag, "system.tag"] });
      for (const entry of index) if (entry.type === "feat") add(entry);
    } catch (err) {
      console.warn(LOG, `reading metamagic feats from ${pack.collection} failed`, err);
    }
  }
  known = [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
  return known;
}

function picker(field, chosen, choices, editable) {
  const all = new Map(choices.map((choice) => [choice.key, choice.name]));
  // A key the world no longer has stays listed, so it can be seen and removed.
  for (const key of chosen) if (!all.has(key)) all.set(key, key);
  const options = [...all]
    .map(([key, name]) => `<option value="${esc(key)}" ${chosen.includes(key) ? "selected" : ""}>${esc(name)}</option>`)
    .join("");
  return `<multi-select data-field="${field}" ${editable ? "" : "disabled"}>${options}</multi-select>`;
}

async function fill(app, body) {
  const item = app.item;
  const own = spellMetaFlag(item);
  const facts = factLines(item);
  const choices = await knownMetamagics();
  const editable = app.isEditable;
  const factRows = facts.length
    ? facts.map((line) => `<li><strong>${esc(line.label)}:</strong> ${esc(line.value)}</li>`).join("")
    : `<li class="hint">${esc(t("PF1ESB.Meta.NoFacts"))}</li>`;
  body.innerHTML = `
    <h4 data-tooltip="${esc(t("PF1ESB.Meta.FactsHint"))}">${esc(t("PF1ESB.Meta.Facts"))}</h4>
    <ul class="${M}-facts">${factRows}</ul>
    <div class="form-group stacked">
      <label data-tooltip="${esc(t("PF1ESB.Meta.AllowHint"))}">${esc(t("PF1ESB.Meta.Allow"))}</label>
      ${picker("allow", own.allow, choices, editable)}
    </div>
    <div class="form-group stacked">
      <label data-tooltip="${esc(t("PF1ESB.Meta.DenyHint"))}">${esc(t("PF1ESB.Meta.Deny"))}</label>
      ${picker("deny", own.deny, choices, editable)}
    </div>`;
}

function inject(app, html) {
  const item = app.item;
  if (item?.type !== "spell") return;
  const root = html?.[0] ?? html;
  const advanced = root?.querySelector?.('.tab[data-tab="advanced"]');
  if (!advanced || advanced.querySelector(`.${M}`)) return;

  const section = document.createElement("details");
  section.className = M;
  section.innerHTML = `<summary><h3 class="form-header">${esc(t("PF1ESB.Meta.SpellTitle"))}</h3></summary><div class="${M}-body"></div>`;
  (advanced.querySelector(":scope > .flexcol") ?? advanced).append(section);
  const body = section.querySelector(`.${M}-body`);

  // Read only when opened: the first open looks through every Item pack's index.
  const load = () => fill(app, body).catch((err) => console.error(LOG, "spell Metamagic section failed", err));
  section.addEventListener("toggle", () => {
    if (section.open) {
      open.add(app);
      if (!body.childElementCount) load();
    } else open.delete(app);
  });
  if (open.has(app)) section.open = true;

  // Saved here, kept out of the sheet's own submit (no names, and the change stops here).
  section.addEventListener("change", async (event) => {
    event.stopPropagation();
    const field = event.target.closest?.("[data-field]");
    if (!field || !app.isEditable) return;
    const own = spellMetaFlag(item);
    own[field.dataset.field] = [...(field.value ?? [])];
    await item.update({ [`flags.${MODULE_ID}.metamagic`]: own });
  });
}

export function registerSpellMetaSection() {
  Hooks.on("renderItemSheetPF", (app, html) => {
    try {
      inject(app, html);
    } catch (err) {
      console.error(LOG, "spell Metamagic section failed", err);
    }
  });
  // A metamagic feat made or changed this session joins the lists next time.
  for (const hook of ["createItem", "updateItem"]) {
    Hooks.on(hook, (item) => {
      if (item.type === "feat" && !item.parent) known = null;
    });
  }
}
