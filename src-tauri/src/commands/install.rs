use serde::Serialize;
use std::io::BufRead;
use std::process::Command;
use tauri::{Emitter, AppHandle};

const NO_WINDOW: u32 = 0x08000000;

#[derive(Serialize, Clone)]
pub struct InstallProgress {
    pub line: String,
    pub progress: u32,
    pub done: bool,
    pub success: bool,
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

fn git_command() -> Command {
    let enhanced = super::enhanced_path();
    if cfg!(windows) {
        let mut c = Command::new("cmd");
        c.args(["/C", "git"]);
        c.env("PATH", &enhanced);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(NO_WINDOW);
        }
        c
    } else {
        let mut c = Command::new("git");
        c.env("PATH", &enhanced);
        c
    }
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
    args: &[&str],
    progress_start: u32,
    progress_end: u32,
) -> Result<bool, String> {
    let cmd_str = format!("$ npm {}", args.join(" "));
    emit_log(app, event, &cmd_str, progress_start);

    let mut child = npm_command()
        .args(args)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;

    let stderr = child.stderr.take();
    let stdout = child.stdout.take();
    let mut progress = progress_start;
    let step = if progress_end > progress_start {
        (progress_end - progress_start).max(1)
    } else { 1 };

    // Read stderr in a separate thread (npm outputs progress here)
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

    // Read stdout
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
pub fn get_npm_registry() -> Result<String, String> {
    npm_command()
        .args(["config", "get", "registry"])
        .output()
        .map_err(|e| e.to_string())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
}

#[tauri::command]
pub fn set_npm_registry(url: String) -> Result<(), String> {
    npm_command()
        .args(["config", "set", "registry", &url])
        .output()
        .map_err(|e| e.to_string())
        .and_then(|o| {
            if o.status.success() { Ok(()) }
            else { Err(String::from_utf8_lossy(&o.stderr).trim().to_string()) }
        })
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
    let mut cmd = tokio::process::Command::new(if cfg!(windows) { "cmd" } else { "npm" });
    cmd.env("PATH", &enhanced);
    if cfg!(windows) {
        cmd.args(["/C", "npm", "view", &package_name, "versions", "--json"]);
        #[cfg(windows)]
        cmd.creation_flags(NO_WINDOW);
    } else {
        cmd.args(["view", &package_name, "versions", "--json"]);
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

    // Step 1: Configure git to use HTTPS + mirror proxy (skip connectivity check)
    emit_log(&app, event, "配置 Git HTTPS 模式...", 3);

    let _ = git_command()
        .args(["config", "--global", "--add", "url.https://github.com/.insteadOf", "ssh://git@github.com/"])
        .output();
    let _ = git_command()
        .args(["config", "--global", "--add", "url.https://github.com/.insteadOf", "git@github.com:"])
        .output();
    let _ = git_command()
        .args(["config", "--global", "--add", "url.https://gh-proxy.com/https://github.com/.insteadOf", "https://github.com/"])
        .output();
    emit_log(&app, event, "Git HTTPS 已配置", 8);

    // Step 2: npm install
    let pkg = if version.is_empty() || version == "latest" {
        package_name
    } else {
        format!("{}@{}", package_name, version)
    };

    let success = run_npm_with_logs(&app, event, &["install", "-g", &pkg, "--verbose"], 10, 90)?;

    if success {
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
        emit_done(&app, event, false, "❌ 安装失败");
    }

    Ok(success)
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
    let success = run_npm_with_logs(&app, event, &["uninstall", "-g", &package_name, "--verbose"], 25, 90)?;

    if success {
        emit_done(&app, event, true, "✅ 卸载完成（配置文件保留在 ~/.openclaw/）");
    } else {
        emit_done(&app, event, false, "❌ 卸载失败");
    }

    Ok(success)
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
