// Writing the managed .env. It holds the encryption keys, which exist nowhere else on the computer,
// so it is never written in place: a power cut in the middle would leave an empty file and data
// nobody can open. The new text goes to a file of its own, and that file takes the old one's place.
//
// Every caller holds the Desktop data lock, so only one write runs at a time.

use std::io::Write;
use std::path::Path;

const TEMP_PREFIX: &str = ".env.";
const TEMP_SUFFIX: &str = ".tmp";

/// Replace the .env with `content`, readable by this account only.
pub fn replace(path: &Path, content: &str) -> Result<(), String> {
    write_whole(path, content).map_err(|e| format!("Failed to write config: {}", e))
}

fn write_whole(path: &Path, content: &str) -> std::io::Result<()> {
    // A linked .env keeps its link: the file it points at is the one replaced.
    let target = if path.symlink_metadata().is_ok() { std::fs::canonicalize(path)? } else { path.to_path_buf() };
    let folder = target.parent().ok_or_else(|| std::io::Error::other("the settings file has no folder"))?;
    remove_leftovers(folder);
    let temporary = folder.join(format!("{}{}{}", TEMP_PREFIX, &super::gen_hex_key()[..24], TEMP_SUFFIX));
    let result = (|| {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(&temporary)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&temporary, &target)
    })();
    if result.is_err() { let _ = std::fs::remove_file(&temporary); }
    result
}

/// A write that was cut off left its temporary file behind, with the keys in it.
fn remove_leftovers(folder: &Path) {
    for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        let random = name.strip_prefix(TEMP_PREFIX).and_then(|rest| rest.strip_suffix(TEMP_SUFFIX));
        if random.is_some_and(|r| r.len() == 24 && r.chars().all(|c| c.is_ascii_hexdigit())) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_write_leaves_the_old_file_and_a_later_one_clears_what_a_cut_off_write_left() {
        let dir = std::env::temp_dir().join(format!("aimeat-env-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let env = dir.join(".env");
        replace(&env, "KEY=one\n").unwrap();
        // The place is taken by a folder, so the last step fails and the temporary file goes away.
        let blocked = dir.join("blocked");
        std::fs::create_dir_all(blocked.join("inside")).unwrap();
        assert!(replace(&blocked, "KEY=two\n").is_err());
        assert_eq!(std::fs::read_to_string(&env).unwrap(), "KEY=one\n");

        std::fs::write(dir.join(".env.0123456789abcdef01234567.tmp"), "KEY=cut").unwrap();
        std::fs::write(dir.join(".env.mine.tmp"), "the person's own").unwrap();
        replace(&env, "KEY=three\n").unwrap();
        let mut names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, [".env", ".env.mine.tmp", "blocked"]);
        assert_eq!(std::fs::read_to_string(&env).unwrap(), "KEY=three\n");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
