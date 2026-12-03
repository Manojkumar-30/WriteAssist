//! `writeassist-native-host`, started by Chrome or Edge. It expects
//! `com.writeassist.host.json` (which lists the allowed extensions) beside itself.

#[cfg(windows)]
mod windows_host {
    use async_trait::async_trait;
    use serde::Deserialize;
    use std::io;
    use std::os::windows::process::CommandExt;
    use std::path::PathBuf;
    use std::process::{Command, ExitCode, Stdio};
    use wa_bridge::host::{Desktop, origin_allowed, run};
    use wa_bridge::server::{PipeStream, connect};
    use wa_bridge::session::{Session, default_data_directory};

    const MANIFEST: &str = "com.writeassist.host.json";
    const CONFIG: &str = "host-config.json";
    const DESKTOP_EXE: &str = "writeassist-desktop.exe";
    const DETACHED_PROCESS: u32 = 0x0000_0008;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Config {
        desktop_path: PathBuf,
    }

    struct Installed {
        directory: PathBuf,
    }

    #[async_trait]
    impl Desktop for Installed {
        type Stream = PipeStream;

        async fn connect(&self) -> io::Result<Self::Stream> {
            let data = default_data_directory().ok_or(io::ErrorKind::NotFound)?;
            connect(&Session::read(&data)?).await
        }

        /// Starts only the desktop executable recorded at registration, with a
        /// fixed argument. Nothing from the browser reaches this command line.
        fn launch(&self) -> io::Result<()> {
            let config: Config =
                serde_json::from_slice(&std::fs::read(self.directory.join(CONFIG))?)?;
            let path = config.desktop_path;
            if !path.is_absolute() || path.file_name().is_none_or(|n| n != DESKTOP_EXE) {
                return Err(io::ErrorKind::InvalidData.into());
            }
            let spawn = |flags| {
                Command::new(&path)
                    .arg("--background")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .creation_flags(flags)
                    .spawn()
            };
            // Browsers run hosts inside a job; leave it so the app outlives us.
            spawn(DETACHED_PROCESS | CREATE_BREAKAWAY_FROM_JOB)
                .or_else(|_| spawn(DETACHED_PROCESS))
                .map(drop)
        }
    }

    pub async fn main() -> ExitCode {
        let Some(directory) = std::env::current_exe()
            .ok()
            .and_then(|p| p.parent().map(PathBuf::from))
        else {
            return ExitCode::FAILURE;
        };
        let manifest = std::fs::read_to_string(directory.join(MANIFEST)).unwrap_or_default();
        let origin = std::env::args().nth(1).unwrap_or_default();
        if !origin_allowed(&manifest, &origin) {
            eprintln!("writeassist-native-host: this caller is not an allowed extension");
            return ExitCode::FAILURE;
        }
        let desktop = Installed { directory };
        match run(tokio::io::stdin(), tokio::io::stdout(), desktop).await {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                eprintln!("writeassist-native-host: {}", e.kind());
                ExitCode::FAILURE
            }
        }
    }
}

#[cfg(windows)]
#[tokio::main]
async fn main() -> std::process::ExitCode {
    let code = windows_host::main().await;
    // A pending stdin read would otherwise keep the runtime alive.
    std::process::exit(if code == std::process::ExitCode::SUCCESS {
        0
    } else {
        1
    });
}

#[cfg(not(windows))]
fn main() {
    eprintln!("the native host currently supports Windows only");
    std::process::exit(1);
}
