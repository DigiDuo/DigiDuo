//! A SHARC+ object with `merge = [...]` in its `[[object]]`: prebuilt SHARC+ objects (repository-relative `.dko.json` paths, made by
//! another build step, such as a lift of stock DSP code with `tools/dsplift`, finding 176) are merged into the object assembled from
//! its sources, so the packer still sees one DSP object. The merged files are build output under `out/` and are never committed; a
//! module whose merged object is absent is skipped by `patchkit build` and refused by `pack` with the command that makes it.

use crate::dko::Dko;
use crate::error::*;
use std::collections::BTreeSet;
use std::path::Path;

/// Why the object cannot be built now: the first merged file that is absent, with the command that makes it.
pub fn absent(root: &Path, merge: &[String]) -> Option<String> {
    merge.iter().find(|m| !root.join(m).is_file()).map(|m| {
        let name = Path::new(m)
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_suffix(".dko.json"))
            .unwrap_or(m);
        format!(
            "{m} is absent: `uv run python -m tools.dsplift.lift {name}` makes it from your own stock image (firmware/README.md)"
        )
    })
}

fn read(root: &Path, m: &str) -> Result<Dko> {
    let text = std::fs::read_to_string(root.join(m)).map_err(|e| err!("{m}: {e}"))?;
    serde_json::from_str(&text).map_err(|e| err!("{m}: {e}"))
}

/// The `source_sha256` of the merged object: the hash of the sources' hash and of each merged object's `source_sha256`.
pub fn source_hash(root: &Path, own: &str, merge: &[String]) -> Result<String> {
    if merge.is_empty() {
        return Ok(own.to_string());
    }
    if let Some(why) = absent(root, merge) {
        return Err(Error(why));
    }
    let mut text = own.to_string();
    for m in merge {
        text.push('\n');
        text.push_str(&read(root, m)?.source_sha256);
    }
    Ok(crate::error::sha256_hex(text.as_bytes()))
}

/// `obj` with the sections, symbols and relocations of every merged object; `source_sha256` is [`source_hash`]'s.
pub fn merged(root: &Path, mut obj: Dko, merge: &[String]) -> Result<Dko> {
    if merge.is_empty() {
        return Ok(obj);
    }
    let hash = source_hash(root, &obj.source_sha256, merge)?;
    for m in merge {
        let other = read(root, m)?;
        join(&mut obj, other).map_err(|e| err!("merge {m}: {}", e.0))?;
        obj.toolchain.insert(format!("merged.{m}"), String::new());
    }
    obj.source_sha256 = hash;
    Ok(obj)
}

/// Append `other` to `obj`: both SHARC+, no section name and no defined symbol in both. An undefined symbol of one that the
/// other defines becomes defined.
pub fn join(obj: &mut Dko, other: Dko) -> Result<()> {
    if obj.arch != "sharc" || other.arch != "sharc" {
        return Err(err!("only SHARC+ objects merge"));
    }
    let names: BTreeSet<&str> = obj.sections.iter().map(|s| s.name.as_str()).collect();
    if let Some(s) = other
        .sections
        .iter()
        .find(|s| names.contains(s.name.as_str()))
    {
        return Err(err!("section {} is in both objects", s.name));
    }
    // relocations name their symbol, so a defined name (global or local) may be in one object only
    let defined = |d: &Dko| -> BTreeSet<String> {
        d.symbols
            .iter()
            .filter(|s| s.section.is_some())
            .map(|s| s.name.clone())
            .collect()
    };
    let (mine, theirs) = (defined(obj), defined(&other));
    if let Some(n) = mine.intersection(&theirs).next() {
        return Err(err!("symbol {n} is defined in both objects"));
    }
    obj.symbols
        .retain(|s| s.section.is_some() || !theirs.contains(&s.name));
    let undefined: BTreeSet<String> = obj
        .symbols
        .iter()
        .filter(|s| s.section.is_none())
        .map(|s| s.name.clone())
        .collect();
    obj.symbols
        .extend(other.symbols.into_iter().filter(|s| match s.section {
            Some(_) => true,
            None => !mine.contains(&s.name) && !undefined.contains(&s.name),
        }));
    obj.sections.extend(other.sections);
    obj.relocs.extend(other.relocs);
    Ok(())
}

#[cfg(test)]
mod tests;
