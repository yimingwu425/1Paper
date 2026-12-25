use super::*;
use lopdf::{dictionary, Bookmark, Document, Object, ObjectId};
use std::collections::HashSet;

#[derive(Deserialize)]
pub(super) struct MergeRequest {
    filenames: Vec<String>,
    order: String,
}
fn order_key(filename: &str, qp_first: bool) -> (u8, String, String, String, u8) {
    let (subject, session, kind, variant) = parse(filename).unwrap();
    let role = match kind.as_str() {
        "qp" => 0,
        "ms" => 1,
        _ => 2,
    };
    let season = match &session[..1] {
        "m" => "1",
        "s" => "2",
        _ => "3",
    };
    let date = format!("{}{}", &session[1..], season);
    (
        if qp_first { role } else { 0 },
        date,
        subject,
        variant,
        role,
    )
}
async fn bytes(app: &App, local: &[Paper], filename: &str) -> Result<Vec<u8>, ErrApi> {
    if let Some(p) = local.iter().find(|p| p.filename == filename) {
        return local_library::read_pdf(app, p).await;
    }
    let record = app.root.join(format!("{filename}.download.json"));
    let record: Value = read_control(&record).await?;
    let path = record["path"]
        .as_str()
        .map(PathBuf::from)
        .filter(|p| {
            p.is_absolute()
                && p.file_name().and_then(|n| n.to_str()) == Some(filename)
                && record["filename"] == filename
        })
        .ok_or_else(|| bad(format!("{filename}: 下载记录不完整")))?;
    let hash = record["sha256"]
        .as_str()
        .ok_or_else(|| bad("下载校验和缺失"))?;
    recorded_regular_file(&app.root, &path).await?;
    verified_pdf_bytes(&path, hash).await.ok_or_else(|| {
        err(
            StatusCode::CONFLICT,
            format!("{filename}: 原件不存在或已变化"),
        )
    })
}

const MIB: usize = 1024 * 1024;
const MAX_QUESTION_PDF_BYTES: usize = 25 * MIB;
const MAX_QUESTION_TOTAL_BYTES: usize = 240 * MIB;
const SUPPORTED_QUESTION_SUBJECTS: [&str; 4] = ["9701", "9702", "9708", "9709"];

#[derive(Deserialize)]
pub(super) struct FolderRequest {
    filenames: Vec<String>,
    #[serde(default)]
    allow_unpaired: Option<bool>,
}

struct PreflightSummary {
    paired_count: usize,
    #[cfg_attr(not(test), allow(dead_code))]
    total_bytes: usize,
    warnings: Vec<String>,
}

enum ExportSource {
    Recorded,
    Local,
}

fn is_supported_question_subject(subject: &str) -> bool {
    SUPPORTED_QUESTION_SUBJECTS.contains(&subject)
}

