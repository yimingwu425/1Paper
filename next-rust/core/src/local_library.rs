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
async fn index(app: &App) -> Result<BTreeMap<String, Paper>, ErrApi> {
    let path = app.root.join(".local-library-v1.json");
    if !path.try_exists().map_err(upstream)? {
        return Ok(Default::default());
    }
    let rows: BTreeMap<String, Paper> = read_control(&path).await?;
    if rows
        .iter()
        .any(|(k, p)| k != &p.filename || digest(p).is_none())
    {
        return Err(bad("本地目录记录无效"));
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
        write_control(&app.root.join(".local-library-v1.json"), &idx).await?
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
