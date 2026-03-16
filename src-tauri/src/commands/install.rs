use serde::Serialize;
use std::io::BufRead;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::process::Command;
use reqwest::Url;
use tauri::{Emitter, AppHandle};

const NO_WINDOW: u32 = 0x08000000;
static SELECTED_NPM_REGISTRY: OnceLock<RwLock<Option<String>>> = OnceLock::new();

#[derive(Serialize, Clone)]
pub struct InstallProgress {
    pub line: String,
    pub progress: u32,
    pub done: bool,
    pub success: bool,
}

struct NpmRunOutcome {
    success: bool,
    output: String,
}

fn npm_command() -> Command {
    let enhanced = super::enhanced_path();
    if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", "npm"]);
        c.env("PATH", &enhanced);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(NO_WINDOW);
        }
        c
    } else {
        let mut c = Command::new("npm");
        c.env("PATH", &enhanced);
        c
    }
}

fn registry_store() -> &'static RwLock<Option<String>> {
    SELECTED_NPM_REGISTRY.get_or_init(|| RwLock::new(None))
}

fn get_selected_npm_registry() -> Option<String> {
    registry_store().read().ok().and_then(|value| value.clone())
}

fn validate_registry_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("镜像源地址不能为空，请重新选择镜像源".to_string());
    }

    let parsed = Url::parse(trimmed)
        .map_err(|_| "镜像源地址无效，请输入 http 或 https 地址".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed.to_string()),
        _ => Err("镜像源地址无效，请输入 http 或 https 地址".to_string()),
    }
}

fn registry_arg(registry: Option<&str>) -> Option<String> {
    registry.map(|value| format!("--registry={value}"))
}

fn apply_scoped_git_proxy_env(command: &mut Command) {
    command
        .env("GIT_CONFIG_COUNT", "3")
        .env("GIT_CONFIG_KEY_0", "url.https://github.com/.insteadOf")
        .env("GIT_CONFIG_VALUE_0", "ssh://git@github.com/")
        .env("GIT_CONFIG_KEY_1", "url.https://github.com/.insteadOf")
        .env("GIT_CONFIG_VALUE_1", "git@github.com:")
        .env("GIT_CONFIG_KEY_2", "url.https://gh-proxy.com/https://github.com/.insteadOf")
        .env("GIT_CONFIG_VALUE_2", "https://github.com/");
}

fn apply_scoped_git_proxy_env_tokio(command: &mut tokio::process::Command) {
    command
        .env("GIT_CONFIG_COUNT", "3")
        .env("GIT_CONFIG_KEY_0", "url.https://github.com/.insteadOf")
        .env("GIT_CONFIG_VALUE_0", "ssh://git@github.com/")
        .env("GIT_CONFIG_KEY_1", "url.https://github.com/.insteadOf")
        .env("GIT_CONFIG_VALUE_1", "git@github.com:")
        .env("GIT_CONFIG_KEY_2", "url.https://gh-proxy.com/https://github.com/.insteadOf")
        .env("GIT_CONFIG_VALUE_2", "https://github.com/");
}

fn push_line(lines: &Arc<Mutex<Vec<String>>>, line: String) {
    if let Ok(mut guard) = lines.lock() {
        guard.push(line);
    }
}

fn user_friendly_install_error(output: &str) -> String {
    let text = output.to_ascii_lowercase();
    let github_related = [
        "github.com",
        "gh-proxy.com",
        "git ls-remote",
        "git@github.com",
        "ssh://git@github.com/",
        "npm err! code 128",
        "npm error code 128",
    ];
    if github_related.iter().any(|pattern| text.contains(pattern)) {
        return "安装失败：访问 GitHub 依赖失败，请检查网络连接或开启 VPN 后重试".to_string();
    }

    if text.contains("eacces") || text.contains("permission denied") {
        return "安装失败：权限不足，请以管理员身份运行后重试".to_string();
    }

    if text.contains("etimeout") || text.contains("timed out") {
        return "安装失败：下载超时，请检查网络连接或更换镜像源后重试".to_string();
    }

    "安装失败，请检查网络连接或镜像源设置后重试".to_string()
}