fn validate_folder_preflight(
    files: &[(String, usize)],
    allow_unpaired: bool,
) -> Result<PreflightSummary, ErrApi> {
    if !(1..=100).contains(&files.len()) {
        return Err(bad("请选择 1–100 份不重复的本地试卷"));
    }
    let mut seen = HashSet::with_capacity(files.len());
    let mut unsupported = Vec::new();
    let mut non_pair_warnings = Vec::new();
    let mut total_bytes = 0usize;
    let mut pairs = BTreeMap::new();
    for (name, size) in files {
        if !seen.insert(name.as_str()) {
            return Err(bad("请选择 1–100 份不重复的本地试卷"));
        }
        let Some((subject, session, kind, variant)) = parse(name) else {
            return Err(bad("请选择 1–100 份不重复的本地试卷"));
        };
        if !is_supported_question_subject(&subject) && !unsupported.contains(&subject) {
            unsupported.push(subject.clone());
        }
        if *size > MAX_QUESTION_PDF_BYTES {
            return Err(bad(format!("{name} 超过单份 PDF 的 25 MiB 上限")));
        }
        total_bytes = total_bytes.saturating_add(*size);
        if total_bytes > MAX_QUESTION_TOTAL_BYTES {
            return Err(bad(format!(
                "所选原卷合计 {:.2} MiB，超过 1Question 的 240 MiB 上限，请分批导出",
                total_bytes as f64 / MIB as f64
            )));
        }
        if matches!(kind.as_str(), "qp" | "ms") {
            let pair = pairs
                .entry((subject, session, variant))
                .or_insert((None, None));
            if kind == "qp" {
                pair.0 = Some(name.as_str());
            } else {
                pair.1 = Some(name.as_str());
            }
        } else {
            non_pair_warnings.push(format!("{name} 非 QP/MS 原卷，1Question 将跳过"));
        }
    }
    if !unsupported.is_empty() {
        return Err(bad(format!(
            "1Question 暂不支持科目 {}（仅支持 {}）",
            unsupported.join("、"),
            SUPPORTED_QUESTION_SUBJECTS.join(" / ")
        )));
    }
    let mut warnings = Vec::new();
    let mut paired_count = 0usize;
    for pair in pairs.into_values() {
        match pair {
            (Some(_), Some(_)) => paired_count += 1,
            (Some(n), None) => warnings.push(format!("{n} 缺少对应 MS")),
            (None, Some(n)) => warnings.push(format!("{n} 缺少对应 QP")),
            _ => unreachable!(),
        }
    }
    warnings.extend(non_pair_warnings);
    if !allow_unpaired && !warnings.is_empty() {
        return Err(bad(format!(
            "存在未配对或跳过原卷，请确认后导出：{}",
            warnings.join("；")
        )));
    }
    Ok(PreflightSummary {
        paired_count,
        total_bytes,
        warnings,
    })
}

fn format_export_timestamp(unix_secs: u64) -> String {
    // Howard Hinnant's civil-from-days algorithm (UTC, zero external crates).
    let days = (unix_secs / 86_400) as i64;
    let secs_of_day = unix_secs % 86_400;
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    format!("{y:04}{m:02}{d:02}-{hour:02}{minute:02}")
}

