extends SceneTree
# Offline-only witness replay. No profile save, matchmaking or game service calls.
const Trade := preload("res://scripts/player/fishing_trade.gd")
const Traits := preload("res://scripts/data/fish_visual_traits.gd")
var teams := []
var parents := {}
var families := {}
var borrowed := StarterRoster.borrowed_partners()

func _initialize() -> void:
	call_deferred("execute")

func initial(r: Dictionary) -> FishData:
	var f: FishData
	if r.has("parents"):
		for id in r.parents:
			if not parents.has(id):
				var parent := replay(families[id], false)
				if parent == null:
					return null
				parents[id] = parent
		var family := Breeding.breed(parents[r.parents[0]], parents[r.parents[1]], int(r.breed))
		if not family.ok:
			return null
		f = family.offspring
		if f.unique_id != r.fish_id or f.inherited_tail != int(r.tail):
			return null
	else:
		f = Trade.pond_fish(Trade.Rules.PREMIUM if int(r.species) == 5 else ("pond_premium_v4" if int(r.species) == 4 else "pond_premium_v3"), int(r.catch))
		if f == null:
			return null
		f.unique_id = r.fish_id
	if f.species_id != FishSpecies.IDS[int(r.species)]:
		return null
	return f

func replay(r: Dictionary, flex: bool) -> FishData:
	var f := initial(r)
	if f == null:
		return null
	var group := int(r.team)
	var team: Array[RaisingPartner] = borrowed if group < 0 else teams[group]
	var ids := PackedStringArray()
	for p in team:
		ids.append(p.fish_id)
	if PartnerPool.refusal_reason(ids, f.unique_id, team, 5) != PartnerPool.ALLOWED:
		return null
	var state := RaisingRun.start(f, team, int(r.run))
	if state == null or r.actions.size() != state.max_turns or state.max_turns != 12:
		return null
	for a in r.actions:
		if int(a) == RaisingAttribute.ACTION_REST:
			RaisingRun.rest(state)
		elif int(a) >= 0 and int(a) < 4:
			RaisingRun.train(state, int(a) as RaisingAttribute.Kind)
		else:
			return null
	if not state.completed:
		return null
	var pool := RaisingRun.selectable_skill_ids(state)
	var chosen := PackedStringArray(r.skills)
	if flex:
		var preferred := PackedStringArray()
		for id in r.priority:
			if id in pool and not preferred.has(id):
				preferred.append(id)
		for id in pool:
			if not preferred.has(id):
				preferred.append(id)
		if preferred.size() < 2:
			return null
		chosen = PackedStringArray([preferred[0], preferred[1]])
	if chosen.size() != 2 or chosen[0] == chosen[1] or not (chosen[0] in pool and chosen[1] in pool):
		return null
	if not RaisingRun.select_final_skills(state, chosen) or f.active_skill_ids().size() != 2:
		return null
	if not f.can_compete(GameConfig.new()) or not f.raising.has_final_skills():
		return null
	return f

func execute() -> void:
	TranslationServer.set_locale("zh_TW")
	var args := OS.get_cmdline_user_args()
	var tasks: Array = JSON.parse_string(FileAccess.get_file_as_string(args[0]))
	var catalog: Dictionary = tasks[0].catalog
	families = catalog.stock
	for k in 4:
		var team: Array[RaisingPartner] = []
		for entry in catalog.teams[str(k)]:
			var partner := replay(entry, false)
			if partner == null:
				quit(2)
				return
			team.append(RaisingPartner.from_fish_data(partner))
		teams.append(team)
	var out := FileAccess.open(args[1], FileAccess.WRITE)
	for item in tasks:
		var r: Dictionary = item.recipe
		var fish := replay(r, r.has("priority"))
		var result := {}
		if fish != null:
			var card := FriendService.match_card(fish)
			var gold := int(r.species) == 0
			result = {"card":card,"shape":Traits.BODY_NAMES[Traits.body_for(fish.unique_id)] if gold else "",
				"fin":Traits.TAIL_NAMES[fish.tail_style()] if gold else "",
				"actions":Array(fish.raising.training_actions),"partners":Array(fish.raising.training_partners),
				"birth":Array(fish.raising.catch_start_points)}
		out.store_line(JSON.stringify(result))
	out.close()
	quit()
