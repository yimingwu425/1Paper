use super::*;
const PREFIX: &str = "1product-local:sha256:";
pub(super) fn paper_id(filename: &str) -> String {
    format!("local~{filename}")
}
pub(super) fn digest(p: &Paper) -> Option<&str> {
    let hash = p.source_url.strip_prefix(PREFIX)?;
    (p.source == "local"
        && p.id == paper_id(&p.filename)
        && parse(&p.filename)?.2 == p.kind
        && p.logical_path.is_none()
        && hash.len() == 64
        && hash
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)))
    .then_some(hash)
}
type LibraryCacheEntry = ((std::time::SystemTime, u64), BTreeMap<String, Paper>);
static LOCAL_INDEX_CACHE: OnceLock<std::sync::Mutex<HashMap<PathBuf, LibraryCacheEntry>>> =
    OnceLock::new();

fn local_index_cache() -> &'static std::sync::Mutex<HashMap<PathBuf, LibraryCacheEntry>> {
    LOCAL_INDEX_CACHE.get_or_init(|| std::sync::Mutex::new(HashMap::new()))
}

fn invalidate_local_cache(path: &std::path::Path) {
    local_index_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(path);
}

async fn index(app: &App) -> Result<BTreeMap<String, Paper>, ErrApi> {
    let path = app.root.join(".local-library-v1.json");
    let meta = match tokio::fs::symlink_metadata(&path).await {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            invalidate_local_cache(&path);
            return Ok(Default::default());
        }
        Err(e) => return Err(upstream(e)),
    };
    let stamp = meta.modified().ok().map(|mtime| (mtime, meta.len()));
    if let Some(stamp) = stamp {
        if let Some((cached_stamp, cached_rows)) = local_index_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&path)
        {
            if *cached_stamp == stamp {
                return Ok(cached_rows.clone());
            }
        }
    }
    let rows: BTreeMap<String, Paper> = read_control(&path).await?;
    if rows
        .iter()
        .any(|(k, p)| k != &p.filename || digest(p).is_none())
    {
        return Err(bad("本地目录记录无效"));
    }
    if let Some(stamp) = stamp {
        let mut cache = local_index_cache()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if cache.len() >= 32 {
            cache.clear();
        }
        cache.insert(path, (stamp, rows.clone()));
    }
    Ok(rows)
}
pub(super) async fn read_pdf(app: &App, p: &Paper) -> Result<Vec<u8>, ErrApi> {
    let hash = digest(p).ok_or_else(|| bad("本地试卷标识无效"))?;
    let path = app.root.join(format!(".local-{hash}.pdf"));
    let m = tokio::fs::symlink_metadata(&path).await.map_err(upstream)?;
    if !m.is_file() || m.len() > 25 * 1024 * 1024 {
        return Err(bad("本地文件类型或大小无效"));
    }
    let b = tokio::fs::read(path).await.map_err(upstream)?;
    if format!("{:x}", Sha256::digest(&b)) != hash {
        return Err(bad("本地试卷内容已改变"));
    }
    Ok(b)
}
pub(super) async fn list(app: &App) -> Result<Vec<Paper>, ErrApi> {
    Ok(index(app).await?.into_values().collect())
}
pub(super) async fn upload(
    State(app): State<App>,
    Path(name): Path<String>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&headers)?;
    let (_, _, kind, _) = parse(&name).ok_or_else(|| bad("文件名不符合 CAIE 规范"))?;
    if !body.starts_with(b"%PDF-") || !body.windows(5).rev().take(2048).any(|w| w == b"%%EOF") {
        return Err(bad("文件不是完整 PDF"));
    }
    let hash = format!("{:x}", Sha256::digest(&body));
    let paper = Paper {
        id: paper_id(&name),
        source: "local".into(),
        source_url: format!("{PREFIX}{hash}"),
        filename: name.clone(),
        kind,
        logical_path: None,
    };
    let _g = app.io.lock().await;
    tokio::fs::create_dir_all(&app.root)
        .await
        .map_err(upstream)?;
    let mut idx = index(&app).await?;
    let duplicate = idx.contains_key(&name);
    if idx
        .get(&name)
        .is_some_and(|old| old.source_url != paper.source_url)
    {
        return Err(err(StatusCode::CONFLICT, "同名文件内容不同，已保留原件"));
    }
    let blob = app.root.join(format!(".local-{hash}.pdf"));
    if !blob.try_exists().map_err(upstream)? {
        atomic_new(&blob, &body).await?
    } else {
        read_pdf(&app, &paper).await?;
    }
    if !duplicate {
        idx.insert(name, paper.clone());
        let index_path = app.root.join(".local-library-v1.json");
        write_control(&index_path, &idx).await?;
        invalidate_local_cache(&index_path);
    }
    app.files
        .lock()
        .await
        .insert(paper.id.clone(), paper.clone());
    Ok(Json(json!({"file":paper,"duplicate":duplicate})))
}
pub(super) fn groups(files: Vec<Paper>) -> Vec<Group> {
    let mut groups = BTreeMap::new();
    for p in files {
        if let Some((subject, session, _, number)) = parse(&p.filename) {
            let id = format!("{subject}_{session}_{number}");
            groups
                .entry(id.clone())
                .or_insert_with(|| Group {
                    id,
                    number,
                    files: vec![],
                })
                .files
                .push(p)
        }
    }
    groups.into_values().collect()
}
pub(super) async fn library(State(app): State<App>) -> Result<Json<Value>, ErrApi> {
    let files = list(&app).await?;
    let mut reg = app.files.lock().await;
    for p in &files {
        reg.insert(p.id.clone(), p.clone());
    }
    Ok(Json(json!({"source":"local","groups":groups(files)})))
}