async fn create_export_folder(
    root: &std::path::Path,
    base_name: &str,
) -> Result<(PathBuf, String), ErrApi> {
    for suffix in 0..1000u32 {
        let name = if suffix == 0 {
            base_name.to_string()
        } else {
            format!("{base_name}-{}", suffix + 1)
        };
        let candidate = root.join(&name);
        match tokio::fs::create_dir(&candidate).await {
            Ok(()) => return Ok((candidate, name)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(upstream(e)),
        }
    }
    Err(upstream("无法创建唯一的导出文件夹"))
}

async fn inspect_source_size(
    app: &App,
    local: &[Paper],
    name: &str,
) -> Result<(ExportSource, usize), ErrApi> {
    let record_path = app.root.join(format!("{name}.download.json"));
    match tokio::fs::symlink_metadata(&record_path).await {
        Ok(_) => {
            let record: Value = read_control(&record_path).await?;
            if let Some(b) = record["bytes"].as_u64() {
                if b > MAX_QUESTION_PDF_BYTES as u64 {
                    return Err(bad(format!("{name} 超过单份 PDF 的 25 MiB 上限")));
                }
            }
            let path = record["path"]
                .as_str()
                .map(PathBuf::from)
                .filter(|p| {
                    p.is_absolute()
                        && p.file_name().and_then(|n| n.to_str()) == Some(name)
                        && record["filename"] == name
                })
                .ok_or_else(|| bad(format!("{name}: 下载记录不完整")))?;
            let meta = recorded_regular_file(&app.root, &path).await?;
            let len = usize::try_from(meta.len()).map_err(upstream)?;
            Ok((ExportSource::Recorded, len))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let paper = local
                .iter()
                .find(|p| p.filename == name)
                .ok_or_else(|| err(StatusCode::NOT_FOUND, format!("{name}: 未找到本地原件")))?;
            let hash = local_library::digest(paper).ok_or_else(|| bad("本地试卷标识无效"))?;
            let path = app.root.join(format!(".local-{hash}.pdf"));
            let meta = tokio::fs::symlink_metadata(&path).await.map_err(upstream)?;
            if !meta.is_file() {
                return Err(bad("本地文件类型或大小无效"));
            }
            let len = usize::try_from(meta.len()).map_err(upstream)?;
            Ok((ExportSource::Local, len))
        }
        Err(e) => Err(upstream(e)),
    }
}

pub(super) async fn question_folder(
    State(app): State<App>,
    headers: HeaderMap,
    Json(req): Json<FolderRequest>,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&headers)?;
    let allow_unpaired = req.allow_unpaired.unwrap_or(true);
    let name_stubs: Vec<(String, usize)> = req.filenames.iter().map(|n| (n.clone(), 0)).collect();
    validate_folder_preflight(&name_stubs, allow_unpaired)?;

    let local = local_library::list(&app).await?;
    let mut sources: Vec<(String, ExportSource)> = Vec::with_capacity(req.filenames.len());
    let mut sized_files: Vec<(String, usize)> = Vec::with_capacity(req.filenames.len());
    for name in &req.filenames {
        let (source, size) = inspect_source_size(&app, &local, name).await?;
        sized_files.push((name.clone(), size));
        sources.push((name.clone(), source));
    }
    let preflight = validate_folder_preflight(&sized_files, allow_unpaired)?;

    let root = tokio::fs::canonicalize(read_settings(&app).await?.download_dir)
        .await
        .map_err(upstream)?;
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(upstream)?
        .as_secs();
    let base_name = format!("1Question-导入包-{}", format_export_timestamp(secs));
    let (folder, folder_name) = create_export_folder(&root, &base_name).await?;
    let result = async {
        let mut verified_total_bytes = 0usize;
        for (name, source) in &sources {
            let slice = match source {
                ExportSource::Recorded => &[][..],
                ExportSource::Local => &local[..],
            };
            let data = bytes(&app, slice, name).await?;
            if data.len() > MAX_QUESTION_PDF_BYTES {
                return Err(bad(format!("{name} 超过单份 PDF 的 25 MiB 上限")));
            }
            verified_total_bytes = verified_total_bytes.saturating_add(data.len());
            if verified_total_bytes > MAX_QUESTION_TOTAL_BYTES {
                return Err(bad(format!(
                    "所选原卷合计 {:.2} MiB，超过 1Question 的 240 MiB 上限，请分批导出",
                    verified_total_bytes as f64 / MIB as f64
                )));
            }
            use tokio::io::AsyncWriteExt;
            let mut out = tokio::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(folder.join(name))
                .await
                .map_err(upstream)?;
            out.write_all(&data).await.map_err(upstream)?;
            out.flush().await.map_err(upstream)?;
        }
        Ok(Json(json!({
            "path": folder,
            "folder_name": folder_name,
            "count": sources.len(),
            "paired_count": preflight.paired_count,
            "total_bytes": verified_total_bytes,
            "warnings": preflight.warnings
        })))
    }
    .await;
    if result.is_err() {
        tokio::fs::remove_dir_all(folder).await.map_err(upstream)?;
    }
    result
}

