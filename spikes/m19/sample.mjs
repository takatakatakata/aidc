// 技術検証 M19 t1 の見本：小さな 3D のゲーム（回る立方体と、矢印キーで動く球）の Godot プロジェクトを作る。
// Web 用の書き出しの設定（1スレッド、ひな形はプロジェクトの中の zip）も置く。
//   import { writeSample } from "./sample.mjs"; writeSample(dir, templateZip)
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function writeSample(dir, templateZip) {
  mkdirSync(join(dir, "templates"), { recursive: true });
  copyFileSync(templateZip, join(dir, "templates", "web_nothreads_release.zip"));
  writeFileSync(
    join(dir, "project.godot"),
    `config_version=5

[application]
config/name="AIDC Sample 3D"
run/main_scene="res://main.tscn"
config/features=PackedStringArray("4.8", "GL Compatibility")

[rendering]
renderer/rendering_method="gl_compatibility"
renderer/rendering_method.mobile="gl_compatibility"
`,
  );
  writeFileSync(
    join(dir, "main.tscn"),
    `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://main.gd" id="1"]

[node name="Main" type="Node3D"]
script = ExtResource("1")
`,
  );
  writeFileSync(
    join(dir, "main.gd"),
    `extends Node3D

var cube: MeshInstance3D
var ball: MeshInstance3D

func _ready() -> void:
\tvar env := WorldEnvironment.new()
\tvar e := Environment.new()
\te.background_mode = Environment.BG_COLOR
\te.background_color = Color(0.12, 0.14, 0.18)
\tenv.environment = e
\tadd_child(env)
\tvar cam := Camera3D.new()
\tcam.position = Vector3(0, 3, 6)
\tadd_child(cam)
\tcam.look_at(Vector3.ZERO)
\tvar light := DirectionalLight3D.new()
\tlight.rotation_degrees = Vector3(-50, 30, 0)
\tadd_child(light)
\tcube = MeshInstance3D.new()
\tcube.mesh = BoxMesh.new()
\tvar m := StandardMaterial3D.new()
\tm.albedo_color = Color(0.2, 0.7, 0.4)
\tcube.material_override = m
\tadd_child(cube)
\tball = MeshInstance3D.new()
\tvar s := SphereMesh.new()
\ts.radius = 0.4
\ts.height = 0.8
\tball.mesh = s
\tball.position = Vector3(2, 0, 0)
\tvar m2 := StandardMaterial3D.new()
\tm2.albedo_color = Color(0.9, 0.5, 0.2)
\tball.material_override = m2
\tadd_child(ball)
\tprint("AIDC_SAMPLE_READY")

func _process(delta: float) -> void:
\tcube.rotate_y(delta * 1.5)
\tcube.rotate_x(delta * 0.7)
\tvar d := Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down")
\tball.position += Vector3(d.x, 0, d.y) * delta * 3.0
\tif d != Vector2.ZERO:
\t\tprint("AIDC_BALL ", snappedf(ball.position.x, 0.1), " ", snappedf(ball.position.z, 0.1))
`,
  );
  writeFileSync(
    join(dir, "export_presets.cfg"),
    `[preset.0]

name="Web"
platform="Web"
runnable=true
dedicated_server=false
custom_features=""
export_filter="all_resources"
include_filter=""
exclude_filter="templates/*"
export_path="build/index.html"

[preset.0.options]

custom_template/debug=""
custom_template/release="${join(dir, "templates", "web_nothreads_release.zip")}"
variant/extensions_support=false
variant/thread_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=true
html/custom_html_shell=""
html/head_include=""
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
html/experimental_virtual_keyboard=false
progressive_web_app/enabled=false
`,
  );
  mkdirSync(join(dir, "build"), { recursive: true });
}
