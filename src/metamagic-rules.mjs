/**
 * Metamagic prerequisites: which spells a metamagic can be applied to. A metamagic's
 * feat carries rules as data (`metamagic.requires`); each rule is a test against the
 * spell, read from what the spell carries and from the facts the database writes on
 * it. A spell can also allow or deny a metamagic by name. DESIGN.md §20.10
 */

import { MODULE_ID } from "./const.mjs";
import { bookData } from "./books.mjs";
import { traitsOf } from "./rules.mjs";
import { mapDice } from "./metamagic.mjs";

/** Facts PF1's data lacks, written on the spell by the pathfinder-db export. §20.10.3 */
const FACTS = "facts";
/** A spell's own word on metamagic: `{ allow: [keys], deny: [keys] }`. */
const SPELL_FLAG = "metamagic";

/** Rounds in one of each duration unit, for a test's least duration. */
const ROUNDS = { turn: 1, round: 1, minute: 10, hour: 600, day: 14400, month: 432000, year: 5256000 };
const TIMED = new Set(Object.keys(ROUNDS));
/** A formula that rolls dice. */
const DICE = /(?:\d|\)|\b)d\d/i;

const COMPONENT_VALUES = ["verbal", "somatic", "material", "focus", "divineFocus", "thought", "emotion"];
const SAVE_TYPES = ["fort", "ref", "will"];
const SAVE_EFFECTS = ["negates", "half", "partial"];
const AREA_FORMS = ["burst", "emanation", "spread"];
const AREA_SHAPES = ["radius", "cone", "line", "cylinder", "cube", "square"];
const TARGET_KINDS = ["self", "creature", "creatures", "object", "area", "effect"];
const TARGET_TAGS = ["willing", "living", "undead", "humanoid", "animal", "touched"];
/** A template's type, read as an area's shape when the spell has no facts. */
const TEMPLATE_SHAPES = { circle: "radius", cone: "cone", line: "line", rectangle: "square" };
/** Words in a spell's area or effect line, read when the spell has no facts. */
const AREA_WORDS = new RegExp(`\\b(${[...AREA_FORMS, ...AREA_SHAPES].join("|")})\\b`, "gi");
/** Mythic is out (§20.12). */
export const THEMES = ["fog", "movement", "morale", "restorative", "lightArea", "darknessArea", "lifeDrain", "apart30"];

const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));
const lowerAll = (list) => (list ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean);
const label = (table, key) => game.i18n.localize(table?.[key] ?? key);

/**
 * Every test a rule can name: the values it offers in the editor, as `{ key: label }`,
 * and whether it takes a least duration. A test without values is a plain yes or no.
 */
export const TESTS = {
  descriptor: { values: () => pf1.config.spellDescriptors },
  school: { values: () => pf1.config.spellSchools },
  subschool: { values: () => pf1.config.spellSubschools },
  component: { values: () => local("Component", COMPONENT_VALUES) },
  damage: {},
  dice: {},
  cappedDice: {},
  save: { values: () => ({ any: "PF1ESB.Meta.Values.any", ...saveLabels(), ...local("Save", [...SAVE_EFFECTS, "harmless"]) }) },
  sr: {},
  range: { values: () => pf1.config.distanceUnits },
  duration: { values: () => local("Duration", ["instantaneous", "permanent", "timed", "concentration"]), min: true },
  castingTime: { values: () => pf1.config.abilityActivationTypes },
  area: { values: () => ({ any: "PF1ESB.Meta.Values.any", ...local("Area", [...AREA_FORMS, ...AREA_SHAPES, "point"]) }) },
  target: { values: () => local("Target", [...TARGET_KINDS, ...TARGET_TAGS]) },
  attack: { values: () => local("Attack", ["ray", "rangedTouch", "meleeTouch"]) },
  theme: { values: () => local("Theme", THEMES) },
  class: { text: true },
};

function local(group, keys) {
  return Object.fromEntries(keys.map((key) => [key, `PF1ESB.Meta.Values.${group}.${key}`]));
}

function saveLabels() {
  return Object.fromEntries(SAVE_TYPES.map((key) => [key, pf1.config.savingThrows[key].label]));
}

