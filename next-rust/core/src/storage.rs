use super::*;
static STAGING_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
pub(super) async fn new_staging(
    path: &std::path::Path,
    purpose: &str,
) -> Result<(PathBuf, tokio::fs::File), ErrApi> {
    let parent = path.parent().ok_or_else(|| bad("暂存文件缺少父目录"))?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| bad("目标文件名无效"))?;
    for _ in 0..32 {
        let sequence = STAGING_SEQUENCE.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(upstream)?
            .as_nanos();
        let temporary = parent.join(format!(
            ".{name}.{purpose}.{}.{stamp}.{sequence}.part",
            std::process::id()
        ));
        match tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .await
        {
            Ok(file) => return Ok((temporary, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(upstream(e)),
        }
    }
    Err(upstream("暂存命名发生连续冲突；保留已有文件"))
}

pub(super) async fn verified_pdf_bytes(path: &std::path::Path, hash: &str) -> Option<Vec<u8>> {
    let meta = tokio::fs::symlink_metadata(path).await.ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 25 * 1024 * 1024 {
        return None;
    }
    let bytes = tokio::fs::read(path).await.ok()?;
    if !bytes.starts_with(b"%PDF-")
        || !bytes.windows(5).rev().take(2048).any(|b| b == b"%%EOF")
        || format!("{:x}", Sha256::digest(&bytes)) != hash
    {
        return None;
    }
    Some(bytes)
}

pub(super) async fn verified_pdf_at(path: &std::path::Path, hash: &str) -> Option<u64> {
    verified_pdf_bytes(path, hash)
        .await
        .map(|bytes| bytes.len() as u64)
}
pub(super) fn record_verifies_source(record: &Value, source_url: &str) -> bool {
    record["source_url"] == source_url
        || record["verified_sources"]
            .as_array()
            .is_some_and(|origins| {
                origins
                    .iter()
                    .any(|origin| origin["source_url"] == source_url)
            })
}
pub(super) async fn cached_saved_bytes(
    app: &App,
    p: &Paper,
) -> Result<Option<(Value, Vec<u8>)>, ErrApi> {
    let record_path = app.root.join(format!("{}.download.json", p.filename));
    if !record_path.exists() {
        return Ok(None);
    }
    let record: Value = read_control(&record_path).await?;
    let Some(path) = record["path"].as_str().map(PathBuf::from) else {
        return Ok(None);
    };
    if !path.is_absolute()
        || path.file_name().and_then(|n| n.to_str()) != Some(p.filename.as_str())
        || record["filename"] != p.filename
        || !record_verifies_source(&record, &p.source_url)
    {
        return Ok(None);
    }
    if let Some(bytes) = verified_pdf_bytes(&path, record["sha256"].as_str().unwrap_or("")).await {
        return Ok(Some((
            json!({"filename":p.filename,"path":path,"sha256":record["sha256"],"reused_existing":true}),
            bytes,
        )));
    }
    Ok(None)
}

pub(super) async fn cached_saved(app: &App, p: &Paper) -> Result<Option<Value>, ErrApi> {
    Ok(cached_saved_bytes(app, p).await?.map(|(saved, _)| saved))
}
pub(super) async fn save(app: &App, p: &Paper) -> Result<Value, ErrApi> {
    if let Some(saved) = cached_saved(app, p).await? {
        return Ok(saved);
    }
    let bytes = pdf(app, p).await?;
    commit_pdf(app, p, &bytes, &app.root.join(&p.filename)).await
}
pub(super) async fn commit_pdf(
    app: &App,
    p: &Paper,
    bytes: &[u8],
    destination: &std::path::Path,
) -> Result<Value, ErrApi> {
    let hash = format!("{:x}", Sha256::digest(&bytes));
    let _lock = app.io.lock().await;
    tokio::fs::create_dir_all(&app.root)
        .await
        .map_err(upstream)?;
    let dest = destination.to_path_buf();
    if dest.file_name().and_then(|s| s.to_str()) != Some(p.filename.as_str()) {
        return Err(bad("目标文件名与清单不符"));
    }
    let parent = dest.parent().ok_or_else(|| bad("目标缺少父目录"))?;
    let meta = tokio::fs::symlink_metadata(parent)
        .await
        .map_err(upstream)?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err(bad("目标父目录须为已验证普通目录"));
    }
    if tokio::fs::try_exists(&dest).await.map_err(upstream)? {
        if tokio::fs::symlink_metadata(&dest)
            .await
            .map_err(upstream)?
            .file_type()
            .is_symlink()
        {
            return Err(bad("拒绝符号链接目标"));
        }
        let old = tokio::fs::read(&dest).await.map_err(upstream)?;
        if old != bytes {
            return Err(err(StatusCode::CONFLICT, "已有同名文件内容不同，保留原件"));
        }
    } else {
        let (temp, mut f) = new_staging(&dest, "pdf").await?;
        use tokio::io::AsyncWriteExt;
        let result = async {
            f.write_all(&bytes).await?;
            f.sync_all().await?;
            tokio::fs::hard_link(&temp, &dest).await
        }
        .await;
        let _ = tokio::fs::remove_file(&temp).await;
        result.map_err(upstream)?;
    }
    let record_path = app.root.join(format!("{}.download.json", p.filename));
    let mut record = json!({"id":p.id,"filename":p.filename,"path":dest,"sha256":hash,"source":p.source,"source_url":p.source_url,"bytes":bytes.len(),"saved_at":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs()});
    if let Some(ms) = modified_ms(&tokio::fs::metadata(&dest).await.map_err(upstream)?) {
        record["mtime_ms"] = json!(ms);
    }
    if tokio::fs::try_exists(&record_path)
        .await
        .map_err(upstream)?
    {
        if tokio::fs::symlink_metadata(&record_path)
            .await
            .map_err(upstream)?
            .file_type()
            .is_symlink()
        {
            return Err(bad("拒绝下载记录符号链接"));
        }
        let old: Value =
            serde_json::from_slice(&tokio::fs::read(&record_path).await.map_err(upstream)?)
                .map_err(upstream)?;
        if old["sha256"] != record["sha256"] || old["filename"] != record["filename"] {
            return Err(err(StatusCode::CONFLICT, "PDF已保存，但已有下载记录不同"));
        }
        if old["path"] != record["path"]
            || old["source_url"] != record["source_url"]
            || old["id"] != record["id"]
        {
            let mut origins = old["verified_sources"]
                .as_array()
                .cloned()
                .unwrap_or_default();
            for origin in [&old, &record] {
                let entry = json!({"id":origin["id"],"source":origin["source"],"source_url":origin["source_url"]});
                if !origins.contains(&entry) {
                    origins.push(entry);
                }
            }
            record["verified_sources"] = json!(origins);
            write_control(&record_path, &record).await?;
        }
    } else {
        atomic_new(&record_path, &serde_json::to_vec_pretty(&record).unwrap()).await?;
    }
    Ok(json!({"filename":p.filename,"path":dest,"sha256":hash}))
}

