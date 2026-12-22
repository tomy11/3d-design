use rmcp::{
    handler::server::wrapper::Parameters, model::CallToolResult, schemars, tool, tool_handler,
    tool_router, transport::stdio, ServerHandler, ServiceExt,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, DirBuilder, OpenOptions},
    io,
    os::unix::fs::{DirBuilderExt, FileTypeExt, PermissionsExt},
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{ipc::Channel, Manager, State, WebviewWindow};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    sync::{oneshot, Semaphore},
    time::timeout,
};

mod http;
pub use self::http::serve_http;

const MESSAGE_LIMIT: u64 = 16 * 1024;
const REPLY_LIMIT: u64 = 64 * 1024;
const BRIDGE_TIMEOUT: Duration = Duration::from_secs(45);
const SOCKET_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Serialize, Deserialize)]
pub struct Failure {
    code: String,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    revision: Option<u64>,
}

impl Failure {
    fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            revision: None,
        }
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct BridgeCall {
    name: String,
    arguments: Value,
}

#[derive(Clone, Serialize)]
pub struct BridgeRequest {
    id: String,
    call: BridgeCall,
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "status", content = "data", rename_all = "snake_case")]
pub enum BridgeReply {
    Ok(Value),
    Error(Failure),
}

#[derive(Default)]
pub struct Bridge {
    next_id: AtomicU64,
    frontend: Mutex<Option<Channel<BridgeRequest>>>,
    pending: Mutex<HashMap<String, oneshot::Sender<BridgeReply>>>,
}

#[tauri::command]
pub fn mcp_connect(
    window: WebviewWindow,
    state: State<'_, Bridge>,
    channel: Channel<BridgeRequest>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("The MCP bridge belongs to the main workbench window.".into());
    }
    *state.frontend.lock().unwrap() = Some(channel);
    Ok(())
}

#[tauri::command]
pub fn mcp_reply(window: WebviewWindow, state: State<'_, Bridge>, id: String, reply: BridgeReply) {
    if window.label() == "main" {
        if let Some(send) = state.pending.lock().unwrap().remove(&id) {
            let _ = send.send(reply);
        }
    }
}

impl Bridge {
    async fn dispatch(&self, call: BridgeCall) -> BridgeReply {
        let Some(channel) = self.frontend.lock().unwrap().clone() else {
            return BridgeReply::Error(Failure::new(
                "APP_STARTING",
                "Wait for the Assembly Lab workbench to finish loading.",
            ));
        };
        let id = self.next_id.fetch_add(1, Ordering::Relaxed).to_string();
        let (send, receive) = oneshot::channel();
        self.pending.lock().unwrap().insert(id.clone(), send);
        let result = match channel.send(BridgeRequest { id: id.clone(), call }) {
            Ok(()) => match timeout(BRIDGE_TIMEOUT, receive).await {
                Ok(Ok(reply)) => reply,
                _ => BridgeReply::Error(Failure::new(
                    "BRIDGE_TIMEOUT",
                    "The workbench did not reply in time. Read the current body before retrying an edit.",
                )),
            },
            Err(_) => BridgeReply::Error(Failure::new("APP_UNAVAILABLE", "Open the Assembly Lab workbench.")),
        };
        self.pending.lock().unwrap().remove(&id);
        result
    }
}

fn bridge_dir() -> io::Result<PathBuf> {
    let home =
        std::env::home_dir().ok_or_else(|| io::Error::other("Home directory unavailable"))?;
    let dir = home.join(".assembly-lab");
    match DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    let metadata = fs::symlink_metadata(&dir)?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "MCP requires a private ~/.assembly-lab directory",
        ));
    }
    Ok(dir)
}

pub fn start_bridge(app: &tauri::App) {
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = run_bridge(handle).await {
            eprintln!("Assembly Lab MCP bridge: {error}");
        }
    });
}

async fn run_bridge(app: tauri::AppHandle) -> io::Result<()> {
    let dir = bridge_dir()?;
    let guard = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("mcp.lock"))?;
    guard.try_lock().map_err(|error| {
        io::Error::other(format!(
            "Another Assembly Lab window owns the bridge, or the lock failed: {error}"
        ))
    })?;
    let path = dir.join("mcp.sock");
    match fs::symlink_metadata(&path) {
        Ok(metadata) if metadata.file_type().is_socket() => fs::remove_file(&path)?,
        Ok(_) => return Err(io::Error::other("Unexpected file at the MCP socket path")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
    }
    let listener = UnixListener::bind(path)?;
    let slots = std::sync::Arc::new(Semaphore::new(8));
    loop {
        let slot = slots
            .clone()
            .acquire_owned()
            .await
            .expect("bridge semaphore stays open");
        let (mut connection, _) = listener.accept().await?;
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _slot = slot;
            let _ = serve_connection(&mut connection, app.state::<Bridge>().inner()).await;
        });
    }
}

