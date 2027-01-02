"""Traditional Chinese report with paired comparisons, no fish cards in the output."""
import math
import random
from collections import Counter
from itertools import combinations
from champions import estimate

LABELS = dict(common_goldfish='金魚', shark='鯊魚', sunfish='翻車魚',
              swordfish='劍魚', electric_eel='電鰻', pufferfish='河豚')
FIELDS = dict(poison_seconds='中毒秒數', poison_damage='每層每秒毒傷', tide_per_layer='毒潮每層追加',
              attack_factor='攻擊倍率', defense_factor='防禦倍率', ultimate_factor='必殺基礎傷害倍率')


def pct(a, b):
    return f'{a/b:.1%}' if b else '—'


def points(value):
    return f'{0 if abs(value)<0.00005 else value*100:+.2f}'


def delta(base, trial, comparisons, repetitions=20000):
    """Resample seed pairs inside each rival, maintaining equal opponent weights."""
    rng = random.Random(124318)
    per_rival = []
    for opponent in sorted(base):
        pairs = zip(base[opponent]['pairs'], trial[opponent]['pairs'], strict=True)
        per_rival.append([y-x for x, y in pairs])
    denominator = 4*len(per_rival)*len(per_rival[0])
    diff = sum(map(sum, per_rival))/denominator
    if not any(any(row) for row in per_rival):
        return '0.00', '樣本中逐對相同'
    draws = [0]*repetitions
    for row in per_rival:
        freq = Counter(row)
        if len(freq) == 1:
            draws = [x + sum(row) for x in draws]
            continue
        # Repeated values are common. Use the integer distribution, with replacement.
        for i in range(repetitions):
            draws[i] += sum(rng.choices(row, k=len(row)))
    draws.sort()
    tail = max(0, math.floor(.025*repetitions/comparisons)-1)
    return points(diff), points(draws[tail]/denominator)+' ～ '+points(draws[-tail-1]/denominator)


def setting(k, v):
    if k == 'spike_effect':
        return {'damage_only':'鼓刺只反傷，不施毒', 'poison_only':'鼓刺只施毒，不反傷'}[v]
    if k == 'guard_reduction':
        return f'鼓刺減傷 {v:g}%'
    if k == 'cooldown.puff_guard':
        return f'鼓刺冷卻 {v:g} 秒'
    if k == 'puffer_option':
        return {'rush':'猛衝', 'guard_cap10':'鼓刺防禦（反傷上限 10 點）',
                'guard_uncapped':'鼓刺防禦（反傷無上限）'}[v]
    if k in FIELDS:
        return f'{FIELDS[k]} {v:g}'
    kind, name = k.split('.')
    name = '毒喙' if name == 'toxic_beak' else name
    return f'{name}冷卻 {v:g} 秒' if kind == 'cooldown' else f'{name}威力倍率 {v:g}'


