use serde::Serialize;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    LazyLock, Mutex, MutexGuard,
};

const NO_WINDOW: u32 = 0x08000000;
const DEFAULT_GATEWAY_PORT: u16 = 18789;

static OPENCLAW_IN_WSL: AtomicBool = AtomicBool::new(false);
static OPENCLAW_CONFIG_WRITE_LOCK: LazyLock<Mutex<()>> = LazyLock::new(|| Mutex::new(()));
static OPENCLAW_CONFIG_TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn generate_gateway_token() -> String {
    use rand::rngs::OsRng;
    use rand::RngCore;

    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);

    let mut token = String::with_capacity(64);
    for byte in bytes {
        token.push_str(&format!("{byte:02x}"));
    }
    token
}

fn is_wsl_mode() -> bool {
    OPENCLAW_IN_WSL.load(Ordering::Relaxed)
}

#[cfg(windows)]
fn wsl_cmd_hidden(args: &[&str]) -> Option<std::process::Output> {
    use std::os::windows::process::CommandExt;
    let cmd_str = std::iter::once("openclaw".to_string())
        .chain(args.iter().map(|a| shell_escape(a)))
        .collect::<Vec<_>>()
        .join(" ");
    Command::new("wsl")
        .args(["bash", "-lc", &cmd_str])
        .creation_flags(NO_WINDOW)
        .output()
        .ok()
}

#[cfg(windows)]
fn shell_escape(s: &str) -> String {
    if s.contains(' ') || s.contains('\'') || s.contains('"') {
        format!("'{}'", s.replace('\'', "'\\''"))
    } else {
        s.to_string()
    }
}

#[cfg(windows)]
fn detect_via_wsl() -> Option<(String, String)> {
    let output = wsl_cmd_hidden(&["--version"])?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let version = text.split_whitespace().last().unwrap_or(&text).to_string();
    if version.is_empty() {
        return None;
    }
    let edition = detect_edition_via_wsl().unwrap_or_else(|| "官方版".to_string());
    Some((edition, version))
}

#[cfg(windows)]
fn detect_edition_via_wsl() -> Option<String> {
    use std::os::windows::process::CommandExt;
    let output = Command::new("wsl")
        .args(["bash", "-lc", "npm list -g --depth=0 --json"])
        .creation_flags(NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    let deps = json.get("dependencies")?;
    let zh_packages = ["@qingchencloud/openclaw-zh", "@anthropic-ai/openclaw-zh"];
    for pkg in &zh_packages {
        if deps.get(*pkg).is_some() {
            return Some("汉化版".to_string());
        }
    }
    None
}

#[derive(Serialize)]
pub struct OpenClawStatus {
    pub installed: bool,
    pub running: bool,
    pub version: Option<String>,
    pub edition: Option<String>,
    pub pid: Option<u32>,
    pub port: Option<u16>,
    pub uptime: Option<String>,
}

#[derive(Serialize)]
pub struct GatewayInfo {
    pub port: u16,
    pub mode: String,
    pub bind: String,
    pub auth_mode: String,
    pub token: Option<String>,
    pub config_path: Option<String>,
}

fn strip_utf8_bom(text: &str) -> &str {
    text.trim_start_matches('\u{feff}')
}

fn parse_openclaw_config_text(text: &str) -> Result<serde_json::Value, String> {
    json5::from_str(strip_utf8_bom(text)).map_err(|e| format!("解析配置失败: {e}"))
}

fn parse_openclaw_config_text_silent(text: &str) -> Option<serde_json::Value> {
    json5::from_str(strip_utf8_bom(text)).ok()
}

fn openclaw_config_path() -> Result<PathBuf, String> {
    dirs::home_dir()
        .map(|h| h.join(".openclaw").join("openclaw.json"))
        .ok_or("无法获取用户目录".to_string())
}

fn lock_openclaw_config_write() -> Result<MutexGuard<'static, ()>, String> {
    OPENCLAW_CONFIG_WRITE_LOCK
        .lock()
        .map_err(|_| "配置文件正在恢复中，请重启程序后重试".to_string())
}

fn read_openclaw_config_value(path: &Path) -> Result<serde_json::Value, String> {
    let text = std::fs::read_to_string(path).map_err(|e| format!("读取配置失败: {e}"))?;
    if text.trim().is_empty() {
        return Ok(serde_json::json!({}));
    }
    parse_openclaw_config_text(&text)
}

fn read_openclaw_config_value_or_default(path: &Path) -> Result<serde_json::Value, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => {
            if text.trim().is_empty() {
                Ok(serde_json::json!({}))
            } else {
                parse_openclaw_config_text(&text)
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(serde_json::json!({})),
        Err(err) => Err(format!("读取配置失败: {err}")),
    }
}

fn read_gateway_port_at_path(path: &Path) -> u16 {
    read_openclaw_config_value_or_default(path)
        .ok()
        .and_then(|json| json.pointer("/gateway/port").and_then(|value| value.as_u64()))
        .and_then(|port| u16::try_from(port).ok())
        .unwrap_or(DEFAULT_GATEWAY_PORT)
}

fn read_gateway_port_from_config() -> u16 {
    openclaw_config_path()
        .ok()
        .map(|path| read_gateway_port_at_path(&path))
        .unwrap_or(DEFAULT_GATEWAY_PORT)
}

fn next_openclaw_config_temp_path(path: &Path) -> Result<PathBuf, String> {
    let parent = path.parent().ok_or("配置路径无效".to_string())?;
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("配置文件名无效".to_string())?;
    let suffix = OPENCLAW_CONFIG_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    Ok(parent.join(format!(".{file_name}.tmp-{}-{suffix}", std::process::id())))
}

fn write_openclaw_config_atomically(path: &Path, config: &serde_json::Value) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }

    let temp_path = next_openclaw_config_temp_path(path)?;
    let output = serde_json::to_string_pretty(config).map_err(|e| format!("序列化失败: {e}"))?;

    let write_result = (|| -> Result<(), String> {
        let mut temp_file = std::fs::File::create(&temp_path)
            .map_err(|e| format!("创建临时配置失败: {e}"))?;
        temp_file
            .write_all(output.as_bytes())
            .map_err(|e| format!("写入临时配置失败: {e}"))?;
        temp_file
            .sync_all()
            .map_err(|e| format!("保存临时配置失败: {e}"))?;
        drop(temp_file);

        std::fs::rename(&temp_path, path).map_err(|e| format!("替换配置失败: {e}"))?;
        Ok(())
    })();

    if write_result.is_err() {
        let _ = std::fs::remove_file(&temp_path);
    }

    write_result
}

