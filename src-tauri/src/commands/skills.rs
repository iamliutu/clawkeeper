use serde_json::Value;
use std::sync::Mutex;
use once_cell::sync::Lazy;
#[cfg(target_os = "windows")]
#[allow(unused_imports)]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const NO_WINDOW: u32 = 0x08000000;

const SKILLHUB_JSON_URL: &str = "https://cloudcache.tencentcs.com/qcloud/tea/app/data/skills.2d46363b.json?max_age=31536000";

struct SkillHubCache {
    skills: Vec<Value>,
    loaded_at: std::time::Instant,
}

static SKILLHUB_CACHE: Lazy<Mutex<Option<SkillHubCache>>> = Lazy::new(|| Mutex::new(None));

async fn ensure_skillhub_cache() -> Result<(), String> {
    {
        let cache = SKILLHUB_CACHE.lock().unwrap();
        if let Some(ref c) = *cache {
            if c.loaded_at.elapsed() < std::time::Duration::from_secs(3600) {
                return Ok(());
            }
        }
    }
    // Try loading from local cache file first
    let cache_path = super::openclaw_dir().join("skillhub-skills.json");
    let local_fresh = cache_path.exists() && {
        cache_path.metadata()
            .and_then(|m| m.modified())
            .map(|t| t.elapsed().unwrap_or_default() < std::time::Duration::from_secs(86400))
            .unwrap_or(false)
    };
    if local_fresh {
        if let Ok(content) = std::fs::read_to_string(&cache_path) {
            if let Ok(parsed) = serde_json::from_str::<Value>(&content) {
                if let Some(arr) = parsed.get("skills").and_then(|s| s.as_array()) {
                    let mut cache = SKILLHUB_CACHE.lock().unwrap();
                    *cache = Some(SkillHubCache {
                        skills: arr.clone(),
                        loaded_at: std::time::Instant::now(),
                    });
                    return Ok(());
                }
            }
        }
    }
    // Fetch from remote
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;
    let resp = client.get(SKILLHUB_JSON_URL).send().await
        .map_err(|e| format!("下载 SkillHub 数据失败，请检查网络: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载 SkillHub 数据失败: HTTP {}", resp.status()));
    }
    let body = resp.bytes().await
        .map_err(|e| format!("读取 SkillHub 数据失败: {e}"))?;
    let parsed: Value = serde_json::from_slice(&body)
        .map_err(|e| format!("解析 SkillHub 数据失败: {e}"))?;
    let skills = parsed.get("skills").and_then(|s| s.as_array()).cloned().unwrap_or_default();
    // Save to local cache
    if let Some(parent) = cache_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&cache_path, &body);
    let mut cache = SKILLHUB_CACHE.lock().unwrap();
    *cache = Some(SkillHubCache {
        skills,
        loaded_at: std::time::Instant::now(),
    });
    Ok(())
}

fn openclaw_command_async() -> tokio::process::Command {
    let enhanced = super::enhanced_path();
    if cfg!(windows) {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/C", "openclaw"]);
        c.env("PATH", &enhanced);
        #[cfg(windows)]
        c.creation_flags(NO_WINDOW);
        c
    } else {
        let mut c = tokio::process::Command::new("openclaw");
        c.env("PATH", &enhanced);
        c
    }
}

fn extract_json(text: &str) -> Option<Value> {
    if let Ok(v) = serde_json::from_str::<Value>(text) {
        return Some(v);
    }
    for (i, ch) in text.char_indices() {
        if ch == '{' || ch == '[' {
            if let Ok(v) = serde_json::from_str::<Value>(&text[i..]) {
                return Some(v);
            }
            let mut de = serde_json::Deserializer::from_str(&text[i..]).into_iter::<Value>();
            if let Some(Ok(v)) = de.next() {
                return Some(v);
            }
        }
    }
    None
}

#[tauri::command]
pub async fn skills_list() -> Result<Value, String> {
    let output = openclaw_command_async()
        .args(["skills", "list", "--json"])
        .output()
        .await;

    match output {
        Ok(o) if o.status.success() => {
            let stdout = String::from_utf8_lossy(&o.stdout);
            extract_json(&stdout).ok_or_else(|| "解析失败: 输出中未找到有效 JSON".to_string())
        }
        _ => scan_local_skills(),
    }
}

#[tauri::command]
pub async fn skills_skillhub_check() -> Result<Value, String> {
    match ensure_skillhub_cache().await {
        Ok(()) => {
            let cache = SKILLHUB_CACHE.lock().unwrap();
            let count = cache.as_ref().map(|c| c.skills.len()).unwrap_or(0);
            Ok(serde_json::json!({ "installed": true, "version": format!("{} skills", count) }))
        }
        Err(_) => Ok(serde_json::json!({ "installed": false })),
    }
}

