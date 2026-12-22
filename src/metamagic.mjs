/**
 * Metamagic. This module handles the slot a metamagic costs: the higher level, the
 * name, the prompt, and the cast. What a metamagic does to the spell itself is a script
 * call on its feat, run with a few helpers. DESIGN.md §20.
 */

import { LOG, MODULE_ID } from "./const.mjs";
import { bookData, castsLeft, spellBook, spendSlot } from "./books.mjs";
import { SCRIPT_PREFIX, watchCast } from "./held.mjs";
import {
  checkContext,
  checkMetamagic,
  levelsFor,
  normalizeLevelsIf,
  normalizeOptions,
  normalizeRules,
} from "./metamagic-rules.mjs";

const { DialogV2 } = foundry.applications.api;

const FLAG = "metamagic";
/** The script-call category a metamagic feat's changes to a spell live under. */
export const SCRIPT_CATEGORY = "metamagic";
const COMPONENTS = ["verbal", "somatic", "material", "focus", "divineFocus", "thought", "emotion"];
/** Range steps a metamagic can move a spell along. */
const RANGE_STEPS = ["touch", "close", "medium", "long"];
/** Duration units that have no length to multiply. */
const UNTIMED = new Set(["", "inst", "perm", "spec", "seeText"]);
/** A formula that rolls dice: `2d6`, `(min(10, @cl))d6`, `d4`. */
const DICE = /(?:\d|\)|\b)d\d/i;
/** A distance in area text: the 20 of "20-ft.-radius spread". */
const FEET_TEXT = /\d+(?=[-\s](?:ft|foot|feet)\b)/gi;
/** Unchained action economy equivalents of the classic activation types. */
const UNCHAINED = {
  free: { type: "free", cost: 1 },
  immediate: { type: "reaction", cost: 1 },
  swift: { type: "action", cost: 1 },
  move: { type: "action", cost: 1 },
  standard: { type: "action", cost: 2 },
  full: { type: "action", cost: 3 },
};

const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));
const esc = (text) => foundry.utils.escapeHTML(String(text ?? ""));
const asInt = (value, min = 0) => Math.max(min, Math.floor(Number(value) || 0));

// Before the system's own init, which is when it builds its registries.
Hooks.on("pf1.register.ScriptCalls", (registry) => {
  try {
    registry.register(MODULE_ID, SCRIPT_CATEGORY, {
      itemTypes: ["feat"],
      name: "PF1ESB.Meta.ScriptName",
      info: "PF1ESB.Meta.ScriptInfo",
    });
  } catch (err) {
    console.error(LOG, "registering the metamagic script call failed", err);
  }
});

/** A metamagic's settings with every field present. */
export function normalizeMetamagic(raw) {
  const choice = typeof raw?.choice === "string" ? raw.choice.trim().replace(/[:\s]+/g, "") : "";
  return {
    enabled: raw?.enabled === true,
    // Goes before the spell's name. Blank uses the feat's name without a trailing "Spell".
    label: typeof raw?.label === "string" ? raw.label.trim() : "",
    // Slot levels added.
    levels: asInt(raw?.levels),
    // The caster picks how many levels to add, as with Heighten Spell.
    variable: raw?.variable === true,
    // The spell's own level rises with its slot, so its save DC does too.
    heighten: raw?.heighten === true,
    // Rules a spell must pass, as data the prompt reads before anything runs. §20.10
    requires: normalizeRules(raw?.requires),
    // A cost by spell: the first entry whose rules all pass sets the slot levels. §20.10.5
    levelsIf: normalizeLevelsIf(raw?.levelsIf),
    // Picked in the prompt beside the metamagic, and passed to its script as `option`. §20.11.2
    options: normalizeOptions(raw?.options),
    // Made when the feat was added (Elemental's energy): its own key and label. §20.11.3
    choice,
    choiceLabel: choice && typeof raw?.choiceLabel === "string" ? raw.choiceLabel.trim() : "",
  };
}

/** The metamagic settings stored on an item, enabled or not. */
export function readMetamagic(item) {
  return normalizeMetamagic(item?.flags?.[MODULE_ID]?.[FLAG]);
}

