use super::*;

#[derive(Deserialize)]
pub(super) struct CompanionQuery {
    #[serde(default)]
    lookup: bool,
}

fn companion_name(paper: &Paper, subject: &str, session: &str, variant: &str) -> bool {
    parse(&paper.filename).is_some_and(|(s, date, kind, component)| {
        s == subject
            && date == session
            && paper.kind == kind
            && match kind.as_str() {
                "ms" => component == variant,
                "gt" | "er" => component.is_empty(),
                _ => false,
            }
    })
}
async fn known(
    app: &App,
    selected: &Paper,
    subject: &str,
    session: &str,
    variant: &str,
) -> [Option<Paper>; 3] {
    let files = app.files.lock().await;
    let candidates: Vec<_> = files
        .values()
        .filter(|p| companion_name(p, subject, session, variant))
        .collect();
    ["ms", "gt", "er"].map(|role| {
        candidates
            .iter()
            .copied()
            .filter(|p| p.kind == role)
            .min_by_key(|p| {
                (
                    p.source != "local",
                    p.source != selected.source,
                    p.id.as_str(),
                )
            })
            .cloned()
    })
}

pub(super) async fn companions(
    State(app): State<App>,
    Path(id): Path<String>,
    Query(q): Query<CompanionQuery>,
) -> Result<Json<Value>, ErrApi> {
    let selected = lookup(&app, &id).await?;
    let (subject, session, _, variant) =
        parse(&selected.filename).ok_or_else(|| bad("无效的原卷文件名"))?;
    // A restarted core may know just the selected QP. Recover same-season local
    // peers without making the reader wait for remote catalogue requests.
    let local = local_library::list(&app)
        .await?
        .into_iter()
        .filter(|p| companion_name(p, &subject, &session, &variant))
        .collect::<Vec<_>>();
    app.files
        .lock()
        .await
        .extend(local.into_iter().map(|p| (p.id.clone(), p)));
    let mut matched = known(&app, &selected, &subject, &session, &variant).await;
    let mut catalogue_error = None;
    if q.lookup && matched.iter().any(Option::is_none) {
        let mode = read_settings(&app).await?.source_mode;
        let (prefix, year) = session.split_at(1);
        let year = 2000 + year.parse::<u16>().map_err(|_| bad("无效考季"))?;
        if let Err((_, Json(e))) = search_with_mode(
            &app,
            &Search {
                subject: subject.clone(),
                year,
                season: prefix.into(),
            },
            &mode,
        )
        .await
        {
            catalogue_error = e["error"].as_str().map(str::to_owned);
        }
        matched = known(&app, &selected, &subject, &session, &variant).await;
    }
    let [ms, gt, er] = matched;
    Ok(Json(
        json!({"ms":ms,"gt":gt,"er":er,"catalogue_error":catalogue_error}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn companions_rehydrate_local_peers_on_cold_catalogue() {
        let sandbox =
            std::env::temp_dir().join(format!("1paper-companions-{}", rand::random::<u64>()));
        tokio::fs::create_dir(&sandbox).await.unwrap();
        let app = App {
            client: reqwest::Client::new(),
            files: Default::default(),
            io: Default::default(),
            root: sandbox.clone(),
            queue: Default::default(),
        };
        let names = [
            "9702_s24_qp_22.pdf",
            "9702_s24_ms_22.pdf",
            "9702_s24_ms_21.pdf",
            "9702_s24_gt.pdf",
            "9702_s24_er.pdf",
            "9702_w24_er.pdf",
        ];
        for name in names {
            let Json(uploaded) = local_library::upload(
                State(app.clone()),
                Path(name.into()),
                HeaderMap::new(),
                axum::body::Bytes::from_static(b"%PDF-1.7\nfixture\n%%EOF"),
            )
            .await
            .unwrap();
            assert_eq!(uploaded["file"]["filename"], name);
            assert_eq!(uploaded["duplicate"], false);
        }
        let id = paper_id("local", names[0]);
        app.files.lock().await.retain(|key, _| key == &id);
        let Json(result) = companions(
            State(app.clone()),
            Path(id),
            Query(CompanionQuery { lookup: false }),
        )
        .await
        .unwrap();
        for (role, name) in [("ms", names[1]), ("gt", names[3]), ("er", names[4])] {
            assert_eq!(result[role]["filename"], name);
            let id = result[role]["id"].as_str().unwrap();
            assert_eq!(lookup(&app, id).await.unwrap().filename, name);
        }
        assert_eq!(app.files.lock().await.len(), 4);
        tokio::fs::remove_dir_all(sandbox).await.unwrap();
    }
}
