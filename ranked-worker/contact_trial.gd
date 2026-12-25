extends SceneTree

# Isolated counterfactual for one pinned delivery. No changes to the referee pack.
class ContactReplay extends BattleSimulation:
	var focal_side := -1
	var delivery := -1
	var early := 0
	var early_hits := 0

	func _advance_locked_intent(fighter: BattleCombatant, opponent: BattleCombatant, delta: float) -> void:
		if fighter.index != focal_side or not fighter.techniques.is_delivering() or int(fighter.techniques.active.kind) != delivery:
			super._advance_locked_intent(fighter, opponent, delta)
			return
		# Enter the active window after the entire windup. Check its opening
		# boundary and subsequent poses, never the windup or recovery.
		var entering := fighter.intent == BattleIntent.Intent.WINDUP
		if not entering:
			_try_contact(fighter, opponent, delta)
			if fighter.is_downed():
				return
		super._advance_locked_intent(fighter, opponent, delta)
		if entering and fighter.intent == BattleIntent.Intent.STRIKE:
			_try_contact(fighter, opponent, 0.0)

	func _try_contact(f: BattleCombatant, other: BattleCombatant, delta: float) -> void:
		if f.intent != BattleIntent.Intent.STRIKE or f.sweep_spent or f.ultimate_stagger_left > 0.0:
			return
		if f.is_downed() or other.is_downed() or _pending_winner >= 0 or not f.uses_contact_bite():
			return
		# On the final tick the original resolver already tests exactly this
		# geometry, and records the usual miss reason when there was no contact.
		if f.intent_timer <= delta or not f.bite_contact(other, f.current_attack.arc_half_width()).is_finite():
			return
		# Spend even a failed accuracy roll. The normal end-of-strike code
		# consumes sweep_landed, preserving all timers and cooldowns.
		f.sweep_spent = true
		early += 1
		f.sweep_landed = _resolve_strike(f, other)
		early_hits += int(f.sweep_landed)

	func replay(original: BattleSimulation, side: int, change: bool) -> void:
		config = BattleConfig.new()
		seed_value = original.seed_value
		_rng.seed = seed_value
		record_timeline = true
		if change:
			focal_side = side
			delivery = int(original.combatants[side].snapshot.techniques[1].kind)
		_setup(original.combatants[0].snapshot, original.combatants[1].snapshot)
		run()


func _initialize() -> void:
	call_deferred("execute")


static func metrics(sim: BattleSimulation, side: int, skill: String) -> Array:
	var casts := 0
	var hits := 0
	var pending := false
	var misses := [0,0,0,0]
	var causes := [BattleEvent.MISS_REASON_OUT_OF_REACH, BattleEvent.MISS_REASON_OUT_OF_ARC,
		BattleEvent.MISS_REASON_EVADED, BattleEvent.MISS_REASON_ROLL]
	for event in sim.events:
		if event.actor != side:
			continue
		var data: Dictionary = event.payload
		match event.type:
			BattleEvent.Type.TECHNIQUE_START:
				if data.get("technique","") == skill:
					casts += 1
					pending = true
			BattleEvent.Type.TECHNIQUE_END:
				if data.get("technique","") == skill:
					pending = false
			BattleEvent.Type.ATTACK_HIT:
				if data.has("technique_kind") and BattleTechnique.name_of(int(data.technique_kind)) == skill:
					if not pending:
						return []
					hits += 1
					pending = false
			BattleEvent.Type.ATTACK_MISS:
				if pending and data.get("attack_type","") == "BITE":
					var n := causes.find(data.get("reason",""))
					if n < 0:
						return []
					misses[n] += 1
					pending = false
	return [sim.result.winner_index, casts, hits] + misses


func compare(job: Dictionary, parity: bool) -> Array:
	var side := int(job.side)
	var card: Dictionary = [job.home,job.away][side]
	var skill := String(card.skill_ids[1]).to_upper()
	var original := FriendService.simulate_match(job,true)
	if original == null or original.result == null or original.combatants[side].snapshot.techniques[1].kind_name() != skill:
		return []
	var first := metrics(original,side,skill)
	if parity:
		var same := ContactReplay.new()
		same.replay(original,side,false)
		if same.result == null or same.result.ticks != original.result.ticks or metrics(same,side,skill) != first:
			return []
	var changed := ContactReplay.new()
	changed.replay(original,side,true)
	if changed.result == null:
		return []
	var second := metrics(changed,side,skill)
	if changed.early == 0 and (first != second or changed.result.ticks != original.result.ticks):
		return []
	return [int(job.seed), side, first, second, changed.early, changed.early_hits]


func execute() -> void:
	var args := OS.get_cmdline_user_args()
	var inputs: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var output := FileAccess.open(args[1],FileAccess.WRITE)
	for i in inputs.size():
		var pair := compare(inputs[i],i == 0)
		if pair.size() != 6:
			quit(1)
			return
		output.store_line(JSON.stringify(pair))
	output.close()
	quit()
