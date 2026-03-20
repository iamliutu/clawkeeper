mod env_check;
mod install;
mod gateway;
mod models;
mod skills;
mod update;

pub use env_check::*;
pub use install::*;
pub use gateway::*;
pub use models::*;
pub use skills::*;
pub use update::*;

use std::path::PathBuf;
use std::sync::OnceLock;

pub fn openclaw_dir() -> PathBuf {
    dirs::home_dir().unwrap_or_default().join(".openclaw")
}

static ENHANCED_PATH_CACHE: OnceLock<String> = OnceLock::new();

/// Tauri GUI 应用从 Finder/Dock 启动时 PATH 非常有限，
/// 不包含 nvm、homebrew 等用户安装的路径，
/// 需要手动补充常见的 Node.js / npm 安装路径。
pub fn enhanced_path() -> String {
    ENHANCED_PATH_CACHE.get_or_init(build_enhanced_path).clone()
}

fn build_enhanced_path() -> String {
    let current = std::env::var("PATH").unwrap_or_default();
    let home = dirs::home_dir().unwrap_or_default();

    #[cfg(target_os = "macos")]
    {
        let mut extra: Vec<String> = vec![
            "/usr/local/bin".into(),
            "/opt/homebrew/bin".into(),
            format!("{}/.nvm/current/bin", home.display()),
            format!("{}/.volta/bin", home.display()),
            format!("{}/.nodenv/shims", home.display()),
            format!("{}/n/bin", home.display()),
            format!("{}/.npm-global/bin", home.display()),
        ];
        if let Ok(prefix) = std::env::var("NPM_CONFIG_PREFIX") {
            extra.push(format!("{}/bin", prefix));
        }
        let nvm_versions = home.join(".nvm/versions/node");
        if nvm_versions.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
                for entry in entries.flatten() {
                    let bin = entry.path().join("bin");
                    if bin.is_dir() {
                        extra.push(bin.to_string_lossy().to_string());
                    }
                }
            }
        }
        let fnm_dir = std::env::var("FNM_DIR")
            .ok()
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share/fnm"));
        let fnm_versions = fnm_dir.join("node-versions");
        if fnm_versions.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&fnm_versions) {
                for entry in entries.flatten() {
                    let bin = entry.path().join("installation/bin");
                    if bin.is_dir() {
                        extra.push(bin.to_string_lossy().to_string());
                    }
                }
            }
        }
        let mut parts: Vec<&str> = extra.iter().map(|s| s.as_str()).collect();
        if !current.is_empty() {
            parts.push(&current);
        }
        parts.join(":")
    }

    #[cfg(target_os = "windows")]
    {
        let pf = std::env::var("ProgramFiles").unwrap_or_else(|_| r"C:\Program Files".into());
        let pf86 = std::env::var("ProgramFiles(x86)").unwrap_or_else(|_| r"C:\Program Files (x86)".into());
        let localappdata = std::env::var("LOCALAPPDATA").unwrap_or_default();
        let appdata = std::env::var("APPDATA").unwrap_or_default();
        let mut extra: Vec<String> = vec![format!(r"{}\nodejs", pf), format!(r"{}\nodejs", pf86)];
        if !appdata.is_empty() {
            extra.push(format!(r"{}\npm", appdata));
            extra.push(format!(r"{}\nvm", appdata));
        }
        if !localappdata.is_empty() {
            extra.push(format!(r"{}\Programs\nodejs", localappdata));
            extra.push(format!(r"{}\pnpm", localappdata));
        }
        if !appdata.is_empty() {
            extra.push(format!(r"{}\pnpm", appdata));
        }
        extra.push(format!(r"{}\.volta\bin", home.display()));
        let mut parts: Vec<&str> = vec![];
        if !current.is_empty() {
            parts.push(&current);
        }
        for p in &extra {
            if std::path::Path::new(p).exists() {
                parts.push(p.as_str());
            }
        }
        parts.join(";")
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let mut extra: Vec<String> = vec![
            "/usr/local/bin".into(),
            format!("{}/.nvm/current/bin", home.display()),
            format!("{}/.volta/bin", home.display()),
        ];
        let nvm_versions = home.join(".nvm/versions/node");
        if nvm_versions.is_dir() {
            if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
                for entry in entries.flatten() {
                    let bin = entry.path().join("bin");
                    if bin.is_dir() {
                        extra.push(bin.to_string_lossy().to_string());
                    }
                }
            }
        }
        let mut parts: Vec<&str> = extra.iter().map(|s| s.as_str()).collect();
        if !current.is_empty() {
            parts.push(&current);
        }
        parts.join(":")
    }
}
