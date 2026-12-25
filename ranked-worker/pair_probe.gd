extends SceneTree

# Only the isolated worker can invoke this diagnostic. Read the referee's
# completed event log without altering either the fighters or the battle.
func _initialize() -> void:
	call_deferred("_read_batch")

static func summarize(events: Array, side: int, skills: Array) -> Dictionary:
	var defense := String(skills[0]).to_upper()
	var delivery := String(skills[1]).to_upper()
	var x := {"guard":0,"guard_hit":0,"guard_water":0,"move":0,"move_hit":0,
		"basic_hit":0,"basic_dmg":0.0,"move_dmg":0.0,"ult":0,"ult_hit":0,"ult_dmg":0.0,
		"counter_dmg":0.0,"dot_dmg":0.0,"applied":0,"received":0,"water":0,
		"water_dmg":0.0,"incoming_ult":0.0,"blocked":0}
	var guard_tick := -1
	for e in events:
		var z: Dictionary = e.payload
		var damage := float(z.get("damage",0.0))
		if e.actor == side:
			match e.type:
				BattleEvent.Type.TECHNIQUE_START:
					if z.get("technique","")==defense: x.guard+=1
					if z.get("technique","")==delivery: x.move+=1
				BattleEvent.Type.TECHNIQUE_END:
					if z.get("outcome","")==BattleEvent.TECHNIQUE_OUTCOME_HIT and z.get("technique","")==defense:
						x.guard_hit+=1
						guard_tick=e.tick
				BattleEvent.Type.ATTACK_HIT:
					if z.has("technique_kind"):
						if BattleTechnique.name_of(int(z.technique_kind))==delivery:
							x.move_hit+=1
							x.move_dmg+=damage
					else:
						x.basic_hit+=1
						x.basic_dmg+=damage
				BattleEvent.Type.ULTIMATE_START:
					x.ult+=1
				BattleEvent.Type.ULTIMATE_HIT:
					x.ult_hit+=1
					x.ult_dmg+=damage
				_:
					match z.get("effect",""):
						"tick": x.dot_dmg+=damage
						"spike": x.counter_dmg+=damage
						"toxin": x.applied+=1
		elif e.target==side:
			if e.type==BattleEvent.Type.ATTACK_HIT:
				x.received+=1
				if z.get("prick",false): x.blocked+=1
				if z.get("attack_type","")=="WATER_JET":
					x.water+=1
					x.water_dmg+=damage
					if guard_tick==e.tick: x.guard_water+=1
			elif e.type==BattleEvent.Type.ULTIMATE_HIT: x.incoming_ult+=damage
	return x

func _read_batch() -> void:
	var args:=OS.get_cmdline_user_args()
	var jobs: Array=JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var output:=FileAccess.open(args[1],FileAccess.WRITE)
	for job in jobs:
		for card in [job.home,job.away]:
			if not card.has("affection"): card.affection=0
		var side:=int(job.side)
		var sim:=FriendService.simulate_match(job,true)
		if sim==null:
			quit(1)
			return
		var stats:=summarize(sim.events,side,[job.home,job.away][side].skill_ids)
		output.store_line(JSON.stringify({"winner":sim.result.winner_index,"side":side,"seed":job.seed,"stats":stats}))
	output.close()
	quit()
