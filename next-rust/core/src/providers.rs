use super::*;
use std::future::Future;
pub(super) fn default_paper_source() -> String {
    FRANKCIE.into()
}
pub(super) const FRANKCIE: &str = "frankcie";
pub(super) fn allowed_provider_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str() == Some("cie.fraft.cn")
}
fn frankcie_pdf_url(filename: &str) -> String {
    format!("https://cie.fraft.cn/obj/Common/Fetch/redir/{filename}")
}
fn is_frankcie_paper(p: &Paper) -> bool {
    p.source == FRANKCIE
        && p.id == p.filename
        && p.logical_path.is_none()
        && parse(&p.filename).is_some_and(|(_, _, kind, _)| kind == p.kind)
        && p.source_url == frankcie_pdf_url(&p.filename)
}
pub(super) fn validate_paper(p: &Paper) -> bool {
    is_frankcie_paper(p) || local_library::digest(p).is_some()
}
pub(super) fn download_url(p: &Paper) -> Result<String, ErrApi> {
    #[cfg(test)]
    if p.source == FRANKCIE && p.source_url.starts_with("http://127.0.0.1:") {
        return Ok(p.source_url.clone());
    }
    if !is_frankcie_paper(p) {
        return Err(bad("文件不是有效的 FrankCIE 试卷"));
    }
    Ok(p.source_url.clone())
}
fn matching_paper(name: &str, subject: &str, session: &str) -> Option<Paper> {
    let (code, date, kind, _) = parse(name)?;
    (code == subject && date == session).then(|| Paper {
        id: name.into(),
        filename: name.into(),
        kind,
        source_url: frankcie_pdf_url(name),
        source: default_paper_source(),
        logical_path: None,
    })
}
// Both subject and session listings use the same FrankCIE host.
static HOST_RETRY: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
fn listing_transport_error(e: reqwest::Error) -> ErrApi {
    if e.is_connect() || e.is_timeout() {
        *HOST_RETRY.lock().unwrap() =
            Some(std::time::Instant::now() + std::time::Duration::from_secs(20));
    }
    upstream("FrankCIE 网络请求失败")
}
pub(super) async fn provider_request(
    request: reqwest::RequestBuilder,
) -> Result<reqwest::Response, ErrApi> {
    if HOST_RETRY
        .lock()
        .unwrap()
        .is_some_and(|until| until > std::time::Instant::now())
    {
        return Err(upstream("FrankCIE 暂时离线，请稍后重试"));
    }
    request
        .timeout(std::time::Duration::from_secs(8))
        .send()
        .await
        .map_err(listing_transport_error)
}
pub(super) async fn provider_text(response: reqwest::Response) -> Result<String, ErrApi> {
    let status = response.status();
    if !status.is_success() {
        return Err(upstream(format!(
            "题源HTTP {}；未绕过限制",
            status.as_u16()
        )));
    }
    if response.content_length().unwrap_or(0) > 4 * 1024 * 1024 {
        return Err(upstream("题源响应超过4MiB"));
    }
    let mut stream = response.bytes_stream();
    let mut bytes = vec![];
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(listing_transport_error)?;
        if bytes.len() + chunk.len() > 4 * 1024 * 1024 {
            return Err(upstream("题源响应超过4MiB"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let text = String::from_utf8(bytes).map_err(|_| upstream("题源响应不是UTF-8"))?;
    let lower = text.to_ascii_lowercase();
    if [
        "cf-chl-",
        "challenge-platform",
        "just a moment",
        "cf-turnstile",
        "verify you are human",
    ]
    .iter()
    .any(|s| lower.contains(s))
    {
        return Err(upstream("题源验证挑战，未绕过；请稍后手动重试"));
    }
    Ok(text)
}
async fn frankcie(app: &App, q: &Search) -> Result<Vec<Paper>, ErrApi> {
    let (season, prefix) = query_parts(q)?;
    let response = provider_request(
        app.client
            .post("https://cie.fraft.cn/obj/Common/Fetch/renum")
            .form(&[
                ("subject", q.subject.clone()),
                ("year", q.year.to_string()),
                ("season", season.into()),
            ]),
    )
    .await?;
    let v: Value = serde_json::from_str(&provider_text(response).await?)
        .map_err(|_| upstream("FrankCIE响应不是有效JSON"))?;
    if !v.get("rows").is_some_and(Value::is_array) {
        return Err(upstream("FrankCIE响应缺少rows列表"));
    }
    let mut names = vec![];
    collect(&v, &mut names);
    names.sort();
    names.dedup();
    let session = format!("{prefix}{:02}", q.year % 100);
    Ok(names
        .into_iter()
        .filter_map(|name| matching_paper(&name, &q.subject, &session))
        .collect())
}
#[derive(Serialize, Deserialize)]
struct Directory<T> {
    saved: u64,
    entries: Vec<T>,
}
fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
const FAILURE_BACKOFF: u64 = 45;
#[derive(Serialize, Deserialize)]
struct LastFailure {
    at: u64,
}
fn listing_lock(path: &std::path::Path) -> Arc<Mutex<()>> {
    use std::sync::{Mutex as StdMutex, OnceLock, Weak};
    static LOCKS: OnceLock<StdMutex<HashMap<PathBuf, Weak<Mutex<()>>>>> = OnceLock::new();
    let mut locks = LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    if let Some(l) = locks.get(path).and_then(Weak::upgrade) {
        return l;
    }
    locks.retain(|_, v| v.strong_count() > 0);
    let l = Arc::new(Mutex::new(()));
    locks.insert(path.to_owned(), Arc::downgrade(&l));
    l
}
pub(super) async fn directory<T, F, Fut>(
    app: &App,
    key: &str,
    fetch: F,
) -> Result<(Vec<T>, Option<String>), ErrApi>
where
    T: Serialize + serde::de::DeserializeOwned,
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Vec<T>, ErrApi>>,
{
    // Keep the existing FrankCIE cache usable across upgrades and offline restarts.
    let path = app.root.join(format!(".listing-v1-{FRANKCIE}-{key}.json"));
    let lock = listing_lock(&path);
    let _guard = lock.lock().await;
    let failure = path.with_extension("retry.json");
    let now = now_secs();
    let old = read_control::<Directory<T>>(&path)
        .await
        .ok()
        .filter(|v| v.saved <= now);
    if let Some(cached) = &old {
        let ttl = if cached.entries.is_empty() {
            300
        } else {
            21600
        };
        if now - cached.saved < ttl {
            return Ok((old.unwrap().entries, None));
        }
    }
    let live = if read_control::<LastFailure>(&failure)
        .await
        .is_ok_and(|f| f.at <= now && now - f.at < FAILURE_BACKOFF)
    {
        Err(upstream("FrankCIE 刚未能返回目录，请稍后重试"))
    } else {
        let result = tokio::time::timeout(std::time::Duration::from_secs(10), fetch())
            .await
            .unwrap_or_else(|_| Err(upstream("FrankCIE 查询超时")));
        if result.is_err() {
            let _ = write_control(&failure, &LastFailure { at: now_secs() }).await;
        }
        result
    };
    match live {
        Ok(entries) => {
            let record = Directory {
                saved: now_secs(),
                entries,
            };
            let _ = write_control(&path, &record).await;
            let _ = tokio::fs::remove_file(&failure).await;
            Ok((record.entries, None))
        }
        Err((_, Json(e))) if old.as_ref().is_some_and(|v| !v.entries.is_empty()) => Ok((
            old.unwrap().entries,
            Some(format!(
                "FrankCIE 目录更新失败，显示缓存；尚未下载的试卷仍需联网：{}",
                message(&e)
            )),
        )),
        Err(e) => Err(e),
    }
}
pub(super) fn message(error: &Value) -> &str {
    error["error"].as_str().unwrap_or("FrankCIE 目录不可用")
}
pub(super) async fn search_papers(app: &App, q: &Search) -> Result<Json<Value>, ErrApi> {
    let (season, prefix) = query_parts(q)?;
    let session = format!("{prefix}{:02}", q.year % 100);
    let local: Vec<_> = local_library::list(app)
        .await?
        .into_iter()
        .filter(|p| {
            parse(&p.filename)
                .is_some_and(|(code, date, _, _)| code == q.subject && date == session)
        })
        .collect();
    let (remote, warning) =
        match directory(app, &format!("{}-{}-{season}", q.subject, q.year), || {
            frankcie(app, q)
        })
        .await
        {
            Ok(result) => result,
            Err((_, Json(e))) if !local.is_empty() => (
                vec![],
                Some(format!(
                    "FrankCIE 目录不可用，仅显示本地题库：{}",
                    message(&e)
                )),
            ),
            Err(e) => return Err(e),
        };
    let mut names = std::collections::HashSet::new();
    let mut registry = app.files.lock().await;
    let files = local
        .into_iter()
        .chain(remote.into_iter().filter(|p| {
            is_frankcie_paper(p)
                && parse(&p.filename)
                    .is_some_and(|(code, date, _, _)| code == q.subject && date == session)
        }))
        .filter(|p| names.insert(p.filename.clone()))
        .collect::<Vec<_>>();
    for paper in &files {
        registry.insert(paper.id.clone(), paper.clone());
    }
    let groups = local_library::groups(files);
    Ok(Json(json!({
        "groups":groups,
        "catalogue_warning":warning,
        "query":{"subject":q.subject,"year":q.year,"season":season},
        "basis":"FrankCIE listing; imported Local Library PDFs"
    })))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn app(root: PathBuf) -> App {
        App {
            root,
            client: reqwest::Client::new(),
            files: Default::default(),
            queue: Default::default(),
            io: Default::default(),
        }
    }

    #[test]
    fn remote_urls_allow_only_frankcie_https_origin_and_exact_file() {
        let mut p = matching_paper("9709_s23_qp_12.pdf", "9709", "s23").unwrap();
        assert_eq!(p.id, p.filename);
        assert_eq!(download_url(&p).unwrap(), p.source_url);
        assert!(allowed_provider_url(&p.source_url.parse().unwrap()));
        for origin in [
            "http://cie.fraft.cn",
            "https://cie.fraft.cn:444",
            "https://user@cie.fraft.cn",
            "https://cie.fraft.cn.example.com",
            "https://another.example",
        ] {
            p.source_url = format!("{origin}/obj/Common/Fetch/redir/{}", p.filename);
            assert!(!allowed_provider_url(&p.source_url.parse().unwrap()));
            assert!(download_url(&p).is_err());
        }
        p.source_url = format!("{}?different=1", frankcie_pdf_url(&p.filename));
        assert!(allowed_provider_url(&p.source_url.parse().unwrap()));
        assert!(!validate_paper(&p));
        p.source_url = frankcie_pdf_url(&p.filename);
        p.source = "retired".into();
        assert!(!validate_paper(&p));
    }

    #[tokio::test]
    async fn directory_coalesces_and_reuses_cache_across_offline_restart() {
        let root = std::env::temp_dir().join(format!("1paper-cache-{}", rand::random::<u64>()));
        tokio::fs::create_dir(&root).await.unwrap();
        let first = app(root.clone());
        let calls = AtomicUsize::new(0);
        let fetch = || async {
            calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            Ok(vec![1])
        };
        let (a, b) = tokio::join!(
            directory(&first, "test", fetch),
            directory(&first, "test", fetch)
        );
        assert_eq!(a.unwrap(), (vec![1], None));
        assert_eq!(b.unwrap(), (vec![1], None));
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        let restarted = app(root.clone());
        let (rows, _) = directory::<i32, _, _>(&restarted, "test", || async {
            panic!("fresh persisted listing must not contact FrankCIE");
        })
        .await
        .unwrap();
        assert_eq!(rows, vec![1]);

        let path = root.join(".listing-v1-frankcie-test.json");
        let mut record: Directory<i32> = read_control(&path).await.unwrap();
        record.saved -= 21600;
        write_control(&path, &record).await.unwrap();
        let offline = || async { Err::<Vec<i32>, _>(upstream("offline")) };
        let (rows, warning) = directory(&restarted, "test", offline).await.unwrap();
        assert_eq!(rows, vec![1]);
        assert!(warning.unwrap().contains("offline"));
        let error = directory(&restarted, "miss", offline).await.unwrap_err();
        assert_eq!(error.0, StatusCode::BAD_GATEWAY);
        assert_eq!(message(&error.1 .0), "offline");
        assert!(directory(&restarted, "test", fetch)
            .await
            .unwrap()
            .1
            .is_some());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        let retry = path.with_extension("retry.json");
        write_control(
            &retry,
            &LastFailure {
                at: now_secs() - FAILURE_BACKOFF,
            },
        )
        .await
        .unwrap();
        assert_eq!(
            directory(&restarted, "test", fetch).await.unwrap(),
            (vec![1], None)
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(!retry.exists());

        assert_eq!(
            directory(&restarted, "empty", || async { Ok(Vec::<i32>::new()) })
                .await
                .unwrap(),
            (vec![], None)
        );
        assert_eq!(
            directory(&restarted, "empty", offline).await.unwrap(),
            (vec![], None)
        );
        let path = root.join(".listing-v1-frankcie-empty.json");
        let mut record: Directory<i32> = read_control(&path).await.unwrap();
        record.saved -= 300;
        write_control(&path, &record).await.unwrap();
        assert!(directory(&restarted, "empty", offline).await.is_err());
        tokio::fs::remove_dir_all(root).await.unwrap();
    }

    #[tokio::test]
    async fn offline_search_uses_matching_local_files_without_relabelling_them() {
        let root = std::env::temp_dir().join(format!("1paper-offline-{}", rand::random::<u64>()));
        tokio::fs::create_dir(&root).await.unwrap();
        let app = app(root.clone());
        write_control(
            &root.join(".listing-v1-frankcie-9709-2023-Jun.retry.json"),
            &LastFailure { at: now_secs() },
        )
        .await
        .unwrap();
        let name = "9709_s23_qp_12.pdf";
        let body = axum::body::Bytes::from_static(b"%PDF-1.7\nfixture\n%%EOF");
        let Json(upload) = local_library::upload(
            State(app.clone()),
            Path(name.into()),
            HeaderMap::new(),
            body.clone(),
        )
        .await
        .unwrap();
        assert_eq!(upload["duplicate"], false);
        let Json(result) = search_papers(
            &app,
            &Search {
                subject: "9709".into(),
                year: 2023,
                season: "Jun".into(),
            },
        )
        .await
        .unwrap();
        let id = local_library::paper_id(name);
        assert_eq!(result["groups"][0]["files"][0]["id"], id);
        assert_eq!(result["groups"][0]["files"][0]["source"], "local");
        assert!(result["catalogue_warning"]
            .as_str()
            .unwrap()
            .contains("本地题库"));
        assert_eq!(
            pdf(&app, &lookup(&app, &id).await.unwrap()).await.unwrap(),
            body
        );
        tokio::fs::remove_dir_all(root).await.unwrap();
    }
}

#[cfg(test)]
#[tokio::test]
async fn listing_connection_failure_backs_off_across_queries() {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let first = provider_request(client.get(format!("http://{addr}/first")))
        .await
        .unwrap_err();
    assert!(message(&first.1 .0).contains("网络请求失败"));
    let next = provider_request(client.get(format!("http://{addr}/another")))
        .await
        .unwrap_err();
    assert!(message(&next.1 .0).contains("暂时离线"));
    *HOST_RETRY.lock().unwrap() = None;
}
