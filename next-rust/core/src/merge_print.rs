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
    if verified_pdf_at(&path, hash).await.is_none() {
        return Err(err(
            StatusCode::CONFLICT,
            format!("{filename}: 原件不存在或已变化"),
        ));
    }
    let b = tokio::fs::read(path).await.map_err(upstream)?;
    if b.len() > 25 * 1024 * 1024 || format!("{:x}", Sha256::digest(&b)) != hash {
        return Err(err(StatusCode::CONFLICT, "原件在读取期间变化"));
    }
    Ok(b)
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
pub(super) async fn merge(
    State(app): State<App>,
    headers: HeaderMap,
    Json(mut request): Json<MergeRequest>,
) -> Result<impl IntoResponse, ErrApi> {
    check_origin(&headers)?;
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
    Ok((
        [
            ("content-type", "application/pdf"),
            (
                "content-disposition",
                "attachment; filename=1Paper_Merged.pdf",
            ),
            ("cache-control", "no-store"),
        ],
        bytes,
    ))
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
