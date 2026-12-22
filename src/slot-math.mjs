/**
 * What this module adds to the system's own count of spells per level, and two counts of
 * PF1 v12.1 it puts right. Everything here is worked out as an actor is prepared, so
 * nothing is stored. DESIGN.md §14.7
 */

import { LOG, MODULE_ID } from "./const.mjs";
import { modeOf, takesRules } from "./books.mjs";
import { knownBonus } from "./rules.mjs";

/** Spells a hybrid book's rules add to each level it can cast, so the sheet agrees with the Prepare window. */
export function addRuleBonus(book, bonus) {
  if (!(bonus > 0)) return;
  for (const [level, data] of Object.entries(book.levels)) {
    if (level === "0" || !Number.isFinite(data.preparation?.max)) continue;
    data.preparation.max += bonus;
    data.preparation.total += bonus;
  }
}

/**
 * Domain and school spells past their own slots spill into ordinary ones. PF1 adds the whole
 * overflow again for each spell after the first, so three such spells count as three extra
 * slots where there are two.
 */
export function fixOverflow(book) {
  for (const data of Object.values(book.levels)) {
    const counted = data.domain?.transferred;
    if (!(counted > 0)) continue;
    const extra = counted - Math.max(0, data.domain.used - data.domain.max);
    if (!(extra > 0)) continue;
    data.domain.transferred -= extra;
    data.slots.transferred -= extra;
    if (book.isPrepared) data.preparation.used -= extra;
  }
}

/**
 * On a book that knows its spells, PF1 counts bonus spells marked as domain or school spells
 * against the spells known, though it sets them their own number.
 */
export function fixKnown(book, spells) {
  if (book.isPrepared) return;
  for (const [level, data] of Object.entries(book.levels)) {
    const own = Math.max(0, Number(data.known?.domain) || 0);
    if (!own || !data.known.used) continue;
    const marked = spells.filter(
      ({ system }) => system.domain === true && !system.atWill && system.preparation.max > 0 && system.level === Number(level)
    ).length;
    data.known.used -= Math.min(marked, own);
  }
}

export function registerSlotMath() {
  libWrapper.register(
    MODULE_ID,
    "pf1.models.item.SpellcastingModel.prototype.finalizeData",
    function (wrapped, ...args) {
      const result = wrapped(...args);
      try {
        const { actor, identifier } = this;
        fixOverflow(this);
        fixKnown(this, this.items);
        if (modeOf(this) === "hybrid" && takesRules(actor, identifier)) addRuleBonus(this, knownBonus(actor, identifier));
      } catch (err) {
        console.error(LOG, "counting spells per level failed", err);
      }
      return result;
    },
    "WRAPPER"
  );

  // An at-will spell has nothing prepared, and PF1 refuses any spell with nothing prepared.
  Hooks.on("pf1.action.shared.init", (action, useOptions) => {
    const item = action.item;
    if (item?.type === "spell" && item.system.atWill) useOptions.ignore = { ...useOptions.ignore, prepared: true };
  });
}
