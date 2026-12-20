//! originalCAD の Windows アプリ版。
//! 画面と CAD の処理はすべて Web 版と同じ（TypeScript）で、ここではファイルの読み書きと、
//! DWG の保存に使う ODA File Converter（別に入れる無料のソフト）の呼び出しを受け持つ。

// 配布用ではコンソール画面を出さない
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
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

/// プリンターの一覧。[既定のプリンター, [(名前, [(用紙の幅, 高さ) mm, …]), …]]
/// 用紙は、選んだ用紙がそのプリンターにあるかを確かめるのに使う（分からないときは空）
#[tauri::command]
async fn list_printers() -> (Option<String>, Vec<(String, Vec<(f64, f64)>)>) {
    #[cfg(windows)]
    {
        printing::list_printers()
    }
    #[cfg(not(windows))]
    {
        (None, Vec::new())
    }
}

/// 今の画面の印刷用の図面（#print-root）を、用紙の大きさ・向きを指定してプリンターへ送る（Windows の印刷画面は出さない）。
/// width・height は用紙の向きどおりの mm
#[tauri::command]
async fn print_page(window: tauri::WebviewWindow, printer: String, copies: i32, width: f64, height: f64, mono: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let err_tx = tx.clone();
        window
            .with_webview(move |wv| {
                if let Err(e) = printing::start_print(&wv, &printer, copies, width, height, mono, tx) {
                    let _ = err_tx.send(Err(e));
                }
            })
            .map_err(|e| format!("印刷できませんでした: {e}"))?;
        tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_else(|_| Err("印刷の結果を受け取れませんでした".into())))
            .await
            .map_err(|e| format!("印刷できませんでした: {e}"))?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, printer, copies, width, height, mono);
        Err("この OS では使えません".into())
    }
}

#[cfg(windows)]
mod printing {
    use std::sync::mpsc::Sender;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::PrintCompletedHandler;
    use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Graphics::Printing::{EnumPrintersW, GetDefaultPrinterW, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL, PRINTER_INFO_5W};
    use windows::Win32::Storage::Xps::{DeviceCapabilitiesW, DC_PAPERSIZE};

    fn wide_to_string(p: PWSTR) -> String {
        if p.is_null() {
            return String::new();
        }
        unsafe { p.to_string().unwrap_or_default() }
    }

    fn default_printer() -> Option<String> {
        let mut len = 0u32;
        unsafe {
            let _ = GetDefaultPrinterW(None, &mut len);
            if len == 0 {
                return None;
            }
            let mut buf = vec![0u16; len as usize];
            if !GetDefaultPrinterW(Some(PWSTR(buf.as_mut_ptr())), &mut len).as_bool() {
                return None;
            }
            let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
            Some(String::from_utf16_lossy(&buf[..end]))
        }
    }

    /// プリンターが持っている用紙の大きさ（mm。縦向き）
    fn paper_sizes(name: PCWSTR, port: PCWSTR) -> Vec<(f64, f64)> {
        unsafe {
            let n = DeviceCapabilitiesW(name, port, DC_PAPERSIZE, None, None);
            if n <= 0 || n > 4096 {
                return Vec::new();
            }
            // POINT（0.1 mm 単位の幅・高さ）の並び
            let mut pts = vec![0i32; n as usize * 2];
            let got = DeviceCapabilitiesW(name, port, DC_PAPERSIZE, Some(PWSTR(pts.as_mut_ptr() as *mut u16)), None);
            if got <= 0 {
                return Vec::new();
            }
            pts.chunks(2).take(got as usize).map(|p| (p[0] as f64 / 10.0, p[1] as f64 / 10.0)).collect()
        }
    }

    pub fn list_printers() -> (Option<String>, Vec<(String, Vec<(f64, f64)>)>) {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed = 0u32;
        let mut count = 0u32;
        let mut out = Vec::new();
        unsafe {
            let _ = EnumPrintersW(flags, PCWSTR::null(), 5, None, &mut needed, &mut count);
            if needed > 0 {
                // PRINTER_INFO_5W の並びとその文字列が入る。並びの境目に合うよう u64 で取る
                let mut buf = vec![0u64; (needed as usize + 7) / 8];
                let bytes = std::slice::from_raw_parts_mut(buf.as_mut_ptr() as *mut u8, needed as usize);
                if EnumPrintersW(flags, PCWSTR::null(), 5, Some(bytes), &mut needed, &mut count).is_ok() {
                    let infos = std::slice::from_raw_parts(buf.as_ptr() as *const PRINTER_INFO_5W, count as usize);
                    for info in infos {
                        let name = wide_to_string(info.pPrinterName);
                        if name.is_empty() {
                            continue;
                        }
                        let papers = paper_sizes(PCWSTR(info.pPrinterName.0), PCWSTR(info.pPortName.0));
                        out.push((name, papers));
                    }
                }
            }
        }
        (default_printer(), out)
    }

