extends Node3D
# M20 技術検証 t6：Forward+ だけの表現（SDFGI・SSR・体積の霧）を使う場面を描き、-- --aidc-shot=<png> で写して終える
func _ready() -> void:
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	env.sky = Sky.new()
	env.sky.sky_material = ProceduralSkyMaterial.new()
	env.sdfgi_enabled = true
	env.ssr_enabled = true
	env.ssao_enabled = true
	env.volumetric_fog_enabled = true
	env.volumetric_fog_density = 0.02
	env.tonemap_mode = Environment.TONE_MAPPER_ACES
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-35, 40, 0)
	sun.shadow_enabled = true
	add_child(sun)
	var cam := Camera3D.new()
	add_child(cam)
	cam.look_at_from_position(Vector3(0, 2.4, 7), Vector3(0, 0.6, 0))
	_mesh(PlaneMesh.new(), Vector3.ZERO, Color(0.25, 0.26, 0.28), 0.1, 0.4, Vector3(10, 1, 10))
	for i in 5:
		var m: PrimitiveMesh = BoxMesh.new() if i % 2 == 0 else SphereMesh.new()
		_mesh(m, Vector3(i * 1.6 - 3.2, 0.5, 0), Color.from_hsv(i / 5.0, 0.7, 0.8), 0.3, 0.2, Vector3.ONE)
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--aidc-shot="):
			await get_tree().create_timer(2.0).timeout
			# 窓が見えないと Godot は描くのを休むので、強制的に何回か描かせる（SDFGI などは数フレームかけて落ち着く）
			for f in 60:
				RenderingServer.force_draw(false)
			var img := get_viewport().get_texture().get_image()
			img.save_png(a.trim_prefix("--aidc-shot="))
			print("AIDC_SHOT ", img.get_size(), " ", RenderingServer.get_current_rendering_method(), " fps=", Engine.get_frames_per_second())
			get_tree().quit()

func _mesh(mesh: PrimitiveMesh, at: Vector3, c: Color, rough: float, metal: float, s: Vector3) -> void:
	var mat := StandardMaterial3D.new()
	mat.albedo_color = c
	mat.roughness = rough
	mat.metallic = metal
	mesh.material = mat
	var n := MeshInstance3D.new()
	n.mesh = mesh
	n.position = at
	n.scale = s
	add_child(n)
