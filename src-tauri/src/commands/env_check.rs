use serde::Serialize;
use std::process::Command;

#[cfg(windows)]
const NO_WINDOW: u32 = 0x08000000;

#[derive(Serialize)]
pub struct EnvCheckResult {
    pub ok: bool,
    pub version: Option<String>,
    pub detail: String,
}

fn run_cmd(program: &str, args: &[&str]) -> Result<String, String> {
    let enhanced = super::enhanced_path();
    let output = if cfg!(windows) {
        let mut cmd_args = vec!["/C", program];
        cmd_args.extend_from_slice(args);
        let mut c = Command::new("cmd");
        c.args(&cmd_args).env("PATH", &enhanced);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(NO_WINDOW);
        }
        c.output()
    } else {
        Command::new(program).args(args).env("PATH", &enhanced).output()
    };
    output
        .map_err(|e| e.to_string())
        .and_then(|o| {
            if o.status.success() {
                Ok(String::from_utf8_lossy(&o.stdout).trim().to_string())
            } else {
                Err(String::from_utf8_lossy(&o.stderr).trim().to_string())
            }
        })
}

#[tauri::command]
pub fn check_node() -> EnvCheckResult {
    match run_cmd("node", &["--version"]) {
        Ok(ver) => {
            let major = ver
                .trim_start_matches('v')
                .split('.')
                .next()
                .and_then(|s| s.parse::<u32>().ok())
                .unwrap_or(0);
            if major >= 22 {
                EnvCheckResult {
                    ok: true,
                    version: Some(ver.clone()),
                    detail: format!("{}，满足要求 (>= 22)", ver),
                }
            } else {
                EnvCheckResult {
                    ok: false,
                    version: Some(ver.clone()),
                    detail: format!("{}，版本低于 22，请升级", ver),
                }
            }
        }
        Err(_) => EnvCheckResult {
            ok: false,
            version: None,
            detail: "未检测到 Node.js".to_string(),
        },
    }
}

#[tauri::command]
pub fn check_npm() -> EnvCheckResult {
    match run_cmd("npm", &["--version"]) {
        Ok(ver) => EnvCheckResult {
            ok: true,
            version: Some(format!("npm {}", ver)),
            detail: format!("npm {}", ver),
        },
        Err(_) => EnvCheckResult {
            ok: false,
            version: None,
            detail: "未检测到 npm".to_string(),
        },
    }
}

#[tauri::command]
pub fn check_git() -> EnvCheckResult {
    match run_cmd("git", &["--version"]) {
        Ok(ver) => EnvCheckResult {
            ok: true,
            version: Some(ver.clone()),
            detail: ver,
        },
        Err(_) => EnvCheckResult {
            ok: false,
            version: None,
            detail: "未检测到 Git".to_string(),
        },
    }
}

#[tauri::command]
pub async fn check_network() -> EnvCheckResult {
    let start = std::time::Instant::now();
    match reqwest_lite("https://registry.npmmirror.com/").await {
        Ok(_) => {
            let ms = start.elapsed().as_millis();
            EnvCheckResult {
                ok: true,
                version: None,
                detail: format!("registry.npmmirror.com 可达，延迟 {}ms", ms),
            }
        }
        Err(e) => EnvCheckResult {
            ok: false,
            version: None,
            detail: format!("无法访问 npm registry: {}", e),
        },
    }
}

async fn reqwest_lite(url: &str) -> Result<(), String> {
    let mut cmd = tokio::process::Command::new("curl");
    cmd.args(["-sS", "-o", "nul", "-w", "%{http_code}", "--connect-timeout", "5", url]);
    #[cfg(windows)]
    cmd.creation_flags(NO_WINDOW);
    let output = cmd.output().await.map_err(|e| e.to_string())?;
    let code = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if code.starts_with('2') || code.starts_with('3') {
        Ok(())
    } else {
        Err(format!("HTTP {}", code))
    }
}