    /// 印刷を始める。終わったら（失敗しても）tx に結果を送る
    pub fn start_print(
        wv: &tauri::webview::PlatformWebview,
        printer: &str,
        copies: i32,
        width: f64,
        height: f64,
        mono: bool,
        tx: Sender<Result<(), String>>,
    ) -> Result<(), String> {
        let fail = |what: &str, e: windows::core::Error| format!("{what}: {}", e.message());
        unsafe {
            let core = wv.controller().CoreWebView2().map_err(|e| fail("印刷の準備ができませんでした", e))?;
            let core16: ICoreWebView2_16 = core.cast().map_err(|e| fail("この WebView2 は印刷の指定に対応していません（WebView2 を新しくしてください）", e))?;
            let env6: ICoreWebView2Environment6 = wv.environment().cast().map_err(|e| fail("この WebView2 は印刷の指定に対応していません", e))?;
            let settings = env6.CreatePrintSettings().map_err(|e| fail("印刷の設定を作れませんでした", e))?;
            let s2: ICoreWebView2PrintSettings2 = settings.cast().map_err(|e| fail("この WebView2 は印刷の指定に対応していません", e))?;
            let landscape = width > height;
            let (short, long) = if landscape { (height, width) } else { (width, height) };
            let set = || -> windows::core::Result<()> {
                settings.SetOrientation(if landscape { COREWEBVIEW2_PRINT_ORIENTATION_LANDSCAPE } else { COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT })?;
                // 用紙は縦向きの幅・高さ（インチ）で指定し、向きは上で指定する
                settings.SetPageWidth(short / 25.4)?;
                settings.SetPageHeight(long / 25.4)?;
                settings.SetMarginTop(0.0)?;
                settings.SetMarginBottom(0.0)?;
                settings.SetMarginLeft(0.0)?;
                settings.SetMarginRight(0.0)?;
                settings.SetScaleFactor(1.0)?;
                settings.SetShouldPrintBackgrounds(true)?;
                settings.SetShouldPrintHeaderAndFooter(false)?;
                settings.SetShouldPrintSelectionOnly(false)?;
                s2.SetPrinterName(&HSTRING::from(printer))?;
                s2.SetMediaSize(COREWEBVIEW2_PRINT_MEDIA_SIZE_CUSTOM)?;
                s2.SetCopies(copies.clamp(1, 999))?;
                s2.SetColorMode(if mono { COREWEBVIEW2_PRINT_COLOR_MODE_GRAYSCALE } else { COREWEBVIEW2_PRINT_COLOR_MODE_COLOR })?;
                Ok(())
            };
            set().map_err(|e| fail("印刷の設定を作れませんでした", e))?;
            let handler = PrintCompletedHandler::create(Box::new(move |hr, status| {
                let r = match hr {
                    Err(e) => Err(format!("印刷できませんでした: {}", e.message())),
                    Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_SUCCEEDED => Ok(()),
                    Ok(()) if status == COREWEBVIEW2_PRINT_STATUS_PRINTER_UNAVAILABLE => Err("プリンターが使えません（電源・接続を確かめてください）".into()),
                    Ok(()) => Err("印刷できませんでした".into()),
                };
                let _ = tx.send(r);
                Ok(())
            }));
            core16.Print(&settings, &handler).map_err(|e| fail("印刷できませんでした", e))?;
        }
        Ok(())
    }
}

/// ODA File Converter の本体か（名前が ODAFileConverter.exe のファイル）
fn is_oda_exe(p: &Path) -> bool {
    p.is_file()
        && p.file_name()
            .and_then(|n| n.to_str())
            .map(|n| n.eq_ignore_ascii_case("ODAFileConverter.exe"))
            .unwrap_or(false)
}

