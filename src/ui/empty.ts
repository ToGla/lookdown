// The page shown when no tab is open.

export function emptyText(isMac: boolean): string {
  const mod = isMac ? "⌘" : "Ctrl+";
  return `Start a new note with ${mod}N, open a file with ${mod}O, or drop one here.`;
}

export function createEmptyPage(
  parent: HTMLElement,
  isMac: boolean,
  reopen: () => void,
): { show(visible: boolean, reopenName: string | null): void } {
  const page = document.createElement("div");
  page.className = "ld-empty";
  const text = document.createElement("p");
  text.textContent = emptyText(isMac);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ld-empty-reopen";
  button.hidden = true;
  button.addEventListener("click", reopen);
  page.append(text, button);
  page.hidden = true;
  parent.append(page);
  return {
    show(visible, reopenName) {
      page.hidden = !visible;
      button.hidden = reopenName === null;
      if (reopenName !== null) button.textContent = `Reopen ${reopenName}`;
    },
  };
}
