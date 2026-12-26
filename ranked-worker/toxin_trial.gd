extends SceneTree

# Internal what-if replay only. No writes to the referee, saved fish or rating pool.
class ToxinReplay extends BattleSimulation:
	var tick_power := 2
	var poison_seconds := 3
	var reached_two := false
	var capped_attempts := 0
	var invalid := false
	# One puffer per match. Read layers before the resolver can consume them.
	var tide_layers := 0
	var started_poisoned := false
	var casts := 0
	var poisoned_casts := 0
	var hits := 0
	var one_layer := 0
	var two_layers := 0
	var bonus_ko := 0
	var bonus_blocked := 0
	var expired_hits := 0

	func tide_stats() -> Array:
		return [casts, poisoned_casts, hits, one_layer, two_layers, bonus_ko, bonus_blocked, expired_hits]

	func _emit(type: BattleEvent.Type, actor: int, target: int, payload: Dictionary) -> void:
		super._emit(type, actor, target, payload)
		if type == BattleEvent.Type.PUFFER_EFFECT and payload.get("effect","") == "toxin" and int(payload.layers) == 2:
			reached_two = true
		if (tick_power != 4 and poison_seconds == 3) or type not in [BattleEvent.Type.ULTIMATE_START, BattleEvent.Type.ULTIMATE_HIT]:
			return
		if payload.get("kind", -1) != FishUltimate.Kind.TOXIC_TIDE:
			return
		if type == BattleEvent.Type.ULTIMATE_START:
			casts += 1
			started_poisoned = not opponent_of(actor).toxins.is_empty()
			poisoned_casts += int(started_poisoned)
		elif type == BattleEvent.Type.ULTIMATE_HIT:
			hits += 1
			one_layer += int(tide_layers == 1)
			two_layers += int(tide_layers == 2)
			expired_hits += int(started_poisoned and tide_layers == 0)
			if tide_layers > 0:
				bonus_ko += int(payload.remaining <= 0.0)
				bonus_blocked += int(payload.damage <= 0.0)

	func _toxin(target: BattleCombatant) -> void:
		# Count only live applications rejected solely by the two-layer limit.
		if target.toxins.size() >= BattleConfig.PUFFER_POISON_LAYERS and target.health > 0.0 and _pending_winner < 0:
			capped_attempts += 1
		super._toxin(target)

	func _tick_toxins(target: BattleCombatant) -> void:
		if poison_seconds == BattleConfig.PUFFER_POISON_TICKS:
			super._tick_toxins(target)
			return
		# Preserve the referee's order: each layer ticks independently, then expires.
		for i in range(target.toxins.size()-1, -1, -1):
			var age := _tick - target.toxins[i]
			if age > 0 and age % BattleConfig.PUFFER_POISON_PERIOD == 0:
				_secondary(opponent_of(target.index), target, BattleConfig.PUFFER_POISON_DAMAGE, false)
			if age >= BattleConfig.PUFFER_POISON_PERIOD * poison_seconds:
				target.toxins.remove_at(i)

	func _secondary(source: BattleCombatant, target: BattleCombatant, amount: float, spike: bool) -> float:
		if not spike and source.snapshot.species_id == FishSpecies.PUFFER:
			if not is_equal_approx(amount, BattleConfig.PUFFER_POISON_DAMAGE):
				invalid = true
			amount = float(tick_power)
		return super._secondary(source, target, amount, spike)

	func _resolve_ultimate_hit(attacker: BattleCombatant, defender: BattleCombatant, hit_count: int,
			inherited_contact := Vector2.INF, hit_index := -1) -> void:
		var spec := attacker.snapshot.ultimate
		if spec.kind == FishUltimate.Kind.TOXIC_TIDE:
			tide_layers = defender.toxins.size()
		if (tick_power == 2 and poison_seconds == 3) or spec.kind != FishUltimate.Kind.TOXIC_TIDE or defender.toxins.is_empty():
			super._resolve_ultimate_hit(attacker, defender, hit_count, inherited_contact, hit_index)
			return
		# Insert just the extra per-layer base power at the same point as the
		# existing term, before defense and multipliers. Keep status consumption,
		# shields, miss checks and the base skill on the original resolver.
		if hit_count != 1:
			invalid = true
			return
		var original: Variant = spec.damage
		spec.damage = float(original) + (10.0 - BattleConfig.PUFFER_TIDE_PER_LAYER) * defender.toxins.size() * float(spec.potency)
		super._resolve_ultimate_hit(attacker, defender, hit_count, inherited_contact, hit_index)
		spec.damage = original

	func replay(a: BattleFishSnapshot, b: BattleFishSnapshot, battle_seed: int, power: int, seconds: int = 3) -> void:
		config = BattleConfig.new()
		seed_value = battle_seed
		_rng.seed = seed_value
		record_timeline = true
		tick_power = power
		poison_seconds = seconds
		_setup(a, b)
		run()


