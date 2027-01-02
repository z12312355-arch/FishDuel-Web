extends SceneTree

# Internal what-if replay only. No writes to the referee, saved fish or rating pool.
class Replay extends BattleSimulation:
	var per_layer := int(BattleConfig.PUFFER_TIDE_PER_LAYER)
	var subject := 0
	var tick_power := int(BattleConfig.PUFFER_POISON_DAMAGE)
	var poison_seconds := BattleConfig.PUFFER_POISON_TICKS
	var reached_two := false
	var capped_attempts := 0
	var spikes := 0
	var spike_damage := 0.0
	var spike_effect := ""
	var over_ten := 0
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
		if actor == subject and type == BattleEvent.Type.PUFFER_EFFECT and payload.get("effect","") == "spike":
			spikes += 1
			spike_damage += float(payload.damage)
			over_ten += int(float(payload.damage) > 10.0)
		if actor == subject and type == BattleEvent.Type.PUFFER_EFFECT and payload.get("effect","") == "toxin" and int(payload.layers) == 2:
			reached_two = true
		if actor != subject or type not in [BattleEvent.Type.ULTIMATE_START, BattleEvent.Type.ULTIMATE_HIT]:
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
		if target.index != subject and target.toxins.size() >= BattleConfig.PUFFER_POISON_LAYERS and target.health > 0.0 and _pending_winner < 0:
			capped_attempts += 1
		super._toxin(target)

	func _tick_toxins(target: BattleCombatant) -> void:
		if target.index == subject or poison_seconds == BattleConfig.PUFFER_POISON_TICKS:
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
		if spike and source.index == subject:
			# In tide24 the spike return value is used only to gate guard poison.
			if spike_effect == "damage_only":
				super._secondary(source, target, amount, true)
				return 0.0
			if spike_effect == "poison_only":
				if _pending_winner >= 0 or source.health <= 0.0 or target.health <= 0.0:
					return 0.0
				spikes += 1
				# Probe the same shield and lethal thresholds without dealing damage.
				var shield := target.ultimate_shield
				var loss := amount - BattleUltimates.absorb(target, amount)
				target.ultimate_shield = shield
				return loss if loss > 0.0 and loss < target.health else 0.0
		if not spike and source.index == subject and source.snapshot.species_id == FishSpecies.PUFFER:
			if not is_equal_approx(amount, BattleConfig.PUFFER_POISON_DAMAGE):
				invalid = true
			amount = float(tick_power)
		return super._secondary(source, target, amount, spike)

	func _resolve_ultimate_hit(attacker: BattleCombatant, defender: BattleCombatant, hit_count: int,
			inherited_contact := Vector2.INF, hit_index := -1) -> void:
		var spec := attacker.snapshot.ultimate
		if spec.kind == FishUltimate.Kind.TOXIC_TIDE:
			tide_layers = defender.toxins.size()
		if attacker.index != subject or per_layer == BattleConfig.PUFFER_TIDE_PER_LAYER or spec.kind != FishUltimate.Kind.TOXIC_TIDE or defender.toxins.is_empty():
			super._resolve_ultimate_hit(attacker, defender, hit_count, inherited_contact, hit_index)
			return
		# Insert just the extra per-layer base power at the same point as the
		# existing term, before defense and multipliers. Keep status consumption,
		# shields, miss checks and the base skill on the original resolver.
		if hit_count != 1:
			invalid = true
			return
		var original: Variant = spec.damage
		spec.damage = float(original) + (per_layer - BattleConfig.PUFFER_TIDE_PER_LAYER) * defender.toxins.size() * float(spec.potency)
		super._resolve_ultimate_hit(attacker, defender, hit_count, inherited_contact, hit_index)
		spec.damage = original


	# Start from fresh ranked snapshots. No combat or random draw is required
	# to build them. The reference arm comes entirely from the sealed record.
	func prepare(a: BattleFishSnapshot, b: BattleFishSnapshot, battle_seed: int, side: int, values: Dictionary) -> void:
		config = BattleConfig.new()
		seed_value = battle_seed
		_rng.seed = seed_value
		record_timeline = true
		subject = side
		tick_power = int(values.get("poison_damage", BattleConfig.PUFFER_POISON_DAMAGE))
		poison_seconds = int(values.get("poison_seconds", BattleConfig.PUFFER_POISON_TICKS))
		per_layer = int(values.get("tide_per_layer", BattleConfig.PUFFER_TIDE_PER_LAYER))
		var fish := a if side == 0 else b
		if values.has("spike_effect"):
			spike_effect = str(values.spike_effect)
			if spike_effect not in ["damage_only", "poison_only"] or values.get("puffer_option") != "guard_uncapped":
				invalid = true
				return
		if values.has("puffer_option"):
			var option := str(values.puffer_option)
			var rush := option == "rush"
			if (option not in ["rush", "guard_cap10", "guard_uncapped"]
					or fish.species_id != FishSpecies.PUFFER or fish.get("uncapped_spikes") != true
					or fish.ultimate.kind != FishUltimate.Kind.TOXIC_TIDE
					or fish.technique_of(BattleTechnique.Kind.TOXIC_BEAK) == null
					or fish.technique_of(BattleTechnique.Kind.COMMITTED_RUSH if rush else BattleTechnique.Kind.PUFF_GUARD) == null):
				invalid = true
				return
			# Exercise the referee's existing legacy cap without changing other snapshot flags.
			if option == "guard_cap10":
				fish.set("uncapped_spikes", false)
		fish.attack *= float(values.get("attack_factor",1.0))
		fish.defense *= float(values.get("defense_factor",1.0))
		if values.has("ultimate_factor"):
			fish.ultimate.damage = float(fish.ultimate.damage) * float(values.ultimate_factor)
		for field in values:
			var names := str(field).split(".")
			if names.size() == 1:
				continue
			var ids: Array[String] = [names[1]]
			var profile := RaisingSkills.techniques_for(ids)
			if profile.size() != 1:
				invalid = true
				return
			var move := fish.technique_of(profile[0].kind)
			if move == null:
				invalid = true
				return
			if names[0] == "cooldown":
				move.cooldown = float(values[field])
			elif names[0] == "power":
				move.hit_damage_multiplier = float(values[field])
			else:
				invalid = true
				return
		_setup(a,b)


