import { isLocalMarkdownLink } from "../preview/links";
import { isInside, resolvePath } from "../tabs/paths";

function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * The file a Markdown link points to, or null when it is not a followable
 * local .md link. `/`-rooted links resolve from the bundle root, and only for
 * documents inside it. UNC documents and drive-absolute links give null.
 */
export function resolveConceptLink(
  docPath: string,
  url: string,
  bundleRoot: string | null,
  caseInsensitive: boolean,
): string | null {
  if (!isLocalMarkdownLink(url)) return null;
  if (/^[\\/]{2}/.test(docPath)) return null;
  const text = decode(url.replace(/[?#].*$/s, ""));
  if (/^[a-zA-Z]:/.test(text)) return null;
  if (/^[\\/]/.test(text)) {
    if (bundleRoot === null || !isInside(docPath, bundleRoot, caseInsensitive)) return null;
    const rest = text.replace(/^[\\/]+/, "").split("/").join(bundleRoot.includes("\\") && !bundleRoot.includes("/") ? "\\" : "/");
    const resolved = resolvePath(bundleRoot, rest);
    return isInside(resolved, bundleRoot, caseInsensitive) ? resolved : null;
  }
  // Slice, not parentPath: keeps the document's own separators.
  const cut = Math.max(docPath.lastIndexOf("/"), docPath.lastIndexOf("\\"));
  return resolvePath(cut < 0 ? "" : docPath.slice(0, cut), text);
}