fn mutate_openclaw_config_at_path<T, F>(
    path: &Path,
    allow_missing: bool,
    mutator: F,
) -> Result<T, String>
where
    F: FnOnce(&mut serde_json::Value) -> Result<T, String>,
{
    let _lock = lock_openclaw_config_write()?;
    let mut config = if allow_missing {
        read_openclaw_config_value_or_default(path)?
    } else {
        read_openclaw_config_value(path)?
    };
    let result = mutator(&mut config)?;
    write_openclaw_config_atomically(path, &config)?;
    Ok(result)
}

fn ensure_initial_openclaw_config(path: &Path) -> Result<(), String> {
    let _lock = lock_openclaw_config_write()?;
    if path.exists() {
        return Ok(());
    }

    let token = generate_gateway_token();
    let initial_config = serde_json::json!({
        "gateway": {
            "mode": "local",
            "auth": {
                "mode": "token",
                "token": token
            }
        }
    });

    write_openclaw_config_atomically(path, &initial_config)
}

fn update_gateway_config_at_path(path: &Path, key: String, value: String) -> Result<(), String> {
    mutate_openclaw_config_at_path(path, true, move |json| {
        let gw = json
            .as_object_mut()
            .ok_or("配置格式错误")?
            .entry("gateway")
            .or_insert_with(|| serde_json::json!({}))
            .as_object_mut()
            .ok_or("gateway 格式错误")?;

        match key.as_str() {
            "port" => {
                let port: u16 = value.parse().map_err(|_| "端口号无效")?;
                if port < 1024 {
                    return Err("端口号需在 1024-65535 之间".to_string());
                }
                gw.insert("port".to_string(), serde_json::json!(port));
            }
            "mode" => {
                if value != "local" && value != "remote" {
                    return Err("模式只能是 local 或 remote".to_string());
                }
                gw.insert("mode".to_string(), serde_json::json!(value));
            }
            "bind" => {
                if !["loopback", "0.0.0.0", "lan", "auto", "tailnet", "custom"]
                    .contains(&value.as_str())
                {
                    return Err(
                        "绑定地址只能是 loopback、lan、0.0.0.0、auto、tailnet 或 custom"
                            .to_string(),
                    );
                }
                gw.insert("bind".to_string(), serde_json::json!(value));
            }
            "auth.mode" => {
                if !["token", "password", "none", "trusted-proxy"].contains(&value.as_str()) {
                    return Err(
                        "认证方式只能是 token、password、none 或 trusted-proxy".to_string(),
                    );
                }
                let auth = gw
                    .entry("auth")
                    .or_insert_with(|| serde_json::json!({}))
                    .as_object_mut()
                    .ok_or("auth 格式错误")?;
                auth.insert("mode".to_string(), serde_json::json!(value));
            }
            "auth.token" => {
                let auth = gw
                    .entry("auth")
                    .or_insert_with(|| serde_json::json!({}))
                    .as_object_mut()
                    .ok_or("auth 格式错误")?;
                auth.insert("token".to_string(), serde_json::json!(value));
            }
            "auth.password" => {
                let auth = gw
                    .entry("auth")
                    .or_insert_with(|| serde_json::json!({}))
                    .as_object_mut()
                    .ok_or("auth 格式错误")?;
                auth.insert("password".to_string(), serde_json::json!(value));
            }
            _ => return Err(format!("不支持的配置项: {key}")),
        }

        Ok(())
    })
}

fn write_openclaw_config_at_path(path: &Path, config: serde_json::Value) -> Result<(), String> {
    let _lock = lock_openclaw_config_write()?;
    write_openclaw_config_atomically(path, &config)
}

fn update_agent_identity_at_path(
    path: &Path,
    id: String,
    name: Option<String>,
    emoji: Option<String>,
) -> Result<String, String> {
    mutate_openclaw_config_at_path(path, false, move |config| {
        ensure_agents_list(config)?;

        let agents_list = config
            .pointer_mut("/agents/list")
            .and_then(|l| l.as_array_mut())
            .ok_or("配置格式错误")?;

        let agent = find_or_create_agent(agents_list, &id)?;

        if agent.get("identity").and_then(|i| i.as_object()).is_none() {
            agent
                .as_object_mut()
                .ok_or("Agent 格式错误")?
                .insert("identity".to_string(), serde_json::json!({}));
        }
        let identity = agent
            .get_mut("identity")
            .and_then(|i| i.as_object_mut())
            .ok_or("identity 格式错误")?;

        if let Some(n) = name {
            if !n.is_empty() {
                identity.insert("name".to_string(), serde_json::Value::String(n));
            }
        }
        if let Some(e) = emoji {
            if !e.is_empty() {
                identity.insert("emoji".to_string(), serde_json::Value::String(e));
            }
        }

        Ok("已更新".to_string())
    })
}

fn update_agent_model_at_path(path: &Path, id: String, model: String) -> Result<String, String> {
    mutate_openclaw_config_at_path(path, false, move |config| {
        ensure_agents_list(config)?;

        let agents_list = config
            .pointer_mut("/agents/list")
            .and_then(|l| l.as_array_mut())
            .ok_or("配置格式错误")?;

        let agent = find_or_create_agent(agents_list, &id)?;

        agent
            .as_object_mut()
            .ok_or("Agent 格式错误")?
            .insert("model".to_string(), serde_json::json!({ "primary": model }));

        Ok("已更新".to_string())
    })
}

fn set_agent_channels_at_path(
    path: &Path,
    id: String,
    channels: serde_json::Value,
) -> Result<String, String> {
    mutate_openclaw_config_at_path(path, false, move |config| {
        ensure_agents_list(config)?;

        let agents_list = config
            .pointer_mut("/agents/list")
            .and_then(|l| l.as_array_mut())
            .ok_or("配置格式错误")?;

        let agent = find_or_create_agent(agents_list, &id)?;
        agent
            .as_object_mut()
            .ok_or("Agent 格式错误")?
            .insert("channels".to_string(), channels);

        Ok("已保存".to_string())
    })
}