func _initialize() -> void:
	call_deferred("execute")


static func stats(sim: BattleSimulation, side: int) -> Array:
	var ticks := 0
	var applied := 0
	var consumed := 0
	var damage := 0.0
	var beak := 0
	for event in sim.events:
		if event.actor != side:
			continue
		var data: Dictionary = event.payload
		if event.type == BattleEvent.Type.ATTACK_HIT and data.get("technique_kind",-1) == BattleTechnique.Kind.TOXIC_BEAK:
			beak += 1
		if event.type == BattleEvent.Type.PUFFER_EFFECT:
			match data.get("effect",""):
				"toxin": applied += 1
				"consume": consumed += int(data.layers)
				"tick":
					ticks += 1
					damage += float(data.damage)
	return [sim.result.winner_index, applied, ticks, roundi(damage * 100.0), consumed, beak]


static func matching_arms(received: Array, expected: Array) -> bool:
	# JSON numbers arrive as floats. Compare their values, without truncation.
	if received.size() != expected.size():
		return false
	for i in expected.size():
		if not (received[i] is Array) or received[i].size() != 2:
			return false
		for j in 2:
			if typeof(received[i][j]) not in [TYPE_FLOAT, TYPE_INT] or float(received[i][j]) != float(expected[i][j]):
				return false
	return true

func execute() -> void:
	if BattleConfig.PUFFER_POISON_DAMAGE != 2.0 or BattleConfig.PUFFER_TIDE_PER_LAYER != 8.0 or BattleConfig.PUFFER_POWERS[1] != 1.25:
		quit(2)
		return
	var args := OS.get_cmdline_user_args()
	var inputs: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var output := FileAccess.open(args[1], FileAccess.WRITE)
	var saved := {}
	for job in inputs:
		var side := int(job.side)
		var battle_seed := int(job.seed)
		var power := int(job.power)
		var token := JSON.stringify([job.home,job.away])
		var initial: Array = []
		var reference: BattleSimulation
		var durations: Array = job.get("durations", [])
		if (power == 3 and durations.is_empty()) or not saved.has(token):
			reference = FriendService.simulate_match(job,true)
			if reference == null or reference.result == null:
				quit(3)
				return
			saved[token] = [reference.combatants[0].snapshot,reference.combatants[1].snapshot]
			initial = stats(reference,side)
		var cards: Array = saved[token]
		if not cards[side].first_contact_beak or power not in [3,4]:
			quit(4)
			return
		if initial.size() and saved.size() == 1 and output.get_position() == 0:
			var same := ToxinReplay.new()
			same.replay(cards[0],cards[1],battle_seed,2)
			if same.invalid or same.result.ticks != reference.result.ticks or stats(same,side) != initial:
				quit(5)
				return
		if not durations.is_empty():
			var expected := [[2,6],[3,5]] if power == 3 else [[3,6]]
			if not matching_arms(durations, expected):
				quit(7)
				return
			var variants := []
			for arm in expected:
				var trial := ToxinReplay.new()
				trial.replay(cards[0],cards[1],battle_seed,arm[0],arm[1])
				if trial.invalid or trial.result == null:
					quit(8)
					return
				var counters := stats(trial,side)
				counters.append_array(trial.tide_stats())
				counters.append(int(trial.reached_two))
				counters.append(int(trial.capped_attempts > 0))
				counters.append(trial.capped_attempts)
				variants.append(counters)
			output.store_line(JSON.stringify([battle_seed,side,power,variants]))
			continue
		var changed := ToxinReplay.new()
		changed.replay(cards[0],cards[1],battle_seed,power)
		if changed.invalid or changed.result == null:
			quit(6)
			return
		var rows := [initial,stats(changed,side)] if power == 3 else [stats(changed,side)]
		if job.get("tide_details",false):
			rows[0].append_array(changed.tide_stats())
		output.store_line(JSON.stringify([battle_seed,side,power,rows]))
	output.close()
	quit()
