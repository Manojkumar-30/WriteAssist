//! Thin IPC layer over [`Service`].

use crate::service::{CommandError, Service, StatEvent, Status, storage};
use crate::tray;
use std::collections::BTreeMap;
use tauri::{AppHandle, State};
use wa_contracts::AnalysisResult;
use wa_privacy::Policy;
use wa_storage::{BlockKind, Settings};

type Result<T> = std::result::Result<T, CommandError>;

#[tauri::command]
pub async fn analyse(
    service: State<'_, Service>,
    text: String,
    revision: u64,
) -> Result<AnalysisResult> {
    service.analyse(text, revision).await
}

#[tauri::command]
pub async fn status(app: AppHandle, service: State<'_, Service>) -> Result<Status> {
    let status = service.status().await;
    tray::update(&app, status.paused, Some(status.grammar_ready));
    Ok(status)
}

#[tauri::command]
pub fn get_settings(service: State<'_, Service>) -> Result<Settings> {
    service.store().settings().map_err(storage)
}

#[tauri::command]
pub async fn save_settings(service: State<'_, Service>, settings: Settings) -> Result<()> {
    service.save_settings(settings).await
}

#[tauri::command]
pub fn set_paused(app: AppHandle, service: State<'_, Service>, paused: bool) -> Result<()> {
    service.set_paused(paused);
    tray::update(&app, paused, None);
    Ok(())
}

#[tauri::command]
pub async fn start_runtime(service: State<'_, Service>) -> Result<()> {
    service.start_runtime().await
}

#[tauri::command]
pub async fn stop_runtime(service: State<'_, Service>) -> Result<()> {
    service.stop_runtime().await;
    Ok(())
}

#[tauri::command]
pub fn dictionary_list(service: State<'_, Service>) -> Result<Vec<String>> {
    service.store().dictionary().map_err(storage)
}

#[tauri::command]
pub fn dictionary_add(service: State<'_, Service>, word: String) -> Result<()> {
    service.store().add_word(&word).map_err(storage)
}

#[tauri::command]
pub fn dictionary_remove(service: State<'_, Service>, word: String) -> Result<()> {
    service.store().remove_word(&word).map_err(storage)
}

#[tauri::command]
pub fn ignored_list(service: State<'_, Service>) -> Result<Vec<String>> {
    service.store().ignored_rules().map_err(storage)
}

#[tauri::command]
pub fn ignored_add(service: State<'_, Service>, rule: String) -> Result<()> {
    service.store().ignore_rule(&rule).map_err(storage)
}

#[tauri::command]
pub fn ignored_remove(service: State<'_, Service>, rule: String) -> Result<()> {
    service.store().restore_rule(&rule).map_err(storage)
}

#[tauri::command]
pub fn policy(service: State<'_, Service>) -> Result<Policy> {
    service.store().policy().map_err(storage)
}

#[tauri::command]
pub fn block_add(service: State<'_, Service>, kind: BlockKind, value: String) -> Result<()> {
    service.store().add_block(kind, &value).map_err(storage)
}

#[tauri::command]
pub fn block_remove(service: State<'_, Service>, kind: BlockKind, value: String) -> Result<()> {
    service.store().remove_block(kind, &value).map_err(storage)
}

#[tauri::command]
pub fn counters(service: State<'_, Service>) -> Result<BTreeMap<String, i64>> {
    service.store().counters().map_err(storage)
}

#[tauri::command]
pub fn record(service: State<'_, Service>, event: StatEvent) -> Result<()> {
    let name = match event {
        StatEvent::Accepted => "accepted",
        StatEvent::Dismissed => "dismissed",
    };
    service.store().increment(name, 1).map_err(storage)
}