async fn read_message<T: serde::de::DeserializeOwned>(
    connection: &mut UnixStream,
    limit: u64,
) -> io::Result<T> {
    let mut bytes = Vec::new();
    connection.take(limit + 1).read_to_end(&mut bytes).await?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "MCP bridge message too large",
        ));
    }
    serde_json::from_slice(&bytes).map_err(io::Error::other)
}

async fn write_message(connection: &mut UnixStream, message: &impl Serialize) -> io::Result<()> {
    let bytes = serde_json::to_vec(message)?;
    connection.write_all(&bytes).await?;
    connection.shutdown().await
}

async fn serve_connection(connection: &mut UnixStream, bridge: &Bridge) -> io::Result<()> {
    let call = timeout(
        SOCKET_TIMEOUT,
        read_message::<BridgeCall>(connection, MESSAGE_LIMIT),
    )
    .await??;
    let reply = bridge.dispatch(call).await;
    timeout(SOCKET_TIMEOUT, write_message(connection, &reply)).await?
}

async fn call_bridge(call: BridgeCall) -> BridgeReply {
    let transport = async {
        let mut connection = UnixStream::connect(bridge_dir()?.join("mcp.sock")).await?;
        write_message(&mut connection, &call).await?;
        read_message(&mut connection, REPLY_LIMIT).await
    };
    match timeout(BRIDGE_TIMEOUT + SOCKET_TIMEOUT, transport).await {
        Ok(Ok(reply)) => reply,
        Ok(Err(_)) => BridgeReply::Error(Failure::new(
            "APP_UNAVAILABLE",
            "Open the Assembly Lab desktop app and wait for the workbench.",
        )),
        Err(_) => BridgeReply::Error(Failure::new(
            "BRIDGE_TIMEOUT",
            "Read the current body before retrying an edit.",
        )),
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct BodyArgs {
    #[schemars(description = "Part ID from list_parts. Defaults to flange-adapter. The ids flange-adapter, feature-part, traced-part and step-part also find the open part of their kind.")]
    id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct EditArgs {
    #[schemars(description = "Adapter part ID returned by get_body. The part must be open (see open_part).")]
    id: String,
    #[schemars(description = "Project session ID returned by get_body.")]
    project_id: String,
    #[schemars(description = "Current adapter revision returned by get_body.")]
    expected_revision: u64,
    #[schemars(schema_with = "dimension_patch_schema")]
    dimensions: Value,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

const REQUEST_ID: &str = "Optional client-chosen ID, unique per edit. Resending the same ID with the same arguments returns the first result instead of editing twice.";

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct JointArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose.")]
    expected_revision: u64,
    #[schemars(schema_with = "joint_patch_schema")]
    angles: Value,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

fn joint_patch_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "type": "object",
        "description": "Send only the joints to change, in degrees within the limits that get_robot_pose reports.",
        "additionalProperties": false,
        "minProperties": 1,
        "properties": {
            "J1": { "type": "number", "description": "Shoulder pan" },
            "J2": { "type": "number", "description": "Shoulder lift" },
            "J3": { "type": "number", "description": "Elbow" },
            "J4": { "type": "number", "description": "Wrist 1" },
            "J5": { "type": "number", "description": "Wrist 2" },
            "J6": { "type": "number", "description": "Wrist 3" }
        }
    })
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct SavePoseArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose.")]
    expected_revision: u64,
    #[schemars(description = "Timeline frame at 30 FPS, from 0 to the program length that get_robot_pose reports. Defaults to the playhead.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    frame: Option<u32>,
    #[schemars(schema_with = "motion_schema")]
    #[serde(skip_serializing_if = "Option::is_none")]
    motion: Option<String>,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

fn motion_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "enum": ["joint", "linear"],
        "description": "How the arm reaches this pose from the one before: joint turns every joint evenly; linear moves the TCP in a straight line. Omit to keep a resaved pose's motion (joint for a new pose)."
    })
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct MotionTypeArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose.")]
    expected_revision: u64,
    #[schemars(description = "Frame of an existing taught pose, not the first.")]
    frame: u32,
    #[schemars(schema_with = "motion_required_schema")]
    #[serde(skip_serializing_if = "Option::is_none")]
    motion: Option<String>,
    #[schemars(description = "Average speed of the move into this pose: mm/s of the TCP for a linear move (1 to 5000), degrees per second of the joint that turns furthest for a joint move (1 to 720). The move then takes the time it needs and later poses move with it.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    speed: Option<f64>,
    #[schemars(description = "true clears the speed, so the move keeps its current time.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    clear_speed: Option<bool>,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

