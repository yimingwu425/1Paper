use super::*;
#[derive(Deserialize, Serialize, Debug, PartialEq, Eq)]
pub(super) struct Subject {
    pub(super) code: String,
    pub(super) name: String,
}
pub(super) fn parse_subjects(value: &Value) -> Vec<Subject> {
    fn visit(v: &Value, out: &mut BTreeMap<String, String>) {
        match v {
            Value::Object(o) => {
                let code = ["value", "code", "id"]
                    .into_iter()
                    .find_map(|key| o.get(key).and_then(Value::as_str));
                let name = ["text", "name", "title"]
                    .into_iter()
                    .find_map(|key| o.get(key).and_then(Value::as_str));
                if let (Some(code), Some(name)) = (code, name) {
                    if code.len() == 4
                        && code.bytes().all(|b| b.is_ascii_digit())
                        && !name.trim().is_empty()
                    {
                        out.entry(code.into()).or_insert(name.into());
                    }
                }
                for v in o.values() {
                    visit(v, out)
                }
            }
            Value::Array(a) => {
                for v in a {
                    visit(v, out)
                }
            }
            _ => {}
        }
    }
    let mut found = BTreeMap::new();
    visit(value, &mut found);
    found
        .into_iter()
        .map(|(code, name)| Subject { code, name })
        .collect()
}
pub(super) fn subject_request(client: &reqwest::Client) -> reqwest::RequestBuilder {
    client
        .post("https://cie.fraft.cn/obj/Common/Subject/combo")
        .header("Content-Type", "application/x-www-form-urlencoded")
        .header("Content-Length", "0")
        .body("")
}
async fn catalog_source(app: &App, source: &str) -> Result<Vec<Subject>, ErrApi> {
    match source {
        "easypaper" => return crate::provider_easypaper::subjects(&app.client).await,
        "pastpapers" => return crate::provider_html::subjects(&app.client).await,
        _ => {}
    }
    if source != "frankcie" {
        return Err(upstream(format!(
            "{source}科目目录尚不可用；可手动输入四位代码搜索"
        )));
    }
    let response = subject_request(&app.client)
        .send()
        .await
        .map_err(|_| upstream("科目目录请求失败"))?;
    let raw: Value = serde_json::from_str(&provider_text(response).await?)
        .map_err(|_| upstream("科目目录JSON无效"))?;
    Ok(parse_subjects(&raw))
}
pub(super) async fn subjects(State(app): State<App>) -> Result<Json<Value>, ErrApi> {
    let mode = read_settings(&app).await?.source_mode;
    let local = if mode == "auto" {
        local_library::list(&app).await?
    } else {
        vec![]
    };
    let remote = directory(&app, &mode, "subjects", |source| {
        let app = &app;
        async move { catalog_source(app, &source).await }
    })
    .await;
    let (mut source, subjects, mut attempts) = match remote {
        Ok(v) => v,
        Err((_, Json(e))) if !local.is_empty() => (
            "none".into(),
            vec![],
            e["attempts"].as_array().cloned().unwrap_or_default(),
        ),
        Err(e) => return Err(e),
    };
    if !local.is_empty() {
        source = if subjects.is_empty() {
            "local"
        } else {
            "merged"
        }
        .into();
        attempts.push(json!({"source":"local","status":"ok","file_count":local.len()}));
    }
    let mut unique = BTreeMap::new();
    for item in subjects {
        unique.entry(item.code.clone()).or_insert(item);
    }
    for p in local {
        if let Some((code, _, _, _)) = parse(&p.filename) {
            unique.entry(code.clone()).or_insert_with(|| Subject {
                name: format!("科目 {code}"),
                code,
            });
        }
    }
    let subjects: Vec<_> = unique.into_values().collect();
    Ok(Json(
        json!({"source":source,"source_mode":mode,"attempts":attempts,"subjects":subjects,"basis":"source-listing"}),
    ))
}
#[derive(Deserialize)]
pub(super) struct Availability {
    subject: String,
    year: u16,
}
pub(super) async fn availability(
    State(app): State<App>,
    Query(q): Query<Availability>,
) -> Result<Json<Value>, ErrApi> {
    query_parts(&Search {
        subject: q.subject.clone(),
        year: q.year,
        season: "Jun".into(),
    })?;
    let mode = read_settings(&app).await?.source_mode;
    let mut seasons = vec![];
    let mut latest = None;
    let mut complete = true;
    let app_ref = &app;
    let mode_ref = &mode;
    let q_ref = &q;
    let tasks = ["Mar", "Jun", "Nov"].into_iter().map(|season| async move {
        let result = search_with_mode(
            app_ref,
            &Search {
                subject: q_ref.subject.clone(),
                year: q_ref.year,
                season: season.into(),
            },
            mode_ref,
        )
        .await;
        (season, result)
    });
    for (season, result) in futures_util::future::join_all(tasks).await {
        match result {
            Ok(Json(v)) => {
                let count: usize = v["groups"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|g| g["files"].as_array().map_or(0, Vec::len))
                    .sum();
                if count > 0 {
                    latest = Some(season);
                }
                seasons.push(json!({"season":season,"status":if count>0{"available"}else{"empty"},"file_count":count,"source":v["source"],"attempts":v["attempts"]}));
            }
            Err((_, Json(e))) => {
                complete = false;
                seasons.push(json!({"season":season,"status":"unknown","file_count":null,"error":e["error"],"attempts":e["attempts"]}));
            }
        }
    }
    Ok(Json(
        json!({"source":mode,"source_mode":mode,"subject":q.subject,"year":q.year,"complete":complete,"seasons":seasons,"latest_available_season":latest,"coverage":"requested-year-only","basis":"source-listing; individual PDFs not verified"}),
    ))
}

