# เชื่อม Assembly Lab Desktop กับ MCP

เปิด Assembly Lab บน macOS และรอให้ Workbench โหลดเสร็จ ตัวแอปให้ MCP client บัญชีเดียวกันเรียกคำสั่งผ่าน stdio และ Unix socket ใน `~/.assembly-lab` เมื่อเปิดหลายหน้าต่างจากหลายโปรเซส MCP จะคุยกับโปรเซสแรกที่เริ่ม bridge สำเร็จ

หลังอัปเดต Build ให้บันทึกงานและปิดแอปเวอร์ชันที่เปิดค้างไว้ก่อนเปิดแอปเวอร์ชันใหม่ จากนั้นเชื่อม MCP client ใหม่เพื่อโหลดรายการเครื่องมือล่าสุด

## ตั้งค่า client แบบ stdio

Build แอปจากโฟลเดอร์โปรเจกต์

```sh
npm install
npm run desktop:build -- --debug
open 'src-tauri/target/debug/bundle/macos/Assembly Lab.app'
```

ตั้ง MCP client ให้เรียกไฟล์ `Contents/MacOS/assembly-lab` ใน bundle ด้วยอาร์กิวเมนต์ `--mcp` ใช้คำสั่งนี้จากโฟลเดอร์โปรเจกต์หากใช้ Codex CLI

```sh
codex mcp add assembly-lab -- "$PWD/src-tauri/target/debug/bundle/macos/Assembly Lab.app/Contents/MacOS/assembly-lab" --mcp
```

เปิดเซสชันใหม่หลังตั้งค่า แล้วลองขอให้ AI อ่านมิติของ flange adapter ใน Assembly Lab

## ตั้งค่า client แบบ Streamable HTTP

เปิด Assembly Lab ตามปกติ แล้วรันคำสั่งต่อไปนี้จากโฟลเดอร์โปรเจกต์เพื่อเปิด MCP HTTP แยกอีกโปรเซส

```sh
export ASSEMBLY_LAB_MCP_TOKEN="$(openssl rand -hex 32)"
"$PWD/src-tauri/target/debug/bundle/macos/Assembly Lab.app/Contents/MacOS/assembly-lab" --mcp-http
```

ตั้ง client หรือ backend ของแอป AI ให้ใช้ **Streamable HTTP** ที่ `http://127.0.0.1:8765/mcp` พร้อม HTTP header `Authorization: Bearer <token>` ใช้ค่าเดียวกับ `ASSEMBLY_LAB_MCP_TOKEN` บน Mac ที่รันแอป ค่า token นี้อนุญาตทั้งการอ่านและการแก้มิติ ให้เก็บไว้ใน secret ของ backend หรือ client ที่เชื่อถือได้ ตั้ง `ASSEMBLY_LAB_MCP_PORT` ก่อนเปิดโปรเซสเพื่อเปลี่ยนพอร์ต และกด `Ctrl+C` เพื่อหยุด HTTP

