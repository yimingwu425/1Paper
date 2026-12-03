use super::*;
use std::future::Future;
pub(super) fn default_paper_source() -> String {
    "frankcie".into()
}
pub(super) const SOURCES: [&str; 4] = ["frankcie", "easypaper", "pastpapers", "papacambridge"];
pub(super) fn allowed_provider_url(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(
            url.host_str(),
            Some(
                "cie.fraft.cn"
                    | "server.easy-paper.com"
                    | "pastpapers.co"
                    | "pastpapers.papacambridge.com"
            )
        )
}
pub(super) fn paper_id(source: &str, filename: &str) -> String {
    if source == "frankcie" {
        filename.into()
    } else {
        format!("{source}~{filename}")
    }
}
pub(super) fn validate_paper(p: &Paper) -> bool {
    if parse(&p.filename).is_none() || p.id != paper_id(&p.source, &p.filename) {
        return false;
    }
    if p.source == "local" {
        return local_library::digest(p).is_some();
    }
    let Ok(url) = reqwest::Url::parse(&p.source_url) else {
        return false;
    };
    if !allowed_provider_url(&url) || url.query().is_some() || url.fragment().is_some() {
        return false;
    }
    match p.source.as_str() {
        "frankcie" => {
            p.source_url == format!("https://cie.fraft.cn/obj/Common/Fetch/redir/{}", p.filename)
        }
        "pastpapers" | "papacambridge" => crate::provider_html::validate_paper(p),
        "easypaper" => crate::provider_easypaper::validate_paper(p),
        _ => false,
    }
}
pub(super) fn download_url(p: &Paper) -> Result<String, ErrApi> {
    #[cfg(test)]
    if p.source_url.starts_with("http://127.0.0.1:") {
        return Ok(p.source_url.clone());
    }
    if !validate_paper(p) {
        return Err(bad("文件来源或逻辑路径未通过校验"));
    }
    if p.source == "easypaper" {
        return crate::provider_easypaper::resolve_download_url(
            p.logical_path
                .as_deref()
                .ok_or_else(|| bad("缺少EasyPaper逻辑路径"))?,
        )
        .map(|url| url.to_string());
    }
    Ok(p.source_url.clone())
}
pub(super) fn matching_paper(source: &str, name: &str, url: String, q: &Search) -> Option<Paper> {
    let (_, prefix) = query_parts(q).ok()?;
    let (subject, session, kind, _) = parse(name)?;
    if subject != q.subject || session != format!("{}{:02}", prefix, q.year % 100) {
        return None;
    }
    let p = Paper {
        id: paper_id(source, name),
        filename: name.into(),
        kind,
        source_url: url,
        source: source.into(),
        logical_path: if source == "papacambridge" {
            Some(format!("/directories/CAIE/CAIE-pastpapers/upload/{name}"))
        } else {
            None
        },
    };
    validate_paper(&p).then_some(p)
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
        let chunk = chunk.map_err(|_| upstream("题源响应读取失败"))?;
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
    let (season, _) = query_parts(q)?;
    let response = app
        .client
        .post("https://cie.fraft.cn/obj/Common/Fetch/renum")
        .form(&[
            ("subject", q.subject.clone()),
            ("year", q.year.to_string()),
            ("season", season.into()),
        ])
        .send()
        .await
        .map_err(|_| upstream("FrankCIE请求失败"))?;
    let v: Value = serde_json::from_str(&provider_text(response).await?)
        .map_err(|_| upstream("FrankCIE响应不是有效JSON"))?;
    if !v.get("rows").is_some_and(Value::is_array) {
        return Err(upstream("FrankCIE响应缺少rows列表"));
    }
    let mut names = vec![];
    collect(&v, &mut names);
    names.sort();
    names.dedup();
    Ok(names
        .into_iter()
        .filter_map(|name| {
            matching_paper(
                "frankcie",
                &name,
                format!("https://cie.fraft.cn/obj/Common/Fetch/redir/{name}"),
                q,
            )
        })
        .collect())
}
async fn fetch_source(app: &App, q: &Search, source: &str) -> Result<Vec<Paper>, ErrApi> {
    match source {
        "frankcie" => frankcie(app, q).await,
        "easypaper" => crate::provider_easypaper::search(&app.client, q).await,
        "pastpapers" => crate::provider_html::search_pastpapers(&app.client, q).await,
        "papacambridge" => crate::provider_html::search_papacambridge(&app.client, q).await,
        _ => Err(upstream(format!("{source}适配器尚未完成；未伪造结果"))),
    }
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
    mode: &str,
    key: &str,
    fetch: F,
) -> Result<(String, Vec<T>, Vec<Value>), ErrApi>
where
    T: Serialize + serde::de::DeserializeOwned,
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Vec<T>, ErrApi>>,
{
    if mode != "auto" && !SOURCES.contains(&mode) {
        return Err(bad("来源选择无效"));
    }
    let sources = if mode == "auto" {
        SOURCES.to_vec()
    } else {
        vec![mode]
    };
    let results=futures_util::future::join_all(sources.into_iter().map(|source|{
        let fetch=&fetch;
        async move {
            let began=std::time::Instant::now();
            let path=app.root.join(format!(".listing-v1-{source}-{key}.json"));
            let lock=listing_lock(&path);let _guard=lock.lock().await;
            let failure=path.with_extension("retry.json");
            let now=now_secs();
            let old=read_control::<Directory<T>>(&path).await.ok().filter(|v|v.saved<=now);
            let age=old.as_ref().map(|v|now-v.saved);
            let fresh=old.as_ref().is_some_and(|v|age.unwrap()<if v.entries.is_empty(){300}else{21600});
            let retry_in=if mode=="auto"&&!fresh {read_control::<LastFailure>(&failure).await.ok()
                .filter(|f|f.at<=now && now-f.at<FAILURE_BACKOFF).map(|f|FAILURE_BACKOFF-(now-f.at))}else{None};
            let (rows,cache,error)=if fresh{(old.unwrap().entries,"fresh",None)}else if retry_in.is_some(){
                let message=Some(json!("该题源刚未能返回目录"));
                match old{Some(v) if !v.entries.is_empty()=>(v.entries,"stale",message),_=>(vec![],"miss",message)}
            }else{
                let live=tokio::time::timeout(std::time::Duration::from_secs(10),fetch(source.into())).await.unwrap_or_else(|_|Err(upstream("题源查询超时")));
                match live {
                    Ok(rows)=>{let record=Directory{saved:now_secs(),entries:rows};
                        let saved=write_control(&path,&record).await.is_ok();let _=tokio::fs::remove_file(&failure).await;
                        (record.entries,if saved{"network"}else{"uncached"},None)}
                    Err((_,Json(e)))=>{let _=write_control(&failure,&LastFailure{at:now_secs()}).await;
                        match old{Some(old) if !old.entries.is_empty()=>(old.entries,"stale",Some(e["error"].clone())),_=>(vec![],"miss",Some(e["error"].clone()))}}
                }
            };
            let status=if !rows.is_empty(){"ok"}else if error.is_some(){"failed"}else{"empty"};
            let info=json!({"source":source,"status":status,"cache":cache,"retry_in_seconds":retry_in,"age_seconds":if matches!(cache,"fresh"|"stale"){age}else{None},"error":error,"duration_ms":began.elapsed().as_millis(),"file_count":rows.len()});
            (source,rows,info)
        }
    })).await;
    let mut attempts = vec![];
    let mut rows = vec![];
    let mut contributors = vec![];
    for (source, items, info) in results {
        if !items.is_empty() {
            contributors.push(source)
        }
        attempts.push(info);
        rows.extend(items);
    }
    if rows.is_empty() && attempts.iter().any(|v| v["status"] == "failed") {
        return Err((
            StatusCode::BAD_GATEWAY,
            Json(json!({"error":"所选来源未返回可用结果","source_mode":mode,"attempts":attempts})),
        ));
    }
    let source = match contributors.as_slice() {
        [] if mode == "auto" => "none",
        [] => mode,
        [one] => one,
        _ => "merged",
    };
    Ok((source.into(), rows, attempts))
}
pub(super) async fn search_with_mode(
    app: &App,
    q: &Search,
    mode: &str,
) -> Result<Json<Value>, ErrApi> {
    let (season, _) = query_parts(q)?;
    let local = if mode == "auto" {
        local_library::list(app).await?.into_iter().filter(|p| matches!(parse(&p.filename),Some((sub,s,_,_)) if sub==q.subject&&s==format!("{}{:02}",query_parts(q).unwrap().1,q.year%100))).collect()
    } else {
        vec![]
    };
    let remote = directory(
        app,
        mode,
        &format!("{}-{}-{season}", q.subject, q.year),
        |source| async move { fetch_source(app, q, &source).await },
    )
    .await;
    let (mut source, remote, mut attempts) = match remote {
        Ok(v) => v,
        Err((_, Json(e))) if !local.is_empty() => (
            "none".into(),
            vec![],
            e["attempts"].as_array().cloned().unwrap_or_default(),
        ),
        Err(e) => return Err(e),
    };
    if !local.is_empty() {
        source = if remote.is_empty() { "local" } else { "merged" }.into();
        attempts.push(json!({"source":"local","status":"ok","file_count":local.len()}));
    }
    let files = local.into_iter().chain(remote);
    let mut names = std::collections::HashSet::new();
    let mut groups: BTreeMap<String, Group> = BTreeMap::new();
    let mut registry = app.files.lock().await;
    for paper in files {
        if !validate_paper(&paper) || !names.insert(paper.filename.clone()) {
            continue;
        }
        let (subject, session, _, number) = parse(&paper.filename).unwrap();
        let id = format!("{subject}_{session}_{number}");
        groups
            .entry(id.clone())
            .or_insert(Group {
                id,
                number,
                files: vec![],
            })
            .files
            .push(paper.clone());
        registry.insert(paper.id.clone(), paper);
    }
    Ok(Json(
        json!({"source":source,"source_mode":mode,"attempts":attempts,"groups":groups.into_values().collect::<Vec<_>>(),"query":{"subject":q.subject,"year":q.year,"season":season},"basis":"source-listing; PDFs verified on download"}),
    ))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn union_ttl_negative_cache_and_restart_offline() {
        let root = std::env::temp_dir().join(format!("1paper-catalog-{}", rand::random::<u64>()));
        tokio::fs::create_dir(&root).await.unwrap();
        let open = || App {
            root: root.clone(),
            client: reqwest::Client::new(),
            files: Default::default(),
            queue: Default::default(),
            io: Default::default(),
        };
        let app = open();
        let (s, rows, attempts) = directory(&app, "auto", "test", |s| async move {
            match s.as_str() {
                "frankcie" => Ok(vec![1]),
                "pastpapers" => Ok(vec![2]),
                "easypaper" => Ok(vec![]),
                _ => Err(upstream("offline")),
            }
        })
        .await
        .unwrap();
        assert_eq!(s, "merged");
        assert_eq!(rows, vec![1, 2]);
        assert_eq!(attempts.len(), 4);
        let restarted = open();
        let offline = |_: String| async { Err::<Vec<i32>, _>(upstream("offline")) };
        let (_, r, attempts) = directory(&restarted, "auto", "test", offline)
            .await
            .unwrap();
        assert_eq!(r, rows);
        assert_eq!(attempts[0]["cache"], "fresh");
        assert_eq!(attempts[1]["cache"], "fresh");
        assert_eq!(attempts[3]["cache"], "miss");
        for source in ["frankcie", "easypaper"] {
            let p = root.join(format!(".listing-v1-{source}-test.json"));
            let mut v: Directory<i32> = read_control(&p).await.unwrap();
            v.saved -= 30000;
            write_control(&p, &v).await.unwrap();
        }
        let (s, r, a) = directory(&restarted, "frankcie", "test", offline)
            .await
            .unwrap();
        assert_eq!(s, "frankcie");
        assert_eq!(r, vec![1]);
        assert_eq!(a[0]["cache"], "stale");
        assert_eq!(a.len(), 1);
        assert!(directory(&restarted, "easypaper", "test", offline)
            .await
            .is_err());
        tokio::fs::remove_dir_all(root).await.unwrap();
    }
    #[tokio::test]
    async fn identical_inflight_requests_join_and_failed_sources_recover() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let root = std::env::temp_dir().join(format!("1paper-backoff-{}", rand::random::<u64>()));
        tokio::fs::create_dir(&root).await.unwrap();
        let app = App {
            root: root.clone(),
            client: reqwest::Client::new(),
            files: Default::default(),
            queue: Default::default(),
            io: Default::default(),
        };
        let calls = AtomicUsize::new(0);
        let fetch = |s: String| {
            let n = &calls;
            async move {
                n.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                if s == "easypaper" {
                    Err(upstream("offline"))
                } else {
                    Ok(vec![1])
                }
            }
        };
        let (a, b) = tokio::join!(
            directory(&app, "auto", "scope", fetch),
            directory(&app, "auto", "scope", fetch)
        );
        assert_eq!(a.unwrap().1, b.unwrap().1);
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        let (_, r, t) = directory(&app, "auto", "scope", fetch).await.unwrap();
        assert_eq!(r.len(), 3);
        assert_eq!(t[1]["status"], "failed");
        assert!(t[1]["retry_in_seconds"].as_u64().unwrap() > 0);
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        let f = root.join(".listing-v1-easypaper-scope.retry.json");
        write_control(
            &f,
            &LastFailure {
                at: now_secs() - FAILURE_BACKOFF,
            },
        )
        .await
        .unwrap();
        let (_, _, t) = directory(&app, "auto", "scope", |_| async { Ok(vec![7]) })
            .await
            .unwrap();
        assert_eq!(t[1]["cache"], "network");
        assert!(!f.exists());
        let (_, r, _) = directory(&app, "auto", "scope", fetch).await.unwrap();
        assert!(r.contains(&7));
        assert_eq!(calls.load(Ordering::SeqCst), 4);
        tokio::fs::remove_dir_all(root).await.unwrap();
    }
    #[test]
    fn provenance_is_source_bound_and_urls_reject_foreign_hosts() {
        let q = Search {
            subject: "9709".into(),
            year: 2023,
            season: "Jun".into(),
        };
        let p=matching_paper("papacambridge","9709_s23_qp_12.pdf","https://pastpapers.papacambridge.com/directories/CAIE/CAIE-pastpapers/upload/9709_s23_qp_12.pdf".into(),&q).unwrap();
        assert_eq!(p.id, "papacambridge~9709_s23_qp_12.pdf");
        assert!(validate_paper(&p));
        let mut wrong = p.clone();
        wrong.source = "frankcie".into();
        assert!(!validate_paper(&wrong));
        assert!(!allowed_provider_url(
            &"https://pastpapers.co.evil.test/caie/a.pdf"
                .parse()
                .unwrap()
        ));
        assert!(!allowed_provider_url(
            &"https://user@pastpapers.co/caie/a.pdf".parse().unwrap()
        ));
    }
}