fn hidden_cmd(program: &str, args: &[&str]) -> Option<std::process::Output> {
    let enhanced = super::enhanced_path();
    #[cfg(windows)]
    {
        let mut cmd_args = vec!["/C", program];
        cmd_args.extend_from_slice(args);
        let mut c = Command::new("cmd");
        c.args(&cmd_args);
        c.env("PATH", &enhanced);
        use std::os::windows::process::CommandExt;
        c.creation_flags(NO_WINDOW);
        c.output().ok()
    }
    #[cfg(not(windows))]
    {
        Command::new(program).args(args).env("PATH", &enhanced).output().ok()
    }
}

fn detect_openclaw_package() -> Option<(String, String)> {
    // Try CLI first — fastest (~200ms for --version vs ~3s for npm list)
    if let Some(result) = detect_via_cli() {
        OPENCLAW_IN_WSL.store(false, Ordering::Relaxed);
        return Some(result);
    }
    // Fallback: npm list -g (slower, but can detect edition reliably)
    if let Some(result) = detect_via_npm() {
        OPENCLAW_IN_WSL.store(false, Ordering::Relaxed);
        return Some(result);
    }
    // Fallback: check via WSL on Windows
    #[cfg(windows)]
    if let Some(result) = detect_via_wsl() {
        OPENCLAW_IN_WSL.store(true, Ordering::Relaxed);
        return Some(result);
    }
    None
}

fn detect_via_npm() -> Option<(String, String)> {
    let output = hidden_cmd("npm", &["list", "-g", "--depth=0", "--json"])?;
    let text = String::from_utf8_lossy(&output.stdout);
    let json: serde_json::Value = serde_json::from_str(&text).ok()?;
    let deps = json.get("dependencies")?;

    let candidates: &[(&str, &str)] = &[
        ("@qingchencloud/openclaw-zh", "汉化版"),
        ("@anthropic-ai/openclaw-zh", "汉化版"),
        ("openclaw", "官方版"),
        ("@anthropic-ai/openclaw", "官方版"),
    ];

    for &(pkg_name, edition) in candidates {
        if let Some(pkg) = deps.get(pkg_name) {
            if let Some(ver) = pkg.get("version").and_then(|v| v.as_str()) {
                return Some((edition.to_string(), ver.to_string()));
            }
        }
    }
    None
}

fn detect_via_cli() -> Option<(String, String)> {
    let output = hidden_cmd("openclaw", &["--version"])?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    // Try to extract version from output like "openclaw 2026.3.7" or just "2026.3.7"
    let version = text.split_whitespace().last().unwrap_or(&text).to_string();
    if version.is_empty() {
        return None;
    }

    // Detect edition by checking package.json at the resolved path
    let edition = detect_edition_from_binary().unwrap_or_else(|| "官方版".to_string());
    Some((edition, version))
}

fn detect_edition_from_binary() -> Option<String> {
    let zh_packages = ["@qingchencloud/openclaw-zh", "@anthropic-ai/openclaw-zh"];

    let mut locations: Vec<String> = vec![
        "/usr/local/lib/node_modules".into(),
        "/opt/homebrew/lib/node_modules".into(),
    ];

    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            locations.push(format!(r"{}\npm\node_modules", appdata));
        }
        if let Ok(localappdata) = std::env::var("LOCALAPPDATA") {
            locations.push(format!(r"{}\pnpm\global\node_modules", localappdata));
        }
    }

    for base in &locations {
        for pkg in &zh_packages {
            if std::path::Path::new(base).join(pkg).join("package.json").exists() {
                return Some("汉化版".to_string());
            }
        }
    }
    None
}

fn find_gateway_pid() -> Option<u32> {
    #[cfg(windows)]
    {
        // Check WSL process if in WSL mode
        if is_wsl_mode() {
            use std::os::windows::process::CommandExt;
            let output = Command::new("wsl")
                .args(["bash", "-lc", "pgrep -f 'openclaw.*gateway'"])
                .creation_flags(NO_WINDOW)
                .output()
                .ok()?;
            if output.status.success() {
                return String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .next()
                    .and_then(|s| s.trim().parse::<u32>().ok());
            }
            return None;
        }

        let output = hidden_cmd(
            "wmic",
            &["process", "where", "Name='node.exe'", "get", "ProcessId,CommandLine", "/format:list"],
        )?;
        let text = String::from_utf8_lossy(&output.stdout);
        eprintln!("[clawkeeper] find_gateway_pid wmic output ({} bytes):", text.len());

        let mut current_cmdline = String::new();
        let mut current_pid: Option<u32> = None;

        for line in text.lines() {
            let line = line.trim();
            if let Some(cl) = line.strip_prefix("CommandLine=") {
                current_cmdline = cl.to_lowercase();
                eprintln!("[clawkeeper]   cmdline: {}", &current_cmdline[..current_cmdline.len().min(200)]);
            } else if let Some(pid_str) = line.strip_prefix("ProcessId=") {
                current_pid = pid_str.trim().parse().ok();
            }

            if !current_cmdline.is_empty() && current_pid.is_some() {
                let has_oc = current_cmdline.contains("openclaw");
                let has_gw = current_cmdline.contains("gateway");
                if has_oc && has_gw {
                    eprintln!("[clawkeeper]   MATCH pid={:?}", current_pid);
                    return current_pid;
                }
                current_cmdline.clear();
                current_pid = None;
            }
        }
        eprintln!("[clawkeeper]   no matching process found");
        None
    }
    #[cfg(not(windows))]
    {
        let output = Command::new("pgrep")
            .args(["-f", "openclaw.*gateway"])
            .output()
            .ok()?;
        String::from_utf8_lossy(&output.stdout)
            .lines()
            .next()
            .and_then(|s| s.trim().parse::<u32>().ok())
    }
}

#[tauri::command]
pub async fn get_openclaw_status() -> OpenClawStatus {
    tokio::task::spawn_blocking(|| {
        let package_info = detect_openclaw_package();
        let pid = find_gateway_pid();
        let port = pid.map(|_| read_gateway_port_from_config());

        OpenClawStatus {
            installed: package_info.is_some(),
            running: pid.is_some(),
            version: package_info.as_ref().map(|(_, v)| v.clone()),
            edition: package_info.as_ref().map(|(e, _)| e.clone()),
            pid,
            port,
            uptime: None,
        }
    })
    .await
    .unwrap_or(OpenClawStatus {
        installed: false,
        running: false,
        version: None,
        edition: None,
        pid: None,
        port: None,
        uptime: None,
    })
}