/** A rule with every field present. Unknown tests are dropped by the caller. */
export function normalizeRule(raw) {
  const test = TESTS[raw?.test] ? raw.test : "descriptor";
  const values = (Array.isArray(raw?.values) ? raw.values : typeof raw?.values === "string" ? raw.values.split(",") : [])
    .map((v) => String(v).trim())
    .filter(Boolean);
  const min = Math.floor(Number(raw?.min) || 0);
  return { test, values: [...new Set(values)], not: raw?.not === true, min: TESTS[test].min && min > 0 ? min : 0 };
}

export function normalizeRules(list) {
  return (Array.isArray(list) ? list : []).filter((rule) => TESTS[rule?.test]).map(normalizeRule);
}

/** `levelsIf` entries: `{ rules, levels }`, the first whose rules all pass sets the cost. */
export function normalizeLevelsIf(list) {
  return (Array.isArray(list) ? list : [])
    .map((entry) => ({ rules: normalizeRules(entry?.rules), levels: Math.max(0, Math.floor(Number(entry?.levels) || 0)) }))
    .filter((entry) => entry.rules.length);
}

/** `options`: `[{ key, label }]`, picked in the prompt and passed to the script. §20.11.2 */
export function normalizeOptions(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .map((option) => ({ key: String(option?.key ?? "").trim(), label: String(option?.label ?? "").trim() }))
    .filter((option) => option.key && !option.key.includes(":") && !seen.has(option.key) && seen.add(option.key))
    .map((option) => ({ ...option, label: option.label || option.key }));
}

/* -------------------------------------------- */
/*  Reading the spell                           */
/* -------------------------------------------- */

/** A compendium index entry, which knows only some of its spell's fields. A document or its data has them all. */
const isIndexEntry = (spell) => !!spell?.uuid && !spell.documentName;
/** A spell's actions, or null for an index entry. The system stores a spell with none without the field. */
const actionsOf = (spell) => (spell?.system?.actions || !isIndexEntry(spell) ? Object.values(spell?.system?.actions ?? {}) : null);
const factsOf = (spell) => spell?.flags?.[MODULE_ID]?.[FACTS] ?? null;

/**
 * What a check needs besides the spell: the caster's roll data, for a duration's length,
 * and the spellbook's class.
 *
 * @param {Actor} actor
 * @param {string} bookId
 */
export function checkContext(actor, bookId) {
  const book = bookData(actor, bookId);
  let rollData = {};
  try {
    rollData = actor?.getRollData?.() ?? {};
  } catch {
    rollData = {};
  }
  rollData = { ...rollData, cl: book?.cl?.total ?? rollData.cl ?? 0 };
  return { actor, bookId, book, rollData, className: book?.class ?? "" };
}

/** The least number of rounds a duration lasts, or null when it can't be worked out. */
function leastRounds(duration, rollData) {
  const per = ROUNDS[duration?.units];
  if (!per || !duration.value) return null;
  try {
    const formula = Roll.replaceFormulaData(String(duration.value), { ...rollData, sl: rollData.sl ?? 0 }, { missing: 0 });
    const least = mapDice(formula, (count) => `(${count})`);
    const value = Roll.safeEval(least);
    return Number.isFinite(value) ? Math.floor(value * per) : null;
  } catch {
    return null;
  }
}

/** The save's effect: the database's facts first, then the save line's text. */
function saveEffects(spell, actions) {
  const fact = factsOf(spell)?.save?.effect;
  if (fact) return [fact].flat().map(String);
  const out = new Set();
  for (const action of actions ?? []) {
    const text = String(action.save?.description ?? "").toLowerCase();
    for (const effect of SAVE_EFFECTS) if (text.includes(effect)) out.add(effect);
  }
  return [...out];
}

/** Split values into groups that each must match: `{ groupName: [values] }`, empty groups dropped. */
function grouped(values, groups) {
  const out = {};
  for (const value of values) {
    const group = Object.entries(groups).find(([, keys]) => keys.includes(value))?.[0];
    if (group) (out[group] ??= []).push(value);
  }
  return out;
}

/** True when any value of one list is in the other; null when the other is unknown. */
const anyOf = (wanted, have) => (have == null ? null : wanted.some((value) => have.includes(value)));

/**
 * Whether several groups all match: false as soon as one fails, null if one can't tell
 * and none failed.
 */
function allGroups(results) {
  if (results.includes(false)) return false;
  return results.includes(null) ? null : true;
}

