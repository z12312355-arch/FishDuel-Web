extends SceneTree

# Headless, external script loaded against an unmodified released referee pack.
const Traits := preload("res://scripts/data/fish_visual_traits.gd")
const Trade := preload("res://scripts/player/fishing_trade.gd")
const Fighters := preload("res://scripts/competition/ranked_fighters.gd")
const Referee := preload("res://tools/web/care_referee.gd")

func _initialize() -> void:
	call_deferred("execute")

func train(index: int, variant: int) -> Dictionary:
	var species: String = FishSpecies.IDS[index]
	var roll := 90261001 + index * 10000 + variant * 101
	var run_seed := 1222300 + index + 11 * variant
	var rng := RandomNumberGenerator.new()
	rng.seed = roll
	var fish := Trade.roll_fish("normal", rng, species)
	var profile := StarterRoster.create_new_profile(0)
	fish.unique_id = profile.allocate_fish_id()
	if species == "common_goldfish":
		# An inherited tail is independent of the appearance derived from the id.
		# Rotate the nine legal combinations without changing the growth roll.
		for attempt in 20:
			if Traits.body_for(fish.unique_id) == variant % 3:
				break
			fish.unique_id = profile.allocate_fish_id()
		fish.inherited_tail = int(variant / 3) % 3
	profile.roster.add(fish)
	var birth := FishData.from_dict(fish.to_dict())
	var state := RaisingRun.start(fish, StarterRoster.borrowed_partners(), run_seed)
	while not state.is_finished():
		if state.stamina < 25:
			RaisingRun.rest(state)
		else:
			var choice := (state.current_turn + index) % 4
			if variant % 5 != 0 and state.current_turn % 3 != 1:
				choice = (variant % 5) - 1
			RaisingRun.train(state, choice)
	var choices := RaisingRun.selectable_skill_ids(state)
	if choices.size() < 2:
		return {}
	var first := variant % choices.size()
	var second := (first + 1 + (variant / 3) % (choices.size()-1)) % choices.size()
	if not RaisingRun.select_final_skills(state, PackedStringArray([choices[first], choices[second]])):
		return {}
	fish.completion = FishCompletionSnapshot.capture(fish)
	if not profile.is_coherent():
		return {}
	var card := Fighters.verified_card(fish, run_seed, null, {}, birth)
	if card.is_empty() or not Fighters.same_competitor(card, FriendService.match_card(fish)):
		return {}
	var payload := Marshalls.raw_to_base64(var_to_bytes(SaveService.new()._wrap(profile.to_dict())))
	return {"shape":Traits.BODY_NAMES[Traits.body_for(fish.unique_id)] if index == 0 else "", "fin":Traits.TAIL_NAMES[fish.tail_style()] if index == 0 else "", "card":card,"roll":roll,"seed":run_seed,"variant":variant,"payload":payload,
		"actions":Array(fish.raising.training_actions),"partners":Array(fish.raising.training_partners)}

func play(job: Dictionary) -> Dictionary:
	for card in [job.home,job.away]:
		if not card.has("affection"): card.affection = 0
	var sim := FriendService.simulate_match(job, true)
	if sim == null: return {}
	var metrics := [[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0]]
	for e in sim.events:
		if e.actor < 0: continue
		var x: Array = metrics[e.actor]
		match e.type:
			BattleEvent.Type.ATTACK_START: x[0] += 1
			BattleEvent.Type.ATTACK_HIT:
				x[1] += 1
				x[2] += e.payload.get("damage",0.0)
			BattleEvent.Type.ULTIMATE_START: x[3] += 1
			BattleEvent.Type.ULTIMATE_HIT:
				x[4] += 1
				x[5] += e.payload.get("damage",0.0)
				if int(e.payload.get("hit",1)) == 1: x[6] += 1
			BattleEvent.Type.TECHNIQUE_START: x[7] += 1
			BattleEvent.Type.TECHNIQUE_END:
				if e.payload.get("outcome","") == BattleEvent.TECHNIQUE_OUTCOME_HIT: x[8] += 1
	return {"winner":sim.result.winner_index,"ticks":sim.result.ticks,"metrics":metrics}

func execute() -> void:
	TranslationServer.set_locale("zh_TW")
	var args := OS.get_cmdline_user_args()
	var batch: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var out := FileAccess.open(args[1], FileAccess.WRITE)
	for item in batch:
		var reply: Dictionary
		if item.has("index"):
			reply = train(int(item.index),int(item.variant))
		elif item.has("action"):
			reply = Referee._ranked(item)
		else:
			reply = play(item)
		if reply.is_empty():
			push_error("Invalid fixture or match at "+str(out.get_position()))
			quit(1)
			return
		out.store_line(JSON.stringify(reply))
		out.flush()
	quit()



