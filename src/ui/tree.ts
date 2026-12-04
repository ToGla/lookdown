// The folder tree panel: plain DOM, rebuilt from the app's model on each change.

import type { TreeModel } from "../app";
import type { TreeNode } from "../bundle/tree";
import { pathKey } from "../tabs/paths";

export interface TreeActions {
  toggle(dir: string): void;
  open(path: string): void;
  /** `dir` is "" for the bundle root. */
  create(dir: string, name: string): void;
  close(): void;
}

export function createTree(parent: HTMLElement, actions: TreeActions): { render(model: TreeModel | null): void } {
  parent.classList.add("ld-tree");
  parent.hidden = true;
  let model: TreeModel | null = null;
  /** The folder ("" = root) with an open name input, if any. */
  let creating: string | null = null;
  let typed = "";
  /** Set while the DOM is rebuilt, so removing the focused input is not a cancel. */
  let rebuilding = false;
  /** A collapsed folder is being expanded for the input; keep `creating` until it is. */
  let waiting = false;

  const head = document.createElement("div");
  head.className = "ld-tree-head";
  const name = document.createElement("span");
  name.className = "ld-tree-name";
  // The list element persists (only its children are replaced), so scroll position survives redraws.
  const list = document.createElement("div");
  list.className = "ld-tree-list";

  const foot = document.createElement("button");
  foot.type = "button";
  foot.className = "ld-tree-new";
  foot.textContent = "+ New";
  foot.addEventListener("click", () => startCreate(""));

  function button(className: string, text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = className;
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
  }

  const close = button("ld-tree-close", "×", actions.close);
  close.title = "Close Folder";
  close.setAttribute("aria-label", "Close Folder");
  head.append(name, close);

  function input(dir: string, depth: number): HTMLElement {
    const field = document.createElement("input");
    field.type = "text";
    field.className = "ld-tree-input";
    field.placeholder = "name";
    field.value = typed;
    field.setAttribute("aria-label", "New concept name");
    field.style.marginLeft = `${0.5 + depth}rem`;
    field.addEventListener("input", () => (typed = field.value));
    field.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const value = field.value;
        creating = null;
        typed = "";
        field.remove();
        if (value.trim() !== "") actions.create(dir, value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        creating = null;
        typed = "";
        field.remove();
      }
    });
    field.addEventListener("blur", () => {
      if (rebuilding || creating === null) return;
      creating = null;
      typed = "";
      field.remove();
    });
    return field;
  }

  function isCollapsed(nodes: TreeNode[], dir: string): boolean {
    for (const n of nodes) {
      if (!n.isDir) continue;
      if (n.path === dir) return !n.expanded;
      if (n.expanded && isCollapsed(n.children, dir)) return true;
    }
    return false;
  }

  function startCreate(dir: string): void {
    creating = dir;
    typed = "";
    waiting = dir !== "" && model !== null && isCollapsed(model.nodes, dir);
    if (waiting) actions.toggle(dir);
    draw();
  }

  function rows(nodes: TreeNode[], depth: number, out: HTMLElement[]): void {
    for (const node of nodes) {
      const row = document.createElement("div");
      row.className = "ld-tree-row";
      const label = button(
        "ld-tree-item",
        node.isDir ? `${node.expanded ? "▾" : "▸"} ${node.label}` : node.label,
        () => (node.isDir ? actions.toggle(node.path) : actions.open(node.path)),
      );
      label.style.paddingLeft = `${0.5 + depth}rem`;
      label.title = node.path;
      if (!node.isDir && model && model.activeKey !== null && pathKey(node.path, model.caseInsensitive) === model.activeKey) label.setAttribute("aria-current", "true");
      row.append(label);
      if (node.isDir) {
        const add = button("ld-tree-add", "+", () => startCreate(node.path));
        add.title = "New concept in this folder";
        add.setAttribute("aria-label", `New concept in ${node.label}`);
        row.append(add);
      }
      out.push(row);
      if (node.isDir && node.expanded) {
        rows(node.children, depth + 1, out);
        if (creating === node.path) out.push(input(node.path, depth + 1));
      }
    }
  }

  function draw(): void {
    parent.hidden = model === null || model.hidden;
    rebuilding = true;
    if (!model) {
      waiting = false;
      parent.replaceChildren();
      list.replaceChildren();
      rebuilding = false;
      return;
    }
    name.textContent = model.rootName;
    const out: HTMLElement[] = [];
    rows(model.nodes, 0, out);
    if (creating === "") out.push(input("", 0));
    list.replaceChildren(...out);
    if (parent.firstChild === null) parent.append(head, list, foot);
    rebuilding = false;
    if (creating !== null) {
      const field = parent.querySelector<HTMLInputElement>(".ld-tree-input");
      if (field) {
        waiting = false;
        field.focus();
      } else if (!waiting) {
        // The folder is gone or collapsed: nothing to type into.
        creating = null;
        typed = "";
      }
    }
  }

  return {
    render(next) {
      model = next;
      if (!next) {
        creating = null;
        typed = "";
      }
      draw();
    },
  };
}
