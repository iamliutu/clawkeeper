use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub download_url: String,
    pub description: Option<String>,
    pub force_update: Option<bool>,
}

#[derive(Deserialize)]
struct ApiResponse {
    code: i32,
    data: Option<UpdateInfo>,
}

#[tauri::command]
pub async fn check_app_update(url: String) -> Result<Option<UpdateInfo>, String> {
    let resp = reqwest::get(&url)
        .await
        .map_err(|e| format!("request failed: {}", e))?;
    let api: ApiResponse = resp
        .json()
        .await
        .map_err(|e| format!("parse failed: {}", e))?;
    if api.code == 1 {
        Ok(api.data)
    } else {
        Ok(None)
    }
}
