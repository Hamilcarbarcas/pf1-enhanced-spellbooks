/**
 * Keeps the Spells tab's substitution entries in step when a rule or a spell list
 * changes between preparations. DESIGN.md §15.4.
 */

import { LOG, MODULE_ID } from "./const.mjs";
import { getRuledBooks } from "./books.mjs";
import { isGranted, syncSubstitutions } from "./prepare.mjs";

/** One pending pass per actor. */
const pending = new Map();

/** Settle every book of an actor that takes rules, once things have stopped changing. §34 */
function queue(actor) {
  if (!actor?.isOwner || pending.has(actor.uuid)) return;
  pending.set(
    actor.uuid,
    setTimeout(async () => {
      pending.delete(actor.uuid);
      try {
        for (const bookId of getRuledBooks(actor)) await syncSubstitutions(actor, bookId);
      } catch (err) {
        console.error(LOG, "updating substitution entries failed", err);
      }
    }, 250)
  );
}

const touchesModule = (changed) => foundry.utils.hasProperty(changed ?? {}, `flags.${MODULE_ID}`);

/**
 * Runs on the client that made the change only, so one edit makes one pass. Rules and
 * lists live in this module's flags, on the actor and on its items.
 */
export function registerSubstitutionSync() {
  Hooks.on("updateActor", (actor, changed, options, userId) => {
    if (userId === game.user.id && touchesModule(changed)) queue(actor);
  });
  Hooks.on("updateItem", (item, changed, options, userId) => {
    // A prepared copy's own flags change with every preparation, which settles itself.
    if (userId !== game.user.id || item.type === "spell" || !item.actor) return;
    if (touchesModule(changed) || foundry.utils.hasProperty(changed ?? {}, "system.items")) queue(item.actor);
  });
  // A feature's grant stands in for a copy of the same spell while it is there. §15.4
  for (const hook of ["createItem", "deleteItem"]) {
    Hooks.on(hook, (item, options, userId) => {
      if (userId === game.user.id && item.type === "spell" && item.actor && isGranted(item)) queue(item.actor);
    });
  }
  // A book with no Spellbook is never applied, so opening the sheet catches it up. One
  // client only, or two open sheets would both create the same entries. §34
  Hooks.on("renderActorSheetPF", (app, element, context, options) => {
    if (options.isFirstRender && app.actor?.activeOwner?.isSelf) queue(app.actor);
  });
}