def report(data, repetitions=20000):
    p = data['panel']
    n = p['seeds']
    arms = sorted(data['settings'])
    subjects = len(p['subjects'])
    comparisons = subjects*math.comb(len(arms),2)
    names = [o['species'] for o in p['opponents']]
    body = [f"# 平衡參數比較 {data['id']}", '',
            f"雲端工作 {data['run']}-{data['attempt']}，裁判 {data['engine'][:12]}。"
            f"每組 {data['per_arm']:,} 場，新增 {data['games']:,} 場，另沿用 {data['reused']:,} 筆。",
            '', f"來源工作 {data['source']['run']}-{data['source']['attempt']}。"
            f'每個對局使用相同的 {n} 個種子，交換站位共 {2*n} 場。各魚種等權，和局算半勝。', '']
    for a in arms:
        settings = dict(data['settings'][a])
        if settings.get('puffer_option') in ('guard_uncapped','guard_cap10'):
            settings.setdefault('cooldown.puff_guard',6)
            settings.setdefault('guard_reduction',35)
        if 'spike_effect' in settings:
            settings.pop('puffer_option')
        body.append(f"- **{a}** "+('、'.join(setting(k,v) for k,v in sorted(settings.items())) or '原裁判數值'))
    for i, card in enumerate(p['subjects']):
        title = f"{LABELS[card['species']]} #{p['ids'][i]}"
        rows = {a: data['results'][a][i] for a in arms}
        totals = {a: [sum(column) for column in zip(*(r['totals'] for r in rows[a].values()), strict=True)] for a in arms}
        games = n*2*len(names)
        tide = card['ultimate_id'] == 'toxic_tide'
        puffer = card['species'] == 'pufferfish'
        guard = 'puffer_option' in data['settings']['A']
        loadout = ('固定毒喙和毒潮吐息。第一招及參數依組別套用。' if guard else
                   '、'.join([*card['skill_ids'],card['ultimate_id']]))
        body += ['', '## '+title, '', loadout, '',
                 '| 組別 | 來源 | 勝／和／敗 | 勝率 | 保守區間 | 與 A 差距（百分點） | 差距估計區間（百分點） |',
                 '|---|---|---:|---:|---:|---:|---:|']
        for a in arms:
            tag = data['origin'][a][i]
            origin = {'new':'新測', 'archive':'歷史資料'}.get(tag, '沿用 '+tag)
            pts, draws = totals[a][:2]
            wins = (pts-draws)//2
            interval = estimate(pts/(games*2), [n]*len(names), subjects*len(arms))
            change, span = ('—','—') if a == 'A' else delta(rows['A'], rows[a], comparisons, repetitions)
            body.append(f"| {a} | {origin} | {wins}／{draws}／{games-wins-draws} | {pts/(games*2):.1%} | "
                        f"{interval['low']:.1%}～{interval['high']:.1%} | {change} | {span} |")
        body += ['', '| 對手 | '+' | '.join(arms)+' |', '|---|'+'---:|'*len(arms)]
        for j,s in enumerate(names):
            rates = [pct(rows[a][s]['totals'][0], 4*n) for a in arms]
            body.append(f"| {LABELS[s]} #{p['ids'][subjects+j]} | "+' | '.join(rates)+' |')
        if len(arms)>2:
            body += ['', '### 試驗組之間的差距', '',
                     '| 比較 | 變動參數 | 勝率差（百分點） | 差距估計區間（百分點） |',
                     '|---|---|---:|---:|']
            for left,right in combinations(arms[1:],2):
                v,w = data['settings'][left],data['settings'][right]
                fields = [setting(k,w[k]) if k in w else '恢復鼓刺反傷與施毒' if k=='spike_effect' else k+' 恢復預設'
                          for k in sorted(set(v)|set(w)) if v.get(k)!=w.get(k)]
                change,span = delta(rows[left],rows[right],comparisons,repetitions)
                body.append(f"| {right} 減 {left} | {'、'.join(fields)} | {change} | {span} |")
        if not puffer:
            continue
        if guard:
            body += ['', '### 反刺實際傷害', '',
                     '| 組別 | 反刺次數 | 每次平均扣血 | 單次扣血超過 10 點 |',
                     '|---|---:|---:|---:|']
            for a in arms:
                count,cents,over = [sum(col) for col in zip(*(c['spikes'] for c in rows[a].values()), strict=True)]
                mean = f'{cents/(count*100):.2f}' if count else '—'
                body.append(f'| {a} | {count} | {mean} | {over} |')
            body += ['', '反刺傷害按護盾吸收及剩餘體力結算。下表的上限是兩層中毒上限。']
            if any(v.get('spike_effect') == 'poison_only' for v in data['settings'].values()):
                body += ['', '只施毒組的反刺次數計入觸發判定。原反刺能扣血且對手能存活時才嘗試施毒，實際不扣體力或護盾。']
        body += ['', '| 組別 | 毒喙命中次數 | 成功施毒層數 | 每場實扣毒傷 | 兩層場數 | 兩層率 | 被上限擋下的場數／次數 |',
                 '|---|---:|---:|---:|---:|---:|---:|']
        for a, v in totals.items():
            body.append(f'| {a} | {v[6]} | {v[2]} | {v[4]/(100*games):.2f} | {v[15]} | {pct(v[15],games)} | {v[16]}／{v[17]} |')
        if tide:
            body += ['', '| 組別 | 施放 | 起手有毒 | 命中 | 一層引爆 | 兩層引爆 | 引爆／施放 | 引爆／命中 | 命中前毒失效 | 追加且擊倒 |',
                     '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
            for a,v in totals.items():
                count=v[10]+v[11]
                body.append(f'| {a} | {v[7]} | {v[8]} | {v[9]} | {v[10]} | {v[11]} | {pct(count,v[7])} | {pct(count,v[9])} | {v[14]} | {v[12]} |')
        else:
            body += ['', '未帶毒潮吐息，引爆率不適用。']
        body += ['', '每場實扣毒傷只計持續中毒造成的體力損失，分母包含未中毒場次。反刺與毒潮吐息的直接傷害另計。', '',
                 '| 對手 | 組別 | 勝率 | 每場實扣毒傷 | 施放 | 命中 | 引爆 | 引爆／施放 | 引爆／命中 | 兩層中毒率 | 兩層引爆次數 |',
                 '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|']
        for s in names:
            for a in arms:
                v=rows[a][s]['totals']
                count=v[10]+v[11]
                body.append(f"| {LABELS[s]} | {a} | {pct(v[0],4*n)} | {v[4]/(100*2*n):.2f} | {v[7]} | {v[9]} | {count} | {pct(count,v[7])} | {pct(count,v[9])} | {pct(v[15],2*n)} | {v[11] if tide else '—'} |")
    body += ['', '## 判讀範圍', '',
             '兩層率是整場曾同時疊滿兩層的比例。引爆計入命中時已有毒的吐息，包括直接擊倒的命中。未施放或未命中的分母以橫線表示。',
             f'整體勝率區間用 Hoeffding 界限。差距按對手分層，保留種子、站位及組別的配對關係，重抽 {repetitions:,} 次，'
             f'對 {comparisons} 項配對比較做 Bonferroni 校正，整體信心水準約 95%。少數事件的估計可能不穩。',
             '沿用資料不增加獨立樣本。結果只代表這組固定配置，無法判定整個魚種的最高勝率或是否有剋星。']
    return '\n'.join(body)+'\n'