#[tauri::command]
pub async fn skills_skillhub_setup() -> Result<Value, String> {
    // Force refresh the cache
    {
        let mut cache = SKILLHUB_CACHE.lock().unwrap();
        *cache = None;
    }
    let cache_path = super::openclaw_dir().join("skillhub-skills.json");
    let _ = std::fs::remove_file(&cache_path);
    ensure_skillhub_cache().await?;
    let count = SKILLHUB_CACHE.lock().unwrap().as_ref().map(|c| c.skills.len()).unwrap_or(0);
    Ok(serde_json::json!({ "success": true, "output": format!("已加载 {} 个技能", count) }))
}

#[tauri::command]
pub async fn skills_skillhub_search(query: String) -> Result<Value, String> {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return Ok(Value::Array(vec![]));
    }
    ensure_skillhub_cache().await?;
    let cache = SKILLHUB_CACHE.lock().unwrap();
    let skills = match cache.as_ref() {
        Some(c) => &c.skills,
        None => return Err("SkillHub 数据未加载".to_string()),
    };
    let keywords: Vec<&str> = q.split_whitespace().collect();
    let mut scored: Vec<(f64, &Value)> = skills.iter().filter_map(|s| {
        let slug = s.get("slug").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let name = s.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let desc = s.get("description_zh").and_then(|v| v.as_str())
            .or_else(|| s.get("description").and_then(|v| v.as_str()))
            .unwrap_or("").to_lowercase();
        let tags: Vec<String> = s.get("tags").and_then(|v| v.as_array())
            .map(|arr| arr.iter().filter_map(|t| t.as_str().map(|s| s.to_lowercase())).collect())
            .unwrap_or_default();
        let mut score: f64 = 0.0;
        for kw in &keywords {
            if slug == *kw || name.to_lowercase() == *kw { score += 10.0; }
            else if slug.contains(kw) { score += 5.0; }
            else if name.contains(kw) { score += 4.0; }
            else if tags.iter().any(|t| t.contains(kw)) { score += 3.0; }
            else if desc.contains(kw) { score += 1.0; }
        }
        // Boost by popularity
        let downloads = s.get("downloads").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let stars = s.get("stars").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if score > 0.0 { score += (downloads.ln_1p() + stars.ln_1p() * 2.0) * 0.1; }
        if score > 0.0 { Some((score, s)) } else { None }
    }).collect();
    scored.sort_by(|a, b| b.0.partial_cmp(&a.0).unwrap_or(std::cmp::Ordering::Equal));
    let items: Vec<Value> = scored.iter().take(20).map(|(score, s)| {
        serde_json::json!({
            "slug": s.get("slug").and_then(|v| v.as_str()).unwrap_or(""),
            "displayName": s.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "description": s.get("description_zh").and_then(|v| v.as_str())
                .or_else(|| s.get("description").and_then(|v| v.as_str())).unwrap_or(""),
            "version": s.get("version").and_then(|v| v.as_str()).unwrap_or(""),
            "homepage": s.get("homepage").and_then(|v| v.as_str()).unwrap_or(""),
            "downloads": s.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
            "stars": s.get("stars").and_then(|v| v.as_u64()).unwrap_or(0),
            "owner": s.get("owner").and_then(|v| v.as_str()).unwrap_or(""),
            "score": *score,
            "source": "skillhub"
        })
    }).collect();
    Ok(Value::Array(items))
}

#[tauri::command]
pub async fn skills_skillhub_enrich(names: Vec<String>) -> Result<Value, String> {
    if names.is_empty() {
        return Ok(serde_json::json!({}));
    }
    let _ = ensure_skillhub_cache().await;
    let cache = SKILLHUB_CACHE.lock().unwrap();
    let skills = match cache.as_ref() {
        Some(c) => &c.skills,
        None => return Ok(serde_json::json!({})),
    };
    let lookup: std::collections::HashMap<String, &Value> = skills.iter()
        .filter_map(|s| {
            let slug = s.get("slug").and_then(|v| v.as_str())?.to_lowercase();
            Some((slug, s))
        })
        .collect();
    let mut result = serde_json::Map::new();
    for name in &names {
        let key = name.to_lowercase();
        if let Some(s) = lookup.get(&key) {
            let desc = s.get("description_zh").and_then(|v| v.as_str())
                .or_else(|| s.get("description").and_then(|v| v.as_str()))
                .unwrap_or("");
            if !desc.is_empty() {
                result.insert(name.clone(), serde_json::json!({
                    "description": desc,
                    "homepage": s.get("homepage").and_then(|v| v.as_str()).unwrap_or(""),
                    "downloads": s.get("downloads").and_then(|v| v.as_u64()).unwrap_or(0),
                    "stars": s.get("stars").and_then(|v| v.as_u64()).unwrap_or(0),
                }));
            }
        }
    }
    Ok(Value::Object(result))
}

