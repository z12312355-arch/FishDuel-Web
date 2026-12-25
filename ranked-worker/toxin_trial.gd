extends SceneTree

# Internal what-if replay only. No writes to the referee, saved fish or rating pool.
class ToxinReplay extends BattleSimulation:
	var tick_power := 2
	var invalid := false

	func _secondary(source: BattleCombatant, target: BattleCombatant, amount: float, spike: bool) -> float:
		if not spike and source.snapshot.species_id == FishSpecies.PUFFER:
			if not is_equal_approx(amount, BattleConfig.PUFFER_POISON_DAMAGE):
				invalid = true
			amount = float(tick_power)
		return super._secondary(source, target, amount, spike)

	func _resolve_ultimate_hit(attacker: BattleCombatant, defender: BattleCombatant, hit_count: int,
			inherited_contact := Vector2.INF, hit_index := -1) -> void:
		var spec := attacker.snapshot.ultimate
		if tick_power == 2 or spec.kind != FishUltimate.Kind.TOXIC_TIDE or defender.toxins.is_empty():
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

	func replay(a: BattleFishSnapshot, b: BattleFishSnapshot, battle_seed: int, power: int) -> void:
		config = BattleConfig.new()
		seed_value = battle_seed
		_rng.seed = seed_value
		record_timeline = true
		tick_power = power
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
		if power == 3 or not saved.has(token):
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
		var changed := ToxinReplay.new()
		changed.replay(cards[0],cards[1],battle_seed,power)
		if changed.invalid or changed.result == null:
			quit(6)
			return
		var rows := [initial,stats(changed,side)] if power == 3 else [stats(changed,side)]
		output.store_line(JSON.stringify([battle_seed,side,power,rows]))
	output.close()
	quit()
