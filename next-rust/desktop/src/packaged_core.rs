//! Lifecycle wrapper only; the existing Rust core remains an unchanged sidecar.
use std::{
    fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::Path,
    process::{Child, Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

pub struct PackagedCore(Mutex<Option<Child>>);
impl PackagedCore {
    pub fn start() -> Result<Self, Box<dyn std::error::Error>> {
        let executable = std::env::current_exe()?;
        let resources = executable.parent().unwrap().join("../Resources");
        let core = resources.join("core/cpaper-core");
        // Developer mode retains the existing externally started service.
        if !core.is_file() {
            if resources.join("web").exists() {
                return Err("应用包缺少本地核心，请重新解压完整的 1Paper Preview 包。".into());
            }
            return Ok(Self(Mutex::new(None)));
        }
        let probe = TcpListener::bind("127.0.0.1:47831")
            .map_err(|_| "端口 47831 已被占用。请先退出正在运行的找卷服务，再打开 1Paper Preview。未停止其他进程。")?;
        let home = std::env::var_os("HOME").ok_or("无法读取用户目录")?;
        let base = Path::new(&home).join("Library/Application Support/1Paper Preview");
        let data = std::env::var_os("CPAPER_DATA_DIR")
            .map(Into::into)
            .unwrap_or_else(|| base.join("downloads"));
        fs::create_dir_all(&data)?;
        fs::create_dir_all(&base)?;
        let log = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(base.join("core.log"))?;
        drop(probe);
        let child = Command::new(core)
            .env("CPAPER_DATA_DIR", data)
            .env("CPAPER_WEB_DIR", resources.join("web"))
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log)
            .spawn()?;
        let owned = Self(Mutex::new(Some(child)));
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
                return Err("本地核心启动失败，请查看 ~/Library/Application Support/1Paper Preview/core.log".into());
            }
            if healthy()
                && owned
                    .0
                    .lock()
                    .unwrap()
                    .as_mut()
                    .unwrap()
                    .try_wait()?
                    .is_none()
            {
                return Ok(owned);
            }
            std::thread::sleep(Duration::from_millis(150));
        }
        Err("本地核心启动超时，请查看 ~/Library/Application Support/1Paper Preview/core.log".into())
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
fn healthy() -> bool {
    let Ok(mut stream) = TcpStream::connect_timeout(
        &"127.0.0.1:47831".parse().unwrap(),
        Duration::from_millis(300),
    ) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    if stream
        .write_all(
            b"GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:47831\r\nConnection: close\r\n\r\n",
        )
        .is_err()
    {
        return false;
    }
    let mut response = String::new();
    stream.take(16384).read_to_string(&mut response).is_ok()
        && response.starts_with("HTTP/1.1 200")
        && response.contains("\"status\":\"ok\"")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn developer_mode_does_not_spawn_a_sidecar() {
        let core = PackagedCore::start().unwrap();
        assert!(core.0.lock().unwrap().is_none());
    }
    #[test]
    fn stopping_owned_child_reaps_it_and_is_idempotent() {
        let child = Command::new("/bin/sleep").arg("60").spawn().unwrap();
        let owned = PackagedCore(Mutex::new(Some(child)));
        owned.stop();
        assert!(owned.0.lock().unwrap().is_none());
        owned.stop();
    }
}