#[tauri::command]
pub async fn skills_skillhub_install(slug: String) -> Result<Value, String> {
    // SkillHub skills are ClawHub skills, use clawhub CLI to install
    skills_clawhub_install(slug).await
}

#[tauri::command]
pub async fn skills_clawhub_search(query: String) -> Result<Value, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(Value::Array(vec![]));
    }
    let path_env = super::enhanced_path();
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/c", "npx", "-y", "clawhub", "search", &q]);
        c.creation_flags(NO_WINDOW);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = tokio::process::Command::new("npx");
        c.args(["-y", "clawhub", "search", &q]);
        c
    };
    cmd.env("PATH", &path_env);
    let output = cmd.output().await
        .map_err(|e| format!("执行 clawhub 失败: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("搜索失败: {}", stderr.trim()));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    let items: Vec<Value> = stdout.lines()
        .map(|l| l.trim())
        .filter(|l| !l.is_empty() && !l.starts_with('-') && !l.starts_with("Search"))
        .map(|l| {
            let parts: Vec<&str> = l.splitn(2, char::is_whitespace).collect();
            let slug = parts.first().unwrap_or(&"").trim();
            let desc = parts.get(1).unwrap_or(&"").trim();
            serde_json::json!({ "slug": slug, "description": desc, "source": "clawhub" })
        })
        .filter(|v| !v["slug"].as_str().unwrap_or("").is_empty())
        .collect();
    Ok(Value::Array(items))
}

#[tauri::command]
pub async fn skills_clawhub_install(slug: String) -> Result<Value, String> {
    let path_env = super::enhanced_path();
    let openclaw_dir = super::openclaw_dir();
    let skills_dir = openclaw_dir.join("skills");
    if !skills_dir.exists() {
        std::fs::create_dir_all(&skills_dir).map_err(|e| format!("创建 skills 目录失败: {e}"))?;
    }
    let workdir = openclaw_dir.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/c", "npx", "-y", "clawhub", "install", &slug, "--force", "--workdir", &workdir]);
        c.creation_flags(NO_WINDOW);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = {
        let mut c = tokio::process::Command::new("npx");
        c.args(["-y", "clawhub", "install", &slug, "--force", "--workdir", &workdir]);
        c
    };
    cmd.env("PATH", &path_env);
    let output = cmd.output().await
        .map_err(|e| format!("执行 clawhub 失败: {e}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if !output.status.success() {
        return Err(format!("安装失败: {}", stderr.trim()));
    }
    Ok(serde_json::json!({ "success": true, "slug": slug, "output": stdout.trim() }))
}

#[tauri::command]
pub async fn skills_uninstall(name: String) -> Result<Value, String> {
    if name.is_empty() || name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err("无效的 Skill 名称".to_string());
    }
    let skills_dir = super::openclaw_dir().join("skills").join(&name);
    if !skills_dir.exists() {
        return Err(format!("Skill「{name}」不存在"));
    }
    std::fs::remove_dir_all(&skills_dir).map_err(|e| format!("删除失败: {e}"))?;
    Ok(serde_json::json!({ "success": true, "name": name }))
}

fn scan_local_skills() -> Result<Value, String> {
    let skills_dir = super::openclaw_dir().join("skills");
    if !skills_dir.exists() {
        return Ok(serde_json::json!({ "skills": [], "source": "local-scan", "cliAvailable": false }));
    }
    let mut skills = Vec::new();
    if let Ok(entries) = std::fs::read_dir(&skills_dir) {
        for entry in entries.flatten() {
            let ft = match entry.file_type() { Ok(ft) => ft, Err(_) => continue };
            if !ft.is_dir() && !ft.is_symlink() { continue; }
            let name = entry.file_name().to_string_lossy().to_string();
            let skill_md = entry.path().join("SKILL.md");
            let description = if skill_md.exists() { parse_skill_description(&skill_md) } else { String::new() };
            skills.push(serde_json::json!({
                "name": name, "description": description, "source": "managed",
                "eligible": true, "bundled": false, "filePath": skill_md.to_string_lossy(),
            }));
        }
    }
    Ok(serde_json::json!({ "skills": skills, "source": "local-scan", "cliAvailable": false }))
}

fn parse_skill_description(path: &std::path::Path) -> String {
    let content = match std::fs::read_to_string(path) { Ok(c) => c, Err(_) => return String::new() };
    if !content.starts_with("---") { return String::new(); }
    if let Some(end) = content[3..].find("---") {
        let fm = &content[3..3 + end];
        for line in fm.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("description:") {
                return rest.trim().trim_matches('"').trim_matches('\'').to_string();
            }
        }
    }
    String::new()
}