# The selected engine is pinned before the pack is opened. Preserve
# FriendService's ranked construction including tail, inherited shape and care.
static func snapshot(card: Dictionary, option := "") -> BattleFishSnapshot:
	var dev := DevelopmentConfig.defaults()
	var fish := FishFactory.create_baseline(GameConfig.new(),card.species,card.name,card.id,dev,card.size)
	fish.color_id = int(card.color)
	fish.inherited_tail = int(card.get("tail",-1))
	for kind in RaisingAttribute.COUNT:
		fish.raising.attributes[kind] = float(card.attributes[kind])
	for i in card.skill_ids.size():
		var id := str(card.skill_ids[i])
		if option == "rush" and i == 0 and id == "puff_guard":
			id = "committed_rush"
		fish.raising.final_skill_ids.append(id)
	fish.raising.ultimate_id = card.ultimate_id
	fish.raising.freeze(fish.congenital)
	var item := BattleFishSnapshot.from_fish_data(fish,BattleConfig.new(),null,dev,int(card.rules))
	var care := FishData.Care.combat_multiplier(int(card.get("affection",0)))
	item.attack *= care
	item.defense *= care
	return item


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


func _initialize() -> void:
	call_deferred("execute")


func execute() -> void:
	var args := OS.get_cmdline_user_args()
	var batch: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var output := FileAccess.open(args[1],FileAccess.WRITE)
	for job in batch:
		var sim := Replay.new()
		var side := int(job.side)
		var option := str(job.params.get("puffer_option",""))
		var home := snapshot(job.home,option if side == 0 else "")
		var away := snapshot(job.away,option if side == 1 else "")
		sim.prepare(home,away,int(job.seed),side,job.params)
		if sim.invalid or sim.combatant(side).snapshot.simulation_rules_version != 60:
			quit(2)
			return
		sim.run()
		if sim.invalid or sim.result == null or sim.result.ticks <= 0:
			quit(3)
			return
		var row := stats(sim,side)
		row.append_array(sim.tide_stats())
		row.append_array([int(sim.reached_two),int(sim.capped_attempts > 0),sim.capped_attempts])
		var result := [job.serial,int(job.seed),side,row]
		if not option.is_empty():
			result.append([sim.spikes,roundi(sim.spike_damage * 100.0),sim.over_ten])
		output.store_line(JSON.stringify(result))
	output.close()
	quit(0)