fn emit_log(app: &AppHandle, event: &str, line: &str, progress: u32) {
    let _ = app.emit(event, InstallProgress {
        line: line.to_string(),
        progress,
        done: false,
        success: false,
    });
}

fn emit_done(app: &AppHandle, event: &str, success: bool, msg: &str) {
    let _ = app.emit(event, InstallProgress {
        line: msg.to_string(),
        progress: 100,
        done: true,
        success,
    });
}

fn run_npm_with_logs(
    app: &AppHandle,
    event: &str,
    args: &[String],
    registry: Option<&str>,
    progress_start: u32,
    progress_end: u32,
) -> Result<NpmRunOutcome, String> {
    let mut command_preview = args.join(" ");
    if let Some(arg) = registry_arg(registry) {
        command_preview.push(' ');
        command_preview.push_str(&arg);
    }
    let cmd_str = format!("$ npm {command_preview}");
    emit_log(app, event, &cmd_str, progress_start);

    let mut command = npm_command();
    command
        .args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    if let Some(arg) = registry_arg(registry) {
        command.arg(arg);
    }
    apply_scoped_git_proxy_env(&mut command);

    let mut child = command.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "无法启动 npm，请确认 Node.js 和 npm 已正确安装".to_string()
        } else {
            format!("无法启动安装命令，请稍后重试：{e}")
        }
    })?;

    let stderr = child.stderr.take();
    let stdout = child.stdout.take();
    let lines = Arc::new(Mutex::new(Vec::new()));
    let mut progress = progress_start;
    let step = if progress_end > progress_start {
        (progress_end - progress_start).max(1)
    } else { 1 };

    // Read stderr in a separate thread (npm outputs progress here)
    let app2 = app.clone();
    let event2 = event.to_string();
    let lines_for_stderr = Arc::clone(&lines);
    let handle = std::thread::spawn(move || {
        if let Some(pipe) = stderr {
            let reader = std::io::BufReader::new(pipe);
            for line in reader.lines().map_while(Result::ok) {
                let line = line.trim().to_string();
                if !line.is_empty() {
                    push_line(&lines_for_stderr, line.clone());
                    let _ = app2.emit(&event2, InstallProgress {
                        line,
                        progress: progress.min(progress_end - 5),
                        done: false,
                        success: false,
                    });
                    if progress < progress_end - 5 {
                        progress += 2.min(step / 10 + 1);
                    }
                }
            }
        }
    });

    // Read stdout
    if let Some(pipe) = stdout {
        let reader = std::io::BufReader::new(pipe);
        for line in reader.lines().map_while(Result::ok) {
            let line = line.trim().to_string();
            if !line.is_empty() {
                push_line(&lines, line.clone());
                emit_log(app, event, &line, progress.min(progress_end - 2));
            }
        }
    }

    let _ = handle.join();
    let status = child.wait().map_err(|e| e.to_string())?;
    emit_log(app, event, "", progress_end);
    let output = lines.lock().ok().map(|guard| guard.join("\n")).unwrap_or_default();
    Ok(NpmRunOutcome {
        success: status.success(),
        output,
    })
}

#[tauri::command]
pub fn get_npm_registry() -> Result<String, String> {
    if let Some(registry) = get_selected_npm_registry() {
        return Ok(registry);
    }

    npm_command()
        .args(["config", "get", "registry"])
        .output()
        .map_err(|e| format!("读取 npm 镜像源失败：{e}"))
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
}

#[tauri::command]
pub fn set_npm_registry(url: String) -> Result<(), String> {
    let registry = validate_registry_url(&url)?;
    let store = registry_store();
    let mut guard = store
        .write()
        .map_err(|_| "保存镜像源失败，请重试".to_string())?;
    *guard = Some(registry);
    Ok(())
}

