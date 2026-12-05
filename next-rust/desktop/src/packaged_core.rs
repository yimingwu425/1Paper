//! Own the packaged sidecar and its private startup handshake.
use std::{
    fs,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

use url::Url;

fn local_origin(raw: &str) -> Result<Url, Box<dyn std::error::Error>> {
    let url = Url::parse(raw.trim())?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("127.0.0.1" | "localhost"))
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("本地核心地址无效".into());
    }
    Ok(url)
}

struct ReadyDir(PathBuf);
impl ReadyDir {
    fn new() -> std::io::Result<Self> {
        #[cfg(unix)]
        use std::os::unix::fs::DirBuilderExt;
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("1paper-ready-{}-{stamp}", std::process::id()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        builder.create(&path)?;
        Ok(Self(path))
    }
}
impl Drop for ReadyDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn core_binary_name() -> &'static str {
    if cfg!(windows) {
        "cpaper-core.exe"
    } else {
        "cpaper-core"
    }
}

fn resolve_packaged_assets(resource_dir: Option<&Path>) -> Option<(PathBuf, PathBuf)> {
    let bin_name = core_binary_name();
    let mut roots = Vec::new();
    if let Some(dir) = resource_dir {
        roots.push(dir.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            roots.push(parent.join("../Resources"));
            roots.push(parent.to_path_buf());
        }
    }
    for root in roots {
        let runtime_core = root.join("runtime/bin").join(bin_name);
        let runtime_web = root.join("runtime/web/dist");
        if runtime_core.is_file() && runtime_web.join("index.html").is_file() {
            return Some((runtime_core, runtime_web));
        }
        let legacy_core = root.join("core").join(bin_name);
        let legacy_web = root.join("web");
        if legacy_core.is_file() && legacy_web.join("index.html").is_file() {
            return Some((legacy_core, legacy_web));
        }
    }
    None
}

fn has_incomplete_bundle(resource_dir: Option<&Path>) -> bool {
    let mut roots = Vec::new();
    if let Some(dir) = resource_dir {
        roots.push(dir.to_path_buf());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            roots.push(parent.join("../Resources"));
        }
    }
    roots
        .into_iter()
        .any(|root| root.join("runtime/web/dist").exists() || root.join("web").exists())
}

fn launch_command(core: &Path, ready: &Path) -> Command {
    let mut command = Command::new(core);
    command
        .env("CPAPER_PORT", "0")
        .env("CPAPER_READY_FILE", ready);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

fn default_app_data_dir(app_data_dir: Option<PathBuf>) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if let Some(dir) = app_data_dir {
        return Ok(dir);
    }
    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME").ok_or("无法读取用户目录")?;
        return Ok(Path::new(&home).join("Library/Application Support/1Paper"));
    }
    #[cfg(target_os = "windows")]
    {
        let base = std::env::var_os("APPDATA")
            .or_else(|| std::env::var_os("LOCALAPPDATA"))
            .ok_or("无法读取应用数据目录")?;
        return Ok(Path::new(&base).join("1Paper"));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let home = std::env::var_os("HOME").ok_or("无法读取用户目录")?;
        Ok(Path::new(&home).join(".local/share/1paper"))
    }
}

pub struct PackagedCore(Mutex<Option<Child>>, pub Url);
fn resolve_default_download_dir(download_dir: Option<PathBuf>, fallback: &Path) -> PathBuf {
    if let Some(dir) = download_dir {
        return dir;
    }
    #[cfg(windows)]
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        return PathBuf::from(profile).join("Downloads").join("1Paper");
    }
    #[cfg(not(windows))]
    if let Some(home) = std::env::var_os("HOME") {
        return PathBuf::from(home).join("Downloads").join("1Paper");
    }
    fallback.to_path_buf()
}

impl PackagedCore {
    pub fn start(
        resource_dir: Option<PathBuf>,
        app_data_dir: Option<PathBuf>,
        download_dir: Option<PathBuf>,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let Some((core, web_dir)) = resolve_packaged_assets(resource_dir.as_deref()) else {
            if has_incomplete_bundle(resource_dir.as_deref()) {
                return Err("应用包缺少本地核心，请重新下载或安装完整的 1Paper 安装包。".into());
            }
            return Ok(Self(
                Mutex::new(None),
                local_origin(
                    &std::env::var("CPAPER_URL")
                        .unwrap_or_else(|_| "http://127.0.0.1:47831/".into()),
                )?,
            ));
        };
        let base = default_app_data_dir(app_data_dir)?;
        let data = std::env::var_os("CPAPER_DATA_DIR")
            .map(Into::into)
            .unwrap_or_else(|| base.join("downloads"));
        let default_downloads = resolve_default_download_dir(download_dir, &data);
        fs::create_dir_all(&data)?;
        fs::create_dir_all(&base)?;
        let _ = fs::create_dir_all(&default_downloads);
        let log_path = base.join("core.log");
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)?;
        let temp = ReadyDir::new()?;
        let ready = temp.0.join("origin");
        let child = launch_command(&core, &ready)
            .env("CPAPER_DATA_DIR", data)
            .env("CPAPER_DEFAULT_DOWNLOAD_DIR", default_downloads)
            .env("CPAPER_WEB_DIR", web_dir)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            .spawn()?;
        let mut owned = Self(Mutex::new(Some(child)), local_origin("http://127.0.0.1/")?);
        let deadline = Instant::now() + Duration::from_secs(20);
        while Instant::now() < deadline {
            if owned
                .0
                .lock()
                .unwrap()
                .as_mut()
                .unwrap()
                .try_wait()?
                .is_some()
            {
                return Err(format!("本地核心启动失败，请查看 {}", log_path.display()).into());
            }
            match fs::read_to_string(&ready) {
                Ok(raw) => {
                    owned.1 = local_origin(&raw)?;
                    return Ok(owned);
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                Err(e) => return Err(e.into()),
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        Err(format!("本地核心启动超时，请查看 {}", log_path.display()).into())
    }
    pub fn stop(&self) {
        if let Ok(mut child) = self.0.lock() {
            if let Some(mut child) = child.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}
impl Drop for PackagedCore {
    fn drop(&mut self) {
        self.stop();
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ready_origin_and_launch_environment() {
        assert_eq!(
            local_origin("http://127.0.0.1:53842\n").unwrap().port(),
            Some(53842)
        );
        for invalid in [
            "https://localhost:123",
            "http://example.org:123",
            "http://localhost:0",
            "http://localhost:42/not-root",
            "http://abc@localhost:22",
            "not-ready",
        ] {
            assert!(local_origin(invalid).is_err());
        }
        let cmd = launch_command(Path::new("cpaper-core"), Path::new("/private/ready"));
        let env: std::collections::BTreeMap<_, _> = cmd.get_envs().collect();
        use std::ffi::OsStr;
        assert_eq!(env[OsStr::new("CPAPER_PORT")], Some(OsStr::new("0")));
        assert_eq!(
            env[OsStr::new("CPAPER_READY_FILE")],
            Some(OsStr::new("/private/ready"))
        );
    }
    #[test]
    fn developer_mode_does_not_spawn_a_sidecar() {
        let core = PackagedCore::start(None, None, None).unwrap();
        assert!(core.0.lock().unwrap().is_none());
    }
    #[test]
    #[cfg(unix)]
    fn stopping_owned_child_reaps_it_and_is_idempotent() {
        let child = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let owned = PackagedCore(
            Mutex::new(Some(child)),
            local_origin("http://localhost/").unwrap(),
        );
        owned.stop();
        assert!(owned.0.lock().unwrap().is_none());
        owned.stop();
    }
}