pub(super) async fn delete(
    State(app): State<App>,
    Path(name): Path<String>,
    headers: HeaderMap,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&headers)?;
    parse(&name).ok_or_else(|| bad("文件名不符合 CAIE 规范"))?;
    let _guard = app.io.lock().await;
    let mut rows = index(&app).await?;
    let paper = rows
        .remove(&name)
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "本地题库没有此文件"))?;
    let index_path = app.root.join(".local-library-v1.json");
    write_control(&index_path, &rows).await?;
    invalidate_local_cache(&index_path);
    app.files.lock().await.remove(&paper.id);
    if !rows.values().any(|p| p.source_url == paper.source_url) {
        let path = app
            .root
            .join(format!(".local-{}.pdf", digest(&paper).unwrap()));
        match tokio::fs::remove_file(path).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(upstream(e)),
            _ => {}
        }
    }
    Ok(Json(json!({"deleted":name})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn upload_dedup_merge_search_and_delete_shared_blob() {
        let root = std::env::temp_dir().join(format!("1paper-library-{}", rand::random::<u64>()));
        let app = App {
            root: root.clone(),
            client: source_client(),
            io: Default::default(),
            files: Default::default(),
            queue: Default::default(),
        };
        let qp = "9709_s23_qp_12.pdf";
        let ms = "9709_s23_ms_12.pdf";
        let gt = "9709_s23_gt.pdf";
        let body = axum::body::Bytes::from_static(b"%PDF-1.7\ntest\n%%EOF");
        for (name, duplicate) in [(qp, false), (qp, true), (ms, false)] {
            let Json(res) = upload(
                State(app.clone()),
                Path(name.into()),
                HeaderMap::new(),
                body.clone(),
            )
            .await
            .unwrap();
            assert_eq!(res["duplicate"], duplicate);
        }
        assert_eq!(list(&app).await.unwrap().len(), 2);
        let entries = [qp,gt].map(|name|json!({"filename":name,"id":name,"kind":parse(name).unwrap().2,
            "source_url":format!("https://cie.fraft.cn/obj/Common/Fetch/redir/{name}"),"source":"frankcie"}));
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        write_control(
            &root.join(".listing-v1-frankcie-9709-2023-Jun.json"),
            &json!({"saved":now,"entries":entries}),
        )
        .await
        .unwrap();
        let Json(res) = search_papers(
            &app,
            &Search {
                subject: "9709".into(),
                year: 2023,
                season: "Jun".into(),
            },
        )
        .await
        .unwrap();
        let files: Vec<_> = res["groups"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|g| g["files"].as_array().unwrap())
            .collect();
        assert_eq!(files.len(), 3);
        assert!(files
            .iter()
            .any(|f| f["filename"] == qp && f["source"] == "local"));
        assert!(files
            .iter()
            .any(|f| f["filename"] == gt && f["source"] == "frankcie"));
        let blob = root.join(format!(".local-{:x}.pdf", Sha256::digest(&body)));
        for (name, remaining) in [(qp, true), (ms, false)] {
            let Json(_) = delete(State(app.clone()), Path(name.into()), HeaderMap::new())
                .await
                .unwrap();
            assert_eq!(blob.exists(), remaining);
            assert!(lookup(&app, &paper_id(name)).await.is_err());
        }
        assert!(list(&app).await.unwrap().is_empty());
        tokio::fs::remove_dir_all(root).await.unwrap();
    }
}