#[tauri::command]
pub async fn test_mirror_latency(url: String) -> Result<u64, String> {
    let start = std::time::Instant::now();
    let mut cmd = tokio::process::Command::new("curl");
    cmd.args(["-sS", "-o", "nul", "-w", "%{http_code}", "--connect-timeout", "5", &url]);
    #[cfg(windows)]
    cmd.creation_flags(NO_WINDOW);
    let output = cmd.output().await.map_err(|e| e.to_string())?;
    let code = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if code.starts_with('2') || code.starts_with('3') {
        Ok(start.elapsed().as_millis() as u64)
    } else {
        Err(format!("HTTP {}", code))
    }
}

#[tauri::command]
pub async fn fetch_package_versions(package_name: String) -> Result<Vec<String>, String> {
    let enhanced = super::enhanced_path();
    let registry = get_selected_npm_registry();
    let mut cmd = tokio::process::Command::new(if cfg!(windows) { "cmd" } else { "npm" });
    cmd.env("PATH", &enhanced);
    apply_scoped_git_proxy_env_tokio(&mut cmd);
    if cfg!(windows) {
        cmd.args(["/C", "npm", "view", &package_name, "versions", "--json"]);
        #[cfg(windows)]
        cmd.creation_flags(NO_WINDOW);
    } else {
        cmd.args(["view", &package_name, "versions", "--json"]);
    }
    if let Some(arg) = registry_arg(registry.as_deref()) {
        cmd.arg(arg);
    }
    let output = cmd.output().await.map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
    }
    let text = String::from_utf8_lossy(&output.stdout);
    let versions: Vec<String> = serde_json::from_str(&text).unwrap_or_default();
    let mut result: Vec<String> = versions.into_iter().rev().take(20).collect();
    if result.is_empty() {
        result.push("latest".to_string());
    }
    Ok(result)
}

#[tauri::command]
pub async fn install_package(
    app: AppHandle,
    package_name: String,
    version: String,
) -> Result<bool, String> {
    let event = "install-progress";
    let registry = get_selected_npm_registry();

    // Step 1: Prepare scoped git proxy env only for this child process
    emit_log(&app, event, "准备安装环境...", 3);
    emit_log(&app, event, "GitHub 访问兼容设置仅对本次安装生效，不会修改系统配置", 8);

    // Step 2: npm install
    let pkg = if version.is_empty() || version == "latest" {
        package_name
    } else {
        format!("{}@{}", package_name, version)
    };

    let install_args = vec![
        "install".to_string(),
        "-g".to_string(),
        pkg,
        "--verbose".to_string(),
    ];
    let outcome = run_npm_with_logs(&app, event, &install_args, registry.as_deref(), 10, 90)?;

    if outcome.success {
        // Step 3: Verify installation
        emit_log(&app, event, "验证安装...", 92);
        let verify = npm_command()
            .args(["list", "-g", "--depth=0"])
            .output();
        if let Ok(out) = verify {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                let line = line.trim();
                if !line.is_empty() {
                    emit_log(&app, event, line, 95);
                }
            }
        }
        emit_done(&app, event, true, "✅ 安装完成");
    } else {
        let message = user_friendly_install_error(&outcome.output);
        emit_done(&app, event, false, &message);
        return Err(message);
    }

    Ok(true)
}

fn openclaw_command() -> Command {
    let enhanced = super::enhanced_path();
    if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", "openclaw"]);
        c.env("PATH", &enhanced);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(NO_WINDOW);
        }
        c
    } else {
        let mut c = Command::new("openclaw");
        c.env("PATH", &enhanced);
        c
    }
}