/// macOS: 扫描 LaunchAgents 目录查找 openclaw 相关的 plist label
#[cfg(target_os = "macos")]
fn find_launchd_label() -> Option<String> {
    let home = dirs::home_dir()?;
    let agents_dir = home.join("Library/LaunchAgents");
    if let Ok(entries) = std::fs::read_dir(&agents_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.contains("openclaw") && name.ends_with(".plist") {
                return Some(name.trim_end_matches(".plist").to_string());
            }
        }
    }
    None
}

#[cfg(target_os = "macos")]
fn get_uid() -> Result<u32, String> {
    let output = Command::new("id").arg("-u").output().map_err(|e| format!("获取 UID 失败: {e}"))?;
    String::from_utf8_lossy(&output.stdout).trim().parse::<u32>().map_err(|e| format!("解析 UID 失败: {e}"))
}

/// macOS: 用 launchctl 检测服务状态
#[cfg(target_os = "macos")]
fn check_launchd_status(uid: u32, label: &str) -> (bool, Option<u32>) {
    let target = format!("gui/{}/{}", uid, label);
    let output = Command::new("launchctl").args(["print", &target]).output();
    let Ok(out) = output else { return (false, None); };
    if !out.status.success() { return (false, None); }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut pid: Option<u32> = None;
    let mut running = false;
    for line in stdout.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("pid = ") {
            if let Ok(p) = rest.trim().parse::<u32>() { pid = Some(p); }
        }
        if let Some(rest) = trimmed.strip_prefix("state = ") {
            running = rest.trim() == "running";
        }
    }
    (running, pid)
}

/// macOS: 不通过 launchctl 时，直接启动 openclaw gateway
#[cfg(target_os = "macos")]
fn start_gateway_direct() -> Result<String, String> {
    let enhanced = super::enhanced_path();
    let log_dir = dirs::home_dir()
        .unwrap_or_default()
        .join(".openclaw")
        .join("logs");
    std::fs::create_dir_all(&log_dir).ok();
    let stdout_log = std::fs::OpenOptions::new()
        .create(true).append(true)
        .open(log_dir.join("gateway.log"))
        .map_err(|e| format!("创建日志文件失败: {e}"))?;
    let stderr_log = std::fs::OpenOptions::new()
        .create(true).append(true)
        .open(log_dir.join("gateway.err.log"))
        .map_err(|e| format!("创建错误日志文件失败: {e}"))?;
    Command::new("openclaw")
        .arg("gateway")
        .env("PATH", &enhanced)
        .stdin(std::process::Stdio::null())
        .stdout(stdout_log)
        .stderr(stderr_log)
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "OpenClaw CLI 未找到，请确认已安装".to_string()
            } else {
                format!("启动 Gateway 失败: {e}")
            }
        })?;
    std::thread::sleep(std::time::Duration::from_secs(2));
    Ok("Gateway 已启动".to_string())
}

#[tauri::command]
pub async fn start_gateway() -> Result<String, String> {
    if find_gateway_pid().is_some() {
        return Ok("Gateway 已在运行中".to_string());
    }

    let config_path = openclaw_config_path()?;

    // Ensure config file exists before starting
    ensure_initial_openclaw_config(&config_path)?;

    // Pre-flight: check config validity before starting
    if let Ok(json) = read_openclaw_config_value_or_default(&config_path) {
        let auth_mode = json
            .pointer("/gateway/auth/mode")
            .and_then(|v| v.as_str())
            .unwrap_or("token");
        if auth_mode == "password" {
            let has_pw = json
                .pointer("/gateway/auth/password")
                .and_then(|v| v.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            if !has_pw {
                return Err("启动失败: 认证方式为「密码」但未设置密码，请在设置页配置密码或切换为 Token 认证".to_string());
            }
        }
        if auth_mode == "token" {
            let has_token = json
                .pointer("/gateway/auth/token")
                .and_then(|v| v.as_str())
                .map(|s| !s.is_empty())
                .unwrap_or(false);
            if !has_token {
                return Err("启动失败: 认证方式为「Token」但未设置 Token，请在设置页配置".to_string());
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(label) = find_launchd_label() {
            let uid = get_uid()?;
            let home = dirs::home_dir().unwrap_or_default();
            let plist_path = format!("{}/Library/LaunchAgents/{}.plist", home.display(), label);
            let domain_target = format!("gui/{}", uid);
            let service_target = format!("gui/{}/{}", uid, label);

            if std::path::Path::new(&plist_path).exists() {
                let bootstrap_out = Command::new("launchctl")
                    .args(["bootstrap", &domain_target, &plist_path])
                    .output()
                    .map_err(|e| format!("bootstrap 失败: {e}"))?;
                if !bootstrap_out.status.success() {
                    let stderr = String::from_utf8_lossy(&bootstrap_out.stderr);
                    if !stderr.contains("already bootstrapped") && !stderr.trim().is_empty() {
                        return start_gateway_direct();
                    }
                }
                let kickstart_out = Command::new("launchctl")
                    .args(["kickstart", &service_target])
                    .output()
                    .map_err(|e| format!("kickstart 失败: {e}"))?;
                if !kickstart_out.status.success() {
                    let stderr = String::from_utf8_lossy(&kickstart_out.stderr);
                    if !stderr.trim().is_empty() {
                        return start_gateway_direct();
                    }
                }
                // Poll for startup
                for _ in 0..10 {
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                    if find_gateway_pid().is_some() {
                        return Ok("Gateway 已启动".to_string());
                    }
                }
                return Err("Gateway 启动超时".to_string());
            }
        }
        return start_gateway_direct();
    }

    #[cfg(not(target_os = "macos"))]
    {
        let log_dir = dirs::home_dir()
            .map(|h| h.join(".openclaw"))
            .unwrap_or_else(|| std::path::PathBuf::from("."));
        let _ = std::fs::create_dir_all(&log_dir);
        let log_path = log_dir.join("clawkeeper-gateway.log");
        let log_file = std::fs::File::create(&log_path)
            .map_err(|e| format!("创建日志文件失败: {e}"))?;
        let log_err = log_file.try_clone()
            .map_err(|e| format!("克隆日志文件失败: {e}"))?;

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const DETACHED: u32 = 0x08000000 | 0x00000200;
            if is_wsl_mode() {
                std::process::Command::new("wsl")
                    .args(["bash", "-lc", "nohup openclaw gateway run &"])
                    .stdout(log_file)
                    .stderr(log_err)
                    .stdin(std::process::Stdio::null())
                    .creation_flags(DETACHED)
                    .spawn()
                    .map_err(|e| format!("WSL 启动失败: {}", e))?;
            } else {
                std::process::Command::new("cmd")
                    .args(["/C", "openclaw", "gateway", "run"])
                    .stdout(log_file)
                    .stderr(log_err)
                    .stdin(std::process::Stdio::null())
                    .creation_flags(DETACHED)
                    .spawn()
                    .map_err(|e| format!("启动失败: {}", e))?;
            }
        }
        #[cfg(not(windows))]
        {
            std::process::Command::new("openclaw")
                .args(["gateway", "run"])
                .env("PATH", super::enhanced_path())
                .stdout(log_file)
                .stderr(log_err)
                .stdin(std::process::Stdio::null())
                .spawn()
                .map_err(|e| format!("启动失败: {}", e))?;
        }

        for i in 0..10 {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let pid = find_gateway_pid();
            eprintln!("[clawkeeper] start_gateway poll {}: pid={:?}", i + 1, pid);
            if pid.is_some() {
                return Ok(format!("Gateway 已启动，日志: {}", log_path.display()));
            }
        }

        let log_content = std::fs::read_to_string(&log_path).unwrap_or_default();
        let tail: String = log_content.lines().rev().take(20).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>().join("\n");
        Err(format!("Gateway 启动超时\n日志路径: {}\n最后输出:\n{}", log_path.display(), tail))
    }
}

fn stop_gateway_sync() -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        // macOS: 优先用 launchctl bootout 停止 launchd 管理的服务
        if let Some(label) = find_launchd_label() {
            if let Ok(uid) = get_uid() {
                let service_target = format!("gui/{}/{}", uid, label);
                let output = Command::new("launchctl")
                    .args(["bootout", &service_target])
                    .output()
                    .map_err(|e| format!("停止失败: {e}"))?;
                if output.status.success() {
                    return Ok("Gateway 已停止".to_string());
                }
                let stderr = String::from_utf8_lossy(&output.stderr);
                if stderr.contains("No such process") || stderr.contains("Could not find specified service") {
                    // 不是 launchd 管理的，走 kill 逻辑
                } else if !stderr.trim().is_empty() {
                    return Err(format!("停止失败: {stderr}"));
                } else {
                    return Ok("Gateway 已停止".to_string());
                }
            }
        }
        // Fallback: 直接 kill
        if let Some(pid) = find_gateway_pid() {
            Command::new("kill").arg(pid.to_string()).output().map_err(|e| e.to_string())?;
            return Ok("Gateway 已停止".to_string());
        }
        return Err("未找到运行中的 Gateway 进程".to_string());
    }

    #[cfg(not(target_os = "macos"))]
    {
        if let Some(pid) = find_gateway_pid() {
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                if is_wsl_mode() {
                    let kill_cmd = format!("kill {}", pid);
                    Command::new("wsl")
                        .args(["bash", "-lc", &kill_cmd])
                        .creation_flags(NO_WINDOW)
                        .output()
                        .map_err(|e| e.to_string())?;
                } else {
                    Command::new("taskkill")
                        .args(["/F", "/PID", &pid.to_string()])
                        .creation_flags(NO_WINDOW)
                        .output()
                        .map_err(|e| e.to_string())?;
                }
            }
            #[cfg(not(windows))]
            {
                Command::new("kill")
                    .arg(pid.to_string())
                    .output()
                    .map_err(|e| e.to_string())?;
            }
            Ok("Gateway 已停止".to_string())
        } else {
            Err("未找到运行中的 Gateway 进程".to_string())
        }
    }
}