สำหรับ AI client ที่รันในเครื่องอื่นและเข้าถึง Mac ผ่าน SSH อยู่แล้ว ให้เปิด tunnel จากเครื่อง client แล้วใช้ URL `http://127.0.0.1:8765/mcp` และ token เดิม

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:8765:127.0.0.1:8765 <mac-user>@<mac-host>
```

สำหรับแอป AI บนเว็บ ให้เรียก MCP จาก backend ผ่านช่องทางส่วนตัวที่เข้าถึง Mac ได้ เช่น SSH tunnel จาก backend ตัว MCP HTTP ฟังเฉพาะ loopback และรองรับ client ที่ส่ง bearer token โดยไม่มี browser `Origin` header ส่วนบริการ AI ที่ต้องรับ URL สาธารณะหรือใช้ OAuth จะต้องมี HTTPS gateway และการยืนยันตัวตนที่ตรงกับบริการนั้นเพิ่มเติม

## คำสั่ง

- `get_scene` คืนโหมดที่เปิดอยู่ ชิ้นส่วนที่เลือก และรายการวัตถุพร้อม `id`, `parent_id`, ประเภท และสถานะการแสดงผลจริงใน Viewport เช่น ชิ้นส่วน UR10e, flange adapter, สถานี Pick & Place และชุดมอเตอร์ เฟือง สายไฟใน Service Mode โครงสร้างแม่–ลูกอิงรายการชิ้นส่วนใน Workbench และชิ้นส่วน Service Mode ระบุว่าเป็นแบบจำลองแนวคิด
- `get_robot_pose` คืนเฟรมปัจจุบัน มุมและขีดจำกัด J1–J6 เป็นองศา รวมถึง TCP ในพิกัดฐานแขนกล ตำแหน่งเป็นมิลลิเมตรและมุมเป็นองศา ทั้งสองเวกเตอร์เรียง X, Y, Z โดยมุมใช้ Euler order `ZYX` โหมด Pick & Place รายงาน `gripper_tcp` ส่วนโหมดอื่นรายงาน `tool0` ค่าเหล่านี้มาจากแบบจำลองที่เปิดอยู่
- `get_body` รับ `id` แบบไม่บังคับ ค่าเริ่มต้นคือ `flange-adapter` ผลลัพธ์มีมิติ หน่วย `mm` ค่า `revision` และ `project_id` ของโปรเจกต์ที่เปิดอยู่ ค่า `project_id` เปลี่ยนเมื่อเปิดไฟล์โปรเจกต์ใหม่หรือเปิดแอปใหม่
- `set_adapter_dimensions` รับ `id`, `project_id` และ `expected_revision` จากผลของ `get_body` พร้อม `dimensions` ที่ระบุเฉพาะค่าที่จะแก้ เช่น `{"thickness":18}` เปิด **CAD → Flange adapter** เพื่อดูผลและส่งออก STEP การแก้ที่สำเร็จย้อนกลับได้ด้วย Undo หนึ่งครั้ง

- `set_joint_angles` รับ `project_id` และ `expected_revision` จากผลของ `get_robot_pose` พร้อม `angles` ที่ระบุเฉพาะข้อต่อที่จะแก้ เป็นองศา เช่น `{"J2":-80}` ค่าต้องอยู่ในขีดจำกัดที่ `get_robot_pose` รายงาน แขนจะขยับในโหมด Teach (เปิดโหมดให้ถ้ายังไม่ได้อยู่) ผลลัพธ์มีมุมที่ใช้จริง เฟรมปัจจุบัน และตำแหน่ง `tool0` ในพิกัดฐานแขนกล การแก้หนึ่งครั้งย้อนกลับได้ด้วย Undo หนึ่งครั้ง
- `save_pose` บันทึกท่าที่แสดงในโหมด Teach เป็น keyframe ที่ `frame` (0–120 ที่ 30 FPS ไม่ระบุใช้ตำแหน่ง playhead) ทับ keyframe เดิมที่เฟรมนั้น และเลื่อน playhead ไปที่เฟรมนั้น ผลลัพธ์มีเฟรม มุม และจำนวนท่าทั้งหมด Undo จะคืนทั้งรายการท่าและท่าที่แสดงก่อนบันทึก
- `save_pose` รับ `motion` แบบไม่บังคับ บอกวิธีเคลื่อนจากท่าก่อนหน้ามาท่านี้ `joint` คือหมุนทุกข้อต่อพร้อมกัน ปลายเครื่องมือจึงเดินเป็นเส้นโค้ง `linear` คือให้ TCP เดินเป็นเส้นตรงและหมุนทิศทางไปพร้อมกัน (เหมือน MoveL) ถ้าไม่ระบุ ท่าที่บันทึกทับจะใช้แบบเดิม ส่วนท่าใหม่เป็น `joint`
- `set_keyframe_motion` รับ `project_id`, `expected_revision`, `frame` ของท่าที่มีอยู่ (ไม่ใช่ท่าแรก) และ `motion` เพื่อเปลี่ยนวิธีเคลื่อน ระบบคำนวณเส้นตรงด้วย IK ทีละเฟรมทันที ผลลัพธ์มี `line` บอก `status` ว่าเป็น `linear`, `unreachable` (มี `frame` และ `short_mm` บอกว่าเอื้อมไม่ถึงตรงไหน ขาดกี่มม.) หรือ `flip` (แขนต้องพลิกท่าหรือผ่านจุด singularity) ถ้าเดินเส้นตรงไม่ได้ ช่วงนั้นจะเล่นเป็น joint move แทน และแผง Teach จะแสดงคำเตือน
- `set_keyframe_motion` รับ `speed` แบบไม่บังคับ คือความเร็วเฉลี่ยของช่วงที่เคลื่อนเข้าท่านั้น ท่าแบบ `linear` ใช้หน่วยมม./วินาทีของ TCP (1–5000) ท่าแบบ `joint` ใช้องศา/วินาทีของข้อต่อที่หมุนมากที่สุด (1–720) ช่วงนั้นจะใช้เวลาเท่าที่ต้องใช้ตามความเร็ว แล้วท่าหลังจากนั้นเลื่อนตามไปทั้งหมด ถ้าเกินความยาวโปรแกรม โปรแกรมจะยาวขึ้นเป็นวินาทีเต็มให้เอง (ไม่เกิน 60 วินาที) ส่ง `clear_speed: true` เพื่อล้างความเร็ว ช่วงนั้นจะใช้เวลาตามเฟรมเดิม ผลลัพธ์มี `move` บอกเวลาและความเร็วเฉลี่ยจริง และ `frame` ใหม่ของท่า ส่งแค่ `speed` โดยไม่ส่ง `motion` ได้
- `set_program_length` รับ `seconds` (1–60) ใช้ตั้งความยาวโปรแกรมในโหมด Teach ท่าต่างๆ อยู่ที่เฟรมเดิม และตั้งสั้นกว่าเวลาของท่าสุดท้ายไม่ได้
- `get_robot_pose` มี `program` บอกความยาวโปรแกรม (`length_s`) เวลารอบ (`cycle_s` จากท่าแรกถึงท่าสุดท้าย) และรายการท่าพร้อม `motion` กับ `speed`
- `undo` และ `redo` ย้อนหรือทำซ้ำการแก้ล่าสุดของโปรเจกต์ ไม่ว่าจะแก้จากหน้าจอหรือผ่าน MCP ผลลัพธ์บอกชื่อการแก้ revision ใหม่ และว่ายัง Undo หรือ Redo ต่อได้หรือไม่

- `get_body` ด้วย `{"id":"traced-part"}` คืนสถานะชิ้นที่ลอกจากรูป ได้แก่ ชนิด Solid (`extrude`, `revolve` หรือ `views`), ขนาดของแต่ละมุมมองเป็นมิลลิเมตร, คำเตือน, ปัญหาที่ทำให้ยังสร้างไม่ได้ (`problem`), สถานะ Solid (`not_built`, `built` หรือ `out_of_date`) และ revision ของโปรเจกต์
- `build_trace_solid` รับ `project_id` และ `expected_revision` แล้วสร้าง Solid จากเส้นที่ลอกไว้ในโปรเจกต์ เปิดโหมด CAD ให้เห็นชิ้นงาน และคืนขนาดที่สร้างได้จริงเป็นมิลลิเมตร หากยังลอกไม่ครบจะได้ `TRACE_INVALID` พร้อมเหตุผล การนำเข้ารูปและแก้เส้นยังทำจากหน้าจอ
- `export_step` ส่งออก STEP ของ `body` (id ของชิ้นงานใดก็ได้จาก `list_parts` ไม่ระบุใช้ชิ้นที่เปิดในโหมด CAD) ชิ้นที่ลอกซึ่งเปิดอยู่ต้องสร้างแล้วและตรงกับเส้นล่าสุด ผลลัพธ์มี path ของไฟล์ ขนาด และจำนวน Solid ในไฟล์
- `export_glb` ส่งออกฉากและการเคลื่อนไหวของโหมดที่เปิดอยู่ (Inspect, Teach, Pick & Place หรือ Service) เป็น GLB ผลลัพธ์มี path ขนาด และความยาวแอนิเมชันเป็นวินาที

### รายการชิ้นงาน (Workspace)

โปรเจกต์มีชิ้นงานได้หลายชิ้น แต่ละชิ้นเป็นชนิด `adapter` (Flange adapter แบบปรับมิติ), `feature` (สร้างจากขั้นตอน) หรือ `trace` (ลอกจากรูป) แผง Workspace ด้านซ้ายของหน้าจอแสดงรายการเดียวกัน

- `list_parts` คืน `revision` และรายการชิ้นงานพร้อม `id`, `name`, `kind` และสถานะ 3 อย่าง
  - `open` คือชิ้นที่อยู่ในตัวแก้ของชนิดนั้น แต่ละชนิดมีชิ้นที่เปิดอยู่ได้ชิ้นเดียว
  - `active` คือชิ้นที่แสดงในโหมด CAD
  - `mounted` คือชิ้นที่ติดหัวแขนกลในโหมด Pick & Place
- `open_part` รับ `id` แล้วเปิดชิ้นนั้นในโหมด CAD
  - `set_adapter_dimensions`, `set_part_steps` และ `build_trace_solid` แก้ชิ้นที่เปิดอยู่ของชนิดนั้น จึงต้องเปิดชิ้นก่อนแก้
  - การเปิดชิ้นที่ยังไม่ได้เปิดนับเป็น Undo 1 ครั้ง
- `create_part` เพิ่มชิ้นงานแล้วเปิดให้ทันที
  - ชิ้นใหม่: ใส่ `kind` โดยชิ้น `feature` เริ่มเป็นกล่องเดียว ชิ้น `trace` เริ่มว่าง
  - สำเนา: ใส่ `copy_of` เป็น id ของชิ้นต้นแบบ
  - `name` ไม่บังคับ ไม่ใส่ระบบตั้งชื่อที่ยังไม่ซ้ำให้ เช่น `Feature part 2`
- `rename_part` รับ `id` และ `name` (1–60 ตัวอักษร)
- `delete_part` รับ `id` ลบชิ้นสุดท้ายไม่ได้ ถ้าชิ้นที่ลบเปิดอยู่ แสดงอยู่ หรือติดหัวแขนกลอยู่ ชิ้นข้างเคียงจะรับหน้าที่นั้นแทน
- `mount_part` รับ `id` เลือกชิ้นที่ติดระหว่างหน้าแปลนกับ gripper ในโหมด Pick & Place
- `get_body` รับ id ของชิ้นใดก็ได้ ผลลัพธ์มี `id`, `name`, `kind` และ `open` ทุกครั้ง
  - ชิ้นที่ไม่ได้เปิด: คืนมิติ ขั้นตอน หรือขนาดของรูปที่ลอกที่เก็บไว้
  - ชิ้นที่เปิดอยู่: คืนข้อมูลเต็มเหมือนเดิม

ทุกคำสั่งที่แก้รายการต้องส่ง `project_id`, `expected_revision` จาก `list_parts` และนับเป็น Undo 1 ครั้ง id เดิม `flange-adapter`, `feature-part` และ `traced-part` ยังใช้ได้ ถ้าไม่มีชิ้นที่ใช้ id นั้นแล้ว ระบบจะใช้ชิ้นที่เปิดอยู่ของชนิดนั้นแทน

รหัสข้อผิดพลาด:
- `PART_NOT_FOUND`: ไม่มี id นี้ หรือโปรเจกต์ไม่มีชิ้นงานชนิดนั้น
- `PART_NOT_OPEN`: ต้องเรียก `open_part` ก่อนแก้
- `INVALID_KIND`, `INVALID_NAME`
- `LAST_PART`: ลบชิ้นสุดท้ายไม่ได้
- `PREVIEW_OPEN`: มีตัวอย่างค้างอยู่ ให้กดใช้หรือยกเลิกก่อน
- `WORKBENCH_BUSY`: กำลังสร้างชิ้นงานอยู่

รายการชิ้นงานบันทึกลงไฟล์โปรเจกต์ ไฟล์รุ่นเดิมเปิดเป็นชิ้นงานชนิดละ 1 ชิ้น

### ชิ้นงานแบบหลายขั้นตอน

ชิ้นงานใน **CAD → Part steps** สร้างจากรายการขั้นตอนตามลำดับ หน่วยมิลลิเมตร แกน Z ชี้ขึ้น ทุกครั้งที่แก้ จะคำนวณใหม่ตั้งแต่ขั้นแรก แก้ขั้นต้นๆ แล้วขั้นหลังจะตามไปด้วย ขั้นตอนมี 7 ชนิด

| ชนิด | ค่าที่ใช้ |
|---|---|
| `box` | `size: [x, y, z]`, `at: [x, y, z]` กึ่งกลางที่ x, y และฐานที่ z |
| `cylinder` | `diameter`, `height`, `at` (จุดฐาน), `axis` เป็น `x`, `y` หรือ `z` |
| `extrude` | `profile` เป็น `{shape:"rect", width, height}`, `{shape:"circle", diameter}` หรือ `{shape:"polygon", points}` วาดโดยมีกึ่งกลางที่ `at` บนระนาบ `plane`: `XY` (ค่าเริ่มต้น ดันตามแกน Z), `XZ` (ดันตามแกน Y ความกว้างตาม X ความสูงตาม Z) หรือ `YZ` (ดันตามแกน X ความกว้างตาม Y ความสูงตาม Z) ดันไปตาม `distance` ค่าลบดันไปทางตรงข้าม |
| `hole` | `diameter`, `depth` (`null` คือเจาะทะลุ), `face` คือหน้าที่เริ่มเจาะ: `top` (ค่าเริ่มต้น เจาะลงตามแกน −Z), `bottom` (+Z), `front` (ด้าน −Y เจาะไปทาง +Y), `back` (−Y), `left` (ด้าน −X เจาะไปทาง +X) หรือ `right` (−X) ความลึกนับจากหน้านั้นของกรอบชิ้นงาน ณ ขั้นนั้น `at` เป็น `[x, y]` บนหน้า top/bottom, `[x, z]` บนหน้า front/back และ `[y, z]` บนหน้า left/right ส่วน `pattern` เป็น `{kind:"single"}`, `{kind:"circle", count, diameter}` หรือ `{kind:"grid", count:[nx, ny], spacing:[dx, dy]}` วางบนหน้านั้น |
| `edge` | `kind` เป็น `fillet` (ลบมุมโค้ง) หรือ `chamfer` (ลบมุมเฉียง), `distance` คือรัศมีหรือขนาดที่ลบ, `edges` เป็น `all`, `top`, `bottom` (ขอบในระนาบ XY ที่สูงสุดหรือต่ำสุด) หรือ `vertical` (ขอบที่ขนานกับแกน Z) ถ้าขนาดใหญ่เกินขอบจะได้ข้อผิดพลาดให้ลดขนาด |
| `pattern` | ทำซ้ำขั้น box, cylinder หรือ extrude ก่อนหน้าที่ระบุใน `source` โดยแต่ละสำเนาใช้ `op` เดียวกับขั้นต้นทาง (fuse หรือ cut) `count` นับรวมตัวต้นฉบับ (2–50) แบบ `kind:"linear"` ใช้ `spacing:[dx, dy, dz]` แบบ `kind:"circular"` ใช้ `axis`, `centre:[x, y, z]` และ `angle` (360 คือเรียงเท่ากันรอบวง) |
| `mirror` | สะท้อนข้าม `plane` (`YZ` กลับแกน X, `XZ` กลับแกน Y, `XY` กลับแกน Z) ที่ตำแหน่ง `offset` ถ้า `source` เป็น `part` จะสะท้อนชิ้นงานทั้งหมดถึงขั้นนั้นแล้วรวมกัน ถ้าเป็น id ของขั้น body จะสะท้อนเฉพาะขั้นนั้น |

ขั้นตอนที่สร้างเนื้อ (box, cylinder, extrude) มี `op` บอกการรวมกับชิ้นงานเดิม คือ Boolean ของขั้นนั้น ขั้นแรกต้องเป็น `new` ขั้นต่อไปเป็น `fuse`, `cut` หรือ `intersect` ทุกขั้นมี `id` คงที่ เช่น `s1` ชิ้นงานต้องเป็น Solid ชิ้นเดียวเสมอ ขั้นที่ทำให้ไม่เหลือเนื้อ หรือแยกชิ้นงานออกเป็นหลายชิ้น จะได้ข้อผิดพลาดที่ระบุหมายเลขขั้น

- `get_body` ด้วย `{"id":"feature-part"}` คืนรายการขั้นตอน คำอธิบายสั้นของแต่ละขั้น revision ของโปรเจกต์ และ `properties` (ถ้ายังไม่เคยสร้างชิ้นงาน ระบบจะสร้างให้ก่อน ถ้าสร้างไม่ได้จะได้ `properties: null` พร้อมเหตุผลใน `problem`) ได้แก่ ขนาด ปริมาตร (มม.³) พื้นที่ผิว (มม.²) วัสดุ ความหนาแน่น และน้ำหนัก (กรัม) ปริมาตรและพื้นที่คำนวณจาก Solid จริง ไม่ใช่ mesh
- `set_part_steps` รับ `project_id`, `expected_revision`, `steps` ทั้งรายการ และ `material` แบบไม่บังคับ (`aluminium`, `steel`, `stainless`, `abs`, `pla` หรือ `nylon`) ให้อ่านด้วย `get_body` แล้วส่งกลับทั้งรายการพร้อมส่วนที่แก้ ระบบตรวจและสร้างก่อน ถ้าขั้นใดล้มเหลว ชิ้นงานจะไม่เปลี่ยน ถ้าสำเร็จจะแสดงในโหมด CAD และคืนขนาดที่สร้างได้จริง Undo ได้ครั้งเดียว
- `export_step` ด้วย `"body":"feature-part"` ส่งออก STEP ของชิ้นงานนี้

รหัสข้อผิดพลาด: `INVALID_STEPS` (ข้อความขึ้นต้นด้วย `Step N:`) และ `BUILD_FAILED` (เช่น `Step 3 (Box) leaves the part in 2 separate pieces`)

รายการขั้นตอนถูกบันทึกในไฟล์โปรเจกต์ ไฟล์รุ่นเดิมที่ไม่มีรายการนี้จะเริ่มจากชิ้นงานตัวอย่าง

### ดูตัวอย่างก่อนแก้จริง

- `preview_changes` รับ `project_id`, `expected_revision` และ `changes` ซึ่งเป็นรายการแก้ที่ทำตามลำดับ แต่ละรายการต่อจากรายการก่อนหน้า ชนิดที่รองรับคือ `adapter_dimensions` (มี `dimensions`), `part_steps` (มี `steps` คือรายการขั้นตอนทั้งชุดแบบเดียวกับ `set_part_steps`), `joint_angles` (มี `angles`) และ `save_pose` (มี `frame` แบบไม่บังคับ) เช่น

  ```json
  [{"type":"joint_angles","angles":{"J1":0}}, {"type":"save_pose","frame":0},
   {"type":"joint_angles","angles":{"J1":70,"J2":-100}}, {"type":"save_pose","frame":120}]
  ```

  ทุกรายการถูกตรวจก่อน รายการแรกที่ใช้ไม่ได้ทำให้ทั้งชุดถูกปฏิเสธพร้อมลำดับในข้อความ เช่น `changes[1]: J3 must be ...` ชุดที่ผ่านจะแสดงใน Workbench พร้อมแถบ **Preview from MCP** ที่มีปุ่ม Apply และ Discard โดยโปรเจกต์ยังไม่เปลี่ยน ท่าแขนแสดงในโหมด Teach ถ้าไม่มีท่าแขน การแก้ Part steps แสดงใน **CAD → Part steps** และการแก้อะแดปเตอร์อย่างเดียวแสดงใน **CAD → Flange adapter** ระหว่างนั้นแผงแก้ท่าและแผงมิติจะล็อกไว้

  ผลลัพธ์มี `preview_id` (ใช้เป็น `job_id` ด้วย), `status`, `base_revision`, สรุปรายการแก้, มิติและขนาดอะแดปเตอร์ที่สร้างได้จริง, รายการขั้นตอนและขนาดของ Part steps (`part`), มุมสุดท้าย, ตำแหน่ง TCP และเฟรมของท่าที่สอน คำสั่งรอการสร้างได้นานสุด 20 วินาที ถ้ายังไม่เสร็จจะคืน `status: "running"` ให้เรียก `get_job` ต่อ ตัวอย่างใหม่แทนที่ตัวอย่างเดิมเสมอ

- `get_job` รับ `job_id` แล้วคืนสถานะ `running`, `ready`, `failed`, `stale`, `replaced`, `discarded` หรือ `applied` พร้อมผลเมื่อพร้อม ถ้ายัง `running` จะรอสักครู่ก่อนตอบ
- `apply_changes` รับ `project_id`, `expected_revision` และ `preview_id` แล้วใช้ตัวอย่างที่แสดงอยู่ตามที่เห็นทุกอย่าง โปรเจกต์ต้องยังอยู่ที่ `base_revision` ของตัวอย่าง ทั้งชุดเป็น Undo หนึ่งครั้ง และ Undo คืนมุมมองก่อนดูตัวอย่างด้วย กด Apply บนหน้าจอให้ผลเดียวกัน
- `preview_motion` (ผลลัพธ์มี `motion` ของแต่ละท่า, `linear_moves` บอกผลของทุกช่วงเส้นตรง และ `collisions` บอกช่วงที่แขนชนตัวเองหรือพื้น เป็น `[{ from, to, from_s, to_s, what, with }]` เช่น `Wrist 2` ชน `Floor` ปลายแขนและข้อมือตรวจกับฐาน ไหล่ และแขนท่อนบน ส่วนแขนท่อนล่างตรวจกับฐาน ข้อต่อที่ติดกันไม่ตรวจเพราะแตะกันอยู่แล้ว กล่องที่ใช้ตรวจครอบชิ้นส่วนแขนจึงอาจเตือนเร็วกว่าการชนจริงเล็กน้อย) เล่นการเคลื่อนไหวที่สอนไว้ใน Timeline ของโหมด Teach ให้ผู้ใช้ดู ถ้าส่ง `preview_id` จะเล่นท่าของตัวอย่างนั้นก่อนใช้จริง ถ้าไม่ส่งจะเล่นท่าในโปรเจกต์และปิดตัวอย่างที่แสดงอยู่ ไม่เปลี่ยนโปรเจกต์ ผลลัพธ์มีเวลา มุม และตำแหน่ง TCP ของแต่ละ keyframe ต้องมีอย่างน้อยสองท่า

การแก้โปรเจกต์ใดๆ หลังสร้างตัวอย่าง ทั้งจากหน้าจอและ MCP ทำให้ตัวอย่างเป็น `stale` และหายจากหน้าจอ เปิดไฟล์โปรเจกต์ใหม่จะล้างตัวอย่างทั้งหมด

รหัสข้อผิดพลาดของการดูตัวอย่าง: `INVALID_CHANGES`, `INVALID_DIMENSIONS`, `INVALID_STEPS`, `INVALID_ANGLES`, `INVALID_FRAME`, `NOT_IN_TEACH_MODE` (ใส่ `joint_angles` ก่อน `save_pose`), `PREVIEW_NOT_FOUND`, `PREVIEW_NOT_READY`, `PREVIEW_FAILED`, `PREVIEW_STALE`, `PREVIEW_DISCARDED`, `PREVIEW_ALREADY_APPLIED`, `PREVIEW_NOT_SHOWN` และ `NOT_ENOUGH_POSES`

ไฟล์ที่ส่งออกผ่าน MCP อยู่ใน `~/Documents/Assembly Lab Exports` ตั้งชื่อเป็นชื่อชิ้นงาน เวลา UTC และ revision เช่น `flange-adapter-20261129T115042Z-r0.step` client เลือกตำแหน่งหรือชื่อไฟล์เองไม่ได้ ส่วนปุ่ม Export บนหน้าจอยังเปิดหน้าต่างให้เลือกที่บันทึกตามเดิม

คำสั่งที่แก้โปรเจกต์หรือเขียนไฟล์ทุกคำสั่งรับ `request_id` แบบไม่บังคับ ให้ตั้งค่าใหม่ทุกครั้งที่แก้ หาก client ส่งคำขอเดิมซ้ำหลัง timeout ด้วย `request_id` และ arguments เดิม จะได้ผลลัพธ์ครั้งแรกโดยไม่แก้ซ้ำ ส่วน `request_id` เดิมที่มี arguments ต่างไปจะได้ `REQUEST_ID_REUSED` การแก้ที่ล้มเหลวไม่ถูกจำไว้ จึงส่งคำขอเดิมใหม่ได้หลังแก้สาเหตุ

`get_scene` และ `get_robot_pose` ใช้ revision ของรายการแก้ไขที่เข้าประวัติและการปรับมุมข้อต่อโดยตรง การเลื่อนเฟรมหรือเปลี่ยนมุมกล้องใช้ revision เดิม ส่วน `get_body` ใช้ revision ของอะแดปเตอร์สำหรับส่งให้ `set_adapter_dimensions`

หากได้ `APP_UNAVAILABLE` ให้เปิดแอปเดสก์ท็อป หากได้ `APP_STARTING` ให้รอ Workbench โหลดเสร็จแล้วลองอ่านอีกครั้ง

หากได้ `REVISION_CONFLICT` หรือ `PROJECT_CONFLICT` ให้อ่านใหม่ก่อนแก้อีกครั้ง ใช้ `get_body` สำหรับมิติอะแดปเตอร์ และ `get_robot_pose` สำหรับท่าแขน การบันทึกท่า Undo และ Redo

รหัสข้อผิดพลาดของคำสั่งชิ้นงานและการส่งออก: `TRACE_INVALID`, `BUILD_FAILED`, `SOLID_NOT_BUILT`, `SOLID_OUT_OF_DATE` (ให้เรียก `build_trace_solid` ใหม่), `BODY_NOT_FOUND` และ `SCENE_NOT_EXPORTABLE` (โหมด CAD ใช้ `export_step`) การส่งออกตรวจ revision ทั้งก่อนและหลังสร้างไฟล์ หากโปรเจกต์เปลี่ยนระหว่างนั้นจะได้ `REVISION_CONFLICT` และไม่มีไฟล์ถูกเขียน

รหัสข้อผิดพลาดอื่นของคำสั่งท่าแขน: `INVALID_ANGLES` (ชื่อข้อต่อหรือมุมไม่ถูกต้อง), `INVALID_FRAME`, `INVALID_MOTION`, `INVALID_SPEED`, `INVALID_LENGTH`, `PROGRAM_TOO_LONG`, `KEYFRAME_NOT_FOUND`, `NOT_IN_TEACH_MODE` (ให้เรียก `set_joint_angles` ก่อน `save_pose`), `NOTHING_TO_UNDO`, `NOTHING_TO_REDO` และ `WORKBENCH_BUSY` (ระหว่างสร้างชิ้น CAD ให้ลองใหม่อีกครั้ง)
