extends SceneTree

# Read only the roster's current identity fields through the game's own decoder.
# This script runs beside the existing referee PCK; no save or battle is changed.
func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 2:
		quit(2)
		return
	var job: Variant = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var result := {"valid": false}
	if job is Dictionary and job.get("action") == "admin_fish_names" and job.get("payload") is String:
		var decoder = load("res://scripts/save/web_save_service.gd").new()
		var decoded = decoder.decode_web_save(job.payload)
		if decoded.has_profile():
			var fish_names: Array = []
			for fish in decoded.profile.roster.fish:
				var card = load("res://scripts/competition/friend_service.gd").fighter_card(fish)
				fish_names.append({"id": fish.unique_id, "name": fish.display_name,
					"species": fish.species_id, "complete": fish.is_development_complete(),
					"turns": fish.raising.turns_taken, "max_turns": fish.raising.max_turns,
					"attributes": card.attributes, "skills": card.skills,
					"passive": card.passive, "ultimate": card.ultimate})
			result = {"valid": true, "fish": fish_names}
	var output := FileAccess.open(args[1], FileAccess.WRITE)
	if output == null or not output.store_string(JSON.stringify(result)):
		quit(2)
		return
	output.close()
	quit(0)