pub(super) async fn atomic_new(path: &std::path::Path, bytes: &[u8]) -> Result<(), ErrApi> {
    let (tmp, mut f) = new_staging(path, "json").await?;
    use tokio::io::AsyncWriteExt;
    let result = async {
        f.write_all(bytes).await?;
        f.sync_all().await?;
        tokio::fs::hard_link(&tmp, path).await
    }
    .await;
    let _ = tokio::fs::remove_file(&tmp).await;
    result.map_err(upstream)
}
#[derive(Deserialize)]
pub(super) struct Batch {
    pub(super) ids: Vec<String>,
}
pub(super) async fn batch(
    State(app): State<App>,
    h: HeaderMap,
    Json(body): Json<Batch>,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&h)?;
    if body.ids.is_empty() || body.ids.len() > 50 {
        return Err(bad("一次选择1–50份文件"));
    }
    let mut results = vec![];
    let mut succeeded = 0;
    let mut seen = std::collections::HashSet::new();
    for id in body.ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let result = async {
            let p = lookup(&app, &id).await?;
            save(&app, &p).await
        }
        .await;
        match result {
            Ok(mut v) => {
                v["id"] = json!(id);
                v["ok"] = json!(true);
                succeeded += 1;
                results.push(v)
            }
            Err((status, Json(e))) => results
                .push(json!({"id":id,"ok":false,"error":e["error"],"http_status":status.as_u16()})),
        }
    }
    Ok(Json(
        json!({"succeeded":succeeded,"failed":results.len()-succeeded,"results":results}),
    ))
}
#[derive(Default, Deserialize)]
pub(super) struct DownloadQuery {
    #[serde(default)]
    verify: bool,
}
fn modified_ms(meta: &std::fs::Metadata) -> Option<u64> {
    meta.modified()
        .ok()?
        .duration_since(std::time::UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}
pub(super) fn recorded_path(
    root: &std::path::Path,
    record: &Value,
    file: &str,
) -> Result<PathBuf, ErrApi> {
    if parse(file).is_none() || record["filename"] != file {
        return Err(bad("下载记录文件名无效"));
    }
    let path = match record.get("path") {
        Some(value) => PathBuf::from(value.as_str().ok_or_else(|| bad("下载记录路径无效"))?),
        None => root.join(file),
    };
    if !path.is_absolute() || path.file_name().and_then(|n| n.to_str()) != Some(file) {
        return Err(bad("下载记录路径无效"));
    }
    Ok(path)
}
// Custom destinations from the native picker are canonical. For records beneath
// the data root, allow the root itself to use the platform's usual path aliases.
pub(super) async fn recorded_regular_file(
    root: &std::path::Path,
    path: &std::path::Path,
) -> Result<std::fs::Metadata, ErrApi> {
    let parent = path.parent().ok_or_else(|| bad("下载文件缺少父目录"))?;
    let expected = if let Ok(rel) = parent.strip_prefix(root) {
        tokio::fs::canonicalize(root)
            .await
            .map_err(upstream)?
            .join(rel)
    } else {
        parent.to_path_buf()
    };
    if tokio::fs::canonicalize(parent).await.map_err(upstream)? != expected {
        return Err(bad("下载文件父目录已改变"));
    }
    let m = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| err(StatusCode::NOT_FOUND, "下载文件不存在"))?;
    if !m.is_file() {
        return Err(bad("下载记录未指向普通文件"));
    }
    Ok(m)
}
fn list_downloads(root: PathBuf, verify: bool) -> Result<Json<Value>, ErrApi> {
    use std::fs;
    let dir = match fs::read_dir(&root) {
        Ok(dir) => dir,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Json(json!({"downloads":[]})))
        }
        Err(e) => return Err(upstream(e)),
    };
    let mut entries = Vec::new();
    for entry in dir {
        let entry = entry.map_err(upstream)?;
        let name = entry.file_name();
        let Some(file) = name.to_str().and_then(|n| n.strip_suffix(".download.json")) else {
            continue;
        };
        if !entry.file_type().map_err(upstream)?.is_file() {
            continue;
        }
        let record: Value =
            serde_json::from_slice(&fs::read(entry.path()).map_err(upstream)?).map_err(upstream)?;
        let path = recorded_path(&root, &record, file)?;
        entries.push((record, path));
    }
    let check_one = |(mut record, path): (Value, PathBuf)| -> Result<Value, ErrApi> {
        let status = match fs::symlink_metadata(&path) {
            Ok(m) if m.is_file() => {
                if Some(m.len()) != record["bytes"].as_u64() {
                    "changed"
                } else if verify {
                    let mut f = fs::File::open(&path).map_err(upstream)?;
                    let mut sha = Sha256::new();
                    std::io::copy(&mut f, &mut sha).map_err(upstream)?;
                    if record["sha256"] == format!("{:x}", sha.finalize()) {
                        "available"
                    } else {
                        "changed"
                    }
                } else if record["mtime_ms"]
                    .as_u64()
                    .is_some_and(|ms| modified_ms(&m) != Some(ms))
                {
                    "changed"
                } else {
                    "available"
                }
            }
            Ok(_) => "missing",
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => "missing",
            Err(e) => return Err(upstream(e)),
        };
        record["path"] = json!(path);
        record["status"] = json!(status);
        Ok(record)
    };
    let mut records = if verify && entries.len() > 1 {
        let workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 8))
            .unwrap_or(4)
            .min(entries.len());
        let queue = std::sync::Mutex::new(entries.into_iter());
        let out = std::sync::Mutex::new(Vec::new());
        let first_err: std::sync::Mutex<Option<ErrApi>> = std::sync::Mutex::new(None);
        std::thread::scope(|s| {
            for _ in 0..workers {
                s.spawn(|| loop {
                    if first_err.lock().unwrap().is_some() {
                        break;
                    }
                    let next = queue.lock().unwrap().next();
                    let Some(item) = next else { break };
                    match check_one(item) {
                        Ok(rec) => out.lock().unwrap().push(rec),
                        Err(e) => {
                            let mut slot = first_err.lock().unwrap();
                            if slot.is_none() {
                                *slot = Some(e);
                            }
                            break;
                        }
                    }
                });
            }
        });
        if let Some(err) = first_err.into_inner().unwrap() {
            return Err(err);
        }
        out.into_inner().unwrap()
    } else {
        let mut out = Vec::with_capacity(entries.len());
        for item in entries {
            out.push(check_one(item)?);
        }
        out
    };
    records.sort_by(|a, b| b["saved_at"].as_u64().cmp(&a["saved_at"].as_u64()));
    Ok(Json(json!({"downloads":records})))
}
pub(super) async fn downloads(
    State(app): State<App>,
    Query(q): Query<DownloadQuery>,
) -> Result<Json<Value>, ErrApi> {
    tokio::task::spawn_blocking(move || list_downloads(app.root, q.verify))
        .await
        .map_err(upstream)?
}
#[derive(Deserialize)]
pub(super) struct OpenFile {
    path: PathBuf,
}
pub(super) async fn open_file(
    State(app): State<App>,
    h: HeaderMap,
    Json(body): Json<OpenFile>,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&h)?;
    let name = body
        .path
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| parse(s).is_some())
        .ok_or_else(|| bad("无效下载文件名"))?;
    let record: Value = read_control(&app.root.join(format!("{name}.download.json"))).await?;
    let path = recorded_path(&app.root, &record, name)?;
    if path != body.path {
        return Err(bad("不是已记录的下载路径"));
    }
    recorded_regular_file(&app.root, &path).await?;
    #[cfg(target_os = "macos")]
    {
        let status = tokio::process::Command::new("/usr/bin/open")
            .arg("-R")
            .arg(path)
            .status()
            .await
            .map_err(upstream)?;
        if !status.success() {
            return Err(upstream("Finder 未能显示文件"));
        }
        Ok(Json(json!({"opened":true})))
    }
    #[cfg(target_os = "windows")]
    {
        let display_path = path
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .map(PathBuf::from)
            .unwrap_or_else(|| path.clone());
        let mut arg = std::ffi::OsString::from("/select,");
        arg.push(&display_path);
        tokio::process::Command::new("explorer.exe")
            .arg(arg)
            .spawn()
            .map_err(upstream)?;
        Ok(Json(json!({"opened":true})))
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Err(err(
        StatusCode::NOT_IMPLEMENTED,
        "当前系统不支持在文件管理器中定位文件",
    ))
}
pub(super) async fn download(
    State(app): State<App>,
    h: HeaderMap,
    Path(id): Path<String>,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&h)?;
    let p = lookup(&app, &id).await?;
    Ok(Json(save(&app, &p).await?))
}
