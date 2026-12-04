//! Folder access for OKF bundles: listing a directory and watching a bundle
//! folder recursively. Everything else about bundles lives in the frontend.

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{DebounceEventResult, DebouncedEventBatch, Debouncer, new_debouncer};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    is_dir: bool,
}

/// Unfiltered, unsorted. Names that are not UTF-8 are skipped; a symlink
/// reports the kind of its target.
fn list(path: &Path) -> Result<Vec<Entry>, String> {
    let err = |e: std::io::Error| format!("{}: {e}", path.display());
    let mut out = Vec::new();
    for item in std::fs::read_dir(path).map_err(err)? {
        let item = item.map_err(err)?;
        let Ok(name) = item.file_name().into_string() else {
            continue;
        };
        let is_dir = match item.file_type() {
            Ok(t) if t.is_symlink() => std::fs::metadata(item.path())
                .map(|m| m.is_dir())
                .unwrap_or(false),
            Ok(t) => t.is_dir(),
            Err(_) => false,
        };
        out.push(Entry { name, is_dir });
    }
    Ok(out)
}

/// Not gated by `check_local`, like `file_stamp`: it only gets the picked
/// folder and paths below it.
#[tauri::command(async)]
pub fn list_dir(path: String) -> Result<Vec<Entry>, String> {
    list(Path::new(&path))
}

/// The folders (as paths on `root`) whose contents changed, sorted and
/// deduplicated. Pure path work. Events arrive on the canonical path, so each
/// is taken relative to `canonical_root` (falling back to `root`) and rebuilt
/// on `root`. Paths outside the root and hidden (dot) paths are dropped.
pub fn changed_dirs(root: &Path, canonical_root: &Path, paths: &[PathBuf]) -> Vec<String> {
    let mut dirs = BTreeSet::new();
    for path in paths {
        let Ok(rel) = path
            .strip_prefix(canonical_root)
            .or_else(|_| path.strip_prefix(root))
        else {
            continue;
        };
        let hidden = rel.components().any(|c| match c {
            Component::Normal(n) => n.to_string_lossy().starts_with('.'),
            _ => false,
        });
        if hidden {
            continue;
        }
        let full = root.join(rel);
        let dir = full
            .parent()
            .filter(|_| !rel.as_os_str().is_empty())
            .unwrap_or(root);
        dirs.insert(dir.to_string_lossy().into_owned());
    }
    dirs.into_iter().collect()
}

#[derive(Default)]
pub struct BundleWatch(Mutex<Option<Debouncer<RecommendedWatcher>>>);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Change {
    root: String,
    dirs: Vec<String>,
}

/// Replaces any existing watcher with a recursive one on `root`; each batch
/// emits `bundle-changed`. The old watcher is dropped even if this fails.
#[tauri::command]
pub fn watch_bundle(
    app: AppHandle,
    state: State<'_, BundleWatch>,
    root: String,
) -> Result<(), String> {
    let mut slot = state.0.lock().unwrap_or_else(|e| e.into_inner());
    *slot = None;
    let root_path = PathBuf::from(&root);
    let canonical = std::fs::canonicalize(&root).unwrap_or_else(|_| root_path.clone());
    let emit_root = root.clone();
    let mut debouncer = new_debouncer(
        Duration::from_millis(200),
        move |result: DebounceEventResult| {
            let Ok(events) = result else { return };
            // A rescan means events were missed; report the root so it is re-listed.
            let paths: Vec<PathBuf> = match events {
                DebouncedEventBatch::Events(list) => list.into_iter().map(|e| e.path).collect(),
                _ => vec![root_path.clone()],
            };
            let dirs = changed_dirs(&root_path, &canonical, &paths);
            if !dirs.is_empty() {
                let _ = app.emit(
                    "bundle-changed",
                    Change {
                        root: emit_root.clone(),
                        dirs,
                    },
                );
            }
        },
    )
    .map_err(|e| format!("{root}: {e}"))?;
    debouncer
        .watcher()
        .watch(Path::new(&root), RecursiveMode::Recursive)
        .map_err(|e| format!("{root}: {e}"))?;
    *slot = Some(debouncer);
    Ok(())
}

#[tauri::command]
pub fn unwatch_bundle(state: State<'_, BundleWatch>) {
    *state.0.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    fn p(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    #[test]
    fn list_reports_names_and_kinds() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.md"), b"x").unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let mut got: Vec<(String, bool)> = list(dir.path())
            .unwrap()
            .into_iter()
            .map(|e| (e.name, e.is_dir))
            .collect();
        got.sort();
        assert_eq!(
            got,
            vec![("a.md".to_string(), false), ("sub".to_string(), true)]
        );
    }

    #[test]
    fn list_of_missing_folder_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let err = list(&dir.path().join("nope")).unwrap_err();
        assert!(err.contains("nope"), "{err}");
    }

    #[test]
    fn changed_dirs_returns_parents_once() {
        let root = p("/b");
        let events = [p("/b/a.md"), p("/b/b.md"), p("/b/x/c.md")];
        assert_eq!(changed_dirs(&root, &root, &events), vec!["/b", "/b/x"]);
    }

    #[test]
    fn changed_dirs_includes_the_root_itself() {
        let root = p("/b");
        assert_eq!(changed_dirs(&root, &root, &[p("/b")]), vec!["/b"]);
    }

    #[test]
    fn changed_dirs_drops_dot_segments() {
        let root = p("/b");
        let events = [p("/b/.git/index"), p("/b/x/.cache/y")];
        assert!(changed_dirs(&root, &root, &events).is_empty());
    }

    #[test]
    fn changed_dirs_maps_canonical_paths_back_to_the_picked_root() {
        let events = [p("/private/var/b/n/a.md")];
        assert_eq!(
            changed_dirs(Path::new("/var/b"), Path::new("/private/var/b"), &events),
            vec!["/var/b/n"]
        );
    }

    #[test]
    fn changed_dirs_drops_paths_outside_the_root() {
        let root = p("/b");
        assert!(changed_dirs(&root, &root, &[p("/other/a.md")]).is_empty());
    }
}
