use super::*;
use serde_json::json;

pub(super) fn setup(ui: &Rc<Ui>) {
    let u = ui.clone();
    ui.w.on_preview_photo(move |path| {
        let mut limits = image::Limits::default();
        limits.max_alloc = Some(96 * 1024 * 1024);
        limits.max_image_height = Some(9000);
        limits.max_image_width = Some(9000);
        let decoded = image::ImageReader::open(path.as_str())
            .ok()
            .and_then(|mut reader| {
                reader.limits(limits);
                reader.decode().ok()
            });
        u.w.set_showing(false);
        if let Some(img) = decoded {
            let img = img.thumbnail(520, 368).to_rgba8();
            let buffer = slint::SharedPixelBuffer::<slint::Rgba8Pixel>::clone_from_slice(
                img.as_raw(),
                img.width(),
                img.height(),
            );
            u.w.set_preview(slint::Image::from_rgba8(buffer));
            u.w.set_showing(true);
        } else {
            u.toast("Não foi possível exibir a foto neste tamanho ou formato");
        }
    });
    let prefs = data_dir().join("visual.json");
    if let Some(v) = kukylink::config::read_json(&prefs) {
        ui.w.set_dark(v["dark"].as_bool().unwrap_or(false));
        ui.w.set_scope(v["scope"].as_str().unwrap_or("todos").into());
    }
    let u = ui.clone();
    ui.w.on_save_prefs(move || {
        let value = json!({"dark":u.w.get_dark(),"scope":u.w.get_scope().as_str()});
        if std::fs::write(&prefs, value.to_string()).is_err() {
            u.toast("Não foi possível salvar as preferências")
        }
    });
    let u = ui.clone();
    ui.w.on_clean(move |action, index| u.clean(action.as_str(), index));
}
impl Ui {
    pub(super) fn clean(&self, action: &str, index: i32) {
        let w = &self.w;
        let a = json!({"action":action,"index":index,"scope":w.get_scope().as_str(),"question":w.get_question().as_str(),"rev":w.get_revision()});
        let v = self.st.borrow().app.call("clean", &a);
        if let Some(error) = v["error"].as_str() {
            self.toast(error);
            return;
        }
        if v["same"] == true {
            return;
        }
        w.set_revision(v["rev"].as_i64().unwrap_or_default() as i32);
        w.set_scanning(v["scanning"] == true);
        w.set_busy(v["busy"] == true);
        w.set_review(v["review"] == true);
        w.set_summary(v["status"].as_str().unwrap_or_default().into());
        w.set_reply(v["reply"].as_str().unwrap_or_default().into());
        w.set_picked(v["count"].as_i64().unwrap_or_default() as i32);
        w.set_amount(v["size"].as_str().unwrap_or_default().into());
        let rows = v["rows"]
            .as_array()
            .map(|a| a.as_slice())
            .unwrap_or_default()
            .iter()
            .map(|r| {
                let file = r["file"].as_str().unwrap_or_default();
                CopyRow {
                    idx: r["index"].as_i64().unwrap_or_default() as i32,
                    file: file.into(),
                    keep: r["keep"].as_str().unwrap_or_default().into(),
                    size: r["size"].as_str().unwrap_or_default().into(),
                    photo: matches!(
                        Path::new(file).extension().unwrap_or_default().to_string_lossy().to_lowercase().as_str(),
                        "jpg" | "jpeg" | "webp" | "png"
                    ),
                    chosen: r["checked"] == true,
                }
            })
            .collect::<Vec<_>>();
        w.set_copies(ModelRc::new(VecModel::from(rows)));
    }
}
