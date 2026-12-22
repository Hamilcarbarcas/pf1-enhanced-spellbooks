/**
 * The Spellbook setting in a class item's spellcasting block. DESIGN.md §5.2, §13.3.
 * Shown only on a class that still has casting of its own; granted books keep the
 * setting on their feature instead. §26
 */

import { CSS, MODULE_ID } from "../const.mjs";
import { registerSheetSection } from "../common/sheet/inject.mjs";
import { bookSettingsElements } from "./book-settings.mjs";

export function registerClassSection() {
  registerSheetSection({
    id: `${MODULE_ID}.class-book`,
    host: "item",
    part: "details",
    // Present only while the class has a casting type.
    anchor: ".spellcasting-cantrips",
    required: true,
    when: (app) => app.item.type === "class",
    render: (app) => {
      const section = document.createElement("div");
      section.className = `${CSS}class-book`;
      section.append(...bookSettingsElements(app.item, { editable: app.isEditable, tag: app.item.system.tag }));
      return section;
    },
  });
}
