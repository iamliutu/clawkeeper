mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            use tauri::Manager;
            if let Some(window) = app.get_webview_window("main") {
                let icon_bytes = include_bytes!("../icons/128x128.png");
                if let Ok(icon) = tauri::image::Image::from_bytes(icon_bytes) {
                    let _ = window.set_icon(icon);
                }
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::check_node,
            commands::check_npm,
            commands::check_network,
            commands::get_npm_registry,
            commands::set_npm_registry,
            commands::test_mirror_latency,
            commands::fetch_package_versions,
            commands::install_package,
            commands::get_openclaw_status,
            commands::start_gateway,
            commands::stop_gateway,
            commands::restart_gateway,
            commands::read_openclaw_config,
            commands::write_openclaw_config,
            commands::get_gateway_info,
            commands::update_gateway_config,
            commands::get_agent_count,
            commands::check_model_configured,
            commands::uninstall_package,
            commands::cleanup_user_data,
            commands::open_directory,
            commands::test_model,
            commands::list_remote_models,
            commands::get_skills_count,
            commands::list_agents,
            commands::add_agent,
            commands::delete_agent,
            commands::update_agent_identity,
            commands::update_agent_model,
            commands::get_agent_channels,
            commands::set_agent_channels,
            commands::check_plugin_installed,
            commands::install_openclaw_plugin,
            commands::check_app_update,
            commands::read_channel_pairing,
            commands::remove_channel_pairing,
            commands::approve_channel_pairing,
            commands::read_channel_allow_from,
            commands::skills_list,
            commands::skills_skillhub_check,
            commands::skills_skillhub_setup,
            commands::skills_skillhub_search,
            commands::skills_skillhub_enrich,
            commands::skills_skillhub_install,
            commands::skills_clawhub_search,
            commands::skills_clawhub_install,
            commands::skills_uninstall,
            commands::run_channel_cli,
            commands::send_channel_cli_input,
            commands::cancel_channel_cli,
            commands::open_system_terminal,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
