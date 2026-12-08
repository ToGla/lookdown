//! File I/O for the frontend. Rust only moves bytes: decoding, line endings
//! and byte-exact saving all live in the frontend.

use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Response;

/// Paths waiting for the frontend to open them: the startup arguments, then
/// anything a second instance or the OS hands us while the app runs.
#[derive(Default)]
pub struct PathQueue(Mutex<Vec<String>>);

impl PathQueue {
    pub fn new(paths: Vec<PathBuf>) -> Self {
        let q = Self::default();
        q.push(paths);
        q
    }

    pub fn push(&self, paths: Vec<PathBuf>) {
        let mut queue = self.0.lock().unwrap_or_else(|e| e.into_inner());
        queue.extend(paths.into_iter().map(|p| p.to_string_lossy().into_owned()));
    }

    pub fn drain(&self) -> Vec<String> {
        std::mem::take(&mut *self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }
}

/// Every argument after the program name that is not a flag, in order,
/// resolved against `cwd` when relative.
pub fn paths_from_args(args: &[String], cwd: &Path) -> Vec<PathBuf> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|arg| {
            let path = Path::new(arg);
            if path.is_absolute() {
                path.to_path_buf()
            } else {
                cwd.join(path)
            }
        })
        .collect()
}

fn read_bytes(path: &Path) -> Result<Vec<u8>, String> {
    std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))
}

fn write_bytes(path: &Path, contents: &[u8]) -> Result<(), String> {
    replace_file(path, |f| f.write_all(contents)).map_err(|e| format!("{}: {e}", path.display()))
}

/// Replaces `path`'s contents with what `fill` writes, so a crash or a full
/// disk never leaves a half-written file: `fill` writes a hidden temp file
/// next to it, which is flushed and then renamed over the original. A failure
/// before the rename leaves the original untouched.
///
/// A symlink is followed and its target replaced, so the link stays. A file
/// with other hard links is written in place (a rename would split it from
/// them), and so is one the rename cannot replace (on Windows, a file another
/// program holds open), which is the plain write lookdown did before.
fn replace_file(
    path: &Path,
    fill: impl Fn(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let existing = std::fs::metadata(&target).ok();
    if existing.as_ref().is_some_and(has_other_links) {
        return write_in_place(&target, &fill);
    }
    let temp = temp_path(&target);
    let written = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        fill(&mut file)?;
        file.sync_all()?;
        drop(file);
        // After writing: a read-only mode on the temp file would block the write on Windows.
        if let Some(meta) = &existing {
            std::fs::set_permissions(&temp, meta.permissions())?;
        }
        Ok(())
    })();
    if let Err(e) = written {
        let _ = std::fs::remove_file(&temp);
        return Err(e);
    }
    if std::fs::rename(&temp, &target).is_err() {
        let _ = std::fs::remove_file(&temp);
        return write_in_place(&target, &fill);
    }
    sync_parent(&target);
    Ok(())
}

fn write_in_place(
    path: &Path,
    fill: &impl Fn(&mut std::fs::File) -> std::io::Result<()>,
) -> std::io::Result<()> {
    let mut file = std::fs::File::create(path)?;
    fill(&mut file)?;
    file.sync_all()
}

/// A dot name in the same folder (a rename across volumes is not atomic); the
/// bundle watcher ignores dot names, so the tree never shows it.
fn temp_path(target: &Path) -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let name = target
        .file_name()
        .map_or_else(|| "file".into(), |n| n.to_string_lossy());
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    target.with_file_name(format!(".{name}.lookdown-{}-{n}.tmp", std::process::id()))
}

#[cfg(unix)]
fn has_other_links(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    meta.nlink() > 1
}

#[cfg(not(unix))]
fn has_other_links(_meta: &std::fs::Metadata) -> bool {
    false
}

