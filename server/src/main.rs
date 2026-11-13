mod valley;
mod world;

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::{Value, json};
use std::{
    env,
    error::Error,
    fs::{self, File, OpenOptions},
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tower_http::services::ServeDir;
use world::{Event, World};

type SharedStore = Arc<Mutex<Store>>;

struct Store {
    path: PathBuf,
    world: World,
    epoch_ms: u64,
    started: Instant,
    _lock: File,
}

impl Store {
    fn open(path: PathBuf) -> io::Result<Self> {
        fs::create_dir_all(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path.with_extension("lock"))?;
        lock.try_lock().map_err(io::Error::from)?;

        let world = match File::open(&path) {
            Ok(file) => serde_json::from_reader(file)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => World::default(),
            Err(error) => return Err(error),
        };
        let epoch_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?
            .as_millis() as u64;
        Ok(Self {
            path,
            world,
            epoch_ms,
            started: Instant::now(),
            _lock: lock,
        })
    }

    fn now(&self) -> u64 {
        self.epoch_ms + self.started.elapsed().as_millis() as u64
    }

    fn commit(&mut self, next: World) -> io::Result<()> {
        let staging = self.path.with_extension("tmp");
        let mut file = File::create(&staging)?;
        serde_json::to_writer_pretty(&mut file, &next)?;
        file.sync_all()?;
        fs::rename(staging, &self.path)?;
        self.world = next;
        if let Some(parent) = self.path.parent() {
            if let Err(error) = File::open(parent).and_then(|dir| dir.sync_all()) {
                eprintln!("无法同步存档目录：{error}");
            }
        }
        Ok(())
    }
}

enum ApiError {
    Invalid(&'static str),
    Internal,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::Invalid(message) => (StatusCode::UNPROCESSABLE_ENTITY, message),
            Self::Internal => (
                StatusCode::INTERNAL_SERVER_ERROR,
                "暂时无法读取或保存这一笔。",
            ),
        };
        (status, Json(json!({ "error": message }))).into_response()
    }
}

fn lock(store: &SharedStore) -> Result<MutexGuard<'_, Store>, ApiError> {
    store.lock().map_err(|_| ApiError::Internal)
}

async fn get_state(State(store): State<SharedStore>) -> Result<Json<Value>, ApiError> {
    let mut store = lock(&store)?;
    let now = store.now();
    let mut next = store.world.clone();
    if next.advance(now) {
        store.commit(next).map_err(|error| {
            eprintln!("存档写入失败：{error}");
            ApiError::Internal
        })?;
    }
    Ok(Json(json!(store.world.snapshot(now))))
}

async fn post_event(
    State(store): State<SharedStore>,
    Json(event): Json<Event>,
) -> Result<Json<Value>, ApiError> {
    let mut store = lock(&store)?;
    let now = store.now();
    let mut next = store.world.clone();
    let advanced = next.advance(now);
    let played = next.apply(event, now).map_err(ApiError::Invalid)?;
    if advanced || played {
        store.commit(next).map_err(|error| {
            eprintln!("存档写入失败：{error}");
            ApiError::Internal
        })?;
    }
    Ok(Json(json!(store.world.snapshot(now))))
}

fn project_root() -> io::Result<PathBuf> {
    if let Some(root) = env::var_os("WANWU_ROOT") {
        return PathBuf::from(root).canonicalize();
    }
    env::current_exe()?
        .ancestors()
        .find(|path| path.join("client/dist/index.html").is_file())
        .map(Path::to_path_buf)
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "找不到 client/dist/index.html"))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn Error>> {
    let root = project_root()?;
    let dist = root.join("client/dist");
    fs::metadata(dist.join("index.html"))?;
    let port: u16 = env::var("PORT").unwrap_or_else(|_| "4320".into()).parse()?;
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    let save = env::var_os("WANWU_SAVE")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("server/data/world.json"));
    let store = Arc::new(Mutex::new(Store::open(save)?));
    let app = Router::new()
        .route(
            "/api/health",
            get(|| async { Json(json!({ "project": "wanwuyouying", "status": "ok" })) }),
        )
        .route("/api/state", get(get_state))
        .route("/api/event", post(post_event))
        .layer(DefaultBodyLimit::max(2_048))
        .fallback_service(ServeDir::new(dist))
        .with_state(store);
    println!("万物有应：http://{}", listener.local_addr()?);
    axum::serve(listener, app).await?;
    Ok(())
}