fn motion_required_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "enum": ["joint", "linear"],
        "description": "joint turns every joint evenly; linear moves the TCP in a straight line from the pose before. Omit to keep the motion and only set the speed."
    })
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct ProgramLengthArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose.")]
    expected_revision: u64,
    #[schemars(description = "Program length in seconds, 1 to 60. It cannot be shorter than the time of the last taught pose.")]
    seconds: f64,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct PartIdArgs {
    #[schemars(description = "Project session ID returned by list_parts.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by list_parts.")]
    expected_revision: u64,
    #[schemars(description = "Part ID from list_parts.")]
    id: String,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct CreatePartArgs {
    #[schemars(description = "Project session ID returned by list_parts.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by list_parts.")]
    expected_revision: u64,
    #[schemars(description = "adapter (a parametric flange adapter), feature (a part built from steps, starting as one box) or trace (a part traced from images, starting empty). STEP files are imported in the workbench, not here. Leave out when copying.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[schemars(description = "Name, 1 to 60 characters. Defaults to a free name such as \"Feature part 2\".")]
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[schemars(description = "Part ID to copy: the new part starts as that part is now, with its kind.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    copy_of: Option<String>,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct RenamePartArgs {
    #[schemars(description = "Project session ID returned by list_parts.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by list_parts.")]
    expected_revision: u64,
    #[schemars(description = "Part ID from list_parts.")]
    id: String,
    #[schemars(description = "New name, 1 to 60 characters.")]
    name: String,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct HistoryArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose or get_scene.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose or get_scene.")]
    expected_revision: u64,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct StepArgs {
    #[schemars(description = "Project session ID returned by get_body or get_robot_pose.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose or get_body with id traced-part.")]
    expected_revision: u64,
    #[schemars(description = "Part ID from list_parts. Defaults to the part shown in CAD mode.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<String>,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct PreviewArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose, get_scene or get_body.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_robot_pose or get_scene.")]
    expected_revision: u64,
    #[schemars(schema_with = "change_list_schema")]
    changes: Value,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

fn change_list_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "type": "array",
        "description": "Changes applied in order, each building on the one before. part_steps replaces the feature part's whole step list (as for set_part_steps); joint_angles moves the arm in Teach mode; save_pose saves the pose at that point as a keyframe.",
        "minItems": 1,
        "maxItems": 50,
        "items": {
            "type": "object",
            "required": ["type"],
            "properties": {
                "type": { "enum": ["adapter_dimensions", "part_steps", "joint_angles", "save_pose"] },
                "steps": { "type": "array", "items": { "type": "object" }, "description": "For part_steps: the whole ordered step list, as get_body with id feature-part returns it." },
                "dimensions": { "type": "object", "description": "For adapter_dimensions: only the dimensions to change, in mm (diameter, thickness, bore, pitch, hole, count)." },
                "angles": { "type": "object", "description": "For joint_angles: only the joints to change, such as {\"J2\": -80}, in degrees." },
                "frame": { "type": "integer", "minimum": 0, "description": "For save_pose: the timeline frame, up to the program length. Defaults to the playhead." },
                "motion": { "enum": ["joint", "linear"], "description": "For save_pose: how the arm reaches this pose, a joint move or a straight TCP line." }
            }
        }
    })
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct ApplyArgs {
    #[schemars(description = "Project session ID returned by get_robot_pose, get_scene or get_body.")]
    project_id: String,
    #[schemars(description = "Current project revision, which must still be the preview's base_revision.")]
    expected_revision: u64,
    #[schemars(description = "preview_id returned by preview_changes or get_job.")]
    preview_id: String,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct JobArgs {
    #[schemars(description = "job_id returned by preview_changes.")]
    job_id: String,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct MotionArgs {
    #[schemars(description = "Play this preview's taught motion. Omit to play the project's taught motion, which takes any preview off screen.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    preview_id: Option<String>,
}

#[derive(Deserialize, Serialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
struct PartStepsArgs {
    #[schemars(description = "Project session ID returned by get_body with id feature-part.")]
    project_id: String,
    #[schemars(description = "Current project revision returned by get_body with id feature-part.")]
    expected_revision: u64,
    #[schemars(schema_with = "part_steps_schema")]
    steps: Value,
    #[schemars(description = "Optional material for the part's mass: aluminium, steel, stainless, abs, pla or nylon. Keeps the current material when omitted.")]
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<String>,
    #[schemars(description = REQUEST_ID)]
    #[serde(skip_serializing_if = "Option::is_none")]
    request_id: Option<String>,
}

fn part_steps_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "type": "array",
        "description": "The whole ordered step list, in mm with Z up. Steps run from the first; the first must be a body with op new. Keep each step's id when editing it.",
        "minItems": 1,
        "maxItems": 40,
        "items": {
            "type": "object",
            "required": ["id", "type"],
            "properties": {
                "id": { "type": "string", "description": "Stable step ID such as s1." },
                "type": { "enum": ["box", "cylinder", "extrude", "hole", "edge", "pattern", "mirror"] },
                "op": { "enum": ["new", "fuse", "cut", "intersect"], "description": "Body steps: how the body combines with the part so far." },
                "at": { "type": "array", "items": { "type": "number" }, "description": "Body steps: [x, y, z]; a box is centred on x, y with its bottom at z, a cylinder's base is at at, an extrude sketch is centred on at. Hole steps: [u, v] on the hole's face." },
                "size": { "type": "array", "items": { "type": "number" }, "description": "box: [x, y, z]." },
                "diameter": { "type": "number", "description": "cylinder and hole diameter." },
                "height": { "type": "number", "description": "cylinder height." },
                "axis": { "enum": ["x", "y", "z"], "description": "cylinder axis, or circular pattern axis." },
                "profile": { "type": "object", "description": "extrude: {shape: rect, width, height}, {shape: circle, diameter} or {shape: polygon, points: [[x, y], ...]}, centred on at." },
                "plane": { "enum": ["XY", "XZ", "YZ"], "description": "mirror: the plane to mirror across (YZ flips X, XZ flips Y, XY flips Z). extrude: the sketch plane through at. XY (default) pushes along Z; XZ pushes along Y with width along X and height along Z; YZ pushes along X with width along Y and height along Z." },
                "distance": { "type": "number", "description": "extrude: distance along the plane normal (Z, Y or X), negative goes the other way. edge: fillet radius or chamfer size in mm." },
                "kind": { "enum": ["fillet", "chamfer", "linear", "circular"], "description": "edge: fillet or chamfer. pattern: linear or circular." },
                "source": { "type": "string", "description": "pattern and mirror: the id of an earlier box, cylinder or extrude step (fuse or cut) to repeat; mirror also takes part for the whole part so far." },
                "count": { "type": "integer", "description": "pattern: number of bodies including the original, 2 to 50." },
                "spacing": { "type": "array", "items": { "type": "number" }, "description": "linear pattern: [dx, dy, dz] between neighbours in mm." },
                "centre": { "type": "array", "items": { "type": "number" }, "description": "circular pattern: [x, y, z] the axis passes through." },
                "angle": { "type": "number", "description": "circular pattern: total angle in degrees; 360 spaces copies evenly." },
                "offset": { "type": "number", "description": "mirror: position of the mirror plane along its normal in mm." },
                "edges": { "enum": ["all", "top", "bottom", "vertical"], "description": "edge: which edges of the part so far; top and bottom are in its highest and lowest XY plane, vertical are parallel to Z." },
                "depth": { "type": ["number", "null"], "description": "hole depth from its face of the part so far; null cuts through." },
                "face": { "enum": ["top", "bottom", "front", "back", "left", "right"], "description": "hole: the face it starts from. top (default) cuts along -Z, bottom +Z, front (the -Y side) +Y, back -Y, left (the -X side) +X, right -X. at is [x, y] on top and bottom, [x, z] on front and back, [y, z] on left and right." },
                "pattern": { "type": "object", "description": "hole: {kind: single}, {kind: circle, count, diameter} or {kind: grid, count: [nx, ny], spacing: [dx, dy]}." },
                "head": { "type": "object", "description": "hole, optional: a wider opening for the bolt head, {type: counterbore, diameter, depth} or {type: countersink, diameter, angle}. diameter is across the opening and larger than the hole, depth is in mm and angle is the full cone angle in degrees, 30 to 150. It starts where the hole enters the part, not at the bounding box face. Leave out for a plain hole." }
            }
        }
    })
}

fn dimension_patch_schema(_: &mut schemars::SchemaGenerator) -> schemars::Schema {
    schemars::json_schema!({
        "type": "object",
        "description": "Send only the dimensions to change. Lengths are in millimetres.",
        "additionalProperties": false,
        "properties": {
            "diameter": { "type": "number", "description": "Outside diameter" },
            "thickness": { "type": "number", "description": "Plate thickness" },
            "bore": { "type": "number", "description": "Center bore diameter" },
            "pitch": { "type": "number", "description": "Bolt circle diameter" },
            "hole": { "type": "number", "description": "Bolt hole diameter" },
            "count": { "type": "integer", "description": "Number of bolt holes" }
        }
    })
}

struct AssemblyLab;

#[tool_router]
impl AssemblyLab {
    #[tool(
        description = "List Assembly Lab scene objects with stable IDs, logical parents, visibility and the active workspace. Service mode parts are illustrative concept components.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn get_scene(&self) -> CallToolResult {
        call_tool("get_scene", json!({})).await
    }

    #[tool(
        description = "Read the current simulated UR10e pose, including J1–J6 in degrees and the tool center point in the controller base frame (as PolyScope shows it: mm and ZYX Euler degrees), the taught program open in Teach mode: its id, name, length, cycle time and poses with their motion and speed, and the list of the project's programs. Every program tool acts on the open program; the user opens another one in the workbench. Pick & Place reports the gripper TCP.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn get_robot_pose(&self) -> CallToolResult {
        call_tool("get_robot_pose", json!({})).await
    }

    #[tool(
        description = "Read a part in the open Assembly Lab workbench by its id from list_parts. Every body has its id, name, kind and open. A part that is not open returns its stored dimensions, steps or trace sizes; call open_part to edit it. An imported STEP file cannot be edited; open or not, it returns its file name, the length unit the file was written in (null when not stated) and its size, volume and surface area in mm, and flange: the mounting frame picked in the workbench, the part fitted to it and hole_check, how the picked flange holes line up with that part's holes, or null. For open parts: an adapter returns its committed dimensions and adapter revision; a traced part returns the traced view sizes, solid type, any problem, whether its solid is built, and the project revision; a step-built part returns its ordered steps, its size, volume, area and mass (building it first if needed, or a problem if it fails), and the project revision.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn get_body(&self, Parameters(args): Parameters<BodyArgs>) -> CallToolResult {
        let arguments = args.id.map_or_else(|| json!({}), |id| json!({"id": id}));
        call_tool("get_body", arguments).await
    }

    #[tool(
        description = "Update the flange adapter in the open Assembly Lab project. Read get_body first, then pass its project_id and revision with only the dimensions to change. A successful edit is one Undo step.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn set_adapter_dimensions(
        &self,
        Parameters(args): Parameters<EditArgs>,
    ) -> CallToolResult {
        call_tool("set_adapter_dimensions", json!(args)).await
    }

    #[tool(
        description = "Move the simulated UR10e to joint angles in Teach mode, opening Teach mode if needed. Read get_robot_pose first, then pass its project_id and revision with only the joints to change. Returns the angles applied and the resulting tool0 pose. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn set_joint_angles(&self, Parameters(args): Parameters<JointArgs>) -> CallToolResult {
        call_tool("set_joint_angles", json!(args)).await
    }

    #[tool(
        description = "Save the pose shown in Teach mode as the taught keyframe at a timeline frame, replacing any keyframe already there, and move the playhead to it. Taught motion plays between keyframes, as a joint move or, with motion linear, a straight TCP line. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn save_pose(&self, Parameters(args): Parameters<SavePoseArgs>) -> CallToolResult {
        call_tool("save_pose", json!(args)).await
    }

    #[tool(
        description = "Set how the arm reaches an existing taught pose: a joint move, or a linear move that keeps the TCP on a straight line from the pose before, and optionally its average speed. A linear move is solved at once; if the line is out of reach or would flip the arm, the reply's line says where and the motion plays as a joint move. A speed retimes the move and moves the later poses; the reply gives the move's time and speed and the pose's new frame. The program lengthens to fit, up to 60 s. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn set_keyframe_motion(&self, Parameters(args): Parameters<MotionTypeArgs>) -> CallToolResult {
        call_tool("set_keyframe_motion", json!(args)).await
    }

    #[tool(
        description = "Set how long the taught program runs in Teach mode, in seconds (1 to 60). Poses keep their frames; it cannot cut off the last pose. get_robot_pose reports the length, cycle time and poses. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn set_program_length(&self, Parameters(args): Parameters<ProgramLengthArgs>) -> CallToolResult {
        call_tool("set_program_length", json!(args)).await
    }

    #[tool(
        description = "Export the taught program in Teach mode as a URScript program for the UR10e into ~/Documents/Assembly Lab Exports. Each pose is sent as joint positions: movej for joint moves and movel for linear moves, each taking the time it takes in the workbench (t=) and stopping at its pose, after set_tcp to the tool flange and a slow movej to the first pose. A linear move whose line failed is written as the joint move it plays as, with a warning. Moves that turn a joint faster than the UR10e can, and collisions of the arm with itself or the floor, are also exported with a warning: read the warnings before using the file. Returns the file path, its size, the number of moves, the cycle time, collision_check (status clear, collisions or unavailable, with the colliding pairs and times), any warnings and the script text. Needs at least two poses. Check it in URSim before running it on a robot.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false)
    )]
    async fn export_urscript(&self, Parameters(args): Parameters<HistoryArgs>) -> CallToolResult {
        call_tool("export_urscript", json!(args)).await
    }

    #[tool(
        description = "Undo the latest edit in the open project, whether it was made in the workbench or through MCP. Returns what was undone and the new revision.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn undo(&self, Parameters(args): Parameters<HistoryArgs>) -> CallToolResult {
        call_tool("undo", json!(args)).await
    }

    #[tool(
        description = "Redo the latest undone edit in the open project. Returns what was redone and the new revision.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn redo(&self, Parameters(args): Parameters<HistoryArgs>) -> CallToolResult {
        call_tool("redo", json!(args)).await
    }
    #[tool(
        description = "Build the open traced part's solid from its outline, and show it in CAD mode. Read get_body with id traced-part first to see its sizes and any problem. Returns the built size in millimetres.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn build_trace_solid(&self, Parameters(args): Parameters<HistoryArgs>) -> CallToolResult {
        call_tool("build_trace_solid", json!(args)).await
    }

    #[tool(
        description = "Replace the open step-built part's ordered steps (box, cylinder, extrude, hole, edge finish, pattern and mirror, each body with a Boolean op) and show it in CAD mode. Read get_body for it first and send the whole list back with your edits; the part rebuilds from the first step. The steps are checked and built before anything changes. Returns the steps, the built size in mm and the part's volume, surface area and mass. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn set_part_steps(&self, Parameters(args): Parameters<PartStepsArgs>) -> CallToolResult {
        call_tool("set_part_steps", json!(args)).await
    }

    #[tool(
        description = "List the parts in the open project: each part's id, name and kind (adapter, feature, trace or step, an imported STEP file), and whether it is open (in its editor, so get_body reports it in full and the edits for its kind change it), active (shown in CAD mode) or mounted on the tool flange in Pick & Place. Returns the project revision for the part edits.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_parts(&self) -> CallToolResult {
        call_tool("list_parts", json!({})).await
    }

    #[tool(
        description = "Open a part in CAD mode. set_adapter_dimensions, set_part_steps and build_trace_solid change the open part of their kind, so open a part before editing it. Opening a part that was not open is one Undo step. Returns the part and the part list.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn open_part(&self, Parameters(args): Parameters<PartIdArgs>) -> CallToolResult {
        call_tool("open_part", json!(args)).await
    }

    #[tool(
        description = "Add a part to the project and open it in CAD mode: a new part of a kind, or a copy of an existing part. A project holds at most 200 parts. One Undo step. Returns the new part and the part list.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false)
    )]
    async fn create_part(&self, Parameters(args): Parameters<CreatePartArgs>) -> CallToolResult {
        call_tool("create_part", json!(args)).await
    }

    #[tool(
        description = "Rename a part. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn rename_part(&self, Parameters(args): Parameters<RenamePartArgs>) -> CallToolResult {
        call_tool("rename_part", json!(args)).await
    }

    #[tool(
        description = "Delete a part from the project. The last part cannot be deleted. If it was open, active or mounted, a neighbouring part takes over. One Undo step, so undo brings it back.",
        annotations(read_only_hint = false, destructive_hint = true, open_world_hint = false)
    )]
    async fn delete_part(&self, Parameters(args): Parameters<PartIdArgs>) -> CallToolResult {
        call_tool("delete_part", json!(args)).await
    }

    #[tool(
        description = "Choose the part mounted on the tool flange between flange and gripper in Pick & Place. Its clearance is checked when mounting is switched on there. One Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn mount_part(&self, Parameters(args): Parameters<PartIdArgs>) -> CallToolResult {
        call_tool("mount_part", json!(args)).await
    }

    #[tool(
        description = "Export a part as a STEP solid into ~/Documents/Assembly Lab Exports, named with the time and revision. Returns the file path, its size and the number of solids. Any part can be exported, open or not; an open traced part must be built and up to date first.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false)
    )]
    async fn export_step(&self, Parameters(args): Parameters<StepArgs>) -> CallToolResult {
        call_tool("export_step", json!(args)).await
    }

    #[tool(
        description = "Export the open workspace's scene and its motion as a GLB into ~/Documents/Assembly Lab Exports, named with the time and revision. Works in Inspect, Teach, Pick & Place and Service modes. Returns the file path and size.",
        annotations(read_only_hint = false, destructive_hint = false, idempotent_hint = false, open_world_hint = false)
    )]
    async fn export_glb(&self, Parameters(args): Parameters<HistoryArgs>) -> CallToolResult {
        call_tool("export_glb", json!(args)).await
    }
    #[tool(
        description = "Preview a batch of edits without changing the project: adapter dimensions, feature part steps, joint angles and saved poses, in order. Every change is checked first. The result is shown in the workbench with Apply and Discard, and returned with the built adapter and part sizes, final pose, TCP and taught frames. Returns status ready, or running with a job_id for get_job if the build takes longer. Any project edit makes the preview stale.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn preview_changes(&self, Parameters(args): Parameters<PreviewArgs>) -> CallToolResult {
        call_tool("preview_changes", json!(args)).await
    }

    #[tool(
        description = "Read a preview job: running, ready, failed, stale, replaced, discarded or applied, with the preview's results once ready. Waits briefly while it is still running.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn get_job(&self, Parameters(args): Parameters<JobArgs>) -> CallToolResult {
        call_tool("get_job", json!(args)).await
    }

    #[tool(
        description = "Apply the preview on screen exactly as shown. The project must still be at the preview's base revision. The whole batch is one Undo step.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn apply_changes(&self, Parameters(args): Parameters<ApplyArgs>) -> CallToolResult {
        call_tool("apply_changes", json!(args)).await
    }

    #[tool(
        description = "Play taught motion in Teach mode's timeline so the user can watch it: a preview's motion with preview_id, otherwise the project's. Changes nothing in the project. Returns the program length, the cycle time, each keyframe's time, motion, move time and average speed, joints and TCP position, whether each linear move could be followed, and collisions: where the arm runs into its own base, shoulder or upper arm or the floor, by frame and seconds. Needs at least two poses.",
        annotations(read_only_hint = false, destructive_hint = false, open_world_hint = false)
    )]
    async fn preview_motion(&self, Parameters(args): Parameters<MotionArgs>) -> CallToolResult {
        call_tool("preview_motion", json!(args)).await
    }
}

async fn call_tool(name: &str, arguments: Value) -> CallToolResult {
    match call_bridge(BridgeCall {
        name: name.into(),
        arguments,
    })
    .await
    {
        BridgeReply::Ok(body) => CallToolResult::structured(body),
        BridgeReply::Error(failure) => CallToolResult::structured_error(json!(failure)),
    }
}

#[tool_handler(
    name = "assembly-lab",
    instructions = "Open the Assembly Lab desktop workbench before calling these tools. Read before editing: list_parts for the parts, get_body for a part, get_robot_pose for joints, poses, undo and redo. Pass the project_id and revision you read, and read again after REVISION_CONFLICT. Give each edit a new request_id so a retry after a timeout cannot apply it twice. To let the user check a batch first, call preview_changes, then apply_changes with its preview_id."
)]
impl ServerHandler for AssemblyLab {}

pub async fn serve_stdio() -> Result<(), Box<dyn std::error::Error>> {
    AssemblyLab.serve(stdio()).await?.waiting().await?;
    Ok(())
}