#[derive(Deserialize)]
pub(super) struct Matrix {
    subject: String,
    years: String,
}
pub(super) async fn matrix(
    State(app): State<App>,
    Query(q): Query<Matrix>,
) -> Result<Json<Value>, ErrApi> {
    let (from, to) = q
        .years
        .split_once("..")
        .and_then(|(from, to)| Some((from.parse::<u16>().ok()?, to.parse::<u16>().ok()?)))
        .filter(|(from, to)| *from >= 2000 && *to <= 2099 && from <= to && to - from < 8)
        .ok_or_else(|| bad("years 应为 YYYY..YYYY，最多 8 年"))?;
    query_parts(&Search {
        subject: q.subject.clone(),
        year: from,
        season: "Jun".into(),
    })?;
    let mode = read_settings(&app).await?.source_mode;
    let fragments = (from..=to)
        .rev()
        .flat_map(|year| (0..3).map(move |index| (year, index)));
    let rows = futures_util::stream::iter(fragments)
        .map(|(year, index)| {
            let app = app.clone();
            let query = Search { subject: q.subject.clone(), year, season: ["Nov", "Jun", "Mar"][index].into() };
            let mode = mode.clone();
            async move {
                let row = match search_with_mode(&app, &query, &mode).await {
                    Ok(Json(v)) => json!({"year":year,"season":query.season,"status":if v["groups"].as_array().is_some_and(|a|!a.is_empty()){"available"}else{"empty"},"groups":v["groups"]}),
                    Err((_,Json(v))) => json!({"year":year,"season":query.season,"status":"unknown","error":v["error"],"groups":[]}),
                };
                ((to-year,index),row)
            }
        })
        // Let at most two seasons contact providers concurrently.
        .buffer_unordered(2)
        .collect::<BTreeMap<_,_>>()
        .await;
    Ok(Json(
        json!({"subject":q.subject,"source_mode":mode,"rows":rows.into_values().collect::<Vec<_>>()}),
    ))
}