#[tauri::command]
pub async fn stop_gateway() -> Result<String, String> {
    tokio::task::spawn_blocking(stop_gateway_sync)
        .await
        .map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn restart_gateway() -> Result<String, String> {
    let _ = stop_gateway().await;
    // 等进程完全退出
    for _ in 0..10 {
        if find_gateway_pid().is_none() { break; }
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    }
    start_gateway().await
}

#[tauri::command]
pub fn get_agent_count() -> Result<(u32, String), String> {
    let openclaw_dir = dirs::home_dir()
        .map(|h| h.join(".openclaw"))
        .ok_or("无法获取用户目录")?;
    let agents_dir = openclaw_dir.join("agents");
    if !agents_dir.exists() {
        return Ok((0, "main".to_string()));
    }
    let mut count = 0u32;
    let mut default_name = "main".to_string();
    if let Ok(entries) = std::fs::read_dir(&agents_dir) {
        for entry in entries.flatten() {
            if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                count += 1;
                if count == 1 {
                    default_name = entry.file_name().to_string_lossy().to_string();
                }
            }
        }
    }
    if count == 0 {
        count = 1;
    }
    Ok((count, default_name))
}

#[tauri::command]
pub fn check_model_configured() -> bool {
    dirs::home_dir()
        .map(|h| h.join(".openclaw").join("openclaw.json"))
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| parse_openclaw_config_text_silent(&text))
        .and_then(|json| {
            let providers = json.pointer("/models/providers")?.as_object()?;
            // Check if any provider has a non-empty apiKey
            for (_key, val) in providers {
                if let Some(key) = val.get("apiKey").and_then(|k| k.as_str()) {
                    if !key.is_empty() {
                        return Some(true);
                    }
                }
            }
            None
        })
        .unwrap_or(false)
}

#[tauri::command]
pub fn update_gateway_config(key: String, value: String) -> Result<(), String> {
    let path = openclaw_config_path()?;
    update_gateway_config_at_path(&path, key, value)
}

#[tauri::command]
pub fn read_openclaw_config() -> Result<serde_json::Value, String> {
    let path = openclaw_config_path()?;
    read_openclaw_config_value_or_default(&path).map_err(|e| e.replacen("解析配置失败", "解析失败", 1))
}

#[tauri::command]
pub fn read_channel_pairing(channel: String) -> Result<serde_json::Value, String> {
    let filename = format!("{}-pairing.json", channel);
    let path = dirs::home_dir()
        .map(|h| h.join(".openclaw").join("credentials").join(&filename))
        .ok_or("无法获取用户目录")?;
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return Ok(serde_json::json!({ "version": 1, "requests": [] }));
    }
    serde_json::from_str(text).map_err(|e| format!("解析失败: {e}"))
}