/// Makes the rename itself durable (best effort; Unix only).
fn sync_parent(target: &Path) {
    #[cfg(unix)]
    if let Some(Ok(d)) = target.parent().map(std::fs::File::open) {
        let _ = d.sync_all();
    }
    #[cfg(not(unix))]
    let _ = target;
}

/// Creates an empty file; `Ok(false)` when one already exists, which is left
/// untouched. `create_new` makes the check and the creation one atomic step.
fn create_empty(path: &Path) -> Result<bool, String> {
    match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
    {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

/// Drains the queue of paths to open.
#[tauri::command]
pub fn take_paths(queue: tauri::State<'_, PathQueue>) -> Vec<String> {
    queue.drain()
}

// File commands are `async` so Tauri runs them off the main thread: a slow
// or network disk must not freeze the window.

/// Returns the raw bytes (an ArrayBuffer on the JavaScript side).
/// Also opens the user's documents, which may live on a network share, so it
/// does not refuse UNC paths; image reads are gated by `file_size`, which the
/// frontend's image loader always calls first.
#[tauri::command(async)]
pub fn read_file(path: String) -> Result<Response, String> {
    read_bytes(Path::new(&path)).map(Response::new)
}

#[tauri::command(async)]
pub fn write_file(path: String, contents: Vec<u8>) -> Result<(), String> {
    write_bytes(Path::new(&path), &contents)
}

/// Creates an empty file for the bundle's New concept action; `false` when the path already
/// exists (never overwritten). Not gated by `check_local`: like `file_stamp`
/// it only receives paths the user picked in a dialog.
#[tauri::command(async)]
pub fn create_file(path: String) -> Result<bool, String> {
    create_empty(Path::new(&path))
}

/// Refuses UNC and device paths for `file_size` (and so image loads; not for
/// `file_stamp`, see there): on Windows
/// merely touching one opens an SMB connection that sends the user's
/// credentials. Rejects paths starting with two separators (any mix of `/`
/// and `\`: `//host`, `\\?\`, `\\.\`) and paths containing `?` or `*` (the NT
/// prefix `\??\UNC\host\...`; both are invalid in Windows file names). A pure
/// string check, so it behaves the same on every platform.
fn check_local(path: &str) -> Result<(), String> {
    let mut chars = path.chars();
    let mut sep = || matches!(chars.next(), Some('/' | '\\'));
    if (sep() && sep()) || path.contains(['?', '*']) {
        return Err(format!(
            "{path}: UNC, device and wildcard paths are not allowed"
        ));
    }
    Ok(())
}

/// Size in bytes, so the frontend can refuse huge images before reading them.
#[tauri::command(async)]
pub fn file_size(path: String) -> Result<u64, String> {
    check_local(&path)?;
    let path = Path::new(&path);
    std::fs::metadata(path)
        .map(|m| m.len())
        .map_err(|e| format!("{}: {e}", path.display()))
}

/// The path with symlinks followed and the case the disk stores, so the
/// frontend can tell two spellings of one file apart from two files (macOS and
/// Windows disks ignore case by default). A file that does not exist yet
/// resolves its folder; a path whose folder is missing comes back as given.
/// Only an identity for comparing: the frontend keeps using the path it has.
#[tauri::command(async)]
pub fn canonical_path(path: String) -> String {
    let given = Path::new(&path);
    let resolved =
        std::fs::canonicalize(given).or_else(|e| match (given.parent(), given.file_name()) {
            (Some(dir), Some(name)) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::canonicalize(dir).map(|d| d.join(name))
            }
            _ => Err(e),
        });
    match resolved {
        Ok(p) => plain(&p.to_string_lossy()),
        Err(_) => path,
    }
}

/// Drops the `\\?\` prefix Windows' canonical paths carry (`\\?\UNC\` becomes `\\`).
fn plain(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

/// Modification time and size, to detect external changes cheaply.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Stamp {
    pub modified_ms: u64,
    pub size: u64,
}

/// `Ok(None)` when the file does not exist. `modified_ms` is 0 when the
/// platform cannot report a modification time (the size still differs).
///
/// Unlike `file_size`, not gated by `check_local`: it only ever receives the
/// paths of documents the user opened (arguments, drop, open dialog) or link
/// targets the frontend resolved under the document's folder or the bundle
/// root (`resolveConceptLink`, which never produces UNC or device paths unless
/// the document or bundle already is one, and rejects UNC documents), and
/// `read_file` already reads those.
/// Refusing UNC paths here would break change detection and save checks for
/// documents on a network share. `file_size` stays guarded because image
/// paths come from the Markdown text.
#[tauri::command(async)]
pub fn file_stamp(path: String) -> Result<Option<Stamp>, String> {
    let path = Path::new(&path);
    match std::fs::metadata(path) {
        Ok(m) => {
            let modified_ms = m
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64);
            Ok(Some(Stamp {
                modified_ms,
                size: m.len(),
            }))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn no_argument_means_no_path() {
        let cwd = std::env::temp_dir();
        assert!(paths_from_args(&args(&["lookdown"]), &cwd).is_empty());
    }

    #[test]
    fn relative_path_resolves_against_cwd() {
        let cwd = std::env::temp_dir();
        assert_eq!(
            paths_from_args(&args(&["lookdown", "notes.md"]), &cwd),
            vec![cwd.join("notes.md")]
        );
    }

    #[test]
    fn absolute_path_is_kept() {
        let abs = std::env::temp_dir().join("notes.md");
        let cwd = std::env::temp_dir().join("elsewhere");
        let given = abs.to_string_lossy().into_owned();
        assert_eq!(
            paths_from_args(&args(&["lookdown", &given]), &cwd),
            vec![abs]
        );
    }

    #[test]
    fn flags_are_skipped() {
        let cwd = std::env::temp_dir();
        assert_eq!(
            paths_from_args(&args(&["lookdown", "--flag", "notes.md"]), &cwd),
            vec![cwd.join("notes.md")]
        );
    }

    #[test]
    fn every_path_is_returned_in_order() {
        let cwd = std::env::temp_dir();
        let abs = std::env::temp_dir().join("c.md");
        let given = abs.to_string_lossy().into_owned();
        assert_eq!(
            paths_from_args(&args(&["lookdown", "a.md", "-x", "b.md", &given]), &cwd),
            vec![cwd.join("a.md"), cwd.join("b.md"), abs]
        );
    }

    #[test]
    fn queue_drain_returns_everything_and_empties_it() {
        let q = PathQueue::default();
        q.push(vec![PathBuf::from("/a.md"), PathBuf::from("/b.md")]);
        q.push(vec![PathBuf::from("/c.md")]);
        assert_eq!(q.drain().len(), 3);
        assert!(q.drain().is_empty());
    }

    #[test]
    fn queue_can_be_seeded() {
        let q = PathQueue::new(vec![PathBuf::from("/a.md")]);
        assert_eq!(
            q.drain(),
            vec![PathBuf::from("/a.md").to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn file_stamp_reports_size_and_time() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.md");
        write_bytes(&path, b"abcd").unwrap();
        let stamp = file_stamp(path.to_string_lossy().into_owned())
            .unwrap()
            .unwrap();
        assert_eq!(stamp.size, 4);
        assert!(stamp.modified_ms > 0);
    }

    #[test]
    fn file_stamp_of_a_missing_file_is_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.md");
        assert!(
            file_stamp(path.to_string_lossy().into_owned())
                .unwrap()
                .is_none()
        );
    }

    /// `file_stamp` takes the paths of documents the user opened, which may sit
    /// on a share: a path starting with two separators is stamped, not refused.
    /// A local temp file reached that way (`\\?\` verbatim on Windows, `//` on
    /// Unix) shows it without touching the network.
    #[test]
    fn file_stamp_accepts_paths_starting_with_two_separators() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.md");
        write_bytes(&path, b"abcd").unwrap();
        let plain = path.to_string_lossy().into_owned();
        let doubled = if cfg!(windows) {
            format!(r"\\?\{plain}")
        } else {
            format!("/{plain}")
        };
        let stamp = file_stamp(doubled).unwrap().unwrap();
        assert_eq!(stamp.size, 4);
    }

    #[test]
    fn stamp_serializes_camel_case() {
        let json = serde_json::to_string(&Stamp {
            modified_ms: 5,
            size: 7,
        })
        .unwrap();
        assert_eq!(json, r#"{"modifiedMs":5,"size":7}"#);
    }

    #[test]
    fn written_bytes_read_back_identical() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        let bytes = b"\xef\xbb\xbf# t\r\nlf\nlone\rend".to_vec();
        write_bytes(&path, &bytes).unwrap();
        assert_eq!(read_bytes(&path).unwrap(), bytes);
    }

    /// Lists a directory's entry names, sorted.
    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn a_failed_write_leaves_the_original_and_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        write_bytes(&path, b"original").unwrap();
        let err = replace_file(&path, |f| {
            f.write_all(b"half")?;
            Err(std::io::Error::other("disk full"))
        })
        .unwrap_err();
        assert!(err.to_string().contains("disk full"), "{err}");
        assert_eq!(read_bytes(&path).unwrap(), b"original".to_vec());
        assert_eq!(names(dir.path()), vec!["a.md"]);
    }

    #[test]
    fn a_save_leaves_no_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        write_bytes(&path, b"one").unwrap();
        write_bytes(&path, b"two").unwrap();
        assert_eq!(read_bytes(&path).unwrap(), b"two".to_vec());
        assert_eq!(names(dir.path()), vec!["a.md"]);
    }

    #[test]
    fn a_save_creates_a_missing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.md");
        write_bytes(&path, b"hi").unwrap();
        assert_eq!(read_bytes(&path).unwrap(), b"hi".to_vec());
    }

    #[cfg(unix)]
    #[test]
    fn a_save_keeps_the_file_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        write_bytes(&path, b"one").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o640)).unwrap();
        write_bytes(&path, b"two").unwrap();
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o640);
    }

    #[cfg(unix)]
    #[test]
    fn a_save_through_a_symlink_writes_the_target_and_keeps_the_link() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("real.md");
        let link = dir.path().join("link.md");
        write_bytes(&target, b"one").unwrap();
        std::os::unix::fs::symlink(&target, &link).unwrap();
        write_bytes(&link, b"two").unwrap();
        assert!(
            std::fs::symlink_metadata(&link)
                .unwrap()
                .file_type()
                .is_symlink()
        );
        assert_eq!(read_bytes(&target).unwrap(), b"two".to_vec());
    }

    #[cfg(unix)]
    #[test]
    fn a_save_of_a_hard_linked_file_updates_every_link() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        let other = dir.path().join("b.md");
        write_bytes(&path, b"one").unwrap();
        std::fs::hard_link(&path, &other).unwrap();
        write_bytes(&path, b"two").unwrap();
        assert_eq!(read_bytes(&other).unwrap(), b"two".to_vec());
    }

    #[test]
    fn plain_strips_only_the_windows_verbatim_prefix() {
        assert_eq!(plain(r"\\?\C:\notes\a.md"), r"C:\notes\a.md");
        assert_eq!(plain(r"\\?\UNC\srv\share\a.md"), r"\\srv\share\a.md");
        assert_eq!(plain(r"\\srv\share\a.md"), r"\\srv\share\a.md");
        assert_eq!(plain("/docs/a.md"), "/docs/a.md");
    }

    #[test]
    fn canonical_path_follows_a_symlinked_folder() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real");
        std::fs::create_dir(&real).unwrap();
        write_bytes(&real.join("a.md"), b"x").unwrap();
        let link = dir.path().join("link");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&real, &link).is_err() {
            return; // creating symlinks needs developer mode on Windows
        }
        let via_link = canonical_path(link.join("a.md").to_string_lossy().into_owned());
        let direct = canonical_path(real.join("a.md").to_string_lossy().into_owned());
        assert_eq!(via_link, direct);
    }

    #[test]
    fn canonical_path_of_a_missing_file_resolves_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("new.md");
        let folder = canonical_path(dir.path().to_string_lossy().into_owned());
        let got = canonical_path(file.to_string_lossy().into_owned());
        assert_eq!(PathBuf::from(got), PathBuf::from(folder).join("new.md"));
    }

    #[test]
    fn canonical_path_gives_the_on_disk_case_on_case_insensitive_disks() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("Notes.md");
        write_bytes(&file, b"x").unwrap();
        let other = dir.path().join("NOTES.MD");
        if !other.exists() {
            return; // a case-sensitive disk: two spellings are two files
        }
        let a = canonical_path(file.to_string_lossy().into_owned());
        let b = canonical_path(other.to_string_lossy().into_owned());
        assert_eq!(a, b);
        assert!(b.ends_with("Notes.md"), "{b}");
    }

    #[test]
    fn canonical_path_without_a_folder_is_returned_as_given() {
        assert_eq!(
            canonical_path("/no/such/dir/a.md".into()),
            "/no/such/dir/a.md"
        );
    }

    #[test]
    fn file_size_reports_byte_length() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("three.bin");
        write_bytes(&path, b"abc").unwrap();
        assert_eq!(file_size(path.to_string_lossy().into_owned()), Ok(3));
    }

    #[test]
    fn file_size_of_a_missing_file_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.png");
        let err = file_size(path.to_string_lossy().into_owned()).unwrap_err();
        assert!(err.contains("missing.png"), "{err}");
    }

    #[test]
    fn file_size_refuses_unc_and_device_paths() {
        for path in [
            "//host/share/x.png",
            r"\\host\share\x.png",
            r"\/host/share/x.png",
            r"/\host/share/x.png",
            r"\\?\C:\x.png",
            r"\\.\x",
            "//?/C:/x.png",
        ] {
            let err = file_size(path.to_string()).unwrap_err();
            assert!(err.contains("UNC"), "{path}: {err}");
        }
    }

    #[test]
    fn file_size_refuses_nt_prefix_and_wildcard_paths() {
        for path in [
            r"\??\UNC\h\s\x",
            r"\??\C:\x",
            "//h/s",
            r"C:\a*.png",
            "/tmp/a?.png",
        ] {
            let err = file_size(path.to_string()).unwrap_err();
            assert!(err.contains("not allowed"), "{path}: {err}");
        }
    }

    #[test]
    fn image_commands_accept_a_normal_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("ok.png");
        write_bytes(&path, b"abcd").unwrap();
        let given = path.to_string_lossy().into_owned();
        assert_eq!(file_size(given.clone()), Ok(4));
        assert!(read_file(given).is_ok());
    }

    #[test]
    fn create_empty_makes_a_zero_byte_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.md");
        assert_eq!(create_empty(&path), Ok(true));
        assert_eq!(read_bytes(&path).unwrap(), Vec::<u8>::new());
    }

    #[test]
    fn create_empty_leaves_an_existing_file_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("idea.md");
        write_bytes(&path, b"# keep me\r\n").unwrap();
        assert_eq!(create_empty(&path), Ok(false));
        assert_eq!(read_bytes(&path).unwrap(), b"# keep me\r\n".to_vec());
    }

    #[test]
    fn create_empty_in_a_missing_directory_names_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nope").join("new.md");
        let err = create_empty(&path).unwrap_err();
        assert!(err.contains("new.md"), "{err}");
    }

    #[test]
    fn reading_a_missing_file_names_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.md");
        let err = read_bytes(&path).unwrap_err();
        assert!(err.contains("missing.md"), "{err}");
    }
}
