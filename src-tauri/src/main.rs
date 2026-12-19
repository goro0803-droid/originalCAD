//! originalCAD の Windows アプリ版。
//! 画面と CAD の処理はすべて Web 版と同じ（TypeScript）で、ここではファイルの読み書きだけを受け持つ。

// 配布用ではコンソール画面を出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use tauri::ipc::{InvokeBody, Request, Response};

/// ファイルを読む（中身はそのままのバイト列で画面側へ返す）
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("{path} を読めませんでした: {e}"))
}

/// ファイルに書く。中身は呼び出しのバイト列、場所は path ヘッダー（URL エンコード）で受け取る。
/// 途中で失敗しても元のファイルを壊さないよう、一時ファイルに書いてから置き換える
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("書き込むデータがありません".into());
    };
    let header = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or("保存先が指定されていません")?;
    let path = PathBuf::from(percent_decode(header)?);
    let mut tmp = path.clone().into_os_string();
    tmp.push(".originalcad-tmp");
    let tmp = PathBuf::from(tmp);
    std::fs::write(&tmp, data).map_err(|e| format!("{} に書けませんでした: {e}", path.display()))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("{} に書けませんでした: {e}", path.display())
    })
}

/// 起動時に渡されたファイル（エクスプローラーでダブルクリックしたときなど）
#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args_os()
        .skip(1)
        .map(|a| a.to_string_lossy().into_owned())
        .find(|a| !a.starts_with('-'))
}

/// ファイル（フォルダー）があるか（まとめて変換で、同じ名前のファイルを確かめる）
#[tauri::command]
fn path_exists(path: String) -> bool {
    std::path::Path::new(&path).exists()
}

/// フォルダーの中の図面（DXF・DWG・JWW・JWS・JWC・SFC・P21・SFZ・P2Z・PDF・SVG・HPGL・DGN・IGES）の一覧（サブフォルダーは見ない。名前順）
#[tauri::command]
fn list_cad_files(dir: String) -> Result<Vec<String>, String> {
    let entries = std::fs::read_dir(&dir).map_err(|e| format!("{dir} を開けませんでした: {e}"))?;
    let mut files: Vec<String> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file())
        .filter(|p| {
            p.extension()
                .and_then(|x| x.to_str())
                .map(|x| matches!(x.to_ascii_lowercase().as_str(), "dxf" | "dwg" | "jww" | "jws" | "jwc" | "sfc" | "p21" | "sfz" | "p2z" | "pdf" | "svg" | "svgz" | "plt" | "hpgl" | "hgl" | "hpg" | "dgn" | "igs" | "iges"))
                .unwrap_or(false)
        })
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    files.sort_by_key(|a| a.to_lowercase());
    Ok(files)
}

/// Windows のフォントのフォルダー（PDF に日本語フォントを埋め込むときに使う）
#[tauri::command]
fn fonts_dir() -> String {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    format!(r"{windir}\Fonts")
}

/// リンクをふだんのブラウザで開く（お知らせの画面から）。https の URL だけを受け付ける。
/// コマンドプロンプトを通さず Windows の標準の仕組み（url.dll）に渡すので、URL の中の記号が命令として動くことはない
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let ok = url.starts_with("https://") && url.len() < 2048 && url.chars().all(|c| c.is_ascii_graphic());
    if !ok {
        return Err("開けないリンクです".into());
    }
    std::process::Command::new("rundll32")
        .args(["url.dll,FileProtocolHandler", &url])
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("ブラウザを開けませんでした: {e}"))
}

/// encodeURIComponent した文字列を元に戻す
fn percent_decode(s: &str) -> Result<String, String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).map_err(|_| "保存先の名前が正しくありません")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "保存先の名前が正しくありません")?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "保存先の名前が正しくありません".into())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_file, write_file, initial_file, path_exists, list_cad_files, fonts_dir, open_url])
        .run(tauri::generate_context!())
        .expect("originalCAD を起動できませんでした");
}
