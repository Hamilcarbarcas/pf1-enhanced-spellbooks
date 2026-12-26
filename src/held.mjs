/**
 * Held casts: a cast kept for later. Echoing, Delayed, Contingent, and Familiar each leave
 * one. A held cast is a copy of the spell as it was cast (its metamagic applied, its book,
 * so its caster level and DC are the caster's), at will so using it spends nothing, gone
 * after its one use, and swept when it expires: at a world time, or at the next rest.
 *
 * Cast scripts live here too: code a metamagic leaves on its copy that runs as the cast
 * starts, before the system works out the caster level and DC (Tenebrous). DESIGN.md §20.11.1
 */

import { CSS, LOG, MODULE_ID } from "./const.mjs";

const FLAG = "held";
const CAST_SCRIPTS = "castScripts";
/** The flags a prepared copy and a spell's marks carry (prepare.mjs); a held cast must not look like either. */
const COPY_FLAGS = ["copy", "marks"];
/** Script calls a metamagic added carry this name prefix; a held cast drops them, so it doesn't hold again. */
export const SCRIPT_PREFIX = "Metamagic: ";

const t = (key, data) => (data ? game.i18n.format(key, data) : game.i18n.localize(key));

/** The cast `castWithMetamagic` has under way: its throwaway copy, and whether that cast was held. */
let casting = null;

/** Run a cast-time copy's use with the held state watched. Returns whether it was held. */
export async function watchCast(item, use) {
  casting = { item, held: false };
  try {
    const result = await use();
    return { result, held: casting.held };
  } finally {
    casting = null;
  }
}

/** A held cast's settings, or null for an ordinary spell. */
export function heldOf(item) {
  const held = item?.flags?.[MODULE_ID]?.[FLAG];
  return held?.kind ? held : null;
}

/**
 * Make a held cast on an actor.
 *
 * @param {Actor} actor
 * @param {object} data            Spell data: usually `item.toObject()` of the cast.
 * @param {object} options
 * @param {string} options.kind    echo, delayed, contingent, familiar, or another word.
 * @param {number} [options.expires]   World time (seconds) it goes at.
 * @param {boolean} [options.rest]     Goes at the actor's next rest.
 * @param {string} [options.activation]  Casting time it takes when used ("standard").
 * @param {string} [options.label]   Shown on its row, such as the familiar's name.
 * @param {string[]} [options.targets]  Actor uuids it was cast at.
 * @param {{item: Item, shared: object}} [options.pay]  The cast this replaces, paid here since a held
 *   cast's card is called off and the system spends nothing.
 * @returns {Promise<Item|null>}
 */
export async function holdCast(actor, data, { kind, expires = null, rest = false, activation = null, label = "", targets = [], pay = null } = {}) {
  if (!actor || !kind) return null;
  data = foundry.utils.deepClone(data);
  delete data._id;
  const system = (data.system ??= {});
  system.atWill = true;
  system.domain = false;
  // Its one use is the cast: no slot, no Combat-tab or quick-bar default carried over.
  system.preparation = { ...(system.preparation ?? {}), value: 0, max: 0 };
  system.scriptCalls = Object.fromEntries(
    Object.entries(system.scriptCalls ?? {}).filter(([, call]) => !String(call.name ?? "").startsWith(SCRIPT_PREFIX))
  );
  system.scriptCalls[foundry.utils.randomID()] = {
    name: t("PF1ESB.Held.ScriptName"),
    img: "icons/svg/clockwork.svg",
    type: "script",
    category: "postUse",
    value: `await game.modules.get("${MODULE_ID}")?.api?.spendHeld?.(item);`,
  };
  if (activation) {
    for (const action of Object.values(system.actions ?? {})) {
      if (!action.activation) continue;
      action.activation.type = activation;
      action.activation.cost = 1;
    }
  }
  const flags = (data.flags ??= {});
  const own = (flags[MODULE_ID] ??= {});
  for (const key of COPY_FLAGS) delete own[key];
  delete flags["pf1-enhanced-links"]?.grantParent;
  own[FLAG] = { kind, expires, rest, label, targets, at: game.time.worldTime };

  if (pay) await payFor(pay);
  let created = null;
  try {
    [created] = await actor.createEmbeddedDocuments("Item", [data]);
    track(actor);
  } catch (err) {
    console.error(LOG, "making a held cast failed", err);
  }
  return created ?? null;
}