#[tauri::command]
pub fn remove_channel_pairing(channel: String, user_id: String) -> Result<(), String> {
    let filename = format!("{}-pairing.json", channel);
    let path = dirs::home_dir()
        .map(|h| h.join(".openclaw").join("credentials").join(&filename))
        .ok_or("无法获取用户目录")?;
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let text = text.trim_start_matches('\u{feff}');
    if text.trim().is_empty() {
        return Ok(());
    }
    let mut data: serde_json::Value = serde_json::from_str(text).map_err(|e| format!("解析失败: {e}"))?;
    if let Some(requests) = data.get_mut("requests").and_then(|r| r.as_array_mut()) {
        requests.retain(|r| r.get("id").and_then(|v| v.as_str()) != Some(&user_id));
    }
    let output = serde_json::to_string_pretty(&data).map_err(|e| format!("序列化失败: {e}"))?;
    std::fs::write(&path, output).map_err(|e| format!("写入失败: {e}"))
}

#[tauri::command]
pub fn approve_channel_pairing(channel: String, code: String) -> Result<String, String> {
    let output = openclaw_cmd_hidden(&["pairing", "approve", &channel, &code])?;
    let stdout = String::from_utf8_lossy(&output.stdout).to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).to_string();
    if output.status.success() {
        Ok(stdout)
    } else {
        Err(format!("{}{}", stdout, stderr))
    }
}

#[tauri::command]
pub fn read_channel_allow_from(channel: String) -> Result<serde_json::Value, String> {
    let creds_dir = dirs::home_dir()
        .map(|h| h.join(".openclaw").join("credentials"))
        .ok_or("无法获取用户目录")?;
    let prefix = format!("{}-", channel);
    let suffix = "-allowFrom.json";
    let mut all_members: Vec<serde_json::Value> = Vec::new();

    if let Ok(entries) = std::fs::read_dir(&creds_dir) {
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with(&prefix) && name.ends_with(suffix) {
                let account_id = &name[prefix.len()..name.len() - suffix.len()];
                let text = std::fs::read_to_string(entry.path()).unwrap_or_default();
                let text = text.trim_start_matches('\u{feff}');
                if let Ok(data) = serde_json::from_str::<serde_json::Value>(text) {
                    if let Some(arr) = data.get("allowFrom").and_then(|v| v.as_array()) {
                        for id in arr {
                            if let Some(id_str) = id.as_str() {
                                all_members.push(serde_json::json!({
                                    "id": id_str,
                                    "accountId": account_id,
                                }));
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(serde_json::json!(all_members))
}

#[tauri::command]
pub fn write_openclaw_config(config: serde_json::Value) -> Result<(), String> {
    let path = openclaw_config_path()?;
    write_openclaw_config_at_path(&path, config).map_err(|e| e.replacen("替换配置失败", "写入失败", 1))
}

#[tauri::command]
pub fn get_gateway_info() -> GatewayInfo {
    let config_path = dirs::home_dir()
        .map(|h| h.join(".openclaw").join("openclaw.json"))
        .filter(|p| p.exists())
        .map(|p| p.to_string_lossy().to_string());

    let json = config_path
        .as_ref()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|text| parse_openclaw_config_text_silent(&text));

    let port = json.as_ref()
        .and_then(|j| j.pointer("/gateway/port")?.as_u64())
        .unwrap_or(DEFAULT_GATEWAY_PORT as u64) as u16;

    let mode_raw = json.as_ref()
        .and_then(|j| j.pointer("/gateway/mode")?.as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| "local".to_string());
    let mode = match mode_raw.as_str() {
        "local" => "本地模式",
        "remote" => "远程模式",
        _ => &mode_raw,
    }.to_string();

    let bind = json.as_ref()
        .and_then(|j| j.pointer("/gateway/bind")?.as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| "loopback".to_string());

    let auth_mode = json.as_ref()
        .and_then(|j| j.pointer("/gateway/auth/mode")?.as_str().map(|s| s.to_string()))
        .unwrap_or_else(|| "token".to_string());

    let token = json.as_ref()
        .and_then(|j| j.pointer("/gateway/auth/token")?.as_str().map(|s| s.to_string()));

    GatewayInfo {
        port,
        mode,
        bind,
        auth_mode,
        token,
        config_path,
    }
}

fn openclaw_dir() -> std::path::PathBuf {
    dirs::home_dir().unwrap_or_default().join(".openclaw")
}

fn openclaw_cmd_hidden(args: &[&str]) -> Result<std::process::Output, String> {
    #[cfg(windows)]
    if is_wsl_mode() {
        use std::os::windows::process::CommandExt;
        let cmd_str = std::iter::once("openclaw".to_string())
            .chain(args.iter().map(|a| shell_escape(a)))
            .collect::<Vec<_>>()
            .join(" ");
        return Command::new("wsl")
            .args(["bash", "-lc", &cmd_str])
            .creation_flags(NO_WINDOW)
            .output()
            .map_err(|e| format!("WSL 执行失败: {e}"));
    }

    let enhanced = super::enhanced_path();
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd_args = vec!["/C", "openclaw"];
        cmd_args.extend_from_slice(args);
        Command::new("cmd")
            .args(&cmd_args)
            .env("PATH", &enhanced)
            .creation_flags(NO_WINDOW)
            .output()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    "OpenClaw CLI 未找到，请确认已安装".to_string()
                } else {
                    format!("执行失败: {e}")
                }
            })
    }
    #[cfg(not(windows))]
    {
        Command::new("openclaw")
            .args(args)
            .env("PATH", &enhanced)
            .output()
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::NotFound {
                    "OpenClaw CLI 未找到，请确认已安装".to_string()
                } else {
                    format!("执行失败: {e}")
                }
            })
    }
}

fn list_agents_sync() -> Result<serde_json::Value, String> {
    let output = openclaw_cmd_hidden(&["agents", "list", "--json"])?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("获取 Agent 列表失败: {stderr}"));
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str(&stdout).map_err(|e| format!("解析 JSON 失败: {e}"))
}

