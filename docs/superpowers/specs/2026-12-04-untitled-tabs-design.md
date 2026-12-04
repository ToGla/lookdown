# Untitled tabs: design

Status: approved 2026-12-04. Size: small change. Supersedes the "Untitled or
pathless tabs, and save later" non-goal of `2026-11-23-new-file-design.md`.

## Intent

The user stages prompts and context for AI chats in lookdown: copy a distilled
answer from one chat, paste it, tidy it, paste it into the next chat. Today
`Mod-n` opens the save dialog first, so every paste starts with naming a file
the user may never keep. `Mod-n` should open an empty tab at once; whether the
text deserves a file name is decided later, or never.

The user chose this over a staging folder (timestamped files with no dialog)
because untitled tabs are what people expect from `Mod-n`.

## Goals

- `Mod-n` (and File > New on macOS) opens an empty **Untitled** tab right away,
  next to the active tab, focused. No dialog.
- The first `Mod-s` asks where to save (the existing save dialog). From then
  on the tab is an ordinary file tab: polled, images resolved, saved in place.
- An Untitled tab with text counts as unsaved everywhere: tab marker, title,
  closing the tab, closing the window, and every macOS quit route. "Save" in
  those prompts opens the save dialog; cancelling that dialog cancels the
  close or quit.
- An empty Untitled tab is clean: it closes without a prompt and never holds
  up quitting.

## Non-goals

- Keeping Untitled text across restarts (session restore). The user chose
  "ask like any unsaved file" instead.
- Save As for tabs that already have a file.
- Naming the file from its content (e.g. the first heading).
- A way to create an empty file on disk without typing (the old `Mod-n`).
  Bundles keep their own "+ New" concept action, which is unchanged.

## Anti-goals

- **Never overwrite a file the user was not asked about.** See "First save".
- No fake paths: an Untitled tab must never reach a filesystem call.
- Nothing that slows startup or adds a dependency.

## Approaches

1. **A tab may have no path (chosen).** `Tab.path` and `OpenDocument.path`
   become `string | null`; each path-keyed feature gets an explicit "no file
   yet" case, which the type checker finds.
2. **A fake path such as `untitled:1`.** Fewer type changes, but every
   filesystem call would get a path that does not exist, and polling would see
   a "deleted" file. Rejected: hidden special cases.
3. **A separate draft tab type.** Two tab kinds to keep in step for one
   difference. Rejected: too heavy for lookdown.

The user picked 1.

## Design

**Document.** `OpenDocument.untitled()` builds a document from empty bytes
(LF, no BOM, which `makeBase` already defaults to) with `path: null`. Because
its saved text is empty, `isDirty()` is true exactly when the tab has text,
so the existing marker, prompts and `setUnsaved` work unchanged. Pasted CRLF
is normalized by CodeMirror, so the first save writes LF. A method that sets
the path once, after the first successful write, replaces `readonly path`.

**Labels.** An Untitled tab is labelled `Untitled`; when several are open,
`Untitled 2`, `Untitled 3`, … using the lowest number not taken by an open
Untitled tab, fixed when the tab is created. Window title: `• Untitled 2 —
lookdown`. `Workspace.find` never matches an Untitled tab.

**Path-keyed parts, when the path is null:**

- Disk polling and `checkTab`: skip the tab.
- Mod+click on a relative or bundle link: status "Save this file first to
  follow relative links." Web links still open.
- Images: the editor already accepts `docPath: null`; relative images show as
  unresolved until the first save.
- File tree: no active highlight.
- OKF header: unchanged (it reads the text, not the path).

**First save.** `Mod-s`, or "Save" in a close prompt, on an Untitled tab:

1. Open `pickNewFile`, default name `untitled.md`, starting in the open
   bundle's root if there is one, otherwise the OS default. Cancel: nothing
   saved, and a close or quit that asked for it is cancelled. `Mod-s` asks
   even when the tab is empty (the user wants a file).
2. Apply `withMarkdownExtension`. If that appended `.md` and the resulting
   path exists, the dialog never warned about it: ask
   "<name> already exists. Replace it?" (Replace / Cancel).
3. If the path is already open in another tab, do not write: status
   "<name> is open in another tab." The Untitled tab stays as it was.
4. Write the bytes with `writeFile` (the dialog's own Replace confirmation
   covers an existing file chosen there). On an error: "Could not save
   Untitled: <error>", tab unchanged.
5. On success the tab takes the path: label, title, stamp (`fileStamp`), tree
   highlight, polling, and the editor's `docPath` so relative images and
   links resolve. **Undo history and cursor stay**: reconfigure the path in
   the existing state (e.g. a `Compartment` around the preview config)
   rather than building a new one.

**Command and menu.** `run("new")` creates the Untitled tab instead of the
dialog flow; `keyCommand` already maps `Mod-n` and calls `preventDefault`.
The macOS menu item becomes `New` (no ellipsis: it no longer asks anything);
update the menu tests in `src-tauri` if they pin the label. The empty-page
hint keeps mentioning `⌘N / Ctrl+N`, reworded to fit ("Start a new note…").

## Left to the builder

- Exact status and hint wording.
- How the path reaches the editor state (compartment or other), as long as
  undo history survives the first save.
- Whether `newFile`'s old dialog-and-create code is removed or kept for the
  bundle's "+ New" (only if that one shares it).

## Testing

- Unit (`App` over `FakeHost`): `Mod-n` opens a clean Untitled tab without a
  dialog; typing makes it dirty; numbering (`Untitled`, `Untitled 2`, reuse
  after close); closing an empty one never asks; closing a dirty one asks,
  and Save → dialog → written file, cancelled dialog → tab stays; window
  close with a dirty Untitled tab and a cancelled dialog stops the close;
  first save sets path, label and stamp and then polling reloads it like any
  tab; `.md` appended onto an existing file asks before replacing; a path
  open in another tab is refused; a write error leaves the tab untitled;
  polling never calls `fileStamp` with null; relative link follow shows the
  status.
- Undo after the first save still undoes text typed before it.
- Document: `OpenDocument.untitled()` is clean when empty, dirty with text,
  writes LF without BOM.
- Manual, WebView2 and WebKit: `Mod-n` fires once (menu accelerator), paste
  then quit prompts on macOS via Dock and `Cmd+Q`, and an image added after
  the first save renders.