// Flatten each page's inherited geometry/resources before grafting it into
// the new Pages tree. Content streams stay vector; bookmarks point to actual first pages.
fn flatten(doc: &Document, id: ObjectId) -> lopdf::Result<lopdf::Dictionary> {
    let mut page = doc.get_dictionary(id)?.clone();
    let mut seen = HashSet::new();
    let mut parent = page.get(b"Parent").and_then(Object::as_reference).ok();
    while let Some(id) = parent {
        if !seen.insert(id) || seen.len() > 128 {
            return Err(lopdf::Error::ReferenceCycle(id));
        }
        let node = doc.get_dictionary(id)?;
        for name in [b"Resources".as_slice(), b"MediaBox", b"CropBox", b"Rotate"] {
            if !page.has(name) {
                if let Ok(value) = node.get(name) {
                    page.set(name, value.clone());
                }
            }
        }
        parent = node.get(b"Parent").and_then(Object::as_reference).ok();
    }
    Ok(page)
}
fn build(inputs: Vec<(String, Vec<u8>)>) -> Result<Vec<u8>, String> {
    let mut out = Document::with_version("1.7");
    let tree = out.new_object_id();
    let mut pages = Vec::new();
    for (filename, data) in inputs {
        let mut doc = Document::load_mem(&data).map_err(|e| format!("{filename}: {e}"))?;
        if doc.is_encrypted() {
            return Err(format!("{filename}: 加密 PDF"));
        }
        doc.renumber_objects_with(out.max_id + 1);
        out.max_id = doc.max_id;
        let picked = doc.get_pages();
        if picked.is_empty() || pages.len() + picked.len() > 1500 {
            return Err(format!("{filename}: 合并页数超出上限或无有效页"));
        }
        let first = *picked.values().next().unwrap();
        for id in picked.into_values() {
            let mut page = flatten(&doc, id).map_err(|e| e.to_string())?;
            page.set("Parent", tree);
            // Print output does not carry interactive actions from input pages.
            page.remove(b"AA");
            page.remove(b"Annots");
            doc.objects.insert(id, Object::Dictionary(page));
            pages.push(Object::Reference(id));
        }
        out.objects.extend(doc.objects);
        out.add_bookmark(Bookmark::new(filename, [0.18, 0.24, 0.33], 0, first), None);
    }
    out.objects.insert(
        tree,
        Object::Dictionary(dictionary! {
            "Type" => "Pages", "Count" => pages.len() as u32, "Kids" => pages
        }),
    );
    let catalog =
        out.add_object(dictionary! {"Type"=>"Catalog","Pages"=>tree,"PageMode"=>"UseOutlines"});
    out.trailer.set("Root", catalog);
    if let Some(outline) = out.build_outline() {
        out.get_object_mut(catalog)
            .and_then(Object::as_dict_mut)
            .map_err(|e| e.to_string())?
            .set("Outlines", outline);
    }
    out.prune_objects();
    let mut result = Vec::new();
    out.save_to(&mut result).map_err(|e| e.to_string())?;
    Ok(result)
}
async fn merged_bytes(app: &App, mut request: MergeRequest) -> Result<Vec<u8>, ErrApi> {
    let qp_first = match request.order.as_str() {
        "interleaved" => false,
        "qp_first" => true,
        _ => return Err(bad("未知合卷顺序")),
    };
    if !(1..=100).contains(&request.filenames.len())
        || request.filenames.iter().any(|name| parse(name).is_none())
        || request.filenames.iter().collect::<HashSet<_>>().len() != request.filenames.len()
    {
        return Err(bad("请选择 1–100 份不重复的 CAIE 本地原卷"));
    }
    request
        .filenames
        .sort_by_key(|name| order_key(name, qp_first));
    let local = local_library::list(&app).await?;
    let mut total = 0;
    let mut fetched = Vec::new();
    for name in request.filenames {
        let bytes = bytes(&app, &local, &name).await?;
        total += bytes.len();
        if total > 100 * 1024 * 1024 {
            return Err(bad("原卷合计超过 100 MiB，请分批合卷"));
        }
        fetched.push((name, bytes));
    }
    let bytes = tokio::task::spawn_blocking(move || build(fetched))
        .await
        .map_err(upstream)?
        .map_err(bad)?;
    Ok(bytes)
}
fn attachment(bytes: axum::body::Bytes) -> impl IntoResponse {
    (
        [
            ("content-type", "application/pdf"),
            (
                "content-disposition",
                "attachment; filename=\"1Paper_Merged.pdf\"",
            ),
            ("cache-control", "no-store"),
        ],
        bytes,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(label: &str) -> Vec<u8> {
        let mut doc = Document::with_version("1.4");
        let pages = doc.new_object_id();
        let page = doc.add_object(dictionary! {"Type"=>"Page","Parent"=>pages});
        doc.objects.insert(
            pages,
            Object::Dictionary(dictionary! {
                "Type"=>"Pages","Count"=>1,"Kids"=>vec![Object::Reference(page)],
                "MediaBox"=>vec![0.into(),0.into(),400.into(),300.into()],"Rotate"=>90
            }),
        );
        let catalog = doc.add_object(dictionary! {"Type"=>"Catalog", "Pages"=>pages});
        let info = doc.add_object(dictionary! {"Title"=>Object::string_literal(label)});
        doc.trailer.set("Root", catalog);
        doc.trailer.set("Info", info);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }
    #[tokio::test]
    async fn folder_export_pairs_preserves_files_and_cleans_up_on_failure() {
        let app = App {
            root: std::env::temp_dir().join(format!("1paper-folder-{}", rand::random::<u64>())),
            client: source_client(),
            io: Default::default(),
            files: Default::default(),
            queue: Default::default(),
        };
        let names = [
            "9709_s23_qp_12.pdf",
            "9709_s23_ms_12.pdf",
            "9709_w23_ms_12.pdf",
        ];
        for name in names {
            let _ = local_library::upload(
                State(app.clone()),
                Path(name.into()),
                HeaderMap::new(),
                fixture(name).into(),
            )
            .await
            .unwrap();
        }
        let export = |names: Vec<&str>| {
            question_folder(
                State(app.clone()),
                HeaderMap::new(),
                Json(FolderRequest {
                    filenames: names.into_iter().map(String::from).collect(),
                    allow_unpaired: None,
                }),
            )
        };
        let Json(result) = export(names.to_vec()).await.unwrap();
        assert_eq!(result["paired_count"], 1);
        assert_eq!(result["count"], 3);
        assert_eq!(
            result["warnings"],
            json!(["9709_w23_ms_12.pdf 缺少对应 QP"])
        );
        let folder_name = result["folder_name"].as_str().unwrap();
        assert!(
            preferences::is_question_export_folder_name(folder_name),
            "exported folder_name must pass open_directory validation: {folder_name}"
        );
        let folder = std::path::Path::new(result["path"].as_str().unwrap());
        assert_eq!(std::fs::read_dir(folder).unwrap().count(), 3);
        for name in names {
            let local = local_library::list(&app).await.unwrap();
            assert_eq!(
                std::fs::read(folder.join(name)).unwrap(),
                bytes(&app, &local, name).await.unwrap()
            );
        }
        assert!(export(vec![names[0], "9709_w23_qp_99.pdf"]).await.is_err());
        assert!(export(vec!["../9709_s23_ms_12.pdf"]).await.is_err());
        assert!(export(vec![names[0], names[0]]).await.is_err());
        assert!(question_folder(
            State(app.clone()),
            HeaderMap::new(),
            Json(FolderRequest {
                filenames: vec![names[0].into()],
                allow_unpaired: Some(false),
            }),
        )
        .await
        .is_err());
        assert_eq!(
            std::fs::read_dir(&app.root)
                .unwrap()
                .flatten()
                .filter(|e| e.path().is_dir())
                .count(),
            1
        );
        std::fs::remove_dir_all(app.root).unwrap();
    }

    #[test]
    fn preflight_enforces_limits_subjects_pairing_and_readable_timestamp() {
        assert_eq!(format_export_timestamp(0), "19700101-0000");
        assert_eq!(format_export_timestamp(1_766_632_800), "20251225-0320");

        let unsupported = validate_folder_preflight(&[("0580_s24_qp_12.pdf".into(), 1024)], true);
        assert!(unsupported.is_err());

        let too_big_single = validate_folder_preflight(
            &[("9709_s24_qp_12.pdf".into(), MAX_QUESTION_PDF_BYTES + 1)],
            true,
        );
        assert!(too_big_single.is_err());

        let exactly_240 = (0..10)
            .map(|i| {
                (
                    format!("9709_s24_qp_{:02}.pdf", i + 10),
                    if i < 9 { 25 * MIB } else { 15 * MIB },
                )
            })
            .collect::<Vec<_>>();
        assert!(validate_folder_preflight(&exactly_240, true).is_ok());

        let over_240 = (0..10)
            .map(|i| (format!("9709_s24_qp_{:02}.pdf", i + 10), 25 * MIB))
            .collect::<Vec<_>>();
        assert!(validate_folder_preflight(&over_240, true).is_err());

        let unpaired = validate_folder_preflight(&[("9702_s24_qp_22.pdf".into(), 1024)], false);
        assert!(unpaired.is_err());
        let gt_only = validate_folder_preflight(&[("9702_s24_gt.pdf".into(), 1024)], false);
        assert!(gt_only.is_err());
        let paired = validate_folder_preflight(
            &[
                ("9702_s24_qp_22.pdf".into(), 1024),
                ("9702_s24_ms_22.pdf".into(), 2048),
            ],
            false,
        )
        .unwrap();
        assert_eq!(paired.paired_count, 1);
        assert_eq!(paired.total_bytes, 3072);
        assert!(paired.warnings.is_empty());
    }

    #[tokio::test]
    async fn folder_export_rejects_unsupported_subject_before_creating_directory() {
        let app = App {
            root: std::env::temp_dir().join(format!("1paper-preflight-{}", rand::random::<u64>())),
            client: source_client(),
            io: Default::default(),
            files: Default::default(),
            queue: Default::default(),
        };
        let name = "0580_s24_qp_12.pdf";
        let _ = local_library::upload(
            State(app.clone()),
            Path(name.into()),
            HeaderMap::new(),
            fixture(name).into(),
        )
        .await
        .unwrap();
        let err = question_folder(
            State(app.clone()),
            HeaderMap::new(),
            Json(FolderRequest {
                filenames: vec![name.into()],
                allow_unpaired: Some(true),
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);
        assert_eq!(
            std::fs::read_dir(&app.root)
                .unwrap()
                .flatten()
                .filter(|e| e.path().is_dir())
                .count(),
            0
        );
        std::fs::remove_dir_all(app.root).unwrap();
    }
    #[tokio::test]
    async fn staged_export_serves_downloadable_pdf() {
        let app = App {
            root: std::env::temp_dir().join(format!("1paper-merge-{}", rand::random::<u64>())),
            client: source_client(),
            io: Default::default(),
            files: Default::default(),
            queue: Default::default(),
        };
        let name = "9709_s23_qp_12.pdf";
        let Json(_) = local_library::upload(
            State(app.clone()),
            Path(name.into()),
            HeaderMap::new(),
            fixture("test").into(),
        )
        .await
        .unwrap();
        let Json(res) = merge_save(
            State(app.clone()),
            HeaderMap::new(),
            Json(MergeRequest {
                filenames: vec![name.into()],
                order: "interleaved".into(),
            }),
        )
        .await
        .unwrap();
        assert_eq!(res["filename"], "1Paper_Merged.pdf");
        let token = res["download_url"]
            .as_str()
            .unwrap()
            .strip_prefix("/api/exports/merge/")
            .unwrap();
        let response = merged_file(Path(token.into()))
            .await
            .unwrap()
            .into_response();
        assert_eq!(response.headers()["content-type"], "application/pdf");
        assert_eq!(
            response.headers()["content-disposition"],
            r#"attachment; filename="1Paper_Merged.pdf""#
        );
        let data = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        assert_eq!(Document::load_mem(&data).unwrap().get_pages().len(), 1);
        assert!(merged_file(Path("unknown".into())).await.is_err());
        tokio::fs::remove_dir_all(app.root).await.unwrap();
    }
    #[test]
    fn merge_preserves_inherited_geometry_and_indexes_each_original() {
        let data = build(vec![
            ("9702_s24_qp_22.pdf".into(), fixture("QP")),
            ("9702_s24_ms_22.pdf".into(), fixture("MS")),
        ])
        .unwrap();
        let result = Document::load_mem(&data).unwrap();
        let pages = result.get_pages();
        assert_eq!(pages.len(), 2);
        for id in pages.values() {
            let page = result.get_dictionary(*id).unwrap();
            assert_eq!(page.get(b"Rotate").unwrap().as_i64().unwrap(), 90);
            assert_eq!(
                page.get(b"MediaBox").unwrap().as_array().unwrap()[2]
                    .as_i64()
                    .unwrap(),
                400
            );
        }
        let bookmarks = result
            .catalog()
            .unwrap()
            .get(b"Outlines")
            .unwrap()
            .as_reference()
            .unwrap();
        let toc = result.get_dictionary(bookmarks).unwrap();
        let item = result
            .get_dictionary(toc.get(b"First").unwrap().as_reference().unwrap())
            .unwrap();
        assert_eq!(
            item.get(b"Title").unwrap().as_str().unwrap(),
            b"9702_s24_qp_22.pdf"
        );
        let next = result
            .get_dictionary(item.get(b"Next").unwrap().as_reference().unwrap())
            .unwrap();
        assert_eq!(
            next.get(b"Title").unwrap().as_str().unwrap(),
            b"9702_s24_ms_22.pdf"
        );
    }
}

pub(super) async fn merge(
    State(app): State<App>,
    h: HeaderMap,
    Json(req): Json<MergeRequest>,
) -> Result<impl IntoResponse, ErrApi> {
    check_origin(&h)?;
    Ok(attachment(merged_bytes(&app, req).await?.into()))
}

type Entries = std::collections::VecDeque<(String, std::time::Instant, axum::body::Bytes)>;
static EXPORTS: std::sync::Mutex<Entries> = std::sync::Mutex::new(Entries::new());
const EXPORT_TTL: std::time::Duration = std::time::Duration::from_secs(300);
const EXPORT_LIMIT: usize = 128 * 1024 * 1024;
fn cache() -> std::sync::MutexGuard<'static, Entries> {
    let mut entries = EXPORTS.lock().unwrap_or_else(|e| e.into_inner());
    entries.retain(|(_, at, _)| at.elapsed() < EXPORT_TTL);
    entries
}
pub(super) async fn merge_save(
    State(app): State<App>,
    h: HeaderMap,
    Json(req): Json<MergeRequest>,
) -> Result<Json<Value>, ErrApi> {
    check_origin(&h)?;
    let bytes = merged_bytes(&app, req).await?;
    if bytes.len() > EXPORT_LIMIT {
        return Err(bad("合卷超过缓存上限"));
    }
    let mut nonce = [0u8; 32];
    getrandom::getrandom(&mut nonce).map_err(upstream)?;
    let token = format!("{:x}", Sha256::digest(nonce));
    let mut entries = cache();
    let mut size = entries.iter().map(|(_, _, b)| b.len()).sum::<usize>() + bytes.len();
    while entries.len() >= 10 || size > EXPORT_LIMIT {
        size -= entries.pop_front().unwrap().2.len();
    }
    entries.push_back((token.clone(), std::time::Instant::now(), bytes.into()));
    Ok(Json(
        json!({"filename":"1Paper_Merged.pdf","download_url":format!("/api/exports/merge/{token}")}),
    ))
}
pub(super) async fn merged_file(Path(token): Path<String>) -> Result<impl IntoResponse, ErrApi> {
    let bytes = cache()
        .iter()
        .find(|(key, _, _)| key == &token)
        .map(|(_, _, bytes)| bytes.clone())
        .ok_or_else(|| err(StatusCode::NOT_FOUND, "合卷链接已失效"))?;
    Ok(attachment(bytes))
}
