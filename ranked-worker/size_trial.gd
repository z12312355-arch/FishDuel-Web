extends SceneTree
## Offline comparisons only. The baseline is the ranking referee's normal call.
## Work solely on copies of its initial snapshots. Do not edit a card or defaults.
const CAPS := [0.03, 0.05, 0.07]

func _initialize() -> void:
	call_deferred("execute")


func adjusted(original: BattleFishSnapshot, card: Dictionary, cap: float) -> BattleFishSnapshot:
	var dev := DevelopmentConfig.defaults()
	var body := FishPhenotype.new()
	var stats := PackedFloat32Array(card["attributes"])
	body.power = stats[RaisingAttribute.Kind.POWER]
	body.durability = stats[RaisingAttribute.Kind.DURABILITY]
	body.mobility = stats[RaisingAttribute.Kind.MOBILITY]
	body.body_size = original.size
	var before := BattleBodyProfile.factors(original.size, body, dev, original.simulation_rules_version)
	var half := (dev.congenital_size_max - dev.congenital_size_min) * 0.5
	var middle := dev.congenital_size_min + half
	var weight := clampf(1.0 - absf(original.size - middle) / half, 0.0, 1.0)
	# Remove only the old coordination term from each scale before adding
	# its replacement. The base size tradeoff, care and species multipliers stay.
	var delta := weight * cap - float(before.coordination)
	var revised := original.copy()
	revised.attack *= (float(before.attack) + delta) / float(before.attack)
	revised.max_health *= (float(before.health) + delta * dev.middle_body_balance_health_share) / float(before.health)
	var ratio := (float(before.motion) + delta) / float(before.motion)
	revised.move_speed *= ratio
	revised.turn_responsiveness *= ratio
	revised.turn_rate *= (float(before.turn) + delta) / float(before.turn)
	return revised


func matchup(item: Dictionary, parity: bool) -> Array:
	var scores := []
	for flip in [false, true]:
		var home: Dictionary = item.b if flip else item.a
		var away: Dictionary = item.a if flip else item.b
		var seed_value := int(item.seed)
		var baseline := FriendService.simulate_match({"home":home, "away":away, "seed":seed_value}, true)
		if baseline == null or baseline.result == null or baseline.result.ticks <= 0:
			return []
		var a: BattleFishSnapshot = baseline.combatants[0].snapshot
		var b: BattleFishSnapshot = baseline.combatants[1].snapshot
		if a.simulation_rules_version != BattleFishSnapshot.CURRENT_RULES_VERSION or b.simulation_rules_version != a.simulation_rules_version:
			return []
		if parity:
			var copy_test := BattleSimulation.run_battle(a.copy(), b.copy(), seed_value, BattleConfig.new(), false)
			if copy_test.result.winner_index != baseline.result.winner_index or copy_test.result.ticks != baseline.result.ticks:
				return []
		var outcomes := [baseline.result.winner_index]
		for cap in CAPS:
			var sim := BattleSimulation.run_battle(adjusted(a, home, cap), adjusted(b, away, cap), seed_value, BattleConfig.new(), false)
			if sim.result == null or sim.result.ticks <= 0:
				return []
			outcomes.append(sim.result.winner_index)
		scores.append(outcomes)
	return scores


func execute() -> void:
	TranslationServer.set_locale("zh_TW")
	var args := OS.get_cmdline_user_args()
	var inputs: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var out := FileAccess.open(args[1], FileAccess.WRITE)
	for i in inputs.size():
		var result := matchup(inputs[i], i == 0)
		if result.size() != 2:
			quit(1)
			return
		out.store_line(JSON.stringify(result))
	out.close()
	quit()