/** Spend the slot of a cast that was held: the system's own spending never ran. */
async function payFor({ item, shared }) {
  if (casting && casting.item === item) {
    casting.held = true;
    return;
  }
  const actor = item?.actor;
  if (!actor || actor.items.get(item.id) !== item) return;
  const cost = shared?.rollData?.chargeCost ?? 1;
  if (cost) await item.addCharges(-cost);
}

/** A held cast's one use is over. */
export async function spendHeld(item) {
  if (!heldOf(item) || !item.isOwner) return;
  await item.delete();
}

/**
 * The held casts an actor has, optionally of one kind.
 * @returns {Item[]}
 */
export function getHeld(actor, kind = null) {
  return (actor?.itemTypes?.spell ?? []).filter((spell) => {
    const held = heldOf(spell);
    return held && (!kind || held.kind === kind);
  });
}

/**
 * Contingent Spell's trigger, from the buff it put on its target: use the caster's held
 * cast on the buff's bearer, then end the buff. Using it is the caster's, so only the GM
 * or the caster's owner can; anyone else is told to ask the GM. §20.11.3
 *
 * @param {Item} buff  The "Contingent Spell" buff, on its bearer.
 */
export async function triggerContingent(buff) {
  const bearer = buff?.actor;
  const caster = game.astoraMod?.buffDelivery?.sourceActorOf?.(buff) ?? null;
  if (!bearer || !caster) return void ui.notifications.warn("PF1ESB.Held.NoCaster", { localize: true });
  // Targets are recorded as their tokens' actors, so an unlinked token matches itself only.
  const held = getHeld(caster, "contingent")
    .filter((spell) => (heldOf(spell).targets ?? []).includes(bearer.uuid))
    .sort((a, b) => (heldOf(b).at ?? 0) - (heldOf(a).at ?? 0))[0];
  if (!held) return void ui.notifications.warn(t("PF1ESB.Held.NoContingent", { caster: caster.name }));
  if (!held.isOwner) return void ui.notifications.warn(t("PF1ESB.Held.AskGM", { caster: caster.name }));
  const token = bearer.getActiveTokens?.()[0] ?? null;
  if (token) token.setTarget(true, { releaseOthers: true });
  const result = await held.use({ skipDialog: true });
  if (result && !result.error && buff.isOwner) await buff.delete();
}

/* -------------------------------------------- */
/*  Expiry                                      */
/* -------------------------------------------- */

/** Actors that may hold a cast, by uuid, so the clock doesn't search every actor. */
const holders = new Set();

/** Whether an unlinked token could hold a cast, read without building its actor. */
export function mayHold(token) {
  if (!token.isLazyDelta) return !!token.actor;
  if (token._source.delta?.items?.some(heldOf)) return true;
  return getHeld(token.baseActor).length > 0;
}

function track(actor) {
  if (actor?.uuid) holders.add(actor.uuid);
}

const isSweeper = () => game.users.activeGM?.isSelf === true;

async function sweep(worldTime) {
  for (const uuid of [...holders]) {
    const actor = fromUuidSync(uuid);
    const held = getHeld(actor);
    if (!held.length) {
      holders.delete(uuid);
      continue;
    }
    const gone = held.filter((spell) => {
      const expires = heldOf(spell).expires;
      return typeof expires === "number" && expires <= worldTime;
    });
    if (gone.length) {
      await actor.deleteEmbeddedDocuments("Item", gone.map((spell) => spell.id)).catch((err) => console.error(LOG, "sweeping held casts failed", err));
    }
  }
}

