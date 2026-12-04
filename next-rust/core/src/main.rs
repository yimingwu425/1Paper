mod local_library;
mod merge_print;
mod paper_preview;
mod providers;
use providers::*;
mod legacy_data;
use legacy_data::*;
mod download_jobs;
use download_jobs::*;
mod preferences;
use preferences::*;
mod batch_preview;
use batch_preview::*;
mod catalog;
use catalog::*;
mod storage;
use axum::{
    extract::{Path, Query, Request, State},
    http::{HeaderMap, StatusCode},
    middleware::{self, Next},
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap},
    path::PathBuf,
    sync::{Arc, OnceLock},
};
use storage::*;
use tokio::sync::Mutex;
type ErrApi = (StatusCode, Json<Value>);
fn err(status: StatusCode, s: impl ToString) -> ErrApi {
    (status, Json(json!({"error":s.to_string()})))
}
fn bad(s: impl ToString) -> ErrApi {
    err(StatusCode::BAD_REQUEST, s)
}
fn upstream(s: impl ToString) -> ErrApi {
    err(StatusCode::BAD_GATEWAY, s)
}
#[derive(Clone)]
struct App {
    client: reqwest::Client,
    files: Arc<Mutex<HashMap<String, Paper>>>,
    io: Arc<Mutex<()>>,
    root: PathBuf,
    queue: Arc<Mutex<QueueRuntime>>,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
struct Paper {
    id: String,
    filename: String,
    kind: String,
    source_url: String,
    #[serde(default = "default_paper_source")]
    source: String,
    #[serde(default)]
    logical_path: Option<String>,
}
#[derive(Serialize)]
struct Group {
    id: String,
    number: String,
    files: Vec<Paper>,
}
#[derive(Deserialize)]
struct Search {
    subject: String,
    year: u16,
    season: String,
}
fn parse(name: &str) -> Option<(String, String, String, String)> {
    static FILENAME: OnceLock<regex::Regex> = OnceLock::new();
    let re = FILENAME.get_or_init(|| {
        regex::Regex::new(r"^(\d{4})_([mws]\d{2})_(qp|ms|ci|gt|er|ir|in|sr)(?:_(\d+))?\.pdf$")
            .expect("valid CAIE filename pattern")
    });
    let c = re.captures(name)?;
    Some((
        c[1].into(),
        c[2].into(),
        c[3].into(),
        c.get(4).map_or("", |m| m.as_str()).into(),
    ))
}
fn collect(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::String(s) => {
            if parse(s).is_some() {
                out.push(s.clone())
            }
        }
        Value::Array(a) => {
            for x in a {
                collect(x, out)
            }
        }
        Value::Object(o) => {
            for x in o.values() {
                collect(x, out)
            }
        }
        _ => {}
    }
}
fn query_parts(q: &Search) -> Result<(&'static str, char), ErrApi> {
    if q.subject.len() != 4
        || !q.subject.bytes().all(|b| b.is_ascii_digit())
        || !(2000..=2099).contains(&q.year)
    {
        return Err(bad("科目须为四位代码，年份须在 2000–2099"));
    }
    match q.season.as_str() {
        "s" | "Jun" => Ok(("Jun", 's')),
        "m" | "Mar" => Ok(("Mar", 'm')),
        "w" | "Nov" => Ok(("Nov", 'w')),
        _ => Err(bad("考季须为 Mar/Jun/Nov")),
    }
}
async fn health() -> Json<Value> {
    Json(json!({"status":"ok","version":"0.1.0","online_source":FRANKCIE}))
}
async fn search(State(app): State<App>, Query(q): Query<Search>) -> Result<Json<Value>, ErrApi> {
    search_papers(&app, &q).await
}
async fn lookup(app: &App, id: &str) -> Result<Paper, ErrApi> {
    let filename = id.rsplit_once('~').map_or(id, |(_, name)| name);
    let (_, _, kind, _) = parse(filename).ok_or_else(|| bad("无效文件标识"))?;
    if let Some(paper) = app.files.lock().await.get(id).cloned() {
        return Ok(paper);
    }
    // Resolve precisely one control file, never a path or URL supplied by the caller.
    let record_path = app.root.join(format!("{filename}.download.json"));
    if !tokio::fs::try_exists(&record_path)
        .await
        .map_err(upstream)?
    {
        return Err(err(StatusCode::NOT_FOUND, "请先搜索此文件"));
    }
    let record: Value = read_control(&record_path).await?;
    let path = recorded_path(&app.root, &record, filename)?;
    let origin = std::iter::once(&record)
        .chain(record["verified_sources"].as_array().into_iter().flatten())
        .find(|r| r["id"] == id)
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "未找到此下载标识"))?;
    let meta = recorded_regular_file(&app.root, &path).await?;
    if !meta.is_file()
        || meta.len() > 25 * 1024 * 1024
        || Some(meta.len()) != record["bytes"].as_u64()
    {
        return Err(bad("已保存文件类型或大小无效"));
    }
    Ok(Paper {
        id: id.into(),
        filename: filename.into(),
        kind,
        source: origin["source"].as_str().unwrap_or("saved").into(),
        source_url: origin["source_url"]
            .as_str()
            .ok_or_else(|| bad("下载记录缺少来源"))?
            .into(),
        logical_path: None,
    })
}
async fn pdf(app: &App, p: &Paper) -> Result<Vec<u8>, ErrApi> {
    if let Some(saved) = cached_saved(app, p).await? {
        let path = saved["path"].as_str().ok_or_else(|| bad("缓存路径缺失"))?;
        let bytes = tokio::fs::read(path).await.map_err(upstream)?;
        if format!("{:x}", Sha256::digest(&bytes)) == saved["sha256"].as_str().unwrap_or("") {
            return Ok(bytes);
        }
    }
    if p.source == "local" {
        return local_library::read_pdf(app, p).await;
    }
    let response = app
        .client
        .get(download_url(p)?)
        .send()
        .await
        .map_err(|_| upstream("PDF请求失败"))?
        .error_for_status()
        .map_err(|e| {
            upstream(format!(
                "PDF HTTP错误：{}",
                e.status().map(|s| s.as_u16()).unwrap_or(0)
            ))
        })?;
    if response.content_length().unwrap_or(0) > 25 * 1024 * 1024 {
        return Err(upstream("PDF 超过 25 MiB"));
    }
    let mut chunks = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|_| upstream("PDF流读取失败"))?;
        if bytes.len() + chunk.len() > 25 * 1024 * 1024 {
            return Err(upstream("PDF 超过 25 MiB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    if !bytes.starts_with(b"%PDF-") || !bytes.windows(5).rev().take(2048).any(|s| s == b"%%EOF") {
        return Err(upstream("上游响应不是完整 PDF"));
    }
    Ok(bytes)
}
async fn preview(
    State(app): State<App>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse, ErrApi> {
    let p = lookup(&app, &id).await?;
    let b = pdf(&app, &p).await?;
    Ok((
        [
            ("Content-Type", "application/pdf"),
            ("Cache-Control", "no-store"),
            ("X-Content-Type-Options", "nosniff"),
        ],
        b,
    ))
}
static BOUND_PORT: OnceLock<u16> = OnceLock::new();
fn local_host(host: &str, port: u16) -> bool {
    let Some((name, number)) = host.split_once(':') else {
        return false;
    };
    matches!(name, "127.0.0.1" | "localhost")
        && (number == port.to_string() || (port == 47831 && number == "47832"))
}
async fn local_only(request: Request, next: Next) -> axum::response::Response {
    let host = request
        .headers()
        .get("host")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    if !local_host(host, *BOUND_PORT.get().unwrap_or(&47831)) {
        return err(StatusCode::FORBIDDEN, "Host 不在本地允许列表").into_response();
    }
    if request.uri().path().starts_with("/api/")
        && request
            .headers()
            .get("sec-fetch-site")
            .and_then(|h| h.to_str().ok())
            == Some("cross-site")
    {
        return err(StatusCode::FORBIDDEN, "拒绝跨站请求").into_response();
    }
    if request.uri().path().starts_with("/api/") {
        if let Err(e) = check_origin(request.headers()) {
            return e.into_response();
        }
    }
    next.run(request).await
}
fn check_origin(h: &HeaderMap) -> Result<(), ErrApi> {
    if let Some(o) = h.get("origin") {
        let o = o.to_str().map_err(bad)?;
        if !matches!(o, "tauri://localhost" | "http://tauri.localhost")
            && !o
                .strip_prefix("http://")
                .is_some_and(|host| local_host(host, *BOUND_PORT.get().unwrap_or(&47831)))
        {
            return Err(err(StatusCode::FORBIDDEN, "不接受其他来源的写入"));
        }
    }
    Ok(())
}
// The packager reads the complete framed record; HTTP sends only its interior.
static BUILD_ID: &str = concat!("\0", "1Paper/", env!("CARGO_PKG_VERSION"), "\0");

fn source_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .http1_only()
        .timeout(std::time::Duration::from_secs(45))
        .user_agent(&BUILD_ID[1..BUILD_ID.len() - 1])
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > 5 || !allowed_provider_url(attempt.url()) {
                attempt.error("题源重定向目标不在允许列表")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .unwrap()
}
#[tokio::main]
async fn main() {
    let root = std::env::var_os("CPAPER_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../data/downloads"));
    let app = App {
        client: source_client(),
        files: Default::default(),
        io: Default::default(),
        root,
        queue: Default::default(),
    };
    restore_queue(&app)
        .await
        .expect("恢复本地队列失败；保留原记录");
    let maintenance = app.clone();
    tokio::spawn(async move {
        loop {
            if let Err((_, e)) = prune_previews(&maintenance).await {
                eprintln!("预览清理失败: {}", e.0);
            }
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        }
    });
    let web = std::env::var_os("CPAPER_WEB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../web/dist"));
    let router = Router::new()
        .route("/api/health", get(health))
        .route("/api/legacy/preview", get(legacy_preview))
        .route("/api/legacy/import", post(legacy_import))
        .route("/api/legacy/history", get(legacy_history))
        .route("/api/jobs", get(jobs_get).post(jobs_start))
        .route("/api/jobs/history", get(jobs_history))
        .route("/api/jobs/stream", get(jobs_stream))
        .route("/api/jobs/{id}/cancel", post(jobs_cancel))
        .route("/api/jobs/{id}/retry", post(jobs_retry))
        .route("/api/settings", get(settings_get).put(settings_put))
        .route("/api/preferences/choose-directory", post(choose_directory))
        .route("/api/preferences/open-directory", post(open_directory))
        .route("/api/favorites", get(favorites_get).post(favorites_add))
        .route(
            "/api/favorites/{code}",
            axum::routing::delete(favorites_delete),
        )
        .route("/api/batch/preview", post(batch_preview))
        .route("/api/batch/selection", post(selection_preview))
        .route("/api/catalog/subjects", get(subjects))
        .route("/api/catalog/availability", get(availability))
        .route("/api/catalog/matrix", get(matrix))
        .route("/api/downloads", get(downloads))
        .route("/api/downloads/open-file", post(open_file))
        .route(
            "/api/exports/question-folder",
            post(merge_print::question_folder),
        )
        .route("/api/exports/merge-save", post(merge_print::merge_save))
        .route("/api/exports/merge/{token}", get(merge_print::merged_file))
        .route("/api/exports/merge", post(merge_print::merge))
        .route("/api/download-batch", post(batch))
        .route("/api/library/local", get(local_library::library))
        .route(
            "/api/library/local/{name}",
            post(local_library::upload)
                .delete(local_library::delete)
                .layer(axum::extract::DefaultBodyLimit::max(25 * 1024 * 1024)),
        )
        .route("/api/search", get(search))
        .route("/api/preview/{id}", get(preview))
        .route(
            "/api/preview/{id}/companions",
            get(paper_preview::companions),
        )
        .route("/api/download/{id}", post(download))
        .with_state(app.clone())
        .fallback_service(tower_http::services::ServeDir::new(web))
        .layer(middleware::from_fn(local_only));
    let port: u16 = std::env::var("CPAPER_PORT")
        .unwrap_or_else(|_| "47831".into())
        .parse()
        .expect("CPAPER_PORT 应为 0–65535");
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port))
        .await
        .expect("本地核心监听失败");
    let bound = listener.local_addr().unwrap();
    BOUND_PORT.set(bound.port()).unwrap();
    let origin = format!("http://{bound}");
    if let Some(path) = std::env::var_os("CPAPER_READY_FILE") {
        let path = PathBuf::from(path);
        // Publish the whole origin at once so readers never see a partial port.
        atomic_new(&path, origin.as_bytes())
            .await
            .expect("发布就绪地址失败");
    }
    println!("1Paper core {origin}");
    axum::serve(listener, router).with_graceful_shutdown(async move {
        #[cfg(unix)]
        {
            let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).expect("SIGTERM handler");
            tokio::select! { result = tokio::signal::ctrl_c() => result.expect("Ctrl-C handler"), _ = term.recv() => {} }
        }
        #[cfg(not(unix))]
        tokio::signal::ctrl_c().await.expect("Ctrl-C handler");
        shutdown_queue(&app).await;
    }).await.unwrap();
}

#[cfg(test)]
mod tests;
