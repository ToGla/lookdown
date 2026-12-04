// The OKF header line above the editor: `type · title`, description below.

import type { OkfHeader } from "../bundle/okf";

/** Insert the header right before `editor`; hidden while `render(null)`. */
export function createOkfHeader(editor: HTMLElement): { render(header: OkfHeader | null): void } {
  const box = document.createElement("div");
  box.className = "ld-okf";
  box.hidden = true;
  editor.before(box);

  return {
    render(header) {
      box.hidden = header === null;
      if (!header) {
        box.replaceChildren();
        return;
      }
      const line = document.createElement("div");
      line.className = "ld-okf-line";
      const type = document.createElement("span");
      type.className = "ld-okf-type";
      type.textContent = header.type;
      line.append(type);
      if (header.title) {
        const title = document.createElement("span");
        title.className = "ld-okf-title";
        title.textContent = ` · ${header.title}`;
        line.append(title);
      }
      box.replaceChildren(line);
      if (header.description) {
        const description = document.createElement("div");
        description.className = "ld-okf-description";
        description.textContent = header.description;
        box.append(description);
      }
    },
  };
}