/// ODA File Converter の場所。custom（前に選んだ場所）があればそれを使い、
/// なければ Program Files\ODA\ODAFileConverter 〇〇\ から、いちばん新しい版を探す。見つからなければ None
#[tauri::command]
fn oda_find(custom: Option<String>) -> Option<String> {
    if let Some(c) = custom.filter(|c| !c.is_empty()) {
        if is_oda_exe(Path::new(&c)) {
            return Some(c);
        }
    }
    let mut found: Vec<(Vec<u32>, PathBuf)> = Vec::new();
    for var in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"] {
        let Ok(root) = std::env::var(var) else { continue };
        let Ok(dir) = std::fs::read_dir(PathBuf::from(root).join("ODA")) else { continue };
        for e in dir.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            if !name.to_ascii_lowercase().starts_with("odafileconverter") {
                continue;
            }
            let exe = e.path().join("ODAFileConverter.exe");
            if is_oda_exe(&exe) {
                // フォルダー名の版（例 27.11.0）で新しいものを選ぶ
                let ver = name
                    .split(|c: char| !c.is_ascii_digit())
                    .filter_map(|s| s.parse().ok())
                    .collect();
                found.push((ver, exe));
            }
        }
    }
    found.sort();
    found.pop().map(|(_, p)| p.to_string_lossy().into_owned())
}

/// DXF を DWG にする。中身は呼び出しのバイト列（DXF）、ODA File Converter の場所は exe ヘッダー（URL エンコード）、
/// 版は ver ヘッダー（ACAD2000〜ACAD2018）。一時フォルダーで変換し、できた DWG のバイト列を返す
#[tauri::command]
async fn dxf_to_dwg(request: Request<'_>) -> Result<Response, String> {
    let InvokeBody::Raw(data) = request.body() else {
        return Err("変換するデータがありません".into());
    };
    let data = data.clone();
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(str::to_string);
    let exe = PathBuf::from(percent_decode(&header("exe").ok_or("ODA File Converter の場所が指定されていません")?)?);
    let ver = header("ver").ok_or("DWG の版が指定されていません")?;
    if !is_oda_exe(&exe) {
        return Err(format!("ODA File Converter が見つかりません: {}", exe.display()));
    }
    if !["ACAD2000", "ACAD2004", "ACAD2007", "ACAD2010", "ACAD2013", "ACAD2018"].contains(&ver.as_str()) {
        return Err(format!("DWG の版が正しくありません: {ver}"));
    }
    tauri::async_runtime::spawn_blocking(move || convert_dwg(&exe, &ver, &data))
        .await
        .map_err(|e| format!("DWG への変換が途中で止まりました: {e}"))?
        .map(Response::new)
}

fn convert_dwg(exe: &Path, ver: &str, dxf: &[u8]) -> Result<Vec<u8>, String> {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let work = std::env::temp_dir().join(format!("originalcad-dwg-{}-{nanos}", std::process::id()));
    let (input, output) = (work.join("in"), work.join("out"));
    let result = (|| {
        std::fs::create_dir_all(&input).and_then(|_| std::fs::create_dir_all(&output)).map_err(|e| format!("一時フォルダーを作れませんでした: {e}"))?;
        std::fs::write(input.join("drawing.dxf"), dxf).map_err(|e| format!("一時ファイルを書けませんでした: {e}"))?;
        // 使い方: ODAFileConverter 入力フォルダー 出力フォルダー 版 形式 サブフォルダーも(0/1) 修復(0/1) 対象
        let mut cmd = std::process::Command::new(exe);
        cmd.arg(&input).arg(&output).args([ver, "DWG", "0", "1", "*.DXF"]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // 黒い画面（コンソール）を出さない
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd.spawn().map_err(|e| format!("ODA File Converter を起動できませんでした: {e}"))?;
        let start = Instant::now();
        while child.try_wait().map_err(|e| e.to_string())?.is_none() {
            if start.elapsed() > Duration::from_secs(300) {
                let _ = child.kill();
                let _ = child.wait();
                return Err("ODA File Converter が 5 分たっても終わらないため、止めました".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        if let Ok(b) = std::fs::read(output.join("drawing.dwg")) {
            if !b.is_empty() {
                return Ok(b);
            }
        }
        // 失敗すると「drawing.dwg.err」に理由が書かれる
        let err = std::fs::read_to_string(output.join("drawing.dwg.err")).unwrap_or_default();
        let why: Vec<&str> = err.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("ODA Warning")).take(3).collect();
        Err(if why.is_empty() {
            "ODA File Converter で DWG にできませんでした".into()
        } else {
            format!("ODA File Converter で DWG にできませんでした: {}", why.join(" / "))
        })
    })();
    let _ = std::fs::remove_dir_all(&work);
    result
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
        .invoke_handler(tauri::generate_handler![read_file, write_file, initial_file, path_exists, list_cad_files, fonts_dir, open_url, list_printers, print_page, oda_find, dxf_to_dwg])
        .run(tauri::generate_context!())
        .expect("originalCAD を起動できませんでした");
}