#[tauri::command]
pub async fn list_agents() -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(list_agents_sync)
        .await
        .map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn get_skills_count() -> Result<(u32, u32), String> {
    tokio::task::spawn_blocking(|| {
        let output = openclaw_cmd_hidden(&["skills", "list", "--json"])?;
        if !output.status.success() {
            return Ok((0, 0));
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let val: serde_json::Value = serde_json::from_str(&stdout).map_err(|e| format!("解析 JSON 失败: {e}"))?;
        let skills = val.get("skills").and_then(|s| s.as_array());
        match skills {
            Some(arr) => {
                let total = arr.len() as u32;
                let eligible = arr.iter().filter(|s| s.get("eligible").and_then(|e| e.as_bool()).unwrap_or(false)).count() as u32;
                Ok((eligible, total))
            }
            None => Ok((0, 0)),
        }
    })
    .await
    .map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn add_agent(name: String, model: String, workspace: Option<String>) -> Result<serde_json::Value, String> {
    tokio::task::spawn_blocking(move || {
        let ws = match workspace {
            Some(ref w) if !w.is_empty() => std::path::PathBuf::from(w),
            _ => openclaw_dir().join("agents").join(&name).join("workspace"),
        };

        let ws_str = ws.to_string_lossy().to_string();
        let mut args = vec![
            "agents", "add", &name,
            "--non-interactive",
            "--workspace", &ws_str,
            "--json",
        ];
        if !model.is_empty() {
            args.push("--model");
            args.push(&model);
        }

        let output = openclaw_cmd_hidden(&args)?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("创建 Agent 失败: {stderr}"));
        }
        list_agents_sync()
    })
    .await
    .map_err(|e| format!("任务执行失败: {e}"))?
}

#[tauri::command]
pub async fn delete_agent(id: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        if id == "main" {
            return Err("不能删除默认 Agent".to_string());
        }
        let output = openclaw_cmd_hidden(&["agents", "delete", &id])?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("删除 Agent 失败: {stderr}"));
        }
        Ok("已删除".to_string())
    })
    .await
    .map_err(|e| format!("任务执行失败: {e}"))?
}

fn ensure_agents_list(config: &mut serde_json::Value) -> Result<(), String> {
    let root = config.as_object_mut().ok_or("配置格式错误")?;
    let agents = root
        .entry("agents")
        .or_insert_with(|| serde_json::json!({}));
    let agents_obj = agents.as_object_mut().ok_or("agents 格式错误")?;
    if agents_obj.get("list").and_then(|l| l.as_array()).is_none() {
        // Build a default "main" entry from agents.defaults
        let workspace = agents_obj.get("defaults")
            .and_then(|d| d.get("workspace"))
            .and_then(|w| w.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                openclaw_dir().join("workspace").to_string_lossy().to_string()
            });
        let model_primary = agents_obj.get("defaults")
            .and_then(|d| d.pointer("/model/primary"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let mut main_agent = serde_json::json!({
            "id": "main",
            "default": true,
            "workspace": workspace,
            "identity": { "name": "眼神清澈的大学生" },
        });
        if let Some(mp) = model_primary {
            main_agent
                .as_object_mut()
                .ok_or("默认 Agent 格式错误")?
                .insert("model".to_string(), serde_json::json!({ "primary": mp }));
        }
        agents_obj.insert("list".to_string(), serde_json::json!([main_agent]));
    }

    Ok(())
}

fn find_or_create_agent<'a>(list: &'a mut Vec<serde_json::Value>, id: &str) -> Result<&'a mut serde_json::Value, String> {
    let pos = list.iter().position(|a| a.get("id").and_then(|v| v.as_str()) == Some(id));
    match pos {
        Some(i) => Ok(&mut list[i]),
        None => Err(format!("Agent「{id}」不存在")),
    }
}

#[tauri::command]
pub fn update_agent_identity(id: String, name: Option<String>, emoji: Option<String>) -> Result<String, String> {
    let path = openclaw_config_path()?;
    update_agent_identity_at_path(&path, id, name, emoji)
}

#[tauri::command]
pub fn update_agent_model(id: String, model: String) -> Result<String, String> {
    let path = openclaw_config_path()?;
    update_agent_model_at_path(&path, id, model)
}

#[tauri::command]
pub fn get_agent_channels(id: String) -> Result<serde_json::Value, String> {
    let path = openclaw_dir().join("openclaw.json");
    let content = std::fs::read_to_string(&path).map_err(|e| format!("读取配置失败: {e}"))?;
    let config = parse_openclaw_config_text(&content)?;

    let agents_list = config.pointer("/agents/list")
        .and_then(|l| l.as_array())
        .ok_or("配置格式错误")?;

    let agent = agents_list.iter()
        .find(|a| a.get("id").and_then(|v| v.as_str()) == Some(&id))
        .ok_or(format!("Agent「{id}」不存在"))?;

    Ok(agent.get("channels").cloned().unwrap_or(serde_json::json!([])))
}

#[tauri::command]
pub fn set_agent_channels(id: String, channels: serde_json::Value) -> Result<String, String> {
    let path = openclaw_config_path()?;
    set_agent_channels_at_path(&path, id, channels)
}

