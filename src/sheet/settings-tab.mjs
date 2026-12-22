/**
 * The actor's Use Enhanced Spellbooks switch, in the Options of the character settings
 * window. DESIGN.md §13.3.
 */

import { CSS, LOG, MODULE_ID } from "../const.mjs";
import { usesSpellbooks } from "../books.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";

const esc = (text) => foundry.utils.escapeHTML(String(text ?? ""));

export function registerSettingsTab() {
  registerSheetSection({
    id: `${MODULE_ID}.use-spellbooks`,
    host: "CharacterSettingsPF",
    part: "main",
    anchor: ".misc-settings .form-group",
    position: "beforeend",
    // No `name`, so the window's own submit skips it and an untouched actor keeps the default.
    render: (app) => `
      <label class="checkbox ${CSS}use-spellbooks" data-tooltip="PF1ESB.Actor.UseHint">
        <input type="checkbox"${usesSpellbooks(app.document) ? " checked" : ""}> ${esc(_loc("PF1ESB.Actor.Use"))}
      </label>`,
    activate: (app, el, { signal }) => {
      el.querySelector("input").addEventListener(
        "change",
        (event) => {
          app.document
            .setFlag(MODULE_ID, "useSpellbooks", event.currentTarget.checked)
            .catch((err) => console.error(LOG, "saving Use Enhanced Spellbooks failed", err));
        },
        { signal }
      );
    },
  });
}
