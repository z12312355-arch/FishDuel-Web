extends SceneTree
## Private simulation only. A delivered skill can use the same bite resource as
## a natural strike. Never mutate that resource or the base attack stat.
const ARMS := [1.05, 1.10]

class BiteSim extends BattleSimulation:
	var scale := 1.0
	var natural_hits := 0

	func _roll_damage(attacker: BattleCombatant, defender: BattleCombatant, attack: BattleAttack) -> float:
		var damage := super._roll_damage(attacker, defender, attack)
		if attacker.snapshot.species_id == FishSpecies.SHARK and attack.kind == BattleAttack.Kind.BITE and not attacker.techniques.is_active():
			natural_hits += 1
			return damage * scale
		return damage

	func replay(a: BattleFishSnapshot, b: BattleFishSnapshot, value: int, multiplier: float) -> void:
		config = BattleConfig.new()
		scale = multiplier
		seed_value = value
		_rng.seed = value
		record_timeline = false
		_setup(a.copy(), b.copy())
		run()


func _initialize() -> void:
	call_deferred("execute")


func matchup(item: Dictionary, parity: bool) -> Array:
	var observations := []
	for flip in [false, true]:
		var home: Dictionary = item.b if flip else item.a
		var away: Dictionary = item.a if flip else item.b
		var value := int(item.seed)
		var baseline := FriendService.simulate_match({"home":home, "away":away, "seed":value}, true)
		if baseline == null or baseline.result == null or baseline.result.ticks <= 0:
			return []
		var a: BattleFishSnapshot = baseline.combatants[0].snapshot
		var b: BattleFishSnapshot = baseline.combatants[1].snapshot
		if not a.control_interrupts or not b.control_interrupts or a.simulation_rules_version != BattleFishSnapshot.CURRENT_RULES_VERSION or a.simulation_rules_version != b.simulation_rules_version:
			return []
		if parity:
			var control := BiteSim.new()
			control.replay(a,b,value,1.0)
			if control.result == null or control.result.winner_index != baseline.result.winner_index or control.result.ticks != baseline.result.ticks:
				return []
		var row := [baseline.result.winner_index]
		var counts := []
		for multiplier in ARMS:
			var sim := BiteSim.new()
			sim.replay(a,b,value,multiplier)
			if sim.result == null or sim.result.ticks <= 0:
				return []
			row.append(sim.result.winner_index)
			counts.append(sim.natural_hits)
		if (counts[0] == 0) != (counts[1] == 0):
			return []
		if counts[0] == 0 and (row[0] != row[1] or row[0] != row[2]):
			return []
		row.append(int(counts[0] > 0))
		observations.append(row)
	return observations


func execute() -> void:
	TranslationServer.set_locale("zh_TW")
	var args := OS.get_cmdline_user_args()
	var inputs: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var out := FileAccess.open(args[1], FileAccess.WRITE)
	for i in inputs.size():
		var observations := matchup(inputs[i], i == 0)
		if observations.size() != 2:
			quit(1)
			return
		out.store_line(JSON.stringify(observations))
	out.close()
	quit()