#[tauri::command]
pub async fn check_plugin_installed(plugin_name: String) -> bool {
    tokio::task::spawn_blocking(move || {
        let ext_dir = dirs::home_dir()
            .unwrap_or_default()
            .join(".openclaw")
            .join("extensions");
        if !ext_dir.exists() {
            return false;
        }
        if let Ok(entries) = std::fs::read_dir(&ext_dir) {
            for entry in entries.flatten() {
                if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                    continue;
                }
                let pkg_json = entry.path().join("package.json");
                if let Ok(content) = std::fs::read_to_string(&pkg_json) {
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&content) {
                        if json.get("name").and_then(|n| n.as_str()) == Some(&plugin_name) {
                            return true;
                        }
                    }
                }
            }
        }
        false
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
pub fn open_directory(path: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        Command::new("explorer")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    #[cfg(not(windows))]
    {
        Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| format!("打开目录失败: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        generate_gateway_token, mutate_openclaw_config_at_path, read_gateway_port_at_path,
        read_openclaw_config_value, write_openclaw_config_atomically, DEFAULT_GATEWAY_PORT,
    };
    use std::fs;
    use std::path::PathBuf;
    use std::sync::{Arc, Barrier};
    use std::thread;
    use std::time::Duration;

    fn test_config_path(test_name: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "clawkeeper-gateway-tests-{}-{test_name}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("should create test directory");
        path.join("openclaw.json")
    }

    fn write_raw_test_config(path: &std::path::Path, content: &str) {
        fs::write(path, content).expect("should write raw config");
    }

    #[test]
    fn test_generate_token_length() {
        let token = generate_gateway_token();
        assert_eq!(token.len(), 64);
    }

    #[test]
    fn test_generate_token_uniqueness() {
        let first = generate_gateway_token();
        let second = generate_gateway_token();
        assert_ne!(first, second);
    }

    #[test]
    fn test_generate_token_hex_format() {
        let token = generate_gateway_token();
        assert!(token.chars().all(|ch| ch.is_ascii_hexdigit()));
    }

    #[test]
    fn test_concurrent_config_writes_preserve_both_changes() {
        let path = test_config_path("concurrent-writes");
        let initial = serde_json::json!({
            "gateway": {
                "mode": "local",
                "auth": {
                    "mode": "token",
                    "token": "abc123"
                }
            },
            "agents": {
                "list": [
                    {
                        "id": "main",
                        "default": true,
                        "workspace": "workspace",
                        "identity": {
                            "name": "测试 Agent"
                        }
                    }
                ]
            }
        });
        write_openclaw_config_atomically(&path, &initial).expect("should seed config");

        let barrier = Arc::new(Barrier::new(2));
        let path_a = path.clone();
        let barrier_a = Arc::clone(&barrier);
        let first = thread::spawn(move || {
            barrier_a.wait();
            mutate_openclaw_config_at_path(&path_a, false, |config| {
                let gateway = config
                    .pointer_mut("/gateway")
                    .and_then(|value| value.as_object_mut())
                    .ok_or("gateway 格式错误")?;
                gateway.insert("bind".to_string(), serde_json::json!("lan"));
                thread::sleep(Duration::from_millis(150));
                Ok(())
            })
        });

        let path_b = path.clone();
        let barrier_b = Arc::clone(&barrier);
        let second = thread::spawn(move || {
            barrier_b.wait();
            mutate_openclaw_config_at_path(&path_b, false, |config| {
                let agents = config
                    .pointer_mut("/agents/list")
                    .and_then(|value| value.as_array_mut())
                    .ok_or("agents.list 格式错误")?;
                let main_agent = agents
                    .iter_mut()
                    .find(|agent| agent.get("id").and_then(|value| value.as_str()) == Some("main"))
                    .ok_or("main Agent 不存在")?;
                main_agent
                    .as_object_mut()
                    .ok_or("Agent 格式错误")?
                    .insert(
                        "model".to_string(),
                        serde_json::json!({ "primary": "claude-3-7-sonnet" }),
                    );
                Ok(())
            })
        });

        first.join().expect("first writer should finish").expect("first writer should succeed");
        second.join().expect("second writer should finish").expect("second writer should succeed");

        let final_config = read_openclaw_config_value(&path).expect("should read final config");
        assert_eq!(
            final_config.pointer("/gateway/bind").and_then(|value| value.as_str()),
            Some("lan")
        );
        assert_eq!(
            final_config
                .pointer("/agents/list/0/model/primary")
                .and_then(|value| value.as_str()),
            Some("claude-3-7-sonnet")
        );

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_openclaw_config_value_supports_json5_comments() {
        let path = test_config_path("json5-comments");
        write_raw_test_config(
            &path,
            r#"{
                // gateway comment
                "gateway": {
                    "mode": "local"
                }
            }"#,
        );

        let config = read_openclaw_config_value(&path).expect("should parse JSON5 comments");
        assert_eq!(
            config.pointer("/gateway/mode").and_then(|value| value.as_str()),
            Some("local")
        );

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_openclaw_config_value_supports_trailing_commas() {
        let path = test_config_path("json5-trailing-commas");
        write_raw_test_config(
            &path,
            r#"{
                "gateway": {
                    "mode": "local",
                },
            }"#,
        );

        let config = read_openclaw_config_value(&path).expect("should parse trailing commas");
        assert_eq!(
            config.pointer("/gateway/mode").and_then(|value| value.as_str()),
            Some("local")
        );

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_openclaw_config_value_supports_unquoted_keys() {
        let path = test_config_path("json5-unquoted-keys");
        write_raw_test_config(
            &path,
            r#"{
                gateway: {
                    mode: "local"
                }
            }"#,
        );

        let config = read_openclaw_config_value(&path).expect("should parse unquoted keys");
        assert_eq!(
            config.pointer("/gateway/mode").and_then(|value| value.as_str()),
            Some("local")
        );

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_openclaw_config_value_supports_standard_json() {
        let path = test_config_path("standard-json");
        write_raw_test_config(&path, r#"{"gateway":{"mode":"local"}}"#);

        let config = read_openclaw_config_value(&path).expect("should parse standard JSON");
        assert_eq!(
            config.pointer("/gateway/mode").and_then(|value| value.as_str()),
            Some("local")
        );

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_openclaw_config_value_supports_bom_with_json5() {
        let path = test_config_path("bom-json5");
        write_raw_test_config(
            &path,
            "\u{feff}{\n  gateway: {\n    mode: 'local',\n  },\n}",
        );

        let config = read_openclaw_config_value(&path).expect("should parse BOM-prefixed JSON5");
        assert_eq!(
            config.pointer("/gateway/mode").and_then(|value| value.as_str()),
            Some("local")
        );

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_openclaw_config_value_returns_chinese_parse_error() {
        let path = test_config_path("invalid-json5");
        write_raw_test_config(&path, "{ gateway: ");

        let error = read_openclaw_config_value(&path).expect_err("should reject invalid JSON5");
        assert!(error.starts_with("解析配置失败:"));

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_gateway_port_at_path_returns_configured_port() {
        let path = test_config_path("gateway-port-configured");
        write_raw_test_config(
            &path,
            r#"{
                gateway: {
                    port: 24567,
                },
            }"#,
        );

        assert_eq!(read_gateway_port_at_path(&path), 24567);

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_gateway_port_at_path_defaults_when_port_missing() {
        let path = test_config_path("gateway-port-missing");
        write_raw_test_config(
            &path,
            r#"{
                gateway: {
                    mode: 'local',
                },
            }"#,
        );

        assert_eq!(read_gateway_port_at_path(&path), DEFAULT_GATEWAY_PORT);

        let _ = fs::remove_dir_all(path.parent().expect("test file should have parent"));
    }

    #[test]
    fn test_read_gateway_port_at_path_defaults_when_config_missing() {
        let path = test_config_path("gateway-port-file-missing");
        let parent = path.parent().expect("test file should have parent").to_path_buf();
        let _ = fs::remove_file(&path);

        assert_eq!(read_gateway_port_at_path(&path), DEFAULT_GATEWAY_PORT);

        let _ = fs::remove_dir_all(parent);
    }
}