export async function saveMetamagic(item, settings) {
  return item.update({ [`flags.${MODULE_ID}.${FLAG}`]: normalizeMetamagic(settings) });
}

/** What names a metamagic in a preparation: the feat's tag, so it survives the feat being re-added. */
function keyOf(item) {
  return item.system?.tag || pf1.utils.createTag(item.name);
}

/**
 * The metamagics an actor has: every item on it with metamagic settings switched on.
 * A feat with a choice is its own metamagic per choice: key `<tag>-<choice>`, name and
 * label "Elemental (Fire)".
 */
export function getMetamagics(actor) {
  const out = [];
  for (const item of actor?.items ?? []) {
    const settings = readMetamagic(item);
    if (!settings.enabled) continue;
    const tag = keyOf(item);
    const chosen = settings.choice ? ` (${settings.choiceLabel || settings.choice})` : "";
    out.push({
      ...settings,
      tag,
      key: settings.choice ? `${tag}-${settings.choice}` : tag,
      name: `${item.name}${chosen}`,
      label: `${settings.label || item.name.replace(/\s+spell$/i, "")}${chosen}`,
      // The feat itself, for its script calls.
      item,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Resolve a preparation's metamagic list against what the actor has. An entry is a
 * metamagic's key; `key:n` for one that adds a chosen number of levels; then `:option`
 * for one with options (`key:option`, `key:n:option`). Unknown entries are dropped.
 *
 * With the spell, a metamagic whose cost depends on the spell (`levelsIf`) costs what
 * it does for that spell; the spell may be an index entry, which knows its school,
 * subschools, and descriptors. §20.10.5
 *
 * @returns {{meta: object, levels: number, option: string|null}[]}
 */
export function resolveMeta(list, metamagics, spell = null, ctx = null) {
  const out = [];
  for (const entry of list ?? []) {
    const [key, ...rest] = String(entry).split(":");
    const meta = metamagics.find((m) => m.key === key);
    if (!meta) continue;
    const chosen = meta.variable ? rest.shift() : null;
    const wanted = rest.shift() ?? null;
    const option = meta.options?.length ? (meta.options.find((o) => o.key === wanted) ?? meta.options[0]).key : null;
    out.push({ meta, levels: meta.variable ? asInt(chosen, 1) : levelsFor(meta, spell, ctx), option });
  }
  return out;
}

/** Slot levels a metamagic list adds, and how many of those raise the spell's own level. */
export function metaLevels(list, metamagics, spell = null, ctx = null) {
  let added = 0;
  let raised = 0;
  for (const { meta, levels } of resolveMeta(list, metamagics, spell, ctx)) {
    added += levels;
    if (meta.heighten) raised += levels;
  }
  return { added, raised };
}

/** The names shown under a spell for its metamagics. */
export function metaLabels(list, metamagics, spell = null, ctx = null) {
  return resolveMeta(list, metamagics, spell, ctx).map(({ meta, levels, option }) => {
    const name = option ? `${meta.name}, ${meta.options.find((o) => o.key === option)?.label ?? option}` : meta.name;
    return meta.variable ? t("PF1ESB.Meta.Plus", { name, levels }) : name;
  });
}

const times = (formula, factor) => `(${formula}) * ${factor}`;
const actionsOf = (spell) => Object.values(spell?.system?.actions ?? {});
/** Descriptor keys as stored: a list, or a set on a prepared spell. */
const descriptorsOf = (spell) => {
  const raw = spell?.system?.descriptors;
  return [...(raw ?? [])];
};
/** The names area templates had before PF1 v12, still found in metamagic scripts. */
const OLD_SHAPES = { ray: "line", rect: "rectangle" };
const damagesOf = (spell) => actionsOf(spell).flatMap((action) => action.damage?.parts ?? []).filter((part) => part?.formula);
/** Actions that deal hit point damage: any with damage parts, other than healing. */
const harmfulOf = (spell) => actionsOf(spell).filter((action) => action.actionType !== "heal" && action.damage?.parts?.length);

/**
 * Rewrite each dice term of a formula: `change(count, faces)` returns its replacement.
 * The count is the text before the `d` (`2`, `(min(10, @cl))`, `min(5, @cl)`), "1" when
 * there is none.
 */
export function mapDice(formula, change) {
  const text = String(formula);
  const out = [];
  let last = 0;
  for (const match of text.matchAll(/d(\d+)/gi)) {
    const at = match.index;
    const prev = text[at - 1] ?? "";
    let start = at;
    if (prev === ")") {
      let depth = 0;
      for (start = at - 1; start >= 0; start--) {
        if (text[start] === ")") depth++;
        else if (text[start] === "(" && --depth === 0) break;
      }
      if (start < 0) continue;
      while (start > 0 && /[\w.]/.test(text[start - 1])) start--;
    } else if (/\d/.test(prev)) {
      while (start > 0 && /\d/.test(text[start - 1])) start--;
    } else if (/[\w@.]/.test(prev)) {
      // Part of a name, such as @attributes.d20.
      continue;
    }
    if (start < last) continue;
    out.push(text.slice(last, start), String(change(text.slice(start, at) || "1", Number(match[1]))));
    last = at + match[0].length;
  }
  out.push(text.slice(last));
  return out.join("");
}

/** Every dice term at its highest roll. */
export function maximizeDice(formula) {
  return mapDice(formula, (count, faces) => `(${count} * ${faces})`);
}

/**
 * Empower and Maximize marks per damage part, kept beside the formula they started from
 * so the two combine in either order: maximum plus half the normal roll. §20.8
 */
const BOOSTS = new WeakMap();

function renderBoosts({ base, empower, maximize }) {
  if (maximize && empower) return `${maximizeDice(base)} + floor((${base}) * 0.5)`;
  if (maximize) return maximizeDice(base);
  if (empower) return `floor((${base}) * 1.5)`;
  return base;
}

/** Rewrite a part's formula; a boosted part has its base rewritten and its boosts kept. */
function rewrite(part, change) {
  const state = BOOSTS.get(part);
  if (state && part.formula === renderBoosts(state)) {
    state.base = String(change(state.base, part));
    part.formula = renderBoosts(state);
  } else {
    BOOSTS.delete(part);
    part.formula = String(change(part.formula, part));
  }
}

function boost(spell, key) {
  for (const part of damagesOf(spell)) {
    let state = BOOSTS.get(part);
    if (!state || part.formula !== renderBoosts(state)) state = { base: part.formula };
    if (!DICE.test(state.base)) continue;
    state[key] = true;
    BOOSTS.set(part, state);
    part.formula = renderBoosts(state);
  }
}

/**
 * What a metamagic script works with, passed to it as `meta`. Each takes the spell's
 * data (the script's `spell`) and changes it in place, so a script is mostly one line.
 * Kept here so a change to the system's data is answered in one place. §20.2
 */
export const helpers = {
  /** Multiply every timed duration. A fraction of a round or turn rounds down. */
  duration(spell, factor) {
    for (const action of actionsOf(spell)) {
      const { value, units = "" } = action.duration ?? {};
      if (!value || UNTIMED.has(units)) continue;
      const whole = !Number.isInteger(factor) && ["round", "turn"].includes(units);
      action.duration.value = whole ? `floor(${times(value, factor)})` : times(value, factor);
    }
  },

  /**
   * Multiply close, medium, long, and ranges in feet. A named range becomes feet.
   * `feet: false` leaves ranges already in feet alone.
   */
  range(spell, factor, { feet = true } = {}) {
    for (const action of actionsOf(spell)) {
      if (!action.range?.units) continue;
      const named = pf1.config.spellRangeFormulas?.[action.range.units];
      if (named) {
        action.range.value = times(named, factor);
        action.range.units = "ft";
      } else if (feet && action.range.units === "ft" && action.range.value) {
        action.range.value = times(action.range.value, factor);
      }
    }
  },

  /** Move the range up: touch, close, medium, long. */
  rangeSteps(spell, steps = 1) {
    for (const action of actionsOf(spell)) {
      const at = RANGE_STEPS.indexOf(action.range?.units);
      if (at >= 0) action.range.units = RANGE_STEPS[Math.min(RANGE_STEPS.length - 1, at + asInt(steps))];
    }
  },

  /**
   * Multiply the size of every measured template, and the distances in its area text.
   * `types` limits it to those template types ("circle", "cone", "line", "rectangle").
   */
  area(spell, factor, { types = null } = {}) {
    const wanted = types?.map((type) => OLD_SHAPES[type] ?? type);
    for (const action of actionsOf(spell)) {
      const template = action.areaTemplate;
      if (!template?.size || (wanted && !wanted.includes(template.type))) continue;
      template.size = times(template.size, factor);
      if (typeof action.area === "string") {
        action.area = action.area.replace(FEET_TEXT, (n) => String(Math.floor(Number(n) * factor)));
      }
    }
  },

  /**
   * Multiply every damage formula, rounded down. `rolled: true` skips formulas that roll
   * no dice.
   */
  damage(spell, factor, { rolled = false } = {}) {
    for (const part of damagesOf(spell)) {
      if (rolled && !DICE.test(part.formula)) continue;
      rewrite(part, (formula) => `floor(${times(formula, factor)})`);
    }
  },

  /** Rewrite every damage formula with a function of the old one. */
  damageFormula(spell, change) {
    for (const part of damagesOf(spell)) rewrite(part, change);
  },

  /** Increase every damage or healing part that rolls dice by half, bonuses included. */
  empower(spell) {
    boost(spell, "empower");
  },

  /** Maximize every dice term of every damage or healing part. */
  maximize(spell) {
    boost(spell, "maximize");
  },

  /** A dice term rewriter and the maximizer it serves, for formulas other than damage. */
  mapDice,
  maximizeDice,

  /**
   * Add a damage part to every action that deals hit point damage, typed as that
   * action's first part unless `types` is given.
   */
  addDamage(spell, formula, { types = null } = {}) {
    for (const action of harmfulOf(spell)) {
      const first = action.damage.parts[0];
      action.damage.parts.push({ formula: String(formula), types: [...(types ?? first?.types ?? [])] });
    }
  },

  /** Make every action that deals hit point damage deal nonlethal damage. */
  nonlethal(spell) {
    for (const action of harmfulOf(spell)) action.nonlethal = true;
  },

  /** The actions that deal hit point damage: any with damage parts, other than healing. */
  damaging: harmfulOf,

  /** True when the spell has any of these descriptors ("fire", "sonic", ...). */
  hasDescriptor(spell, ...names) {
    const own = descriptorsOf(spell);
    return names.flat().some((name) => own.includes(name));
  },

  /** Give the spell descriptors it lacks, as Apocalyptic Spell adds evil. */
  addDescriptor(spell, ...names) {
    const system = (spell.system ??= {});
    const own = descriptorsOf(spell);
    system.descriptors = [...own, ...names.flat().filter((name) => !own.includes(name))];
  },

  /** The level the spell counts as: its slot level less the levels that don't heighten. */
  spellLevel(spell) {
    return (Number(spell?.system?.level) || 0) + (Number(spell?.system?.slOffset) || 0);
  },

  /**
   * Drop components the spell no longer needs: "verbal", "somatic", "material", "focus",
   * "divineFocus", "thought", "emotion".
   */
  removeComponents(spell, ...names) {
    const components = spell?.system?.components;
    if (!components) return;
    for (const name of names.flat()) {
      if (COMPONENTS.includes(name)) components[name] = name === "divineFocus" ? 0 : false;
    }
  },

  /**
   * Give every action an activation type, such as "swift", at a cost of one. The
   * unchained activation follows where the type has an equivalent.
   */
  activation(spell, type, cost = 1) {
    for (const action of actionsOf(spell)) {
      if (!action.activation) continue;
      action.activation.type = type;
      action.activation.cost = cost;
      const unchained = UNCHAINED[type];
      if (unchained) action.activation.unchained = { ...unchained, cost: unchained.cost * cost };
    }
  },

  /** Add a line to the spell's footnotes, for an effect that is read and not computed. */
  note(spell, text) {
    if (!text || !spell?.system) return;
    (spell.system.notes ??= {})[foundry.utils.randomID()] = { text: String(text), type: "footer" };
  },

  /** Take out the spell's own footnotes whose text passes `test`, a function or a pattern. */
  removeNotes(spell, test) {
    const hit = typeof test === "function" ? test : (text) => test.test(text);
    for (const [id, note] of Object.entries(spell?.system?.notes ?? {})) {
      if (note?.type === "footer" && hit(String(note.text ?? ""))) delete spell.system.notes[id];
    }
  },

  /** The spellcasting profile's data a spell is cast from (`cl.total`, `ability`, ...), or null. */
  book: (actor, spell) => bookData(actor, spellBook(spell)),

  /**
   * Give the spell a script call of its own, run when it is used: "use" (before its card,
   * where `shared.reject = true` calls the card off) or "postUse". `name` is the metamagic's;
   * a held cast drops these, so it doesn't hold or echo again. §20.11.1
   */
  addScript(spell, category, code, name = "") {
    const system = (spell.system ??= {});
    (system.scriptCalls ??= {})[foundry.utils.randomID()] = {
      name: `${SCRIPT_PREFIX}${name}`,
      img: "icons/svg/book.svg",
      type: "script",
      category,
      value: String(code),
    };
  },

  /**
   * Code to run as the spell's cast starts, before the system works out its caster level
   * and DC: `rollData.cl += 1; rollData.dcBonus += 1`. Synchronous, with `actionUse`, `shared`,
   * `rollData`, `item`, `actor`, and `token` in scope. §20.11.1
   */
  addCastScript(spell, code) {
    const path = `flags.${MODULE_ID}.castScripts`;
    foundry.utils.setProperty(spell, path, [...(foundry.utils.getProperty(spell, path) ?? []), String(code)]);
  },

  /** The spell's facts from the database (`flags.pf1-enhanced-spellbooks.facts`), or {}. §20.10.3 */
  facts(spell) {
    return spell?.flags?.[MODULE_ID]?.facts ?? {};
  },

  /** Every action's data, for a script that needs more than the helpers above. */
  actions: actionsOf,
};

/**
 * Apply metamagics to a spell's data, in place.
 *
 * This module's part is the slot: the spell moves up to the level its metamagics need,
 * the system's own level offset keeps its save DC where it was except for levels a
 * heightening metamagic adds, the name gains each label, and a spell changed at
 * casting takes a full round in place of a standard action.
 *
 * Each metamagic's own part follows, as the "Metamagic" script calls on its feat, with
 * `spell` (this data), `levels`, `spontaneous`, `option` (its pick, or null), and `meta`
 * (the helpers) in scope. A script that sets a casting time of its own wins, since it
 * runs last. §20.2
 *
 * Before its script, each metamagic is checked again against the spell as the ones
 * before it left it (Authoritative adds lawful, which Tumultuous refuses). One that fails
 * still applies, since it was picked, and the spell's footnotes name the conflict. §20.10.4
 *
 * @param {object} data            Spell item data: creation data, or `item.toObject()`.
 * @param {string[]} list          Metamagic entries, as stored on a preparation.
 * @param {object[]} metamagics    What the actor has: `getMetamagics(actor)`.
 * @param {object} [options]
 * @param {boolean} [options.spontaneous=false]  Applied at casting.
 * @param {object} [options.ctx]   `checkContext(actor, bookId)`; worked out from the feats' actor if left out.
 * @returns {Promise<{added: number, raised: number, labels: string[]}>} What was applied.
 */
export async function applyMetamagic(data, list, metamagics, { spontaneous = false, ctx = null } = {}) {
  ctx ??= checkContext(metamagics.find((m) => m.item?.actor)?.item.actor, spellBook(data));
  // Costs come from the spell as it was, before any metamagic changed it.
  const labels = metaLabels(list, metamagics, data, ctx);
  const resolved = resolveMeta(list, metamagics, data, ctx);
  const { added, raised } = metaLevels(list, metamagics, data, ctx);
  if (!resolved.length) return { added: 0, raised: 0, labels: [] };

  const system = (data.system ??= {});
  if (spontaneous) {
    for (const action of actionsOf(data)) {
      if (action.activation?.type !== "standard") continue;
      action.activation.type = "full";
      action.activation.unchained = { ...UNCHAINED.full };
    }
  }
  system.level = Math.min(9, (Number(system.level) || 0) + added);
  system.slOffset = (Number(system.slOffset) || 0) - (added - raised);
  data.name = `${resolved.map(({ meta }) => meta.label).join(" ")} ${data.name}`;

  for (const { meta, levels, option } of resolved) {
    const check = checkMetamagic(meta, data, ctx);
    if (!check.ok) helpers.note(data, t("PF1ESB.Meta.Conflict", { name: meta.name, reasons: check.reasons.join(" ") }));
    try {
      await meta.item?.executeScriptCalls?.(SCRIPT_CATEGORY, { spell: data, levels, spontaneous, option, meta: helpers });
    } catch (err) {
      // The spell still takes its slot; only this metamagic's own changes are missing.
      console.error(LOG, `the metamagic script of "${meta.name}" failed`, err);
      ui.notifications?.warn(t("PF1ESB.Meta.ScriptFailed", { name: meta.name }));
    }
  }

  return { added, raised, labels };
}

/**
 * Ask which metamagics to apply. Resolves to the list as a preparation stores it, or
 * null when called off or nothing is picked.
 *
 * With the spell, each metamagic is checked against it: one that fails is greyed with
 * its reason, and ticking it asks first (warn, don't block). One the spell can't answer
 * for is marked, and passes. §20.10.4
 *
 * @param {object[]} metamagics
 * @param {object} options
 * @param {string} options.title
 * @param {(added: number) => string} [options.summary]  A line under the choices, redrawn
 *   as they change: what slot the spell will take.
 * @param {object} [options.spell]  The spell's data, or its index entry.
 * @param {object} [options.ctx]    `checkContext(actor, bookId)`.
 */
export async function chooseMetamagic(metamagics, { title, summary = null, spell = null, ctx = null } = {}) {
  const checks = new Map(metamagics.map((meta) => [meta.key, spell ? checkMetamagic(meta, spell, ctx) : null]));
  const rows = metamagics
    .map((meta) => {
      const check = checks.get(meta.key);
      const key = esc(meta.key);
      const levels = meta.variable
        ? `<input type="number" name="levels.${key}" value="1" min="1" max="9" step="1">`
        : `<span class="pfesb-meta-levels">+${levelsFor(meta, spell, ctx)}</span>`;
      const choices = meta.options?.length
        ? `<select name="option.${key}">${meta.options.map((o) => `<option value="${esc(o.key)}">${esc(o.label)}</option>`).join("")}</select>`
        : "";
      const unsure = check?.unsure.length
        ? ` <i class="fa-solid fa-circle-question pfesb-meta-unsure" data-tooltip="${esc(t("PF1ESB.Meta.Unsure", { what: check.unsure.join("; ") }))}"></i>`
        : "";
      const reason = check && !check.ok ? `<span class="pfesb-meta-reason">${esc(check.reasons.join(" "))}</span>` : "";
      return `<div class="pfesb-meta-row${check && !check.ok ? " pfesb-meta-invalid" : ""}">
        <label class="pfesb-meta-pick">
          <input type="checkbox" name="meta" value="${key}">
          <span class="pfesb-meta-name">${esc(meta.name)}${unsure}</span>
        </label>
        ${choices}
        ${levels}
        ${reason}
      </div>`;
    })
    .join("");

  const read = (form) => {
    const picked = [...form.querySelectorAll('input[name="meta"]:checked')].map((box) => box.value);
    return picked.map((key) => {
      const meta = metamagics.find((m) => m.key === key);
      let entry = meta?.variable ? `${key}:${asInt(form.elements[`levels.${key}`]?.value, 1)}` : key;
      if (meta?.options?.length) entry += `:${form.elements[`option.${key}`]?.value ?? meta.options[0].key}`;
      return entry;
    });
  };

  const list = await DialogV2.prompt({
    classes: ["pfesb-meta"],
    window: { title },
    content: `<div class="pfesb-meta-list">${rows}</div><p class="pfesb-meta-summary"></p>`,
    ok: { label: "PF1ESB.Meta.Confirm", callback: (event, button) => read(button.form) },
    render: (event, dialog) => {
      const form = dialog.element.querySelector("form");
      if (!form) return;
      // A metamagic the spell fails asks before it stays ticked.
      form.addEventListener("change", async (changed) => {
        const box = changed.target;
        if (box?.name !== "meta" || !box.checked) return;
        const meta = metamagics.find((m) => m.key === box.value);
        const check = checks.get(box.value);
        if (!meta || !check || check.ok) return;
        const go = await DialogV2.confirm({
          window: { title: t("PF1ESB.Meta.OverrideTitle") },
          content: `<p>${esc(t("PF1ESB.Meta.OverrideBody", { name: meta.name, reasons: check.reasons.join(" ") }))}</p>`,
          yes: { label: "PF1ESB.Meta.Override" },
          no: { label: "Cancel" },
          rejectClose: false,
        });
        if (!go) {
          box.checked = false;
          box.dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      const line = form.querySelector(".pfesb-meta-summary");
      if (!line || !summary) return;
      const redraw = () => (line.textContent = summary(metaLevels(read(form), metamagics, spell, ctx).added));
      form.addEventListener("change", redraw);
      redraw();
    },
    rejectClose: false,
  });
  return list?.length ? list : null;
}

/**
 * Cast a spell with metamagic applied at casting, for a book that casts from a pool.
 * The changed spell is a throwaway copy of the item, and one use is taken from the
 * level its metamagics raise it to. §20.4
 */
export async function castWithMetamagic(actor, item) {
  const metamagics = getMetamagics(actor);
  const bookId = spellBook(item);
  if (!metamagics.length || !bookData(actor, bookId)) return;

  const base = item.system.level ?? 0;
  const left = (level) => castsLeft(actor, bookId, level);
  const label = (level) => game.i18n.localize(pf1.config.spellLevels?.[level] ?? String(level));
  const spell = item.toObject();
  const ctx = checkContext(actor, bookId);

  const list = await chooseMetamagic(metamagics, {
    title: t("PF1ESB.Meta.CastTitle", { name: item.name }),
    spell,
    ctx,
    summary: (added) => {
      const level = base + added;
      if (level > 9) return t("PF1ESB.Meta.TooHigh");
      return t("PF1ESB.Meta.Slot", { level: label(level), left: left(level) });
    },
  });
  if (!list) return;

  const level = base + metaLevels(list, metamagics, spell, ctx).added;
  if (level > 9) return void ui.notifications.warn("PF1ESB.Meta.TooHigh", { localize: true });
  if (left(level) <= 0) return void ui.notifications.warn(t("PF1ESB.Meta.NoneLeft", { level: label(level) }));

  try {
    const data = spell;
    const { labels } = await applyMetamagic(data, list, metamagics, { spontaneous: true, ctx });
    helpers.note(data, t("PF1ESB.Meta.Footnote", { names: labels.join(", "), level: label(level) }));
    // Flags too: a script may add to them (astora-mod's Buff Delivery entries). §20.9
    const changed = item.clone({ name: data.name, system: data.system, flags: data.flags }, { keepId: true });

    // Free of its own cast: the higher level pays, below. A cast a metamagic held (Delayed,
    // Familiar) calls its card off, and still takes the slot. §20.11.1
    const { result, held } = await watchCast(changed, () => changed.use({ cost: 0 }));
    if (!held && (!result || result.error)) return;

    await spendSlot(actor, bookId, level);
  } catch (err) {
    console.error(LOG, "casting with metamagic failed", err);
  }
}