/* -------------------------------------------- */
/*  Cast scripts                                */
/* -------------------------------------------- */

/**
 * Run the cast scripts a metamagic left on the spell, as the cast starts: after the roll
 * data is built and before attacks, damage, and the save DC are worked out from it. They
 * run synchronously, with `actionUse`, `shared`, `rollData`, `item`, `actor`, and `token`.
 */
function runCastScripts(actionUse) {
  const item = actionUse?.item;
  const codes = item?.flags?.[MODULE_ID]?.[CAST_SCRIPTS];
  if (!Array.isArray(codes) || !codes.length) return;
  const shared = actionUse.shared;
  const scope = { actionUse, shared, rollData: shared.rollData, item, actor: item.actor, token: actionUse.token ?? shared.token ?? null };
  for (const code of codes) {
    try {
      new Function(...Object.keys(scope), code)(...Object.values(scope));
    } catch (err) {
      console.error(LOG, `a cast script on "${item.name}" failed`, err);
    }
  }
}

/* -------------------------------------------- */
/*  Sheet                                       */
/* -------------------------------------------- */

/** What a held cast's row says: its kind, its label, and the time it has left. */
export function heldText(item) {
  const held = heldOf(item);
  if (!held) return "";
  const kind = game.i18n.has(`PF1ESB.Held.Kind.${held.kind}`) ? t(`PF1ESB.Held.Kind.${held.kind}`) : held.kind;
  const parts = [kind];
  if (held.label) parts.push(held.label);
  if (typeof held.expires === "number") {
    const left = Math.max(0, held.expires - game.time.worldTime);
    parts.push(left >= 60 ? t("PF1ESB.Held.Minutes", { n: Math.ceil(left / 60) }) : t("PF1ESB.Held.Rounds", { n: Math.ceil(left / 6) }));
  } else if (held.rest) parts.push(t("PF1ESB.Held.UntilRest"));
  return parts.join(", ");
}

function markRows(app, element) {
  const actor = app.actor;
  if (!getHeld(actor).length) return;
  for (const row of element.querySelectorAll("li.item[data-item-id]")) {
    const item = actor.items.get(row.dataset.itemId);
    const text = heldText(item);
    if (!text || row.querySelector(`.${CSS}held`)) continue;
    const tag = document.createElement("span");
    tag.className = `${CSS}held`;
    tag.textContent = text;
    tag.dataset.tooltip = t("PF1ESB.Held.Tooltip");
    (row.querySelector(".item-name") ?? row).append(tag);
  }
}

export function registerHeld() {
  Hooks.on("pf1.action.init", (actionUse) => runCastScripts(actionUse));
  Hooks.on("updateWorldTime", (worldTime) => {
    if (isSweeper() && holders.size) sweep(worldTime);
  });
  Hooks.on("pf1.rest", async (actor) => {
    if (!actor?.isOwner) return;
    const gone = getHeld(actor).filter((spell) => heldOf(spell).rest);
    if (gone.length) await actor.deleteEmbeddedDocuments("Item", gone.map((spell) => spell.id));
  });
  Hooks.on("createItem", (item) => {
    if (heldOf(item)) track(item.actor);
  });
  Hooks.on("renderActorSheetPF", (app, element) => {
    try {
      markRows(app, element);
    } catch (err) {
      console.error(LOG, "marking held casts failed", err);
    }
  });
  Hooks.once("ready", () => {
    // Held casts made in an earlier session: world actors, and the unlinked tokens of every scene.
    for (const actor of game.actors) if (getHeld(actor).length) track(actor);
    for (const scene of game.scenes) {
      for (const token of scene.tokens) if (!token.actorLink && mayHold(token) && getHeld(token.actor).length) track(token.actor);
    }
    if (isSweeper()) sweep(game.time.worldTime);
  });
}