fn run_openclaw_with_logs(
    app: &AppHandle,
    event: &str,
    args: &[&str],
    progress_start: u32,
    progress_end: u32,
) -> Result<bool, String> {
    let cmd_str = format!("$ openclaw {}", args.join(" "));
    emit_log(app, event, &cmd_str, progress_start);

    let mut child = openclaw_command()
        .args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                "OpenClaw CLI 未找到，请确认已安装".to_string()
            } else {
                e.to_string()
            }
        })?;

    let stderr = child.stderr.take();
    let stdout = child.stdout.take();
    let mut progress = progress_start;
    let step = if progress_end > progress_start {
        (progress_end - progress_start).max(1)
    } else { 1 };

    let app2 = app.clone();
    let event2 = event.to_string();
    let handle = std::thread::spawn(move || {
        if let Some(pipe) = stderr {
            let reader = std::io::BufReader::new(pipe);
            for line in reader.lines().map_while(Result::ok) {
                let line = line.trim().to_string();
                if !line.is_empty() {
                    let _ = app2.emit(&event2, InstallProgress {
                        line,
                        progress: progress.min(progress_end - 5),
                        done: false,
                        success: false,
                    });
                    if progress < progress_end - 5 {
                        progress += 2.min(step / 10 + 1);
                    }
                }
            }
        }
    });

    if let Some(pipe) = stdout {
        let reader = std::io::BufReader::new(pipe);
        for line in reader.lines().map_while(Result::ok) {
            let line = line.trim().to_string();
            if !line.is_empty() {
                emit_log(app, event, &line, progress.min(progress_end - 2));
            }
        }
    }

    let _ = handle.join();
    let status = child.wait().map_err(|e| e.to_string())?;
    emit_log(app, event, "", progress_end);
    Ok(status.success())
}

#[tauri::command]
pub async fn install_openclaw_plugin(
    app: AppHandle,
    plugin_name: String,
) -> Result<bool, String> {
    let event = "plugin-install-progress";

    emit_log(&app, event, &format!("正在安装插件 {}...", plugin_name), 5);

    let success = run_openclaw_with_logs(&app, event, &["plugins", "install", &plugin_name], 10, 90)?;

    if success {
        emit_done(&app, event, true, &format!("✅ 插件 {} 安装完成", plugin_name));
    } else {
        emit_done(&app, event, false, &format!("❌ 插件 {} 安装失败", plugin_name));
    }

    Ok(success)
}

#[tauri::command]
pub async fn uninstall_package(
    app: AppHandle,
    package_name: String,
) -> Result<bool, String> {
    let event = "uninstall-progress";
    let registry = get_selected_npm_registry();

    emit_log(&app, event, &format!("准备卸载 {}...", package_name), 5);

    // Stop gateway first
    emit_log(&app, event, "检查 Gateway 状态...", 10);
    let _ = super::gateway::stop_gateway();
    emit_log(&app, event, "Gateway 已停止", 15);

    // Uninstall gateway service
    emit_log(&app, event, "卸载 Gateway 服务...", 20);
    {
        let enhanced = super::enhanced_path();
        if cfg!(windows) {
            let mut c = Command::new("cmd");
            c.args(["/C", "openclaw", "gateway", "uninstall"]);
            c.env("PATH", &enhanced);
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.creation_flags(NO_WINDOW);
            }
            let _ = c.output();
        } else {
            let _ = Command::new("openclaw")
                .args(["gateway", "uninstall"])
                .env("PATH", &enhanced)
                .output();
        }
    }

    // npm uninstall
    let uninstall_args = vec![
        "uninstall".to_string(),
        "-g".to_string(),
        package_name.clone(),
        "--verbose".to_string(),
    ];
    let outcome = run_npm_with_logs(&app, event, &uninstall_args, registry.as_deref(), 25, 90)?;

    if outcome.success {
        emit_done(&app, event, true, "✅ 卸载完成（配置文件保留在 ~/.openclaw/）");
    } else {
        emit_done(&app, event, false, "❌ 卸载失败");
    }

    Ok(outcome.success)
}

#[tauri::command]
pub fn cleanup_user_data() -> Result<String, String> {
    let openclaw_dir = dirs::home_dir()
        .ok_or("无法获取用户目录")?
        .join(".openclaw");

    if !openclaw_dir.exists() {
        return Ok("用户数据目录不存在，无需清理".to_string());
    }

    std::fs::remove_dir_all(&openclaw_dir)
        .map_err(|e| format!("删除用户数据失败: {e}"))?;

    Ok(format!("已删除 {}", openclaw_dir.display()))
}