/**
 * Each test: `(values, spell, actions, ctx, rule)` to true, false, or null for can't
 * tell. `actions` is null for a spell known only by its index entry.
 */
const CHECKS = {
  descriptor: (values, spell) => anyOf(lowerAll(values), traitsOf(spell).descriptors),
  school: (values, spell) => anyOf(lowerAll(values), [traitsOf(spell).school]),
  subschool: (values, spell) => anyOf(lowerAll(values), traitsOf(spell).subschools),

  component(values, spell) {
    const components = spell?.system?.components;
    if (!components) return isIndexEntry(spell) ? null : false;
    return values.some((name) => (name === "divineFocus" ? Number(components[name]) > 0 : components[name] === true));
  },

  damage: (values, spell, actions) =>
    actions && actions.some((action) => action.actionType !== "heal" && action.damage?.parts?.some((part) => part?.formula)),

  dice: (values, spell, actions) =>
    actions && actions.some((action) => action.damage?.parts?.some((part) => DICE.test(part?.formula ?? ""))),

  /** A dice count capped by caster level, as `min(10, @cl)d6`: what Intensified raises. */
  cappedDice(values, spell, actions) {
    if (!actions) return null;
    let found = false;
    for (const part of actions.flatMap((action) => action.damage?.parts ?? [])) {
      mapDice(part?.formula ?? "", (count) => {
        if (/min\s*\(/.test(count) && count.includes("@cl")) found = true;
        return count;
      });
    }
    return found;
  },

  save(values, spell, actions) {
    if (!actions) return null;
    const saving = actions.filter((action) => action.save?.type);
    if (!saving.length) return false;
    const groups = grouped(values, { any: ["any"], type: SAVE_TYPES, effect: SAVE_EFFECTS, harmless: ["harmless"] });
    const effects = saveEffects(spell, saving);
    return allGroups([
      groups.type ? anyOf(groups.type, saving.map((action) => action.save.type)) : true,
      groups.effect ? (effects.length ? anyOf(groups.effect, effects) : null) : true,
      // PF1's flag, or the save line's own "(harmless)", which the data often keeps instead.
      groups.harmless ? saving.some((action) => action.save.harmless === true || /harmless/i.test(action.save.description ?? "")) : true,
    ]);
  },

  // The database's word first; then the spell's own, where only a no is stored. An index
  // entry can't tell.
  sr(values, spell, actions) {
    const fact = factsOf(spell)?.sr;
    if (typeof fact === "boolean") return fact;
    return actions ? spell.system.sr !== false : null;
  },

  range: (values, spell, actions) => actions && anyOf(values, actions.map((action) => action.range?.units ?? "")),

  duration(values, spell, actions, ctx, rule) {
    if (!actions?.length) return null;
    const kinds = new Set();
    for (const action of actions) {
      const { units = "", value = "", concentration } = action.duration ?? {};
      if (concentration) kinds.add("concentration");
      if (units === "inst") kinds.add("instantaneous");
      else if (units === "perm") kinds.add("permanent");
      else if (TIMED.has(units)) kinds.add("timed");
      else if (units === "spec" || units === "seeText") {
        // "1 round/level; see text": read the words.
        const text = String(value).toLowerCase();
        if (/\b(rounds?|minutes?|hours?|days?)\b/.test(text)) kinds.add("timed");
        if (/instantaneous/.test(text)) kinds.add("instantaneous");
        if (/permanent/.test(text)) kinds.add("permanent");
        if (/concentration/.test(text)) kinds.add("concentration");
      }
    }
    const kindOk = values.length ? (kinds.size ? values.some((value) => kinds.has(value)) : null) : true;
    if (kindOk === false || !rule.min) return kindOk;
    const rounds = actions.map((action) => leastRounds(action.duration, ctx?.rollData ?? {})).filter((n) => n != null);
    if (!rounds.length) return null;
    return Math.max(...rounds) >= rule.min ? kindOk : false;
  },

  castingTime: (values, spell, actions) => actions && anyOf(values, actions.map((action) => action.activation?.type ?? "")),

  area(values, spell, actions) {
    const facts = factsOf(spell);
    const template = actions?.find((action) => action.areaTemplate?.type)?.areaTemplate ?? null;
    // Without facts, the words of the area and effect lines: "20-ft.-radius spread".
    const words = new Set(
      (actions ?? []).flatMap((action) => [...`${action.area ?? ""} ${action.effect ?? ""}`.matchAll(AREA_WORDS)].map((m) => m[1].toLowerCase()))
    );
    const area = facts?.area ?? {
      form: AREA_FORMS.find((form) => words.has(form)) ?? null,
      shape: AREA_SHAPES.find((shape) => words.has(shape)) ?? null,
    };
    const has = actions || facts ? !!(area.form || area.shape || facts?.target === "area" || template) : null;
    if (has === false) return false;
    const groups = grouped(values, { any: ["any"], form: AREA_FORMS, shape: AREA_SHAPES, point: ["point"] });
    const shape = area.shape ?? (template ? TEMPLATE_SHAPES[template.type] : null);
    return allGroups([
      has,
      groups.form ? (area.form ? groups.form.includes(area.form) : null) : true,
      groups.shape ? (shape ? groups.shape.includes(shape) : null) : true,
      groups.point ? (area.centered ? area.centered === "point" || area.centered === "any" : null) : true,
    ]);
  },

  target(values, spell, actions) {
    const facts = factsOf(spell);
    let kind = facts?.target ?? null;
    if (!kind && actions?.length) kind = targetFromText(actions);
    const tags = facts ? lowerAll(facts.targetTags) : null;
    const groups = grouped(values, { kind: TARGET_KINDS, tags: TARGET_TAGS });
    return allGroups([
      groups.kind ? (kind ? groups.kind.includes(kind) : null) : true,
      groups.tags ? (tags ? groups.tags.some((tag) => tags.includes(tag)) : null) : true,
    ]);
  },

  attack(values, spell, actions) {
    if (!actions) return null;
    const types = actions.map((action) => action.actionType);
    const results = values.map((value) => {
      if (value === "rangedTouch") return types.includes("rsak");
      if (value === "meleeTouch") return types.includes("msak");
      if (value === "ray") {
        if (!types.includes("rsak")) return false;
        const effect = factsOf(spell)?.effect ?? actions.map((action) => action.effect).join(" ");
        return effect ? /\brays?\b/i.test(effect) : null;
      }
      return false;
    });
    return results.includes(true) ? true : results.includes(null) ? null : false;
  },

  theme(values, spell) {
    const themes = factsOf(spell)?.themes;
    if (!themes) return null;
    return values.some((value) => themes[value]);
  },

  class: (values, spell, actions, ctx) => (ctx?.className ? lowerAll(values).includes(ctx.className.toLowerCase()) : null),
};

/**
 * A target kind from the spell's own lines, for a spell without facts: personal range is
 * you; "one humanoid creature" one creature; "up to one creature/level" creatures. Else
 * null, which can't tell.
 */
function targetFromText(actions) {
  if (actions.every((action) => action.range?.units === "personal")) return "self";
  const text = actions.map((action) => action.target?.value ?? "").join("; ").toLowerCase().trim();
  if (!text || /\bor\b|\band\b|;/.test(text)) return null;
  if (/^you$/.test(text)) return "self";
  if (/creatures\b|\/level|per level|\bup to\b|\btwo\b|\bthree\b/.test(text) && /creature/.test(text)) return "creatures";
  if (/^(one|a|an)\b.*\b(creature|humanoid|animal|undead|person|ally)\b/.test(text) || /^(willing |living )?creature touched$/.test(text)) return "creature";
  return null;
}

/** One rule against a spell: true, false, or null when the spell's data can't tell. */
export function checkRule(rule, spell, ctx = null) {
  const check = CHECKS[rule.test];
  if (!check) return null;
  const values = rule.values ?? [];
  // A test that takes values and names none can't fail: an unfinished rule.
  if (TESTS[rule.test].values && !values.length && !rule.min) return true;
  let result;
  try {
    result = check(values, spell, actionsOf(spell), ctx, rule);
  } catch {
    result = null;
  }
  if (result == null) return null;
  return rule.not ? !result : !!result;
}

/** The words for a rule, as "descriptor: fire or cold". */
export function ruleText(rule) {
  const name = t(`PF1ESB.Meta.Test.${rule.test}`);
  const table = TESTS[rule.test]?.values?.() ?? null;
  const parts = rule.values.map((value) => (table ? label(table, value) : value));
  const list = new Intl.ListFormat(game.i18n.lang, { type: "disjunction" }).format(parts);
  let text = parts.length ? `${name}: ${list}` : name;
  if (rule.min) text += `, ${t("PF1ESB.Meta.AtLeastRounds", { rounds: rule.min })}`;
  return text;
}

/** Why a rule fails: "Needs descriptor: fire." or "Not for descriptor: lawful." */
export function ruleReason(rule) {
  return t(rule.not ? "PF1ESB.Meta.NotFor" : "PF1ESB.Meta.Needs", { what: ruleText(rule) });
}

/** A spell's own allow and deny lists. */
export function spellMetaFlag(spell) {
  const raw = spell?.flags?.[MODULE_ID]?.[SPELL_FLAG] ?? {};
  const list = (value) => (Array.isArray(value) ? value.map(String).filter(Boolean) : []);
  return { allow: list(raw.allow), deny: list(raw.deny) };
}

/** Whether a spell's list names a metamagic: by its key, or by its feat's tag for any of its choices. */
const names = (list, meta) => list.includes(meta.key) || (meta.tag && list.includes(meta.tag));

/**
 * Check a metamagic against a spell.
 *
 * @param {object} meta     One of `getMetamagics(actor)`.
 * @param {object} spell    Spell data (`toObject()`), or an index entry, which can answer fewer tests.
 * @param {object} [ctx]    `checkContext(actor, bookId)`.
 * @returns {{ok: boolean, unsure: string[], reasons: string[], by: "allow"|"deny"|null}}
 *   `ok` false with `reasons` when a rule fails; `unsure` names rules the spell can't answer.
 */
export function checkMetamagic(meta, spell, ctx = null) {
  const own = spellMetaFlag(spell);
  if (names(own.deny, meta)) return { ok: false, unsure: [], reasons: [t("PF1ESB.Meta.SpellDenies")], by: "deny" };
  if (names(own.allow, meta)) return { ok: true, unsure: [], reasons: [], by: "allow" };
  const reasons = [];
  const unsure = [];
  for (const rule of meta.requires ?? []) {
    const result = checkRule(rule, spell, ctx);
    if (result === false) reasons.push(ruleReason(rule));
    else if (result == null) unsure.push(ruleText(rule));
  }
  return { ok: !reasons.length, unsure, reasons, by: null };
}

/** Slot levels a metamagic adds to this spell: the first `levelsIf` whose rules all pass, else its own. */
export function levelsFor(meta, spell, ctx = null) {
  if (!spell) return meta.levels;
  for (const entry of meta.levelsIf ?? []) {
    if (entry.rules.every((rule) => checkRule(rule, spell, ctx) === true)) return entry.levels;
  }
  return meta.levels;
}

/** The facts a spell carries, as label and value lines, for its sheet. */
export function factLines(spell) {
  const facts = factsOf(spell);
  if (!facts) return [];
  const lines = [];
  const table = (group) => (key) => t(`PF1ESB.Meta.Values.${group}.${key}`);
  const add = (labelKey, value) => value && lines.push({ label: t(labelKey), value });
  add("PF1ESB.Meta.Test.target", [facts.target && table("Target")(facts.target), ...lowerAll(facts.targetTags).map(table("Target"))].filter(Boolean).join(", "));
  const area = facts.area ?? {};
  add("PF1ESB.Meta.Test.area", [area.form, area.shape].filter(Boolean).map(table("Area")).join(", ") + (area.centered ? ` (${area.centered})` : ""));
  add("PF1ESB.Meta.Fact.effect", facts.effect);
  if (typeof facts.sr === "boolean") add("PF1ESB.Meta.Test.sr", t(facts.sr ? "PF1.Yes" : "PF1.No"));
  add("PF1ESB.Meta.Fact.saveEffect", [facts.save?.effect].flat().filter(Boolean).map(table("Save")).join(", "));
  add(
    "PF1ESB.Meta.Test.theme",
    Object.entries(facts.themes ?? {})
      .filter(([, value]) => value)
      .map(([key, value]) => (typeof value === "number" && value > 1 ? `${table("Theme")(key)} ${value}` : table("Theme")(key)))
      .join(", ")
  );
  return lines;
}
