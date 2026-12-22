/**
 * Data stored before PF1 v12 that its own migration carries over as it was:
 *
 * - The "[Spell rules]" addend this module kept in each level's prepared offset. The bonus is
 *   worked out live now (slot-math.mjs), so a stored one would count twice.
 * - The slot cost of 1 written on every prepared copy. PF1 v12 reads a stored cost as set by
 *   hand, and would charge a spell of an opposition school one slot instead of two.
 *
 * A world is done once, by the active GM, after PF1's migration. Safe to run again.
 */

import { LOG, MODULE_ID } from "./const.mjs";

const DONE = "convertedV12";
const RULE_TERM = /^\d+\[Spell rules\]$/;

/** Top-level `+` addends of a formula. A lone "0" counts as empty. */
export function addends(formula) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const ch of String(formula ?? "")) {
    if (ch === "(" || ch === "[") depth++;
    else if (ch === ")" || ch === "]") depth--;
    if (ch === "+" && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter((s) => s && s !== "0");
}

/** One item's update from its source data, or null. */
export function itemUpdate(source) {
  const update = {};
  if (source.type === "spellcasting") {
    for (const [level, data] of Object.entries(source.system?.levels ?? {})) {
      const terms = addends(data?.preparedFormula);
      const others = terms.filter((term) => !RULE_TERM.test(term));
      if (others.length !== terms.length) update[`system.levels.${level}.preparedFormula`] = others.join(" + ");
    }
  } else if (source.type === "spell" && source.flags?.[MODULE_ID]?.copy && source.system?.slotCost === 1) {
    update["system.slotCost"] = null;
  }
  return Object.keys(update).length ? update : null;
}

async function convertActor(actor) {
  const updates = [];
  for (const item of actor.items) {
    const update = itemUpdate(item._source);
    if (update) updates.push({ _id: item.id, ...update });
  }
  if (updates.length) await actor.updateEmbeddedDocuments("Item", updates, { render: false });
  return updates.length;
}

/** Convert every actor in the world, unlinked tokens included. Returns how many items changed and what failed. */
async function convertWorld() {
  const report = { items: 0, failed: [] };
  const attempt = async (actor) => {
    try {
      report.items += await convertActor(actor);
    } catch (err) {
      report.failed.push(actor.uuid);
      console.error(LOG, "converting older data failed on", actor.uuid, err);
    }
  };
  // World actors first: a token's copy shows its base actor's changes.
  for (const actor of game.actors) await attempt(actor);
  for (const scene of game.scenes) {
    for (const token of scene.tokens) if (!token.actorLink && token.actor) await attempt(token.actor);
  }
  return report;
}

export function registerMigration() {
  game.settings.register(MODULE_ID, DONE, { scope: "world", config: false, type: Boolean, default: false });

  // PF1 announces this once its own migration is over, or wasn't needed.
  Hooks.once("pf1.ready", async () => {
    if (!game.user.isActiveGM || game.settings.get(MODULE_ID, DONE) === true) return;
    // Not migrated after all: wait for the next load.
    if (pf1.migrations.check().need) return;
    const report = await convertWorld();
    if (report.failed.length) {
      return void ui.notifications.error(_loc("PF1ESB.Convert.Failed", { count: report.failed.length }), { permanent: true });
    }
    await game.settings.set(MODULE_ID, DONE, true);
    if (report.items) console.log(LOG, "converted older spellbook data on", report.items, "items");
  });
}
